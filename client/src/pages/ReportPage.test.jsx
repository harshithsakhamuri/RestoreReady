import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import failedReport from '../samples/failedReport.json';
import passedReport from '../samples/passedReport.json';
import { fakeServer } from '../testServer.js';
import ReportPage from './ReportPage.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function show(report) {
  fakeServer({ 'GET /api/reports/r1': { report } });
  render(
    <MemoryRouter initialEntries={['/reports/r1']}>
      <Routes>
        <Route path="/reports/:id" element={<ReportPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: report.headline });
}

const section = (name) => screen.getByRole('heading', { level: 3, name }).closest('li');

test('a finished report shows its checks', async () => {
  await show(failedReport);
  expect(screen.getByText('320 missing, 0 extra, 0 changed.', { exact: false })).toBeTruthy();
});

test('shows the counts of each collection, and example IDs as plain text', async () => {
  await show(failedReport);
  const orders = section('orders').textContent;
  expect(orders).toContain('50,000 expected, 49,680 restored');
  expect(orders).toContain('320 missing');
  expect(orders).toContain('The first 20 missing IDs');
  expect(orders).toContain('300000000000000000000000');
  expect(orders).not.toContain('$oid');
  expect(section('customers').textContent).toContain('Everything matches');
});

test('shows no example IDs when everything matches', async () => {
  await show(passedReport);
  expect(document.querySelector('details')).toBeNull();
});

test('IDs that are not ObjectIds are readable too', async () => {
  const missing = ['{"$numberInt":"7"}', '"abc"', '{"a":{"$numberInt":"1"}}'];
  const row = { ...failedReport.collections[0], missing: 3, examples: { missing, extra: [], changed: [] } };
  await show({ ...failedReport, collections: [row] });
  const ids = [...document.querySelectorAll('details li')].map((item) => item.textContent);
  expect(ids).toEqual(['7', 'abc', '{"a":{"$numberInt":"1"}}']);
});

test('leaves the collections out when nothing could be compared', async () => {
  await show({ ...failedReport, collections: [] });
  expect(screen.queryByRole('heading', { name: 'Collections' })).toBeNull();
});
