import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import DatabasePage from './DatabasePage.jsx';
import { backup, database, errorReply, fakeServer, reply } from '../testServer.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <MemoryRouter initialEntries={['/databases/d1']}>
      <Routes>
        <Route path="/databases/:id" element={<DatabasePage />} />
        <Route path="/" element={<p>The dashboard</p>} />
        <Route path="/reports/:id" element={<p>The report page</p>} />
      </Routes>
    </MemoryRouter>,
  );

const details = (changes) => ({ database: database(), backups: [backup()], reports: [], ...changes });
const button = (name) => screen.getByRole('button', { name });

test('disables the action buttons while a job runs, and enables them when it ends', async () => {
  const answers = [details({ backups: [backup({ status: 'running' }), backup({ id: 'b0' })] }), details()];
  fakeServer({ 'GET /api/databases/d1': () => reply(200, answers.shift()) });
  show();
  expect(await screen.findByText(/A backup is running/)).toBeTruthy();
  const names = ['Back up now', 'Delete live orders', 'Edit targets', 'Remove entry', 'Test restore'];
  for (const name of [...names, 'Make a damaged copy']) expect(button(name).disabled).toBe(true);
  await vi.waitFor(() => expect(button('Back up now').disabled).toBe(false), { timeout: 3000 });
  for (const name of names) expect(button(name).disabled).toBe(false);
});

test('shows the warning of the backup in the Recover dialog, then opens the report', async () => {
  const warning = 'The backup was 30 hours old, over the limit of 24 hours.';
  const calls = fakeServer({
    'GET /api/databases/d1': details({ backups: [backup({ recover: { allowed: true, warning } })] }),
    'POST /api/backups/b1/recover': () => reply(202, { reportId: 'r9' }),
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Recover' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain(warning);
  expect(dialog.textContent).toContain('added or changed since the backup is lost');
  expect(calls).toHaveLength(1);
  fireEvent.click(button('Replace the sample shop'));
  expect(await screen.findByText('The report page')).toBeTruthy();
});

test('says that removing an entry leaves the real database alone', async () => {
  fakeServer({ 'GET /api/databases/d1': details() });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove entry' }));
  expect(screen.getByRole('dialog').textContent).toContain('The real database is not touched');
});

test('offers the sample actions only for the sample', async () => {
  fakeServer({
    'GET /api/databases/d1': details({ database: database({ isSample: false, databaseName: 'shop' }) }),
  });
  show();
  await screen.findByRole('button', { name: 'Back up now' });
  for (const name of ['Delete live orders', 'Make a damaged copy', 'Recover']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
});

test('shows why an action failed and asks again before repeating it', async () => {
  const calls = fakeServer({
    // Slow, so that the moment in which the page reloads and its buttons are off is always there.
    'GET /api/databases/d1': async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return reply(200, details());
    },
    'DELETE /api/sample/orders': () => errorReply(409, 'DATABASE_BUSY', 'Another operation is running.'),
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Delete live orders' }));
  fireEvent.click(button('Delete all orders'));
  expect(await screen.findByText('Another operation is running.')).toBeTruthy();
  expect(screen.queryByText(/Deleted/)).toBeNull();
  expect(button('Try again').disabled).toBe(true);
  await vi.waitFor(() => expect(button('Try again').disabled).toBe(false));
  fireEvent.click(button('Try again'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(calls.filter((call) => call.route.startsWith('DELETE'))).toHaveLength(1);
});

test('sends edited targets as numbers', async () => {
  const calls = fakeServer({
    'GET /api/databases/d1': details(),
    'PATCH /api/databases/d1': { database: database() },
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit targets' }));
  fireEvent.change(screen.getByLabelText(/Oldest backup allowed/), { target: { value: '12' } });
  fireEvent.click(button('Save targets'));
  expect(await screen.findByText('The targets are saved.')).toBeTruthy();
  expect(calls.find((call) => call.route.startsWith('PATCH')).body).toEqual({
    maxBackupAgeHours: 12,
    maxRestoreSeconds: 60,
    testEveryDays: 7,
  });
});

test('does not open the report if the page was left before the server answered', async () => {
  let answer;
  fakeServer({
    'GET /api/databases/d1': details(),
    'GET /api/databases': { databases: [] },
    'POST /api/backups/b1/tests': () => new Promise((resolve) => (answer = resolve)),
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Test restore' }));
  fireEvent.click(screen.getByRole('link', { name: 'All databases' }));
  expect(await screen.findByText('The dashboard')).toBeTruthy();
  answer(reply(202, { reportId: 'r9' }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText('The report page')).toBeNull();
});
