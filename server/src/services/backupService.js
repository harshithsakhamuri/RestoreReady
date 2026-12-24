import { mkdir } from 'node:fs/promises';
import mongoose from 'mongoose';
import { BACKUP_LIMITS, backupsPath } from '../config.js';
import { AppError, describeError } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { latestTestOf } from '../models/Report.js';
import {
  backupFolder,
  checksumsOf,
  dataFile,
  fingerprintFile,
  fingerprintLines,
  removeBackupFolder,
  writeLines,
} from './backupFiles.js';
import { listCollections } from './collections.js';
import { encodeLine, fingerprint, idOf, readDocument } from './fingerprint.js';
import { readIndexes } from './indexService.js';
import { startJob } from './jobs.js';
import { canRecover } from './verdict.js';

const { EJSON } = mongoose.mongo.BSON;

// One document at a time, as the raw bytes MongoDB sent. The _id index gives the order.
const readRaw = (db, collection) =>
  db.collection(collection).find({}, { raw: true }).sort({ _id: 1 });

const entryOf = (raw) => ({ id: idOf(readDocument(raw)), fingerprint: fingerprint(raw) });

export async function fingerprintDatabase(db) {
  const fingerprints = new Map();
  const { included } = await listCollections(db);
  for (const name of included) {
    const entries = [];
    for await (const raw of readRaw(db, name)) entries.push(entryOf(raw));
    fingerprints.set(name, entries);
  }
  return fingerprints;
}

async function assertDatabaseExists(client, databaseName) {
  const { databases } = await client
    .db('admin')
    .command({ listDatabases: 1, nameOnly: true, filter: { name: databaseName } });
  if (databases.length > 0) return;
  throw new AppError(
    404,
    'DATABASE_MISSING',
    `The database ${databaseName} does not exist on this server any more. No backup was made.`,
  );
}

const tooLarge = (documents, bytes) =>
  new AppError(
    422,
    'DATABASE_TOO_LARGE',
    `This database is too large. The limit is ${documents.toLocaleString('en-US')} documents ` +
      `and ${Math.round(bytes / 1024 / 1024)} MB of data. No backup was made.`,
  );

export async function createBackup({ client, databaseName, backupId, limits = {} }) {
  const { documents: maxDocuments = BACKUP_LIMITS.documents, bytes: maxBytes = BACKUP_LIMITS.bytes } =
    limits;
  const folder = backupFolder(backupId);
  await assertDatabaseExists(client, databaseName);

  const db = client.db(databaseName);
  const { included, skipped } = await listCollections(db);
  const fingerprints = new Map();
  let documents = 0;
  let bytes = 0;

  // Counts while reading, so a database that grows during the backup cannot pass a limit.
  async function* dataLines() {
    for (const name of included) {
      const indexes = await readIndexes(db, name);
      if (!indexes) {
        skipped.push({ name, reason: 'It has an index with number-like field names.' });
        continue;
      }
      // Before the documents, so a file that was cut off still has the indexes.
      yield EJSON.stringify({ collection: name, indexes }, { relaxed: false });
      const entries = [];
      fingerprints.set(name, entries);
      for await (const raw of readRaw(db, name)) {
        documents += 1;
        bytes += raw.length;
        if (documents > maxDocuments || bytes > maxBytes) throw tooLarge(maxDocuments, maxBytes);
        entries.push(entryOf(raw));
        yield encodeLine(name, raw);
      }
    }
  }

  await mkdir(backupsPath(), { recursive: true });
  // Fails if this backup exists. Outside the try, so an existing backup is never removed.
  await mkdir(folder);
  try {
    await writeLines(dataFile(backupId), dataLines());
    await writeLines(fingerprintFile(backupId), fingerprintLines(fingerprints));
    return {
      documents,
      bytes,
      collections: [...fingerprints].map(([name, entries]) => ({ name, documents: entries.length })),
      skipped,
      checksums: await checksumsOf(backupId),
    };
  } catch (error) {
    try {
      await removeBackupFolder(backupId);
    } catch (cleanupError) {
      // The first error is the one that matters to the user.
      console.error('Could not remove an unfinished backup:', cleanupError.code);
    }
    throw error;
  }
}

const KEPT_BACKUPS = 5;

// Keeps the newest 5 real backups, and the newest one that can be recovered if it is older.
// The one just made always stays: after a change of the clock, older ones can carry later dates.
// The caller holds the database's lock. Damaged copies are left alone.
export async function pruneBackups(databaseId, madeId) {
  const backups = await Backup.find({ databaseId, status: 'complete', isDamagedCopy: false })
    .sort({ startedAt: -1, _id: -1 });
  const keep = new Set(backups.slice(0, KEPT_BACKUPS));
  for (const backup of backups) if (backup._id.equals(madeId)) keep.add(backup);
  for (const backup of backups) {
    if (!canRecover(await latestTestOf(backup._id)).allowed) continue;
    keep.add(backup);
    break;
  }
  for (const backup of backups.filter((candidate) => !keep.has(candidate))) {
    // Files first: a record without files is noticed by a test, files without a record are not.
    await removeBackupFolder(backup._id);
    await backup.deleteOne();
  }
}

// Other errors can contain document values, so only our own messages are saved.
function failureOf(error) {
  if (!(error instanceof AppError)) console.error(describeError(error));
  const message =
    error instanceof AppError
      ? error.message
      : 'The backup could not finish because of an unexpected problem. See the server terminal, then try again.';
  return { status: 'failed', error: message, finishedAt: new Date() };
}

async function runBackup({ client, databaseName, backup }) {
  try {
    const measured = await createBackup({ client, databaseName, backupId: backup.id });
    await backup.set({ ...measured, status: 'complete', finishedAt: new Date() }).save();
  } catch (error) {
    await Backup.updateOne({ _id: backup._id }, failureOf(error));
    await removeBackupFolder(backup._id);
    return;
  }
  try {
    await pruneBackups(backup.databaseId, backup._id);
  } catch (error) {
    // The new backup is good. The next one tries again.
    console.error('Could not remove old backups:', error.codeName ?? error.code ?? error.name);
  }
}

async function findDatabase(databaseId) {
  const database = await Database.findById(databaseId);
  if (database) return database;
  throw new AppError(404, 'DATABASE_NOT_FOUND', 'This database is not registered any more.');
}

export async function startBackup({ client, databaseId }) {
  const { databaseName } = await findDatabase(databaseId);
  return startJob({
    databaseName,
    create: async (_id) => {
      // Again, under the lock: the entry can have been removed a moment ago.
      await findDatabase(databaseId);
      return Backup.create({ _id, databaseId });
    },
    run: (backup) => runBackup({ client, databaseName, backup }),
  });
}
