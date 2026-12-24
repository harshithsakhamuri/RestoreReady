// For tests only: stands in for the server. Routes are written as 'GET /api/databases'.
import { vi } from 'vitest';

export const reply = (status, body) =>
  new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), {
    status,
  });

export const errorReply = (status, code, message) => reply(status, { error: { code, message } });

export function fakeServer(routes) {
  const calls = [];
  vi.stubGlobal('fetch', async (path, options = {}) => {
    const route = `${options.method ?? 'GET'} ${path}`;
    calls.push({ route, body: options.body && JSON.parse(options.body) });
    const answer = routes[route];
    if (!answer) throw new Error(`The test has no answer for ${route}`);
    return typeof answer === 'function' ? answer() : reply(200, answer);
  });
  return calls;
}

export const database = (changes) => ({
  id: 'd1',
  name: 'Sample shop',
  owner: 'Demo',
  databaseName: 'rr_demo_shop',
  maxBackupAgeHours: 24,
  maxRestoreSeconds: 60,
  testEveryDays: 7,
  isSample: true,
  status: 'Ready',
  ...changes,
});

export const backup = (changes) => ({
  id: 'b1',
  databaseId: 'd1',
  status: 'complete',
  startedAt: '2026-12-24T10:00:00.000Z',
  documents: 52200,
  bytes: 5_000_000,
  skipped: [],
  isDamagedCopy: false,
  error: null,
  latestTest: null,
  recover: { allowed: false, warning: null },
  ...changes,
});
