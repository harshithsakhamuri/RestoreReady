import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { Report } from '../src/models/Report.js';
import { startAppTest } from './appHelpers.js';

const UNKNOWN = '0123456789abcdef01234567';
const api = request(createApp({ getDbState: () => ({ ready: true, message: null }) }));

let app;

before(async () => {
  app = await startAppTest('rr_reports_test_app');
});
beforeEach(() => app.reset());
after(() => app?.stop());

const createReport = (changes = {}) =>
  Report.create({
    kind: 'test',
    databaseId: new mongoose.mongo.ObjectId(),
    backupId: new mongoose.mongo.ObjectId(),
    ...changes,
  });

test('a finished report is returned with its checks and collections', async () => {
  const saved = await createReport({
    status: 'finished',
    verdict: 'failed',
    headline: '1 order is missing.',
    checks: [{ name: 'records', passed: false, message: '1 missing, 0 extra, 0 changed.' }],
    collections: [
      { name: 'orders', expected: 3, restored: 2, missing: 1, examples: { missing: ['7'] } },
    ],
  });

  const res = await api.get(`/api/reports/${saved.id}`);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { report: JSON.parse(JSON.stringify(saved)) });
});

test('a report that is still running is returned too, because the page polls for it', async () => {
  const saved = await createReport();
  const res = await api.get(`/api/reports/${saved.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.report.status, 'running');
  assert.equal(res.body.report.verdict, null);
});

test('the right report is returned when there are several', async () => {
  await createReport({ headline: 'first' });
  const second = await createReport({ headline: 'second' });
  await createReport({ headline: 'third' });
  const res = await api.get(`/api/reports/${second.id}`);
  assert.equal(res.body.report?.headline, 'second');
});

test('a bad ID is 400', async () => {
  for (const id of ['abc', '123', `${UNKNOWN}0`, 'zzzzzzzzzzzzzzzzzzzzzzzz']) {
    const res = await api.get(`/api/reports/${id}`);
    assert.equal(res.status, 400, id);
    assert.equal(res.body.error.code, 'INVALID_ID', id);
  }
});

test('an unknown ID is 404, with a message', async () => {
  const res = await api.get(`/api/reports/${UNKNOWN}`);
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'REPORT_NOT_FOUND');
  assert.ok(res.body.error.message.length > 10);
});

test('without a database connection the answer is 503', async () => {
  const offline = request(createApp({ getDbState: () => ({ ready: false, message: 'No database.' }) }));
  const res = await offline.get(`/api/reports/${UNKNOWN}`);
  assert.equal(res.status, 503);
});
