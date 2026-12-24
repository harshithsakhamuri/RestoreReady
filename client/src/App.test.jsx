import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import App from './App.jsx';
import { errorReply, fakeServer, reply } from './testServer.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

const empty = { 'GET /api/databases': { databases: [] }, 'GET /api/server-databases': { databases: [] } };

test('shows loading, then the dashboard', async () => {
  fakeServer(empty);
  show();
  expect(screen.getByText('Loading…')).toBeTruthy();
  expect(await screen.findByText('No databases are registered yet.')).toBeTruthy();
});

test('shows the advice when the database is not ready', async () => {
  const notReady = () => errorReply(503, 'DATABASE_UNAVAILABLE', 'Set MONGODB_URI, then restart.');
  fakeServer({ 'GET /api/databases': notReady, 'GET /api/server-databases': notReady });
  show();
  expect(await screen.findByText('Set MONGODB_URI, then restart.')).toBeTruthy();
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('says the server is not answering, and can try again', async () => {
  // The Vite proxy answers 500 with no body when the server is down.
  const down = () => reply(500, '');
  fakeServer({ 'GET /api/databases': down, 'GET /api/server-databases': down });
  show();
  expect(await screen.findByText(/The server is not answering/)).toBeTruthy();

  fakeServer(empty);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No databases are registered yet.')).toBeTruthy();
});

const report = (changes) => ({
  _id: 'r1',
  databaseId: 'd1',
  kind: 'test',
  status: 'finished',
  verdict: 'passed',
  headline: 'Recoverable in 14 seconds.',
  startedAt: '2026-12-24T10:00:00.000Z',
  restoreSeconds: 14,
  checks: [],
  collections: [],
  warning: null,
  error: null,
  ...changes,
});

test('a report page polls until the job ends, through a failed request', async () => {
  const answers = [
    reply(200, { report: report({ status: 'running', headline: null, verdict: null }) }),
    reply(500, ''),
    reply(200, { report: report() }),
  ];
  const calls = fakeServer({ 'GET /api/reports/r1': () => answers.shift() });
  show('/reports/r1');
  expect(await screen.findByRole('heading', { level: 1, name: 'Test restore running' })).toBeTruthy();
  const headline = { level: 1, name: 'Recoverable in 14 seconds.' };
  expect(await screen.findByRole('heading', headline, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Back to the database' }).getAttribute('href')).toBe(
    '/databases/d1',
  );
  expect(document.title).toBe('Recoverable in 14 seconds. – RestoreReady');
  expect(calls).toHaveLength(3);
});

test('a report that does not exist shows the server message', async () => {
  fakeServer({
    'GET /api/reports/nope': () =>
      errorReply(404, 'REPORT_NOT_FOUND', 'This report does not exist any more.'),
  });
  show('/reports/nope');
  expect(await screen.findByText('This report does not exist any more.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

test('leaving a report page stops its polling', async () => {
  const running = report({ status: 'running', headline: null, verdict: null });
  const calls = fakeServer({ 'GET /api/reports/r1': { report: running } });
  const { unmount } = show('/reports/r1');
  await screen.findByRole('heading', { name: 'Test restore running' });
  unmount();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(calls).toHaveLength(1);
});
