import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { Backup } from '../src/models/Backup.js';
import { Report } from '../src/models/Report.js';
import { tempNameFor } from '../src/safety/guard.js';
import { backupFolder, dataFile } from '../src/services/backupFiles.js';
import { cleanUpAfterRestart } from '../src/services/startup.js';
import { startTestDb } from './helpers.js';

const APP = 'rr_startup_test_app';
const OTHER = 'rr_startup_test_other';
const newId = () => new mongoose.mongo.ObjectId();

let testDb;
let client;
let folder;
let created = [];

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rr-startup-test-'));
  process.env.BACKUPS_PATH = folder;
  testDb = await startTestDb();
  client = testDb.client;
  await mongoose.connect(testDb.uri, { dbName: APP });
});

const dropCreated = async () => {
  for (const name of created) await client.db(name).dropDatabase();
  created = [];
};

beforeEach(async () => {
  await dropCreated();
  await Promise.all([Backup, Report].map((model) => model.deleteMany({})));
});

after(async () => {
  if (client) await dropCreated();
  await Promise.all([Backup, Report].map((model) => model.init()));
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await testDb?.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function fillDatabase(name) {
  created.push(name);
  await client.db(name).collection('things').insertOne({ _id: 1 });
}
const isFilled = async (name) => (await client.db(name).collection('things').countDocuments()) === 1;

const newReport = (changes = {}) =>
  Report.create({ kind: 'test', databaseId: newId(), backupId: newId(), ...changes });

async function newBackup(status) {
  const backup = await Backup.create({ databaseId: newId(), status });
  await mkdir(backupFolder(backup._id));
  await writeFile(dataFile(backup._id), 'part of a file');
  return backup;
}

test('a running report is interrupted and its temporary database is dropped', async () => {
  const report = await newReport();
  await fillDatabase(tempNameFor(report._id));
  await cleanUpAfterRestart(client);
  const saved = await Report.findById(report._id);
  assert.equal(saved.status, 'interrupted');
  assert.equal(saved.verdict, null);
  assert.ok(saved.finishedAt);
  assert.match(saved.error, /closed/);
  assert.equal(await isFilled(tempNameFor(report._id)), false);
});

test('a leftover of a finished or stopped report is dropped, and the report stays', async () => {
  for (const status of ['finished', 'error', 'interrupted']) {
    const report = await newReport({ status, error: 'original' });
    await fillDatabase(tempNameFor(report._id));
    await cleanUpAfterRestart(client);
    assert.equal(await isFilled(tempNameFor(report._id)), false, status);
    const saved = await Report.findById(report._id);
    assert.deepEqual([saved.status, saved.error], [status, 'original']);
  }
});

test('databases that are not ours are left alone', async () => {
  await newReport();
  const names = [tempNameFor(newId()), OTHER, 'rr_tmp_other'];
  for (const name of names) await fillDatabase(name);
  await cleanUpAfterRestart(client);
  for (const name of names) assert.equal(await isFilled(name), true, name);
});

test('a running backup is interrupted and its folder is removed', async () => {
  const running = await newBackup('running');
  const complete = await newBackup('complete');
  await cleanUpAfterRestart(client);
  const saved = await Backup.findById(running._id);
  assert.equal(saved.status, 'interrupted');
  assert.ok(saved.finishedAt);
  assert.match(saved.error, /closed/);
  assert.equal(existsSync(backupFolder(running._id)), false);
  assert.equal((await Backup.findById(complete._id)).status, 'complete');
  assert.equal(existsSync(dataFile(complete._id)), true);
});

test('a folder that could not be removed last time is removed now', async () => {
  for (const status of ['interrupted', 'failed']) {
    const backup = await newBackup(status);
    await cleanUpAfterRestart(client);
    assert.equal(existsSync(backupFolder(backup._id)), false, status);
    assert.equal((await Backup.findById(backup._id)).status, status);
  }
});

test('one failure does not stop the rest, and its details are not printed', async (t) => {
  const { mock } = t.mock.method(console, 'error', () => {});
  const reports = [await newReport(), await newReport()];
  for (const report of reports) await fillDatabase(tempNameFor(report._id));
  const backup = await newBackup('running');

  const { dropDatabase } = mongoose.mongo.Db.prototype;
  const drop = t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', dropDatabase);
  drop.mock.mockImplementationOnce(async () => { throw new Error('secret'); });
  await cleanUpAfterRestart(client);

  const filled = await Promise.all(reports.map((r) => isFilled(tempNameFor(r._id))));
  assert.deepEqual(filled.sort(), [false, true]);
  assert.equal((await Backup.findById(backup._id)).status, 'interrupted');
  assert.equal(existsSync(backupFolder(backup._id)), false);
  assert.equal(mock.callCount(), 1);
  assert.doesNotMatch(mock.calls[0].arguments.join(' '), /secret/);

  // The first step fails completely.
  t.mock.method(Report, 'updateMany', async () => { throw new Error('secret'); });
  await cleanUpAfterRestart(client);
  assert.deepEqual(await Promise.all(reports.map((r) => isFilled(tempNameFor(r._id)))), [false, false]);
});

test('an interrupted recovery says the sample shop may be incomplete', async () => {
  const report = await newReport({ kind: 'recovery' });
  await cleanUpAfterRestart(client);
  const saved = await Report.findById(report._id);
  assert.equal(saved.status, 'interrupted');
  assert.match(saved.error, /sample shop may be incomplete/);
});

test('a lost connection in any step is passed on, so that the caller tries again', async (t) => {
  t.mock.method(console, 'error', () => {});
  const lost = async () => { throw new mongoose.mongo.MongoNetworkError('lost'); };
  const report = await newReport();
  await fillDatabase(tempNameFor(report._id));
  const backup = await newBackup('running');
  for (const [target, method] of [
    [Report, 'updateMany'],
    [mongoose.mongo.Db.prototype, 'dropDatabase'],
    [Backup, 'updateMany'],
  ]) {
    const { mock } = t.mock.method(target, method, lost);
    await assert.rejects(cleanUpAfterRestart(client), mongoose.mongo.MongoNetworkError, method);
    mock.restore();
  }
  await cleanUpAfterRestart(client);
  assert.equal((await Report.findById(report._id)).status, 'interrupted');
  assert.equal(await isFilled(tempNameFor(report._id)), false);
  assert.equal((await Backup.findById(backup._id)).status, 'interrupted');
});

test('a result that is saved during the cleanup is kept', async (t) => {
  const report = await newReport();
  const updateMany = Report.updateMany.bind(Report);
  t.mock.method(Report, 'updateMany', async (...args) => {
    await Report.updateOne({ _id: report._id }, { status: 'finished', verdict: 'passed' });
    return updateMany(...args);
  });
  await cleanUpAfterRestart(client);
  const saved = await Report.findById(report._id);
  assert.deepEqual([saved.status, saved.verdict, saved.error], ['finished', 'passed', null]);
});
