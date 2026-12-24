import mongoose from 'mongoose';
import { AppError, describeError } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { latestTestOf, Report } from '../models/Report.js';
import { getSampleDb, SAMPLE_DB } from '../safety/guard.js';
import { acquireLock } from '../safety/lock.js';
import { verifyFiles } from './backupFiles.js';
import { buildIndexes } from './indexService.js';
import { restoreDocuments } from './restoreService.js';
import { emptySampleDb } from './sampleService.js';
import { checkIndexes, checkRecords } from './testService.js';
import { canRecover, quantity } from './verdict.js';

async function findBackup(backupId) {
  const backup = mongoose.isObjectIdOrHexString(backupId) ? await Backup.findById(backupId) : null;
  if (backup) return backup;
  throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup does not exist any more. Choose another one.');
}

const notAllowed = () =>
  new AppError(
    409,
    'RECOVER_NOT_ALLOWED',
    'Only a backup whose latest test proved its data can be recovered. Test this backup first.',
  );

// Everything that must be true before live data is replaced. Changes nothing.
async function assertRecoverable(client, backup) {
  const database = await Database.findById(backup.databaseId);
  if (database?.databaseName !== SAMPLE_DB) {
    throw new AppError(403, 'RECOVER_SAMPLE_ONLY', 'Only the sample shop can be recovered.');
  }
  if (backup.status !== 'complete' || backup.isDamagedCopy) throw notAllowed();
  const { allowed, warning } = canRecover(await latestTestOf(backup._id));
  if (!allowed) throw notAllowed();
  const db = await getSampleDb(client);
  const files = await verifyFiles(backup);
  if (!files.ok) {
    throw new AppError(409, 'BACKUP_CHANGED', `${files.message} Nothing was changed. Use another backup.`);
  }
  return { db, files, warning };
}

// Replaces the sample's collections with the backup, then proves the result.
async function replaceAndCompare(db, backup, files) {
  await emptySampleDb(db);
  const restored = await restoreDocuments({ db, backupId: backup.id });
  // Before the indexes: an expiry index would delete old documents.
  const { collections, records } = await checkRecords(backup.id, db, restored.unreadableLines);
  const built = await buildIndexes(db, restored.indexes);
  const checks = [
    { name: 'file', passed: files.ok, message: files.message },
    records,
    await checkIndexes(backup, db, restored.indexes, built.failures),
  ];
  const passed = checks.every((check) => check.passed);
  const total = collections.reduce((sum, row) => sum + row.expected, 0);
  return {
    status: 'finished',
    verdict: passed ? 'passed' : 'failed',
    headline: passed
      ? `Recovered. All ${quantity(total, 'document')} match.`
      : 'The sample shop was not fully recovered.',
    restoreSeconds: (restored.milliseconds + built.milliseconds) / 1000,
    checks,
    collections,
  };
}

const INCOMPLETE = 'The sample shop may be incomplete. Run Recover again.';

// Other errors can contain document values, so only our own messages are saved.
function errorResult(error, touched) {
  if (!(error instanceof AppError)) console.error(describeError(error));
  const reason =
    error instanceof AppError
      ? error.message
      : 'Recover could not finish because of an unexpected problem. See the server terminal.';
  return {
    status: 'error',
    verdict: null,
    headline: null,
    restoreSeconds: null,
    checks: [],
    collections: [],
    error: `${reason} ${touched ? INCOMPLETE : 'Nothing was changed.'}`,
    finishedAt: new Date(),
  };
}

export async function runRecovery({ client, report }) {
  let touched = false;
  let result;
  try {
    const backup = await findBackup(report.backupId);
    // Again, right before the data is replaced.
    const { db, files } = await assertRecoverable(client, backup);
    touched = true;
    result = { ...(await replaceAndCompare(db, backup, files)), finishedAt: new Date() };
  } catch (error) {
    result = errorResult(error, touched);
  }
  try {
    await report.set(result).save();
  } catch (error) {
    // Without this, the report would stay running for ever.
    await Report.updateOne({ _id: report._id }, errorResult(error, touched));
  }
}

export async function startRecovery({ client, backupId }) {
  const backup = await findBackup(backupId);
  // Always the sample's lock: assertRecoverable refuses every other database.
  const release = acquireLock(SAMPLE_DB);
  let report;
  try {
    const { warning } = await assertRecoverable(client, backup);
    report = await Report.create({
      kind: 'recovery',
      databaseId: backup.databaseId,
      backupId: backup._id,
      warning,
    });
  } catch (error) {
    release();
    throw error;
  }
  // Not awaited: the page asks for the result later.
  runRecovery({ client, report })
    .catch((error) => console.error('Could not save a recovery report:', error.codeName ?? error.name))
    .finally(release);
  return report;
}
