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
