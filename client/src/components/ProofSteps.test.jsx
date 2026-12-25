import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import failedReport from '../samples/failedReport.json';
import passedReport from '../samples/passedReport.json';
import ProofSteps from './ProofSteps.jsx';

afterEach(cleanup);

function steps(report) {
  render(<ProofSteps report={report} />);
  return screen.getAllByRole('listitem').map((step) => step.textContent);
}
const withCheck = (report, name, passed) => ({
  ...report,
  checks: report.checks.map((check) => (check.name === name ? { ...check, passed } : check)),
});

test('a passed test shows the four steps with their results', () => {
  const [file, restore, compare, verdict] = steps(passedReport);
  expect(file).toContain('Intact');
  expect(restore).toContain('Temporary database');
  expect(restore).toContain('52,200 restored');
  expect(compare).toContain('No differences');
  expect(verdict).toContain('Passed');
  expect(verdict).toContain('6 of 6 checks passed');
});

test('a failed test shows where it went wrong', () => {
  const [file, restore, compare, verdict] = steps(failedReport);
  expect(file).toContain('Not intact');
  expect(restore).toContain('51,880 restored');
  expect(compare).toContain('320 missing');
  expect(verdict).toContain('Failed');
  expect(verdict).toContain('4 of 6 checks passed');
});

test('extra and changed documents are named too', () => {
  const row = { ...failedReport.collections[0], missing: 0, extra: 2, changed: 1 };
  expect(steps({ ...failedReport, collections: [row] })[2]).toContain('2 extra, 1 changed');
});

test('never says "No differences" when the records were not proven', () => {
  const compare = steps({ ...withCheck(passedReport, 'records', false), verdict: 'failed' })[2];
  expect(compare).toContain('Not proven');
  expect(compare).not.toContain('No differences');
});

test('a check that is absent counts as failed', () => {
  const [file, , compare] = steps({ ...failedReport, checks: [], collections: [] });
  expect(file).toContain('Not intact');
  expect(compare).toContain('Not proven');
});

test('an empty backup is neither passed nor failed', () => {
  const verdict = steps({ ...passedReport, verdict: 'nothing_to_prove', collections: [] })[3];
  expect(verdict).toContain('Nothing to prove');
  expect(verdict).not.toMatch(/Passed|Failed/);
});

test('a recovery restores into the sample shop', () => {
  const report = { ...passedReport, kind: 'recovery', checks: passedReport.checks.slice(0, 3) };
  const [, restore, , verdict] = steps(report);
  expect(restore).toContain('Sample shop');
  expect(verdict).toContain('3 of 3 checks passed');
});

test('a running test shows the steps but no results', () => {
  const all = steps({ kind: 'test', status: 'running', checks: [], collections: [] });
  expect(all).toHaveLength(4);
  expect(all.join()).not.toMatch(/Intact|Passed|Failed|No differences|Not proven|\d/i);
});
