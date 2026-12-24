import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import App from './App.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const reply = (status, body) => new Response(body, { status });

test('shows loading, then connected', async () => {
  vi.stubGlobal('fetch', async () => reply(200, '{"ok":true,"database":"connected"}'));
  render(<App />);
  expect(screen.getByText('Checking the server…')).toBeTruthy();
  expect(await screen.findByText('Connected')).toBeTruthy();
});

test('shows the advice when the database is not ready', async () => {
  const body = '{"error":{"code":"DATABASE_UNAVAILABLE","message":"Set MONGODB_URI, then restart."}}';
  vi.stubGlobal('fetch', async () => reply(503, body));
  render(<App />);
  expect(await screen.findByText('Set MONGODB_URI, then restart.')).toBeTruthy();
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('says the server is unreachable, and can check again', async () => {
  // The Vite proxy answers 500 with no body when the server is down.
  vi.stubGlobal('fetch', async () => reply(500, ''));
  render(<App />);
  expect(await screen.findByText('Server unreachable')).toBeTruthy();

  vi.stubGlobal('fetch', async () => reply(200, '{"ok":true,"database":"connected"}'));
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('Connected')).toBeTruthy();
});
