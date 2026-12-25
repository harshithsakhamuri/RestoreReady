import { beforeEach, expect, test } from 'vitest';
import { createDemoServer, STEPS } from './demoServer.js';

const TARGETS = { maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7 };
let server;

async function send(method, path, body) {
  const response = await server.fetch(path, { method, body: body && JSON.stringify(body) });
  return response.status === 204 ? null : response.json();
}

const get = (path) => send('GET', path);
const register = (databaseName, name) =>
  send('POST', '/api/databases', { databaseName, name, owner: 'Demo', ...TARGETS });

async function finished(path, field) {
  for (;;) {
    const record = field((await get(path)));
    if (record.status !== 'running') return record;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const backUp = async (id) => {
  const { backupId } = await send('POST', `/api/databases/${id}/backups`);
  return finished(`/api/databases/${id}`, ({ backups }) => backups.find((b) => b.id === backupId));
};

async function report(path) {
  const { reportId } = await send('POST', path);
  return finished(`/api/reports/${reportId}`, (answer) => answer.report);
}

beforeEach(() => {
  server = createDemoServer();
});

test('the whole story: pass, find 320 missing orders, delete, recover', { timeout: 60_000 }, async () => {
  await send('POST', '/api/sample', { reset: false });
  const { database } = await register('rr_demo_shop', 'Sample shop');
  expect(database.status).toBe('Never tested');

  const backup = await backUp(database.id);
  expect(backup).toMatchObject({ status: 'complete', documents: 52_200, recover: { allowed: false } });

  const passed = await report(`/api/backups/${backup.id}/tests`);
  expect(passed.verdict).toBe('passed');
  expect(passed.headline).toMatch(/All 52,200 documents match, including 50,000 orders\.$/);
  expect(passed.checks).toHaveLength(6);

  const { backupId: copyId } = await send('POST', `/api/backups/${backup.id}/damaged-copy`);
  const failed = await report(`/api/backups/${copyId}/tests`);
  expect(failed.headline).toBe('320 orders are missing.');
  expect(failed.checks.filter((check) => !check.passed).map((check) => check.name)).toEqual(['file', 'records']);
  expect(failed.collections.find(({ name }) => name === 'orders').examples.missing).toHaveLength(20);
  expect((await send('POST', `/api/backups/${copyId}/recover`)).error.code).toBe('RECOVER_NOT_ALLOWED');

  // The damaged copy says nothing about the database itself.
  expect((await get(`/api/databases/${database.id}`)).database.status).toBe('Ready');

  expect(await send('DELETE', '/api/sample/orders')).toEqual({ deleted: 50_000 });
  expect(server.getDone().has('recovered')).toBe(false);
  const recovered = await report(`/api/backups/${backup.id}/recover`);
  expect(recovered.headline).toBe('Recovered. All 52,200 documents match.');
  expect([...server.getDone()].sort()).toEqual([...STEPS].sort());
  // The orders really are back.
  expect(await send('DELETE', '/api/sample/orders')).toEqual({ deleted: 50_000 });

  // A backup without orders cannot lose 320 of them.
  const without = await backUp(database.id);
  const refused = await send('POST', `/api/backups/${without.id}/damaged-copy`);
  expect(refused.error.code).toBe('DAMAGED_COPY_NOT_POSSIBLE');
});

test('another database can be tested, but not recovered', async () => {
  expect(await get('/api/server-databases')).toEqual({ databases: ['city_library'] });
  const { database } = await register('city_library', 'Library');
  expect((await register('city_library', 'Again')).error.code).toBe('ALREADY_REGISTERED');

  const backup = await backUp(database.id);
  expect((await report(`/api/backups/${backup.id}/tests`)).verdict).toBe('passed');
  expect((await send('POST', `/api/backups/${backup.id}/recover`)).error.code).toBe('RECOVER_SAMPLE_ONLY');
  expect(server.getDone().size).toBe(0);
});

test('one operation at a time, and only 5 backups are kept', async () => {
  const { database } = await register('city_library', 'Library');
  await send('POST', `/api/databases/${database.id}/backups`);
  const second = await send('POST', `/api/databases/${database.id}/backups`);
  expect(second.error.code).toBe('DATABASE_BUSY');
  await finished(`/api/databases/${database.id}`, ({ backups }) => backups[0]);
  for (let i = 0; i < 6; i += 1) await backUp(database.id);
  expect((await get(`/api/databases/${database.id}`)).backups).toHaveLength(5);
});

test('changes targets, refuses bad ones and removes an entry', async () => {
  const { database } = await register('city_library', 'Library');
  const path = `/api/databases/${database.id}`;
  expect((await send('PATCH', path, { ...TARGETS, testEveryDays: 3 })).database.testEveryDays).toBe(3);
  expect((await send('PATCH', path, { ...TARGETS, testEveryDays: 0 })).error.code).toBe('INVALID_INPUT');
  expect(await send('DELETE', path)).toBeNull();
  expect((await get(path)).error.code).toBe('DATABASE_NOT_FOUND');
});
