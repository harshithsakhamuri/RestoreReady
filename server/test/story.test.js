import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Report } from '../src/models/Report.js';
import { isTempName, SAMPLE_DB } from '../src/safety/guard.js';
import { fingerprintDatabase } from '../src/services/backupService.js';
import { readAllIndexes } from '../src/services/indexService.js';
import { startAppTest, waitUntilFree } from './appHelpers.js';

const OTHER = 'rr_story_test_other';
const api = request(createApp({ getDbState: () => ({ ready: true, message: null }) }));

let app;
let client;

before(async () => {
  app = await startAppTest('rr_story_test_app');
  client = app.client;
});

after(async () => {
  await client?.db(OTHER).dropDatabase();
  await app?.stop();
});

const tempNames = async () => {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  return databases.map((d) => d.name).filter(isTempName);
};

// Starts a background job, waits for it, and returns the answer.
async function job(path) {
  const res = await api.post(path);
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await waitUntilFree(SAMPLE_DB);
  return res.body;
}

async function reportOf(path) {
  const { reportId } = await job(path);
  return Report.findById(reportId).lean();
}

test('the whole story: back up, test, delete, recover, then spot a damaged copy', async () => {
  const other = client.db(OTHER);
  await other.collection('things').insertMany([{ _id: 1, text: 'a' }, { _id: 2, text: 'b' }]);
  const untouched = await fingerprintDatabase(other);
  const tempBefore = await tempNames();
  const shop = client.db(SAMPLE_DB);

  const created = await api.post('/api/sample');
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body, {
    databaseName: SAMPLE_DB, orders: 50000, customers: 2000, products: 200,
  });
  const original = await fingerprintDatabase(shop);
  const indexes = await readAllIndexes(shop);
  assert.equal(original.get('orders').length, 50000);

  const registered = await api.post('/api/databases').send({
    name: 'Demo shop', owner: 'Team', databaseName: SAMPLE_DB,
    maxBackupAgeHours: 24, maxRestoreSeconds: 300, testEveryDays: 7,
  });
  assert.equal(registered.status, 201);
  const { id } = registered.body.database;

  const { backupId } = await job(`/api/databases/${id}/backups`);
  const tested = await reportOf(`/api/backups/${backupId}/tests`);
  assert.equal(tested.verdict, 'passed', tested.error ?? tested.headline);
  assert.match(tested.headline, /All 52,200 documents match, including 50,000 orders\./);

  assert.equal((await api.delete('/api/sample/orders')).body.deleted, 50000);
  assert.equal(await shop.collection('orders').countDocuments(), 0);

  const recovered = await reportOf(`/api/backups/${backupId}/recover`);
  assert.equal(recovered.verdict, 'passed', recovered.error ?? recovered.headline);
  assert.deepEqual(await fingerprintDatabase(shop), original);
  assert.deepEqual(await readAllIndexes(shop), indexes);

  const copy = await api.post(`/api/backups/${backupId}/damaged-copy`);
  assert.equal(copy.status, 201);
  const damaged = await reportOf(`/api/backups/${copy.body.backupId}/tests`);
  assert.equal(damaged.verdict, 'failed');
  assert.equal(damaged.headline, '320 orders are missing.');
  const orders = damaged.collections.find((c) => c.name === 'orders');
  assert.deepEqual([orders.missing, orders.extra, orders.changed], [320, 0, 0]);

  // The damaged copy does not change what is known about the database.
  assert.equal((await api.get('/api/databases')).body.databases[0].status, 'Ready');
  assert.deepEqual(await tempNames(), tempBefore);
  assert.deepEqual(await fingerprintDatabase(other), untouched);
});
