import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import failedReport from '../samples/failedReport.json';
import passedReport from '../samples/passedReport.json';
import DocumentFlow from './DocumentFlow.jsx';

afterEach(cleanup);

const text = (report) => render(<DocumentFlow report={report} />).container.textContent;

test('a passed report shows that every document matches', () => {
  expect(text(passedReport)).toContain('of 52,200 documents match');
  expect(screen.getByRole('img', { name: '52,200' })).toBeTruthy();
});

test('missing documents are not counted as matching', () => {
  const shown = text(failedReport);
  expect(screen.getByRole('img', { name: '51,880' })).toBeTruthy();
  expect(shown).toContain('320 lost or changed');
  expect(shown).toContain('49,680 of 50,000');
});

test('changed documents are not counted as matching', () => {
  const row = { ...passedReport.collections[0], expected: 10, restored: 10, changed: 3 };
  text({ ...failedReport, collections: [row] });
  expect(screen.getByRole('img', { name: '7' })).toBeTruthy();
});

test('shows nothing if the records were not proven and no difference explains it', () => {
  const checks = passedReport.checks.map((check) =>
    check.name === 'records' ? { ...check, passed: false } : check);
  expect(text({ ...passedReport, checks })).toBe('');
});

test('shows nothing for an empty backup', () => {
  expect(text({ ...passedReport, collections: [] })).toBe('');
});

test('small collections are shown together', () => {
  const [row] = passedReport.collections;
  const collections = [50, 40, 30, 20, 10].map((expected, i) => ({
    ...row, name: `c${i}`, expected, restored: expected,
  }));
  expect(text({ ...passedReport, collections })).toContain('2 more collections');
});
