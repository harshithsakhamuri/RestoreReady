import { findDifferences, hasPassed, sum } from '../differences.js';
import { formatNumber, plural } from '../format.js';

const VERDICTS = { passed: 'Passed', failed: 'Failed', nothing_to_prove: 'Nothing to prove' };

function comparison(report) {
  const found = findDifferences(report.collections);
  if (found.length > 0) {
    return found.map(([kind, count]) => `${formatNumber(count)} ${kind}`).join(', ');
  }
  return hasPassed(report, 'records') ? 'No differences' : 'Not proven';
}

function results(report) {
  const intact = hasPassed(report, 'file');
  const compared = comparison(report);
  const passed = report.checks.filter((check) => check.passed).length;
  return [
    { result: intact ? 'Intact' : 'Not intact', failed: !intact },
    { result: `${formatNumber(sum(report.collections.map((row) => row.restored)))} restored` },
    { result: compared, failed: compared !== 'No differences' },
    {
      result: VERDICTS[report.verdict],
      failed: report.verdict === 'failed',
      detail: `${passed} of ${plural(report.checks.length, 'check')} passed`,
    },
  ];
}

// How a backup is proven, as connected steps. A running job shows the steps without results.
export default function ProofSteps({ report }) {
  const running = report.status === 'running';
  const steps = [
    { name: 'Backup file', detail: 'Must match its checksums' },
    {
      name: report.kind === 'recovery' ? 'Sample shop' : 'Temporary database',
      detail: 'The backup is restored here',
    },
    { name: 'Comparison', detail: 'Every document is compared' },
    { name: 'Verdict', detail: 'Every check must pass' },
  ];
  const found = running ? [] : results(report);
  return (
    <ol className={`steps ${running ? 'running' : ''}`} aria-label="How this backup is proven">
      {steps.map((step, index) => {
        const { result, failed, detail } = { ...step, ...found[index] };
        return (
          <li key={step.name} className={failed ? 'broken' : undefined}>
            <span>{step.name}</span>
            {result && <strong>{result}</strong>}
            <small>{detail}</small>
          </li>
        );
      })}
    </ol>
  );
}
