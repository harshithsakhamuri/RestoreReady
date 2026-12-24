import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import {
  backupFolder,
  dataFile,
  fingerprintFile,
  readFingerprints,
  readLines,
  removeBackupFolder,
  verifyFiles,
  writeLines,
} from '../src/services/backupFiles.js';
import { createBackup, fingerprintDatabase } from '../src/services/backupService.js';
import { listCollections } from '../src/services/collections.js';
import { SAMPLE_DB, SAMPLE_MARKER } from '../src/safety/guard.js';
import { startTestDb } from './helpers.js';

const SOURCE = 'rr_backup_test';
const newId = () => new mongoose.mongo.ObjectId().toHexString();
const hasCode = (status, code) => (error) => error.status === status && error.code === code;

let testDb;
let client;
let source;
let folder;

const backUp = (options = {}) =>
  createBackup({ client, databaseName: SOURCE, backupId: newId(), ...options });

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rr-backup-test-'));
  process.env.BACKUPS_PATH = folder;
  testDb = await startTestDb();
  client = testDb.client;
  source = client.db(SOURCE);
});

beforeEach(() => source.dropDatabase());

after(async () => {
  await source?.dropDatabase();
  await testDb?.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

test('a backup reports what it saved and its files verify', async () => {
  await source.collection('orders').insertMany([{ _id: 2 }, { _id: 1, text: 'a\u2028b\nc\rd' }]);
  await source.createCollection('empty');
  const backupId = newId();
  const result = await backUp({ backupId });

  assert.equal(result.documents, 2);
  assert.ok(result.bytes > 0);
  assert.deepEqual(result.collections, [
    { name: 'empty', documents: 0 },
    { name: 'orders', documents: 2 },
  ]);
  assert.deepEqual(result.skipped, []);
  assert.match(result.checksums.data, /^[a-f0-9]{64}$/);
  assert.match(result.checksums.fingerprints, /^[a-f0-9]{64}$/);
  const { ok } = await verifyFiles({ _id: backupId, checksums: result.checksums });
  assert.equal(ok, true);

  const saved = await readFingerprints(backupId);
  assert.deepEqual(saved, await fingerprintDatabase(source));
  assert.deepEqual(saved.get('empty'), []);
  assert.deepEqual(saved.get('orders').map((d) => d.id), ['{"$numberInt":"1"}', '{"$numberInt":"2"}']);
});

test('special collections are skipped with a reason', async () => {
  await source.createCollection('plain');
  await source.createCollection('a_view', { viewOn: 'plain', pipeline: [] });
  await source.createCollection('a_series', { timeseries: { timeField: 'at' } });
  await source.createCollection('a_capped', { capped: true, size: 4096 });
  await source.createCollection('a_validated', { validator: { a: 1 } });
  await source.createCollection('a_collated', { collation: { locale: 'fr' } });
  await source.createCollection('a_clustered', { clusteredIndex: { key: { _id: 1 }, unique: true } });

  const { included, skipped } = await listCollections(source);
  assert.deepEqual(included, ['plain']);
  const reasons = Object.fromEntries(skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), [
    'a_capped', 'a_clustered', 'a_collated', 'a_series', 'a_validated', 'a_view',
  ]);
  assert.match(reasons.a_view, /view/);
  assert.match(reasons.a_series, /time-series/);
  assert.match(reasons.a_capped, /capped/);
  assert.match(reasons.a_validated, /validation/);
  assert.match(reasons.a_collated, /collation/);
  assert.match(reasons.a_clustered, /clusteredIndex/);
  assert.equal((await backUp()).skipped.length, 6);
});

test('stored functions and a foreign marker collection are skipped, not silently left out', async () => {
  await source.collection('orders').insertOne({ _id: 1 });
  await source.collection('system.js').insertOne({ _id: 'double', value: 'x' });
  await source.collection(SAMPLE_MARKER).insertOne({ _id: 1 });
  const { collections, skipped } = await backUp();
  assert.deepEqual(collections.map((c) => c.name), ['orders']);
  const reasons = Object.fromEntries(skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), [SAMPLE_MARKER, 'system.js']);
  assert.match(reasons['system.js'], /functions/);
  assert.match(reasons[SAMPLE_MARKER], /name/);
});

test('our marker in the sample and internal collections are left out silently', async () => {
  const sample = client.db(SAMPLE_DB);
  await sample.dropDatabase();
  try {
    await sample.createCollection(SAMPLE_MARKER);
    assert.deepEqual(await listCollections(sample), { included: [], skipped: [] });
  } finally {
    await sample.dropDatabase();
  }
  // These two make system.views and system.buckets.a_series.
  await source.createCollection('a_view', { viewOn: 'plain', pipeline: [] });
  await source.createCollection('a_series', { timeseries: { timeField: 'at' } });
  const { skipped } = await listCollections(source);
  assert.deepEqual(skipped.map((s) => s.name).sort(), ['a_series', 'a_view']);
});

// JavaScript puts number-like names first, so this index would come back as { 1, b }.
test('a collection with an index that JSON cannot keep is skipped, not silently changed', async () => {
  await source.collection('odd').insertOne({ _id: 1 });
  await source.command({
    createIndexes: 'odd',
    indexes: [{ key: new Map([['b', 1], ['1', 1]]), name: 'odd_order' }],
  });
  const result = await backUp();
  assert.deepEqual(result.collections, []);
  assert.equal(result.skipped[0].name, 'odd');
  assert.match(result.skipped[0].reason, /index/);
});

test('a database over a limit is refused and nothing is left behind', async () => {
  await source.collection('things').insertMany(Array.from({ length: 11 }, (_, n) => ({ _id: n })));
  for (const limits of [{ documents: 10 }, { bytes: 50 }]) {
    const backupId = newId();
    await assert.rejects(backUp({ backupId, limits }), hasCode(422, 'DATABASE_TOO_LARGE'));
    assert.equal(existsSync(backupFolder(backupId)), false);
  }
  assert.equal((await backUp({ limits: { documents: 11 } })).documents, 11);
  assert.equal((await backUp({ limits: { documents: undefined } })).documents, 11);
});

test('a database that does not exist is refused and no files are saved', async () => {
  const filesBefore = await readdir(folder);
  await assert.rejects(backUp(), hasCode(404, 'DATABASE_MISSING'));
  assert.deepEqual(await readdir(folder), filesBefore);
});

// A client whose documents stop with an error after the first one.
function failingClient() {
  const failingCursor = {
    sort: () => ({
      async *[Symbol.asyncIterator]() {
        yield mongoose.mongo.BSON.serialize({ _id: 1 });
        throw new Error('connection lost');
      },
    }),
  };
  const collection = (name) => {
    const real = source.collection(name);
    return { listIndexes: (options) => real.listIndexes(options), find: () => failingCursor };
  };
  const db = { listCollections: () => source.listCollections(), collection };
  return { db: (name) => (name === SOURCE ? db : client.db(name)) };
}

test('an error halfway keeps its message and removes the backup folder', async () => {
  await source.collection('things').insertOne({ _id: 1 });
  const backupId = newId();
  await assert.rejects(backUp({ client: failingClient(), backupId }), /connection lost/);
  assert.equal(existsSync(backupFolder(backupId)), false);
});

test('an existing backup is never overwritten or removed', async () => {
  await source.collection('things').insertOne({ _id: 1 });
  const backupId = newId();
  const { checksums } = await backUp({ backupId });
  await assert.rejects(backUp({ backupId }), /EEXIST/);
  assert.equal((await verifyFiles({ _id: backupId, checksums })).ok, true);
});

test('missing and changed files are named', async () => {
  await source.collection('things').insertOne({ _id: 1 });
  const _id = newId();
  const { checksums } = await backUp({ backupId: _id });
  const check = () => verifyFiles({ _id, checksums });

  await appendFile(dataFile(_id), 'x');
  assert.deepEqual(await check(), {
    ok: false,
    message: 'The backup file has changed since it was made.',
  });
  await unlink(fingerprintFile(_id));
  await unlink(dataFile(_id));
  assert.deepEqual(await check(), { ok: false, message: 'The backup file is missing.' });
});

test('only a real backup ID becomes a path', () => {
  for (const id of ['', '..', '../../x', `${newId()}/..`, newId().toUpperCase(), 'abc', null, undefined, {}]) {
    assert.throws(() => backupFolder(id), hasCode(400, 'INVALID_ID'));
  }
  assert.equal(backupFolder(newId()).startsWith(folder), true);
});

test('writing to a place that does not exist fails instead of hanging', async () => {
  await assert.rejects(writeLines(join(folder, 'nowhere', 'x.gz'), ['a']), { code: 'ENOENT' });
});

test('lines survive with their special characters and long lines are whole', async () => {
  const path = join(folder, 'lines.gz');
  const lines = ['a\u2028b\u2029c', 'é😀'.repeat(200000), '', 'last'];
  await writeLines(path, lines);
  assert.deepEqual(await Array.fromAsync(readLines(path)), lines);
});

test('removing a backup folder twice is fine', async () => {
  const id = newId();
  await mkdir(backupFolder(id));
  await removeBackupFolder(id);
  await removeBackupFolder(id);
  assert.equal(existsSync(backupFolder(id)), false);
});

const target = {
  name: 'Shop', owner: 'Team', databaseName: 'shop',
  maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7,
};
async function invalidFields(doc) {
  try {
    await doc.validate();
    return [];
  } catch (error) {
    return Object.keys(error.errors).sort();
  }
}

test('Database checks its fields', async () => {
  assert.deepEqual(await invalidFields(new Database(target)), []);
  assert.deepEqual(await invalidFields(new Database({})), Object.keys(target).sort());
  for (const databaseName of ['admin', 'restoreready', `rr_tmp_${newId()}`]) {
    assert.deepEqual(await invalidFields(new Database({ ...target, databaseName })), ['databaseName']);
  }
  for (const value of [0, -1, Infinity, 'soon']) {
    const fields = await invalidFields(new Database({ ...target, testEveryDays: value }));
    assert.deepEqual(fields, ['testEveryDays']);
  }
});

test('Backup and Report check their fields and start as running', async () => {
  const databaseId = newId();
  const backup = new Backup({ databaseId });
  assert.deepEqual(await invalidFields(backup), []);
  assert.equal(backup.status, 'running');
  assert.equal(backup.isDamagedCopy, false);
  assert.deepEqual(await invalidFields(new Backup({ databaseId, status: 'done' })), ['status']);

  const report = new Report({ databaseId, backupId: backup._id, kind: 'test' });
  assert.deepEqual(await invalidFields(report), []);
  assert.equal(report.status, 'running');
  assert.equal(report.verdict, null);
  assert.deepEqual(await invalidFields(new Report({ verdict: 'ok' })), ['backupId', 'databaseId', 'kind', 'verdict']);
});

test('models use the collections we expect', () => {
  const names = [Database, Backup, Report].map((model) => model.collection.name);
  assert.deepEqual(names, ['databases', 'backups', 'reports']);
});
