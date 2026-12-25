import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import Dashboard from './Dashboard.jsx';
import { database, errorReply, fakeServer, reply } from '../testServer.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () => render(<Dashboard />, { wrapper: MemoryRouter });
const empty = { 'GET /api/databases': { databases: [] }, 'GET /api/server-databases': { databases: [] } };

test('lists the riskiest databases first', async () => {
  const rows = ['Ready', 'Overdue', 'Never tested', 'Failing'].map((status) =>
    database({ id: status, name: `${status} db`, status, isSample: false }));
  fakeServer({ ...empty, 'GET /api/databases': { databases: rows } });
  show();
  const list = await screen.findByRole('list', { name: 'Registered databases' });
  const names = within(list).getAllByRole('link').map((link) => link.textContent);
  expect(names).toEqual(['Failing db', 'Never tested db', 'Overdue db', 'Ready db']);
});

test('an empty dashboard offers the sample shop, then creates and registers it', async () => {
  const calls = fakeServer({
    ...empty,
    'POST /api/sample': () => reply(201, { databaseName: 'rr_demo_shop' }),
    // Already registered is not a problem here.
    'POST /api/databases': () => errorReply(409, 'ALREADY_REGISTERED', 'Already registered.'),
  });
  show();
  expect(await screen.findByText('No databases are registered yet.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create sample shop' }));
  expect(await screen.findByText('The sample shop is ready.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  const registered = calls.find((call) => call.route === 'POST /api/databases');
  expect(registered.body).toMatchObject({
    databaseName: 'rr_demo_shop',
    maxBackupAgeHours: 24,
    maxRestoreSeconds: 60,
    testEveryDays: 7,
  });
});

test('asks before resetting a registered sample shop', async () => {
  const calls = fakeServer({ ...empty, 'GET /api/databases': { databases: [database()] } });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Reset sample shop' }));
  expect(screen.getByRole('dialog').textContent).toContain('Other databases are not changed');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls.filter((call) => call.route.startsWith('POST'))).toEqual([]);
});

const posts = (calls, path) => calls.filter((call) => call.route === `POST ${path}`);

test('sends reset: true only after the dialog is confirmed', async () => {
  let exists = false;
  const calls = fakeServer({
    ...empty,
    'GET /api/databases': () => reply(200, { databases: exists ? [database()] : [] }),
    'POST /api/sample': () => {
      exists = true;
      return reply(201, { databaseName: 'rr_demo_shop' });
    },
    'POST /api/databases': () => reply(201, { database: database() }),
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Create sample shop' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reset sample shop' }));
  expect(posts(calls, '/api/sample').map((call) => call.body)).toEqual([{ reset: false }]);
  fireEvent.click(screen.getByRole('button', { name: 'Replace with new data' }));
  await waitFor(() => expect(posts(calls, '/api/sample')).toHaveLength(2));
  expect(posts(calls, '/api/sample')[1].body).toEqual({ reset: true });
});

test('Try again after a failed registration only registers', async () => {
  let isDown = true;
  const calls = fakeServer({
    ...empty,
    'GET /api/databases': { databases: [database()] },
    'POST /api/sample': () => reply(201, { databaseName: 'rr_demo_shop' }),
    'POST /api/databases': () =>
      isDown ? errorReply(500, 'INTERNAL_ERROR', 'It broke.') : reply(201, { database: database() }),
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Reset sample shop' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace with new data' }));
  const again = await screen.findByRole('button', { name: 'Try again' });
  await waitFor(() => expect(again.disabled).toBe(false));
  isDown = false;
  fireEvent.click(again);
  expect(await screen.findByText('The sample shop is ready.')).toBeTruthy();
  expect(posts(calls, '/api/sample')).toHaveLength(1);
  expect(posts(calls, '/api/databases')).toHaveLength(2);
});

test('a page that did not know about the sample shop refreshes, and the next click asks', async () => {
  let names = [];
  const calls = fakeServer({
    ...empty,
    'GET /api/server-databases': () => reply(200, { databases: names }),
    'POST /api/sample': () => errorReply(409, 'SAMPLE_EXISTS', 'The sample shop already exists.'),
  });
  show();
  const button = await screen.findByRole('button', { name: 'Create sample shop' });
  names = ['rr_demo_shop']; // made in another tab
  fireEvent.click(button);
  expect(await screen.findByText('The sample shop already exists.')).toBeTruthy();
  const reset = await screen.findByRole('button', { name: 'Reset sample shop' });
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  await waitFor(() => expect(reset.disabled).toBe(false));
  fireEvent.click(reset);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(posts(calls, '/api/sample')).toHaveLength(1);
});

test('sends the targets of a new entry as numbers', async () => {
  const calls = fakeServer({
    ...empty,
    'GET /api/server-databases': { databases: ['shop'] },
    'POST /api/databases': () => reply(201, { database: database() }),
  });
  show();
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Shop' } });
  fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'Ops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Register database' }));
  await waitFor(() => expect(calls.some((call) => call.route === 'POST /api/databases')).toBe(true));
  expect(calls.find((call) => call.route === 'POST /api/databases').body).toEqual({
    name: 'Shop',
    owner: 'Ops',
    databaseName: 'shop',
    maxBackupAgeHours: 24,
    maxRestoreSeconds: 60,
    testEveryDays: 7,
  });
});

test('counts the databases that need attention', async () => {
  fakeServer({
    'GET /api/databases': {
      databases: [database(), database({ id: 'd2', name: 'Blog', status: 'Overdue' })],
    },
    'GET /api/server-databases': { databases: [] },
  });
  show();
  expect((await screen.findByText('1 of 2')).closest('div').textContent).toContain('needs attention');
});
