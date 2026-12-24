import mongoose from 'mongoose';
import { AppError, describeError, isConnectionError } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { Report } from '../models/Report.js';
import { dropTempDb, getTempDb, tempNameFor } from '../safety/guard.js';
import { readFingerprints, verifyFiles } from './backupFiles.js';
import { fingerprintDatabase } from './backupService.js';
import { compareFingerprints } from './compareService.js';
import { calculateStatus } from './calculateStatus.js';
import { buildIndexes, compareIndexes, readAllIndexes } from './indexService.js';
import { startJob } from './jobs.js';
import { restoreDocuments } from './restoreService.js';
import { buildVerdict, duration, quantity } from './verdict.js';

const MAX_EXAMPLES = 20;
const HOUR = 60 * 60 * 1000;

const check = (name, passed, message) => ({ name, passed, message });

async function findBackup(backupId) {
  const backup = mongoose.isObjectIdOrHexString(backupId) ? await Backup.findById(backupId) : null;
  if (backup) return backup;
  throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup does not exist any more. Choose another one.');
}

async function findDatabase(databaseId) {
  const database = await Database.findById(databaseId);
  if (database) return database;
  throw new AppError(
    404,
    'DATABASE_NOT_FOUND',
    'The database of this backup is not registered any more. Register it and make a new backup.',
  );
}

function assertComplete({ status }) {
  if (status === 'complete') return;
  const message =
    status === 'running'
      ? 'This backup is still running. Wait for it to finish, then test it.'
      : 'This backup did not finish, so it cannot be tested. Make a new backup.';
  throw new AppError(409, 'BACKUP_NOT_COMPLETE', message);
}

function compareCollection(name, expected = [], restored = []) {
  const { missing, extra, changed } = compareFingerprints(expected, restored);
  const first = (ids) => ids.slice(0, MAX_EXAMPLES);
  return {
    name,
    expected: expected.length,
    restored: restored.length,
    missing: missing.length,
    extra: extra.length,
    changed: changed.length,
    examples: { missing: first(missing), extra: first(extra), changed: first(changed) },
  };
}

// Returns the counts per collection and the records check.
function compareRecords(expected, restored, unreadableLines) {
  const names = [...new Set([...expected.keys(), ...restored.keys()])].sort();
  const collections = names.map((name) =>
    compareCollection(name, expected.get(name), restored.get(name)));
  const total = (kind) => collections.reduce((sum, row) => sum + row[kind], 0);
  const [missing, extra, changed] = ['missing', 'extra', 'changed'].map(total);

  // The counts cannot show these: an empty collection has no documents to miss.
  const problems = [];
  const notRestored = names.filter((name) => !restored.has(name));
  const notExpected = names.filter((name) => !expected.has(name));
  if (notRestored.length > 0) problems.push(`Collections not restored: ${notRestored.join(', ')}.`);
  if (notExpected.length > 0) problems.push(`Collections not expected: ${notExpected.join(', ')}.`);
  if (unreadableLines > 0) {
    problems.push(`${quantity(unreadableLines, 'line')} of the backup file could not be restored.`);
  }

  const counts = `${[
    `${missing.toLocaleString('en-US')} missing`,
    `${extra.toLocaleString('en-US')} extra`,
    `${changed.toLocaleString('en-US')} changed`,
  ].join(', ')}.`;
  const passed = missing + extra + changed === 0 && problems.length === 0;
  return { collections, records: check('records', passed, [counts, ...problems].join(' ')) };
}

export async function checkRecords(backupId, tempDb, unreadableLines) {
  let expected;
  try {
    expected = await readFingerprints(backupId);
  } catch (error) {
    if (error.code !== 'FINGERPRINTS_DAMAGED') throw error;
    return { collections: [], records: check('records', false, error.message) };
  }
  return compareRecords(expected, await fingerprintDatabase(tempDb), unreadableLines);
}

export async function checkIndexes(backup, tempDb, indexes, failures) {
  const problems = new Set(
    failures.map(({ collection, name, message }) => `${collection}: index "${name}". ${message}`),
  );
  for (const text of compareIndexes(indexes, await readAllIndexes(tempDb))) problems.add(text);
  // A collection can be lost from the backup file together with its list of indexes.
  for (const { name } of backup.collections) {
    if (!indexes.has(name)) problems.add(`${name}: the backup does not say which indexes it had.`);
  }
  const passed = problems.size === 0;
  return check('indexes', passed, passed ? 'All indexes match.' : [...problems].join(' '));
}

function checkCoverage({ skipped }) {
  if (skipped.length === 0) return check('coverage', true, 'No collections were skipped.');
  const list = skipped.map(({ name, reason }) => `${name}: ${reason}`).join(' ');
  return check('coverage', false, `${quantity(skipped.length, 'collection')} not backed up. ${list}`);
}

const limitText = (passed, limit, unit) =>
  `${passed ? 'within' : 'over'} the limit of ${quantity(limit, unit, 3)}.`;

function checkAge(report, backup, { maxBackupAgeHours }) {
  const hours = (report.startedAt - backup.startedAt) / HOUR;
  if (hours < 0) {
    return check(
      'backup age',
      false,
      'The backup is dated after the start of this test, so its age is unknown. ' +
        "Check this computer's clock, then make a new backup.",
    );
  }
  const passed = hours <= maxBackupAgeHours;
  const limit = limitText(passed, maxBackupAgeHours, 'hour');
  return check('backup age', passed, `The backup was ${duration(hours, 'hour', 1)} old, ${limit}`);
}

function checkRestoreTime(seconds, { maxRestoreSeconds }) {
  const passed = seconds <= maxRestoreSeconds;
  const limit = limitText(passed, maxRestoreSeconds, 'second');
  return check('restore time', passed, `Restoring took ${quantity(seconds, 'second', 3)}, ${limit}`);
}

// Returns false if it is worth trying again when MongoDB is back.
async function dropQuietly(client, reportId) {
  try {
    await dropTempDb(client, tempNameFor(reportId));
  } catch (error) {
    // The result of the test matters more. The next start of the app tries again.
    console.error('Could not remove a temporary database:', error.codeName ?? error.name);
    return !isConnectionError(error);
  }
  return true;
}

async function restoreAndCompare(client, report) {
  const backup = await findBackup(report.backupId);
  const database = await findDatabase(report.databaseId);
  const files = await verifyFiles(backup);
  const tempDb = getTempDb(client, report.id);
  const restored = await restoreDocuments({ db: tempDb, backupId: backup.id });
  // Before the indexes: an expiry index would delete old documents.
  const { collections, records } = await checkRecords(backup.id, tempDb, restored.unreadableLines);
  const built = await buildIndexes(tempDb, restored.indexes);
  const restoreSeconds = (restored.milliseconds + built.milliseconds) / 1000;
  const checks = [
    check('file', files.ok, files.message),
    records,
    await checkIndexes(backup, tempDb, restored.indexes, built.failures),
    checkCoverage(backup),
    checkAge(report, backup, database),
    checkRestoreTime(restoreSeconds, database),
  ];
  const { verdict, headline } = buildVerdict({ checks, collections, restoreSeconds });
  return { status: 'finished', verdict, headline, restoreSeconds, checks, collections };
}

// A save can succeed although its answer is lost, so an error also clears what was saved.
const NO_RESULT = { verdict: null, headline: null, restoreSeconds: null, checks: [], collections: [] };

// Other errors can contain document values, so only our own messages are saved.
function errorResult(error) {
  if (!(error instanceof AppError)) console.error(describeError(error));
  const message =
    error instanceof AppError
      ? error.message
      : 'The test could not finish because of an unexpected problem. See the server terminal, then try again.';
  return { ...NO_RESULT, status: 'error', error: message, finishedAt: new Date() };
}

export async function runTest({ client, report }) {
  let result;
  let isDropped;
  try {
    result = { ...(await restoreAndCompare(client, report)), finishedAt: new Date() };
  } catch (error) {
    result = errorResult(error);
  } finally {
    isDropped = await dropQuietly(client, report.id);
  }
  try {
    await report.set(result).save();
  } catch (error) {
    // Without this, a result that MongoDB refuses would leave the report running for ever.
    await Report.updateOne({ _id: report._id }, errorResult(error));
  }
  // The report is saved, so MongoDB answers again.
  if (!isDropped) await dropTempDb(client, tempNameFor(report.id));
}

export async function startTest({ client, backupId }) {
  const backup = await findBackup(backupId);
  assertComplete(backup);
  const { databaseName } = await findDatabase(backup.databaseId);
  return startJob({
    databaseName,
    create: async (_id) => {
      // Again, under the lock: it can have been pruned a moment ago.
      await findBackup(backupId);
      return Report.create({
        _id,
        kind: 'test',
        databaseId: backup.databaseId,
        backupId: backup._id,
        isDamagedCopy: backup.isDamagedCopy,
      });
    },
    run: (report) => runTest({ client, report }),
  });
}

// Damaged copies, tests cut short and backups with nothing to prove say nothing about a database.
const latestResult = (databaseId, filter) =>
  Report.findOne({
    databaseId,
    kind: 'test',
    isDamagedCopy: false,
    status: { $in: ['finished', 'error'] },
    verdict: { $ne: 'nothing_to_prove' },
    ...filter,
  })
    .sort({ startedAt: -1, _id: -1 })
    .lean();

export async function getStatusFor(database) {
  const latest = await latestResult(database._id);
  const lastPassed = await latestResult(database._id, { status: 'finished', verdict: 'passed' });
  const newestBackup = await Backup.findOne({
    databaseId: database._id,
    status: 'complete',
    isDamagedCopy: false,
  })
    .sort({ startedAt: -1 })
    .lean();
  return calculateStatus({
    // An error report has no verdict of its own.
    latestTest: latest && { verdict: latest.status === 'error' ? 'error' : latest.verdict },
    // null, never undefined: calculateStatus counts only null as "there is none".
    lastPassedAt: lastPassed?.startedAt ?? null,
    newestBackupAt: newestBackup?.startedAt ?? null,
    maxBackupAgeHours: database.maxBackupAgeHours,
    testEveryDays: database.testEveryDays,
    now: new Date(),
  });
}
