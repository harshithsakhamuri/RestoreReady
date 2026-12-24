import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import { tempNameFor } from '../src/safety/guard.js';
import { acquireLock } from '../src/safety/lock.js';
import {
  checksumsOf,
  dataFile,
  fingerprintFile,
  readLines,
  removeBackupFolder,
  writeLines,
} from '../src/services/backupFiles.js';
import { createBackup, fingerprintDatabase } from '../src/services/backupService.js';
import { readAllIndexes } from '../src/services/indexService.js';
import { runTest, startTest } from '../src/services/testService.js';
import { CHECK_NAMES } from '../src/services/verdict.js';
import { startTestDb } from './helpers.js';

const SOURCE = 'rr_service_test';
const APP = 'rr_service_test_app';
const HOUR = 60 * 60 * 1000;
const newId = () => new mongoose.mongo.ObjectId();

let testDb;
let client;
let source;
let folder;
let database;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rr-service-test-'));
  process.env.BACKUPS_PATH = folder;
  testDb = await startTestDb();
  client = testDb.client;
  source = client.db(SOURCE);
  await mongoose.connect(testDb.uri, { dbName: APP });
});

beforeEach(async () => {
  await source.dropDatabase();
  await Promise.all([Database, Backup, Report].map((model) => model.deleteMany({})));
  database = await Database.create({
    name: 'Shop', owner: 'Team', databaseName: SOURCE,
    maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7,
  });
});

after(async () => {
  await Promise.all([Database, Backup, Report].map((model) => model.init()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await source?.dropDatabase();
  await testDb?.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

const fill = (collection, count) =>
  source.collection(collection).insertMany(
    Array.from({ length: count }, (_, n) => ({ _id: `${collection}-${n}`, text: `secret-${n}` })),
  );

async function fillShop() {
  await source.collection('orders').createIndex({ text: 1 }, { unique: true });
  await fill('orders', 30);
  await fill('customers', 2);
}

async function backUp(changes = {}) {
  const _id = newId();
  const measured = await createBackup({ client, databaseName: SOURCE, backupId: _id });
  return Backup.create({ _id, databaseId: database._id, status: 'complete', ...measured, ...changes });
}

const newReport = (backup, changes = {}) =>
  Report.create({ kind: 'test', databaseId: database._id, backupId: backup._id, ...changes });

// Runs a test and returns the report as it was saved.
async function testBackup(backup, changes) {
  const report = await newReport(backup, changes);
  await runTest({ client, report });
  assert.equal(await tempExists(report), false, 'the temporary database is gone');
  return Report.findById(report._id).lean();
}

async function tempExists(report) {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  return databases.some((d) => d.name === tempNameFor(report._id));
}

const checkOf = (report, name) => report.checks.find((check) => check.name === name);
const failedChecks = (report) => report.checks.filter((c) => !c.passed).map((c) => c.name);

// Changes the lines of a backup file. With new checksums, only the later checks can notice it.
async function rewrite(backup, pathOf, change, { newChecksums = true } = {}) {
  const path = pathOf(backup._id);
  const lines = await Array.fromAsync(readLines(path));
  await unlink(path);
  await writeLines(path, change(lines));
  if (!newChecksums) return;
  backup.checksums = await checksumsOf(backup._id);
  await backup.save();
}

// The lock is released last, so a free lock means the background work is over.
async function waitUntilFree() {
  for (let i = 0; i < 500; i += 1) {
    try {
      return acquireLock(SOURCE)();
    } catch {
      await sleep(20);
    }
  }
  throw new Error('The lock was never released.');
}

// Hides expected messages, and lets a test check them.
const muteErrors = (t) => t.mock.method(console, 'error', () => {}).mock;
const breakDrop = (t) =>
  t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', async () => {
    throw new Error('secret drop failure');
  });

test('a healthy backup passes all six checks', async () => {
  await fillShop();
  await source.createCollection('empty');
  const report = await testBackup(await backUp());
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'passed');
  assert.match(report.headline, /^Recoverable in .+\. All 32 documents match, including 30 orders\.$/);
  assert.deepEqual(report.checks.map((c) => c.name), CHECK_NAMES);
  assert.deepEqual(failedChecks(report), []);
  assert.ok(report.checks.every((c) => c.message.endsWith('.')));
  assert.equal(checkOf(report, 'records').message, '0 missing, 0 extra, 0 changed.');
  assert.ok(report.restoreSeconds > 0);
  assert.ok(report.finishedAt >= report.startedAt);
  assert.equal(report.error, null);
  assert.deepEqual(report.collections.map((c) => [c.name, c.expected, c.restored]), [
    ['customers', 2, 2], ['empty', 0, 0], ['orders', 30, 30],
  ]);
});

test('live data is not changed, and may change after the backup', async () => {
  await fillShop();
  const documents = await fingerprintDatabase(source);
  const indexes = await readAllIndexes(source);
  const backup = await backUp();
  assert.equal((await testBackup(backup)).verdict, 'passed');
  assert.deepEqual(await fingerprintDatabase(source), documents);
  assert.deepEqual(await readAllIndexes(source), indexes);

  await source.collection('orders').deleteMany({});
  await source.collection('customers').updateMany({}, { $set: { text: 'new' } });
  const changed = await fingerprintDatabase(source);
  assert.equal((await testBackup(backup)).verdict, 'passed');
  assert.deepEqual(await fingerprintDatabase(source), changed);
});

test('an expiry index does not remove old documents before they are compared', async () => {
  await source.collection('sessions').createIndex({ at: 1 }, { expireAfterSeconds: 1 });
  await source.collection('sessions').insertMany([1, 2, 3].map((_id) => ({ _id, at: new Date(0) })));
  const report = await testBackup(await backUp());
  assert.equal(checkOf(report, 'records').passed, true);
  assert.equal(checkOf(report, 'indexes').passed, true);
});

test('missing, extra and changed documents are reported by ID only', async () => {
  await fillShop();
  const backup = await backUp();
  const other = '{"collection":"orders","doc":{"_id":"new","text":"secret-new"}}';
  await rewrite(backup, dataFile, (lines) => [
    ...lines.filter((line) => !/"orders-(1\d|2\d|[1-5])"/.test(line)).map((l) => l.replace('secret-6', 'secret-x')),
    other,
  ], { newChecksums: false });

  const report = await testBackup(backup);
  assert.equal(report.verdict, 'failed');
  assert.equal(report.headline, '27 orders are missing, extra or changed.');
  assert.deepEqual(failedChecks(report), ['file', 'records']);
  assert.equal(checkOf(report, 'records').message, '25 missing, 1 extra, 1 changed.');
  const orders = report.collections.find((c) => c.name === 'orders');
  assert.deepEqual(
    [orders.expected, orders.restored, orders.missing, orders.extra, orders.changed],
    [30, 6, 25, 1, 1],
  );
  assert.equal(orders.examples.missing.length, 20);
  assert.deepEqual(orders.examples.extra, ['"new"']);
  assert.deepEqual(orders.examples.changed, ['"orders-6"']);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('deleted files fail the file check, and the report still finishes', async () => {
  await fillShop();
  const backup = await backUp();
  await removeBackupFolder(backup._id);
  const report = await testBackup(backup);
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'failed');
  assert.equal(report.checks.length, 6);
  assert.equal(checkOf(report, 'file').message, 'The backup file is missing.');
  assert.match(checkOf(report, 'records').message, /missing/);
  // Nothing was restored, so nothing is known about the indexes.
  assert.deepEqual(failedChecks(report), ['file', 'records', 'indexes']);
});

test('a missing data file reports every document as missing', async () => {
  await fillShop();
  const backup = await backUp();
  await unlink(dataFile(backup._id));
  assert.equal((await testBackup(backup)).headline, '32 documents are missing across 2 collections.');
});

test('a damaged fingerprint file fails the records check with a reason', async () => {
  await fillShop();
  const backup = await backUp();
  await writeFile(fingerprintFile(backup._id), 'damaged');
  const report = await testBackup(backup);
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(failedChecks(report), ['file', 'records']);
  assert.match(checkOf(report, 'records').message, /fingerprint file is damaged/);
});

test('damage to an empty backup is not "nothing to prove"', async () => {
  await source.createCollection('empty');
  const backup = await backUp();
  await unlink(fingerprintFile(backup._id));
  assert.equal((await testBackup(backup)).verdict, 'failed');
});

test('an empty backup has nothing to prove', async () => {
  await source.createCollection('empty');
  const report = await testBackup(await backUp());
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'nothing_to_prove');
  assert.equal(report.checks.length, 6);
});

test('one unreadable line prevents a pass, even if every document matches', async () => {
  await fillShop();
  const backup = await backUp();
  await rewrite(backup, dataFile, (lines) => [...lines, 'damaged secret text']);
  const report = await testBackup(backup);
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(failedChecks(report), ['records']);
  assert.match(checkOf(report, 'records').message, /1 line of the backup file could not be restored/);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('an empty collection on only one side prevents a pass', async () => {
  await fillShop();
  await source.createCollection('empty');
  const isEmptyLine = (line) => line.includes('"collection":"empty"');

  const lost = await backUp();
  await rewrite(lost, dataFile, (lines) => lines.filter((line) => !isEmptyLine(line)));
  let report = await testBackup(lost);
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(failedChecks(report), ['records', 'indexes']);
  assert.match(checkOf(report, 'records').message, /empty/);

  const added = await backUp();
  await rewrite(added, fingerprintFile, (lines) => lines.filter((line) => !isEmptyLine(line)));
  report = await testBackup(added);
  assert.equal(report.verdict, 'failed');
  assert.match(checkOf(report, 'records').message, /empty/);
});

test('an index that cannot be built fails only the indexes check', async () => {
  await source.collection('people').insertMany([{ _id: 1, text: 'secret' }, { _id: 2, text: 'secret' }]);
  await source.collection('people').createIndex({ text: 1 }, { name: 'by_text' });
  const backup = await backUp();
  await rewrite(backup, dataFile, (lines) =>
    lines.map((line) => line.replace('"name":"by_text"', '"name":"by_text","unique":true')));
  const report = await testBackup(backup);
  assert.deepEqual(failedChecks(report), ['indexes']);
  assert.equal(report.headline, 'The indexes do not match the backup.');
  assert.match(checkOf(report, 'indexes').message, /people.*by_text.*same value/);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('a skipped collection fails coverage and is named', async () => {
  await fillShop();
  await source.createCollection('big_orders', { viewOn: 'orders', pipeline: [] });
  const report = await testBackup(await backUp());
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(failedChecks(report), ['coverage']);
  assert.match(checkOf(report, 'coverage').message, /big_orders.*view/);
});

test('the backup age runs from backup start to test start, and the limit itself passes', async () => {
  await fillShop();
  const startedAt = new Date('2026-01-02T00:00:00.000Z');
  const age = (milliseconds) => ({
    startedAt: new Date(startedAt - milliseconds),
    finishedAt: new Date(startedAt - milliseconds + HOUR),
  });
  const onLimit = await testBackup(await backUp(age(24 * HOUR)), { startedAt });
  assert.equal(onLimit.verdict, 'passed');

  const over = await testBackup(await backUp(age(24 * HOUR + 1)), { startedAt });
  assert.equal(over.headline, 'All data recovered, but the backup is too old.');
  assert.deepEqual(failedChecks(over), ['backup age']);
  assert.match(checkOf(over, 'backup age').message, /over the limit of 24 hours/);
});

test('a backup dated after the test fails the age check', async () => {
  await fillShop();
  const startedAt = new Date();
  const backup = await backUp({ startedAt: new Date(startedAt.getTime() + 1) });
  const report = await testBackup(backup, { startedAt });
  assert.equal(report.verdict, 'failed');
  assert.deepEqual(failedChecks(report), ['backup age']);
  assert.match(checkOf(report, 'backup age').message, /dated after.*clock/);
});

test('a restore over its time limit fails only that check', async () => {
  await fillShop();
  await Database.updateOne({ _id: database._id }, { maxRestoreSeconds: 0.0001 });
  const report = await testBackup(await backUp());
  assert.equal(report.headline, 'All data recovered, but too slowly.');
  assert.deepEqual(failedChecks(report), ['restore time']);
});

test('an error during the comparison gives an error report without its details', async (t) => {
  const errors = muteErrors(t);
  await fillShop();
  const backup = await backUp();
  // The same ID twice makes compareFingerprints throw, with the ID in its message.
  await rewrite(backup, fingerprintFile, (lines) => [...lines, lines.at(-1)]);
  const report = await testBackup(backup);
  assert.equal(report.status, 'error');
  assert.equal(report.verdict, null);
  assert.ok(report.finishedAt);
  assert.match(report.error, /could not finish/);
  assert.doesNotMatch(report.error, /Duplicate|orders/);
  assert.equal(errors.callCount(), 1);
  const printed = errors.calls[0].arguments.join(' ');
  assert.match(printed, /compareService\.js/);
  assert.doesNotMatch(printed, /Duplicate|orders/);
});

test('a failed drop does not hide the result', async (t) => {
  const errors = muteErrors(t);
  await fillShop();
  const report = await newReport(await backUp());
  const drop = breakDrop(t);
  await runTest({ client, report });
  drop.mock.restore();
  assert.equal(await tempExists(report), true);
  await client.db(tempNameFor(report._id)).dropDatabase();

  const saved = await Report.findById(report._id).lean();
  assert.equal(saved.verdict, 'passed');
  assert.equal(errors.callCount(), 1);
  assert.doesNotMatch(errors.calls[0].arguments.join(' '), /secret/);
});

test('a result that cannot be saved becomes an error report', async (t) => {
  muteErrors(t);
  await fillShop();
  const report = await newReport(await backUp());
  report.save = async () => { throw new Error('secret save failure'); };
  await runTest({ client, report });
  const saved = await Report.findById(report._id).lean();
  assert.equal(saved.status, 'error');
  assert.equal(saved.verdict, null);
  assert.doesNotMatch(saved.error, /secret/);
});

test('an error report keeps nothing of a result that was saved without an answer', async (t) => {
  muteErrors(t);
  await fillShop();
  const report = await newReport(await backUp());
  const save = report.save.bind(report);
  report.save = async () => {
    await save();
    throw new Error('the reply was lost');
  };
  await runTest({ client, report });
  const saved = await Report.findById(report._id).lean();
  const { status, verdict, headline, restoreSeconds, checks, collections } = saved;
  assert.deepEqual({ status, verdict, headline, restoreSeconds, checks, collections }, {
    status: 'error', verdict: null, headline: null, restoreSeconds: null, checks: [], collections: [],
  });
});

test('startTest returns a running report and finishes in the background', async () => {
  await fillShop();
  const backup = await backUp({ isDamagedCopy: true });
  const report = await startTest({ client, backupId: backup.id });
  assert.equal(report.kind, 'test');
  assert.equal(report.status, 'running');
  assert.equal(report.isDamagedCopy, true);
  assert.equal(String(report.databaseId), database.id);
  assert.ok(await Report.exists({ _id: report._id }));
  await waitUntilFree();
  assert.equal((await Report.findById(report._id)).status, 'finished');
  assert.equal(await tempExists(report), false);
});

test('a second operation on the same database gets 409', async () => {
  await fillShop();
  const backup = await backUp();
  const both = await Promise.allSettled([1, 2].map(() => startTest({ client, backupId: backup.id })));
  const refused = both.filter((result) => result.status === 'rejected');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].reason.status, 409);
  assert.equal(refused[0].reason.code, 'DATABASE_BUSY');
  await waitUntilFree();
  assert.equal(await Report.countDocuments(), 1);
});

test('the lock is free again after every kind of failure', async (t) => {
  muteErrors(t);
  await fillShop();
  const backup = await backUp();

  // The running report cannot be created.
  const create = t.mock.method(Report, 'create', async () => { throw new Error('no'); });
  await assert.rejects(startTest({ client, backupId: backup.id }), /no/);
  create.mock.restore();
  acquireLock(SOURCE)();

  // Neither the result nor the error can be saved.
  const save = t.mock.method(Report.prototype, 'save', async () => { throw new Error('no'); });
  const update = t.mock.method(Report, 'updateOne', async () => { throw new Error('no'); });
  t.mock.method(Report, 'create', async (values) => new Report(values));
  const report = await startTest({ client, backupId: backup.id });
  await waitUntilFree();
  assert.ok(save.mock.callCount() > 0 && update.mock.callCount() > 0);
  assert.equal(await tempExists(report), false);
});

test('the lock is held until the temporary database is dropped', async (t) => {
  await fillShop();
  const backup = await backUp();
  const { dropDatabase } = mongoose.mongo.Db.prototype;
  let wasLocked = false;
  t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', async function drop() {
    try {
      acquireLock(SOURCE)();
    } catch {
      wasLocked = true;
    }
    return dropDatabase.call(this);
  });
  await startTest({ client, backupId: backup.id });
  await waitUntilFree();
  assert.equal(wasLocked, true);
});

test('a backup that is pruned before the test gets the lock gives 404', async (t) => {
  await fillShop();
  const backup = await backUp();
  const findById = Backup.findById.bind(Backup);
  t.mock.method(Backup, 'findById', findById).mock.mockImplementationOnce(async (id) => {
    const found = await findById(id);
    await found.deleteOne();
    return found;
  });
  await assert.rejects(startTest({ client, backupId: backup.id }), {
    status: 404, code: 'BACKUP_NOT_FOUND',
  });
  assert.equal(await Report.countDocuments(), 0);
  acquireLock(SOURCE)();
});

test('only a complete, known backup can be tested', async () => {
  await fillShop();
  for (const backupId of [newId(), 'nonsense', undefined]) {
    await assert.rejects(startTest({ client, backupId }), { status: 404, code: 'BACKUP_NOT_FOUND' });
  }
  for (const status of ['running', 'failed', 'interrupted']) {
    const backup = await Backup.create({ databaseId: database._id, status });
    await assert.rejects(startTest({ client, backupId: backup.id }), {
      status: 409, code: 'BACKUP_NOT_COMPLETE',
    });
  }
  const orphan = await Backup.create({ databaseId: newId(), status: 'complete' });
  await assert.rejects(startTest({ client, backupId: orphan.id }), {
    status: 404, code: 'DATABASE_NOT_FOUND',
  });
  assert.equal(await Report.countDocuments(), 0);
  acquireLock(SOURCE)();
});
