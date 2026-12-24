import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { connect, disconnect, getDbState } from '../src/db/connect.js';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import { SAMPLE_DB, tempNameFor } from '../src/safety/guard.js';
import { acquireLock } from '../src/safety/lock.js';
import { backupFolder } from '../src/services/backupFiles.js';
import { startBackup } from '../src/services/backupService.js';
import { startRecovery } from '../src/services/recoverService.js';
import { createSample } from '../src/services/sampleService.js';
import { cleanUpAfterRestart } from '../src/services/startup.js';
import { startTest } from '../src/services/testService.js';
import { startAppTest, waitUntilFree } from './appHelpers.js';

const { MongoNetworkError } = mongoose.mongo;
const { dropDatabase } = mongoose.mongo.Db.prototype;
const savedUri = process.env.MONGODB_URI;

let app;
let client;
let database;
let readyAfterCleanup = [];

before(async () => {
  app = await startAppTest('rr_outage_test_app');
  client = app.client;
  // Mongoose is already connected to this address, so connect() keeps the test's own app database.
  process.env.MONGODB_URI = app.uri;
  await connect({
    beforeReady: async () => {
      await cleanUpAfterRestart(client);
      readyAfterCleanup.push(getDbState().ready);
    },
  });
  assert.notEqual(mongoose.connection.name, 'restoreready');
});

beforeEach(async () => {
  readyAfterCleanup = [];
  await app.reset();
  await createSample(client, { orders: 400, customers: 5, products: 5 });
  database = await Database.create({
    name: 'Shop', owner: 'Team', databaseName: SAMPLE_DB,
    maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7,
  });
});

after(async () => {
  await app?.stop();
  await disconnect();
  if (savedUri === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = savedUri;
});

const lost = async () => { throw new MongoNetworkError('connection lost'); };

// New records can be saved, but no result can.
function loseResults(t, Model) {
  t.mock.method(console, 'error', () => {});
  const { save } = Model.prototype;
  const mocks = [
    t.mock.method(Model.prototype, 'save', function (...args) {
      return this.isNew ? save.apply(this, args) : lost();
    }),
    t.mock.method(Model, 'updateOne', lost),
  ];
  return () => mocks.forEach(({ mock }) => mock.restore());
}

async function waitUntilReady() {
  for (let i = 0; i < 500; i += 1) {
    if (getDbState().ready) return;
    await sleep(20);
  }
  throw new Error('The app never became ready.');
}

async function provenBackup() {
  const { id } = await startBackup({ client, databaseId: database.id });
  await waitUntilFree(SAMPLE_DB);
  await startTest({ client, backupId: id });
  await waitUntilFree(SAMPLE_DB);
  return id;
}

const tempExists = async (report) => {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  return databases.some(({ name }) => name === tempNameFor(report._id));
};

test('a test that cannot save its result is interrupted before the app is ready again', async (t) => {
  const backupId = await provenBackup();
  loseResults(t, Report);
  // The drop of the temporary database fails too, once.
  t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', dropDatabase)
    .mock.mockImplementationOnce(lost);
  const report = await startTest({ client, backupId });
  await waitUntilFree(SAMPLE_DB);
  await waitUntilReady();
  assert.deepEqual(readyAfterCleanup, [false]);
  const saved = await Report.findById(report._id);
  assert.equal(saved.status, 'interrupted');
  assert.equal(saved.verdict, null);
  assert.equal(await tempExists(report), false);
});

test('a recovery that cannot save its result says the shop may be incomplete', async (t) => {
  const backupId = await provenBackup();
  loseResults(t, Report);
  const report = await startRecovery({ client, backupId });
  await waitUntilFree(SAMPLE_DB);
  await waitUntilReady();
  const saved = await Report.findById(report._id);
  assert.equal(saved.status, 'interrupted');
  assert.match(saved.error, /sample shop may be incomplete. Run Recover again/);
});

test('a backup that cannot save its result is interrupted and its folder is removed', async (t) => {
  loseResults(t, Backup);
  const backup = await startBackup({ client, databaseId: database.id });
  await waitUntilFree(SAMPLE_DB);
  await waitUntilReady();
  assert.equal((await Backup.findById(backup._id)).status, 'interrupted');
  assert.equal(existsSync(backupFolder(backup._id)), false);
});

test('a record that was saved although the answer was lost does not stay running', async (t) => {
  const backupId = await provenBackup();
  const create = Report.create.bind(Report);
  t.mock.method(Report, 'create', async (values) => {
    await create(values);
    return lost();
  });
  await assert.rejects(startTest({ client, backupId }), MongoNetworkError);
  await waitUntilReady();
  assert.equal(await Report.countDocuments({ status: 'running' }), 0);
  assert.equal(await Report.countDocuments({ status: 'interrupted' }), 1);
  acquireLock(SAMPLE_DB)();
});

test('a short reconnection leaves a job that is still running alone', async (t) => {
  const backupId = await provenBackup();
  let atDrop;
  const reached = new Promise((resolve) => { atDrop = resolve; });
  let goOn;
  const gate = new Promise((resolve) => { goOn = resolve; });
  // The job waits just before it drops its temporary database.
  t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', dropDatabase)
    .mock.mockImplementationOnce(async function drop() {
      atDrop();
      await gate;
      return dropDatabase.call(this);
    });
  const report = await startTest({ client, backupId });
  await reached;
  const running = await Backup.create({ databaseId: database._id });

  mongoose.connection.emit('disconnected');
  mongoose.connection.emit('reconnected');
  assert.equal(getDbState().ready, false);
  await waitUntilReady();
  assert.equal((await Report.findById(report._id)).status, 'running');
  assert.equal(await tempExists(report), true);
  // This record has no job, so it was repaired.
  assert.equal((await Backup.findById(running._id)).status, 'interrupted');

  goOn();
  await waitUntilFree(SAMPLE_DB);
  assert.equal((await Report.findById(report._id)).verdict, 'passed');
  assert.equal(await tempExists(report), false);
});

test('a drop that a short outage stopped is done after the result is saved', async (t) => {
  const backupId = await provenBackup();
  t.mock.method(console, 'error', () => {});
  t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', dropDatabase)
    .mock.mockImplementationOnce(lost);
  const report = await startTest({ client, backupId });
  await waitUntilFree(SAMPLE_DB);
  assert.equal((await Report.findById(report._id)).verdict, 'passed');
  assert.equal(await tempExists(report), false);
});
