import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import failedReport from '../samples/failedReport.json';
import passedReport from '../samples/passedReport.json';
import ReportSummary from './ReportSummary.jsx';

afterEach(cleanup);

const show = (report) => render(<ReportSummary report={report} />);
const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent);

test.each([
  ['passed', passedReport],
  ['failed', failedReport],
])('a %s report shows its headline as the main heading', (_, report) => {
  show(report);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(report.headline);
});

test.each([
  ['passed', passedReport],
  ['failed', failedReport],
])('a %s report shows all six checks, in order, with a word and a message', (_, report) => {
  show(report);
  expect(rows()).toHaveLength(6);
  report.checks.forEach(({ name, passed, message }, index) => {
    const row = rows()[index];
    expect(row.toLowerCase()).toContain(name);
    expect(row).toContain(passed ? 'Passed' : 'Failed');
    expect(row).not.toContain(passed ? 'Failed' : 'Passed');
    expect(row).toContain(message);
  });
});

test('a recovery report has three checks and shows only those', () => {
  show({ ...passedReport, kind: 'recovery', checks: passedReport.checks.slice(0, 3) });
  expect(rows()).toHaveLength(3);
});

test('shows the warning if there is one', () => {
  show({ ...passedReport, warning: 'The backup was 30 hours old.' });
  expect(screen.getByText(/The backup was 30 hours old\./)).toBeTruthy();
});

test('shows nothing about a warning if there is none', () => {
  const { container } = show(passedReport);
  expect(container.textContent).not.toMatch(/warning|null|undefined/i);
});
