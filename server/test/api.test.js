import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import { SAMPLE_DB, tempNameFor } from '../src/safety/guard.js';
import { acquireLock } from '../src/safety/lock.js';
import { backupFolder } from '../src/services/backupFiles.js';
import { fingerprintDatabase } from '../src/services/backupService.js';
import { createSample } from '../src/services/sampleService.js';
import { startAppTest, waitUntilFree } from './appHelpers.js';

const SOURCE = 'rr_api_test';
const UNKNOWN = '0123456789abcdef01234567';
const api = request(createApp({ getDbState: () => ({ ready: true, message: null }) }));

let app;
let client;
let source;

before(async () => {
  app = await startAppTest('rr_api_test_app');
  client = app.client;
  source = client.db(SOURCE);
});

beforeEach(async () => {
  await app.reset();
  await source.dropDatabase();
  await source.collection('things').insertMany(
    Array.from({ length: 3000 }, (_, n) => ({ _id: n, text: `secret-${n}` })),
  );
});

after(async () => {
  await source?.dropDatabase();
  await app?.stop();
});

const entry = (changes = {}) => ({
  name: 'Shop', owner: 'Team', databaseName: SOURCE,
  maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7,
  ...changes,
});

async function register(changes) {
  const res = await api.post('/api/databases').send(entry(changes));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.database;
}

async function backUp(databaseId, databaseName = SOURCE) {
  const res = await api.post(`/api/databases/${databaseId}/backups`);
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await waitUntilFree(databaseName);
  return res.body.backupId;
}

async function testOf(backupId, databaseName = SOURCE) {
  const res = await api.post(`/api/backups/${backupId}/tests`);
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await waitUntilFree(databaseName);
  return res.body.reportId;
}

const assertError = (res, status, code, pattern = /./) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.match(res.body.error.message, pattern);
};

test('server databases are the ones that can still be registered', async () => {
  await client.db(tempNameFor(UNKNOWN)).collection('a').insertOne({});
  const names = async () => (await api.get('/api/server-databases')).body.databases;
  try {
    const before = await names();
    assert.ok(before.includes(SOURCE));
    for (const hidden of ['admin', 'local', 'config', tempNameFor(UNKNOWN)]) {
      assert.ok(!before.includes(hidden), hidden);
    }
    await register();
    assert.ok(!(await names()).includes(SOURCE));
  } finally {
    await client.db(tempNameFor(UNKNOWN)).dropDatabase();
  }
});

test('register, list and read a database', async () => {
  const database = await register({ name: '  Shop  ' });
  assert.equal(database.name, 'Shop');
  assert.equal(database.status, 'Never tested');
  assert.equal(database.isSample, false);
  const list = await api.get('/api/databases');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.databases, [database]);
  const one = await api.get(`/api/databases/${database.id}`);
  assert.deepEqual(one.body, { database, backups: [], reports: [] });
});

test('register with missing or wrong fields names the field', async () => {
  const cases = [
    ['name', undefined], ['name', '   '], ['name', 5], ['owner', 'x'.repeat(101)],
    ['databaseName', undefined], ['databaseName', ['a']], ['databaseName', 'rr_not_on_server'],
    ['databaseName', 'admin'], ['databaseName', 'restoreready'], ['databaseName', tempNameFor(UNKNOWN)],
    ['maxBackupAgeHours', 0], ['maxRestoreSeconds', '60'], ['testEveryDays', undefined],
    ['testEveryDays', -1],
  ];
  for (const [field, value] of cases) {
    const res = await api.post('/api/databases').send(entry({ [field]: value }));
    assertError(res, 400, 'INVALID_INPUT', new RegExp(field));
  }
  assertError(await api.post('/api/databases'), 400, 'INVALID_INPUT', /name/);
  assert.equal(await Database.countDocuments(), 0);
});

test('the same database twice is refused', async () => {
  await register();
  assertError(await api.post('/api/databases').send(entry()), 409, 'ALREADY_REGISTERED');
});

test('targets can be edited, and nothing else', async () => {
  const database = await register();
  const path = `/api/databases/${database.id}`;
  const res = await api.patch(path).send({ maxRestoreSeconds: 90 });
  assert.equal(res.status, 200);
  assert.equal(res.body.database.maxRestoreSeconds, 90);
  assert.equal(res.body.database.maxBackupAgeHours, 24);
  for (const [body, pattern] of [
    [{ testEveryDays: 0 }, /testEveryDays/],
    [{ databaseName: 'admin' }, /databaseName/],
    [{ maxRestoreSeconds: 5, owner: 'x' }, /owner/],
    [{}, /maxBackupAgeHours/],
  ]) {
    assertError(await api.patch(path).send(body), 400, 'INVALID_INPUT', pattern);
  }
  assert.equal((await Database.findById(database.id)).maxRestoreSeconds, 90);
});

test('bad IDs are 400 and unknown IDs are 404', async () => {
  const routes = [
    ['get', (id) => `/api/databases/${id}`, 'DATABASE_NOT_FOUND'],
    ['patch', (id) => `/api/databases/${id}`, 'DATABASE_NOT_FOUND'],
    ['delete', (id) => `/api/databases/${id}`, 'DATABASE_NOT_FOUND'],
    ['post', (id) => `/api/databases/${id}/backups`, 'DATABASE_NOT_FOUND'],
    ['get', (id) => `/api/backups/${id}`, 'BACKUP_NOT_FOUND'],
    ['post', (id) => `/api/backups/${id}/tests`, 'BACKUP_NOT_FOUND'],
    ['post', (id) => `/api/backups/${id}/recover`, 'BACKUP_NOT_FOUND'],
    ['post', (id) => `/api/backups/${id}/damaged-copy`, 'BACKUP_NOT_FOUND'],
  ];
  for (const [method, path, code] of routes) {
    const send = (id) => api[method](path(id)).send(method === 'patch' ? { testEveryDays: 1 } : undefined);
    assertError(await send('nothing'), 400, 'INVALID_ID');
    assertError(await send(UNKNOWN), 404, code);
  }
});

test('a backup job is accepted, finishes, and can be read', async () => {
  const database = await register();
  const backupId = await backUp(database.id);
  const res = await api.get(`/api/backups/${backupId}`);
  assert.equal(res.status, 200);
  const { backup } = res.body;
  assert.equal(backup.id, backupId);
  assert.equal(backup.status, 'complete');
  assert.equal(backup.documents, 3000);
  assert.ok(backup.finishedAt);
  assert.equal(backup.latestTest, null);
  assert.deepEqual(backup.recover, { allowed: false, warning: null });
  assert.equal(backup.checksums, undefined);
});

test('a test job gives a report, and the history shows it', async () => {
  const database = await register();
  const backupId = await backUp(database.id);
  const reportId = await testOf(backupId);
  assert.equal((await Report.findById(reportId)).verdict, 'passed');
  const res = await api.get(`/api/databases/${database.id}`);
  assert.equal(res.body.database.status, 'Ready');
  assert.equal(res.body.backups[0].latestTest.id, reportId);
  // Proven, but only the sample shop can be recovered.
  assert.equal(res.body.backups[0].recover.allowed, false);
  assert.equal(res.body.reports[0].id, reportId);
  assert.equal(res.body.reports[0].verdict, 'passed');
  assert.doesNotMatch(JSON.stringify(res.body), /secret/);
});

test('a second request while a job runs is 409', async () => {
  const database = await register();
  const both = await Promise.all([1, 2].map(() => api.post(`/api/databases/${database.id}/backups`)));
  await waitUntilFree(SOURCE);
  assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
  assertError(both.find((r) => r.status === 409), 409, 'DATABASE_BUSY', /Wait/);
  assert.equal(await Backup.countDocuments(), 1);

  const { _id } = await Backup.findOne();
  const release = acquireLock(SOURCE);
  try {
    assertError(await api.post(`/api/backups/${_id}/tests`), 409, 'DATABASE_BUSY');
    assertError(await api.delete(`/api/databases/${database.id}`), 409, 'DATABASE_BUSY');
  } finally {
    release();
  }
});

test('a backup of a database that is gone is marked failed, with our message', async () => {
  const database = await register();
  await source.dropDatabase();
  const backupId = await backUp(database.id);
  const { backup } = (await api.get(`/api/backups/${backupId}`)).body;
  assert.equal(backup.status, 'failed');
  assert.match(backup.error, /does not exist/);
  assert.equal(existsSync(backupFolder(backupId)), false);
});

test('an unexpected backup error is not saved or shown', async (t) => {
  t.mock.method(console, 'error', () => {});
  const database = await register();
  const broken = t.mock.method(mongoose.mongo.Db.prototype, 'listCollections', () => {
    throw new Error('secret failure');
  });
  const backupId = await backUp(database.id);
  broken.mock.restore();
  const backup = await Backup.findById(backupId);
  assert.equal(backup.status, 'failed');
  assert.doesNotMatch(backup.error, /secret/);
});

test('a successful backup prunes old ones', async () => {
  const database = await register();
  for (let i = 0; i < 5; i += 1) {
    await Backup.create({ databaseId: database.id, status: 'complete', startedAt: new Date(i) });
  }
  await backUp(database.id);
  assert.equal(await Backup.countDocuments(), 5);
  assert.equal(await Backup.countDocuments({ startedAt: new Date(0) }), 0);
});

test('removing an entry deletes its records and files, never the real database', async () => {
  const database = await register();
  const backupId = await backUp(database.id);
  const reportId = await testOf(backupId);
  // A temporary database that an earlier drop left behind.
  await client.db(tempNameFor(reportId)).collection('a').insertOne({});
  const documents = await fingerprintDatabase(source);

  const res = await api.delete(`/api/databases/${database.id}`);
  assert.equal(res.status, 204);
  assert.deepEqual(
    [await Database.countDocuments(), await Backup.countDocuments(), await Report.countDocuments()],
    [0, 0, 0],
  );
  assert.equal(existsSync(backupFolder(backupId)), false);
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  assert.ok(!databases.some((d) => d.name === tempNameFor(reportId)));
  assert.deepEqual(await fingerprintDatabase(source), documents);
});

test('an entry is kept while its temporary database cannot be removed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const database = await register();
  const backupId = await backUp(database.id);
  const reportId = await testOf(backupId);
  await client.db(tempNameFor(reportId)).collection('a').insertOne({});
  const broken = t.mock.method(mongoose.mongo.Db.prototype, 'dropDatabase', async () => {
    throw new Error('secret failure');
  });
  const res = await api.delete(`/api/databases/${database.id}`);
  broken.mock.restore();
  await client.db(tempNameFor(reportId)).dropDatabase();
  assertError(res, 500, 'CLEANUP_FAILED');
  assert.equal(await Report.countDocuments(), 1);
  assert.equal(await Database.countDocuments(), 1);
  assert.ok(existsSync(backupFolder(backupId)));
});

test('the sample routes create, delete orders, copy and recover', async () => {
  // Small: the story test uses the route that creates the full shop.
  await createSample(client, { orders: 400, customers: 5, products: 5 });
  const database = await register({ databaseName: SAMPLE_DB });
  assert.equal(database.isSample, true);
  const backupId = await backUp(database.id, SAMPLE_DB);
  await testOf(backupId, SAMPLE_DB);
  assert.equal((await api.get(`/api/backups/${backupId}`)).body.backup.recover.allowed, true);

  const deleted = await api.delete('/api/sample/orders');
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { deleted: 400 });

  const copy = await api.post(`/api/backups/${backupId}/damaged-copy`);
  assert.equal(copy.status, 201);
  assert.match(copy.body.backupId, /^[a-f0-9]{24}$/);
  assertError(await api.post(`/api/backups/${copy.body.backupId}/recover`), 409, 'RECOVER_NOT_ALLOWED');

  const res = await api.post(`/api/backups/${backupId}/recover`);
  assert.equal(res.status, 202);
  await waitUntilFree(SAMPLE_DB);
  assert.equal((await Report.findById(res.body.reportId)).verdict, 'passed');
  assert.equal(await client.db(SAMPLE_DB).collection('orders').countDocuments(), 400);
});

test('the sample route replaces an existing shop only with reset: true', async () => {
  await createSample(client, { orders: 1, customers: 1, products: 1 });
  for (const body of [undefined, {}, { reset: false }, { reset: 'true' }]) {
    assertError(await api.post('/api/sample').send(body), 409, 'SAMPLE_EXISTS', /already exists/);
  }
  assert.equal(await client.db(SAMPLE_DB).collection('orders').countDocuments(), 1);
  assert.equal((await api.post('/api/sample').send({ reset: true })).status, 201);
  assert.equal(await client.db(SAMPLE_DB).collection('orders').countDocuments(), 50000);
});

test('a backup is refused if the entry was removed before it got the lock', async (t) => {
  const { id } = await register();
  const findById = Database.findById.bind(Database);
  t.mock.method(Database, 'findById', findById).mock.mockImplementationOnce(async (databaseId) => {
    const found = await findById(databaseId);
    await found.deleteOne();
    return found;
  });
  assertError(await api.post(`/api/databases/${id}/backups`), 404, 'DATABASE_NOT_FOUND');
  await waitUntilFree(SOURCE);
  assert.equal(await Backup.countDocuments(), 0);
});

test('another website cannot use the changing routes', async () => {
  const res = await api.post('/api/sample').set('Origin', 'http://evil.example');
  assertError(res, 403, 'FORBIDDEN_ORIGIN');
});
