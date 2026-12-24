import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import mongoose from 'mongoose';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import { SAMPLE_DB, SAMPLE_MARKER } from '../src/safety/guard.js';
import { acquireLock } from '../src/safety/lock.js';
import {
  backupFolder,
  dataFile,
  fingerprintFile,
  readLines,
  removeBackupFolder,
  writeLines,
} from '../src/services/backupFiles.js';
import { createBackup, fingerprintDatabase, pruneBackups, startBackup } from '../src/services/backupService.js';
import { readAllIndexes } from '../src/services/indexService.js';
import { runRecovery, startRecovery } from '../src/services/recoverService.js';
import { createSample, deleteLiveOrders, makeDamagedCopy } from '../src/services/sampleService.js';
import { getStatusFor, runTest } from '../src/services/testService.js';
import { startAppTest, waitUntilFree } from './appHelpers.js';

const SIZES = { orders: 400, customers: 20, products: 10 };
const HOUR = 60 * 60 * 1000;
const newId = () => new mongoose.mongo.ObjectId();

let app;
let client;
let shop;
let database;

before(async () => {
  app = await startAppTest('rr_sample_test_app');
  client = app.client;
  shop = client.db(SAMPLE_DB);
});

beforeEach(async () => {
  await app.reset();
  database = await register(SAMPLE_DB);
});

after(() => app?.stop());

const register = (databaseName) =>
  Database.create({
    name: 'Shop', owner: 'Team', databaseName,
    maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7,
  });

async function backUp(changes = {}) {
  const _id = newId();
  const measured = await createBackup({ client, databaseName: SAMPLE_DB, backupId: _id });
  return Backup.create({ _id, databaseId: database._id, status: 'complete', ...measured, ...changes });
}

async function testBackup(backup) {
  const report = await Report.create({
    kind: 'test', databaseId: backup.databaseId, backupId: backup._id,
    isDamagedCopy: backup.isDamagedCopy,
  });
  await runTest({ client, report });
  return Report.findById(report._id).lean();
}

async function provenBackup() {
  await createSample(client, SIZES);
  const backup = await backUp();
  assert.equal((await testBackup(backup)).verdict, 'passed');
  return backup;
}

async function recover(backup) {
  const report = await startRecovery({ client, backupId: backup.id });
  await waitUntilFree(SAMPLE_DB);
  return Report.findById(report._id).lean();
}

// Recover is refused, and nothing in the live shop moved.
async function assertRefused(backup, expected) {
  const documents = await fingerprintDatabase(shop);
  const indexes = await readAllIndexes(shop);
  const reports = await Report.countDocuments({ kind: 'recovery' });
  await assert.rejects(startRecovery({ client, backupId: backup.id }), expected);
  assert.deepEqual(await fingerprintDatabase(shop), documents);
  assert.deepEqual(await readAllIndexes(shop), indexes);
  assert.equal(await Report.countDocuments({ kind: 'recovery' }), reports);
  acquireLock(SAMPLE_DB)();
}

const rewriteData = async (backup, change) => {
  const lines = await Array.fromAsync(readLines(dataFile(backup._id)));
  await unlink(dataFile(backup._id));
  await writeLines(dataFile(backup._id), change(lines));
};

test('the same seed gives the same data twice, with indexes and varied types', async () => {
  await createSample(client, SIZES);
  const documents = await fingerprintDatabase(shop);
  const indexes = await readAllIndexes(shop);
  await shop.collection('extra').insertOne({ _id: 1 });
  await createSample(client, { ...SIZES, reset: true });
  assert.deepEqual(await fingerprintDatabase(shop), documents);
  assert.deepEqual(await readAllIndexes(shop), indexes);
  assert.deepEqual([...documents].map(([name, list]) => [name, list.length]), [
    ['customers', 20], ['orders', 400], ['products', 10],
  ]);
  assert.ok(indexes.get('orders').length > 2);
  assert.ok((await shop.listCollections({ name: SAMPLE_MARKER }).toArray()).length === 1);
  const types = await shop.collection('orders').aggregate([
    { $project: { fields: { $objectToArray: '$$ROOT' } } },
    { $unwind: '$fields' },
    { $group: { _id: { $type: '$fields.v' } } },
  ]).toArray();
  for (const type of ['objectId', 'int', 'double', 'long', 'decimal', 'date', 'bool', 'array', 'object']) {
    assert.ok(types.some((t) => t._id === type), type);
  }
});

test('a database with the sample name but no marker is refused', async () => {
  await shop.collection('orders').insertOne({ _id: 'theirs' });
  await assert.rejects(createSample(client, SIZES), { code: 'SAMPLE_NOT_OURS' });
  await assert.rejects(deleteLiveOrders(client), { code: 'SAMPLE_NOT_OURS' });
  assert.deepEqual(await shop.collection('orders').find().toArray(), [{ _id: 'theirs' }]);
  acquireLock(SAMPLE_DB)();
});

test('an existing sample shop is replaced only when a reset is asked for', async () => {
  await createSample(client, SIZES);
  await deleteLiveOrders(client);
  const documents = await fingerprintDatabase(shop);
  for (const reset of [undefined, false, 'true', 1]) {
    await assert.rejects(createSample(client, { ...SIZES, reset }), {
      status: 409, code: 'SAMPLE_EXISTS', message: /already exists/,
    });
  }
  assert.deepEqual(await fingerprintDatabase(shop), documents);
  await createSample(client, { ...SIZES, reset: true });
  assert.equal(await shop.collection('orders').countDocuments(), 400);
});

test('a reset that fails halfway says that the shop may be incomplete', async (t) => {
  await createSample(client, SIZES);
  const errors = t.mock.method(console, 'error', () => {}).mock;
  const fails = async () => { throw new Error('secret failure'); };
  for (const method of ['insertMany', 'createIndexes']) {
    const broken = t.mock.method(mongoose.mongo.Collection.prototype, method, fails);
    await assert.rejects(createSample(client, { ...SIZES, reset: true }), {
      status: 500, code: 'SAMPLE_INCOMPLETE', message: /may be incomplete\. Reset it again/,
    });
    broken.mock.restore();
  }
  assert.equal(errors.callCount(), 2);
  assert.doesNotMatch(errors.calls[0].arguments.join(' '), /secret/);
  await createSample(client, { ...SIZES, reset: true });
  assert.equal(await shop.collection('orders').countDocuments(), 400);
});

test('delete live orders removes only the orders', async () => {
  await assert.rejects(deleteLiveOrders(client), { code: 'SAMPLE_MISSING' });
  await createSample(client, SIZES);
  assert.equal(await deleteLiveOrders(client), 400);
  assert.equal(await shop.collection('orders').countDocuments(), 0);
  assert.equal(await shop.collection('customers').countDocuments(), 20);
});

test('sample actions wait for the lock', async () => {
  const release = acquireLock(SAMPLE_DB);
  await assert.rejects(createSample(client, SIZES), { code: 'DATABASE_BUSY' });
  await assert.rejects(deleteLiveOrders(client), { code: 'DATABASE_BUSY' });
  release();
});

test('a damaged copy has 320 fewer order lines and the original checksums', async () => {
  const backup = await provenBackup();
  const copy = await Backup.findById(await makeDamagedCopy(backup.id));
  const count = async (id) =>
    (await Array.fromAsync(readLines(dataFile(id))))
      .map((line) => JSON.parse(line))
      .filter((line) => line.collection === 'orders' && line.doc).length;
  assert.equal(await count(backup._id), 400);
  assert.equal(await count(copy._id), 80);
  assert.equal(copy.isDamagedCopy, true);
  assert.equal(copy.status, 'complete');
  assert.deepEqual(copy.toObject().checksums, backup.toObject().checksums);
  assert.deepEqual(await readFile(fingerprintFile(copy._id)), await readFile(fingerprintFile(backup._id)));
  const report = await testBackup(copy);
  assert.equal(report.headline, '320 orders are missing.');
});

test('a damaged copy is refused when it would not be true', async () => {
  await createSample(client, { ...SIZES, orders: 319 });
  const small = await backUp();
  await assert.rejects(makeDamagedCopy(small.id), { code: 'DAMAGED_COPY_NOT_POSSIBLE' });

  await createSample(client, { ...SIZES, reset: true });
  const backup = await backUp();
  const copyId = await makeDamagedCopy(backup.id);
  await assert.rejects(makeDamagedCopy(String(copyId)), { code: 'DAMAGED_COPY_NOT_POSSIBLE' });

  await removeBackupFolder(backup._id);
  await assert.rejects(makeDamagedCopy(backup.id), { code: 'BACKUP_CHANGED' });

  await database.updateOne({ databaseName: 'rr_elsewhere' });
  await assert.rejects(makeDamagedCopy(backup.id), { code: 'SAMPLE_ONLY' });
  assert.equal(await Backup.countDocuments(), 3);
});

test('recover brings back deleted and changed data, and removes what is newer', async () => {
  const backup = await provenBackup();
  const documents = await fingerprintDatabase(shop);
  const indexes = await readAllIndexes(shop);
  await deleteLiveOrders(client);
  await shop.collection('customers').updateMany({}, { $set: { name: 'other' } });
  await shop.collection('newer').insertOne({ _id: 1 });
  await shop.createCollection('a_view', { viewOn: 'orders', pipeline: [] });
  await shop.collection('system.js').insertOne({ _id: 'f', value: 1 });

  const report = await recover(backup);
  assert.equal(report.kind, 'recovery');
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'passed');
  assert.equal(report.headline, 'Recovered. All 430 documents match.');
  assert.deepEqual(report.checks.map((c) => [c.name, c.passed]), [
    ['file', true], ['records', true], ['indexes', true],
  ]);
  assert.equal(report.warning, null);
  assert.deepEqual(await fingerprintDatabase(shop), documents);
  assert.deepEqual(await readAllIndexes(shop), indexes);
  const names = (await shop.listCollections().toArray()).map((c) => c.name);
  assert.deepEqual(names.filter((n) => !n.startsWith('system.')).sort(),
    ['customers', 'orders', 'products', SAMPLE_MARKER]);
  assert.equal(await shop.collection('system.js').countDocuments(), 0);
});

test('a failed age check still allows Recover, with a warning', async () => {
  await createSample(client, SIZES);
  const backup = await backUp({ startedAt: new Date(Date.now() - 48 * HOUR) });
  assert.equal((await testBackup(backup)).verdict, 'failed');
  const report = await recover(backup);
  assert.equal(report.verdict, 'passed');
  assert.match(report.warning, /over the limit of 24 hours/);
});

test('Recover is refused for a database that is not the sample', async () => {
  const backup = await provenBackup();
  await database.updateOne({ databaseName: 'rr_elsewhere' });
  await assertRefused(backup, { status: 403, code: 'RECOVER_SAMPLE_ONLY' });
});

test('Recover is refused for an untested backup and a damaged copy', async () => {
  const proven = await provenBackup();
  const untested = await backUp();
  await deleteLiveOrders(client);
  await assertRefused(untested, { status: 409, code: 'RECOVER_NOT_ALLOWED' });

  const copy = await Backup.findById(await makeDamagedCopy(proven.id));
  await testBackup(copy);
  await assertRefused(copy, { code: 'RECOVER_NOT_ALLOWED' });
  // Even a passing report does not make a damaged copy recoverable.
  await Report.updateMany({ backupId: copy._id }, { verdict: 'passed', 'checks.$[].passed': true });
  await assertRefused(copy, { code: 'RECOVER_NOT_ALLOWED' });
});

test('Recover is refused when the latest test of the backup did not finish', async () => {
  const backup = await provenBackup();
  await Report.create({
    kind: 'test', status: 'error', databaseId: database._id, backupId: backup._id,
  });
  await assertRefused(backup, { code: 'RECOVER_NOT_ALLOWED' });
});

test('Recover is refused when the files changed or vanished after the test', async () => {
  const backup = await provenBackup();
  await deleteLiveOrders(client);
  await rewriteData(backup, (lines) => lines.slice(0, -1));
  await assertRefused(backup, { status: 409, code: 'BACKUP_CHANGED', message: /has changed/ });
  await removeBackupFolder(backup._id);
  await assertRefused(backup, { code: 'BACKUP_CHANGED', message: /missing/ });
});

test('Recover is refused while another operation runs, and for an unmarked shop', async () => {
  const backup = await provenBackup();
  const release = acquireLock(SAMPLE_DB);
  await assert.rejects(startRecovery({ client, backupId: backup.id }), { code: 'DATABASE_BUSY' });
  release();
  await shop.collection(SAMPLE_MARKER).drop();
  await assertRefused(backup, { code: 'SAMPLE_NOT_OURS' });
});

test('Recover reads the backup under the lock, so it cannot be pruned after that', async (t) => {
  const backup = await provenBackup();
  const findById = Backup.findById.bind(Backup);
  const { mock } = t.mock.method(Backup, 'findById', async (id) => {
    assert.throws(() => acquireLock(SAMPLE_DB)(), { code: 'DATABASE_BUSY' });
    return findById(id);
  });
  assert.equal((await recover(backup)).verdict, 'passed');
  assert.ok(mock.callCount() > 0);
  mock.restore();
  await backup.deleteOne();
  await assertRefused(backup, { status: 404, code: 'BACKUP_NOT_FOUND' });
});

// The checks run again just before the data is replaced.
test('runRecovery touches nothing if the files changed after it was started', async () => {
  const backup = await provenBackup();
  const documents = await fingerprintDatabase(shop);
  const report = await Report.create({ kind: 'recovery', databaseId: database._id, backupId: backup._id });
  await rewriteData(backup, (lines) => lines.slice(0, -1));
  await runRecovery({ client, report });
  const saved = await Report.findById(report._id).lean();
  assert.equal(saved.status, 'error');
  assert.equal(saved.verdict, null);
  assert.match(saved.error, /Nothing was changed/);
  assert.deepEqual(await fingerprintDatabase(shop), documents);
});

test('an error in the middle of Recover is never a success, and it can be run again', async (t) => {
  const errors = t.mock.method(console, 'error', () => {}).mock;
  const backup = await provenBackup();
  const broken = t.mock.method(mongoose.mongo.Collection.prototype, 'insertMany', async () => {
    throw new Error('secret failure');
  });
  const report = await recover(backup);
  broken.mock.restore();
  assert.equal(report.status, 'error');
  assert.equal(report.verdict, null);
  assert.equal(report.headline, null);
  assert.match(report.error, /may be incomplete/);
  assert.doesNotMatch(report.error, /secret/);
  assert.equal(errors.callCount(), 1);
  assert.equal((await recover(backup)).verdict, 'passed');
});

test('data that differs after Recover is reported as failed', async (t) => {
  const backup = await provenBackup();
  const insert = mongoose.mongo.Collection.prototype.insertMany;
  // One order goes missing on its way in.
  t.mock.method(mongoose.mongo.Collection.prototype, 'insertMany', function (documents, options) {
    const lost = this.collectionName === 'orders' ? documents.slice(1) : documents;
    return insert.call(this, lost, options);
  });
  const report = await recover(backup);
  assert.equal(report.status, 'finished');
  assert.equal(report.verdict, 'failed');
  assert.equal(report.headline, 'The sample shop was not fully recovered.');
  assert.equal(report.checks.find((c) => c.name === 'records').passed, false);
});

const oldBackup = (hoursAgo, changes = {}) =>
  Backup.create({
    databaseId: database._id, status: 'complete',
    startedAt: new Date(Date.now() - hoursAgo * HOUR), ...changes,
  });
const proof = (backup) =>
  Report.create({
    kind: 'test', status: 'finished', verdict: 'passed',
    databaseId: database._id, backupId: backup._id,
    checks: ['file', 'records', 'indexes', 'coverage', 'backup age', 'restore time']
      .map((name) => ({ name, passed: true, message: 'Fine.' })),
  });
const idsLeft = async () => (await Backup.find().sort({ startedAt: -1 })).map((b) => b.id);

test('pruning keeps the newest 5 real backups and the newest recoverable one', async () => {
  const backups = [];
  for (let hours = 1; hours <= 7; hours += 1) backups.push(await oldBackup(hours));
  await proof(backups[6]);
  const damaged = await oldBackup(0, { isDamagedCopy: true });
  await pruneBackups(database._id);
  assert.deepEqual(await idsLeft(), [damaged, ...backups.slice(0, 5), backups[6]].map((b) => b.id));
});

test('pruning keeps only 5 when a recoverable one is among them', async () => {
  const backups = [];
  for (let hours = 1; hours <= 7; hours += 1) backups.push(await oldBackup(hours));
  await proof(backups[2]);
  await proof(backups[6]);
  await pruneBackups(database._id);
  assert.deepEqual(await idsLeft(), backups.slice(0, 5).map((b) => b.id));
});

test('pruning never removes the backup that was just made, even if others have later dates', async () => {
  const later = [];
  for (let hours = 1; hours <= 6; hours += 1) later.push(await oldBackup(-hours));
  const made = await oldBackup(0);
  await pruneBackups(database._id, made._id);
  assert.deepEqual((await idsLeft()).sort(), [made, ...later.slice(1)].map((b) => b.id).sort());
});

test('a new backup survives its own pruning, and the folder of the oldest one is deleted', async () => {
  await createSample(client, SIZES);
  const later = [];
  for (let hours = 1; hours <= 6; hours += 1) {
    later.push(await backUp({ startedAt: new Date(Date.now() + hours * HOUR) }));
  }
  const made = await startBackup({ client, databaseId: database.id });
  await waitUntilFree(SAMPLE_DB);
  assert.ok(await Backup.exists({ _id: made._id }));
  assert.equal(existsSync(dataFile(made._id)), true);
  assert.equal(existsSync(backupFolder(later[0]._id)), false);
  for (const backup of later.slice(1)) assert.equal(existsSync(dataFile(backup._id)), true);
});

test('status ignores damaged copies, unfinished and empty tests, and recoveries', async () => {
  assert.equal(await getStatusFor(database), 'Never tested');
  const backup = await oldBackup(1);
  const add = (changes) =>
    Report.create({ kind: 'test', databaseId: database._id, backupId: backup._id, ...changes });
  const ignored = () =>
    Promise.all([
      add({ status: 'finished', verdict: 'failed', isDamagedCopy: true }),
      add({ status: 'interrupted' }),
      add({ status: 'running' }),
      add({ status: 'finished', verdict: 'nothing_to_prove' }),
      add({ kind: 'recovery', status: 'error' }),
    ]);
  await ignored();
  assert.equal(await getStatusFor(database), 'Never tested');
  await proof(backup);
  await ignored();
  assert.equal(await getStatusFor(database), 'Ready');
  await add({ status: 'error' });
  assert.equal(await getStatusFor(database), 'Failing');
});

test('status is overdue when there is no real complete backup left', async () => {
  const backup = await oldBackup(1, { status: 'failed' });
  await oldBackup(0, { isDamagedCopy: true });
  await proof(backup);
  assert.equal(await getStatusFor(database), 'Overdue');
});
