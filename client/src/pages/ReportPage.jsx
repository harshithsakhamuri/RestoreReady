import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.js';
import ErrorMessage from '../components/ErrorMessage.jsx';
import { formatDate, KINDS, plural, reportTitle, reportTone } from '../format.js';
import { usePolling } from '../usePolling.js';
import { useTitle } from '../useTitle.js';

const isDone = ({ report }) => report.status !== 'running';

const EXPLANATIONS = {
  test: {
    running: 'The backup is being restored into a temporary database and compared.',
    interrupted: 'The app restarted before this test finished. Test the backup again.',
  },
  recovery: {
    running: 'The sample shop is being replaced with the backup and compared.',
    interrupted:
      'The app restarted before this recovery finished. The sample shop may be incomplete. Run Recover again.',
  },
};

function FinishedResult({ report }) {
  return (
    <>
      <h1>{report.headline}</h1>
      {report.warning && (
        <p className="warning">
          <strong>Warning:</strong> {report.warning}
        </p>
      )}
    </>
  );
}

function UnfinishedResult({ report }) {
  return (
    <>
      <h1>{reportTitle(report)}</h1>
      <p>{report.status === 'error' ? report.error : EXPLANATIONS[report.kind][report.status]}</p>
      {report.warning && (
        <p className="warning">
          <strong>Warning:</strong> {report.warning}
        </p>
      )}
    </>
  );
}

function Facts({ report }) {
  return (
    <dl>
      <dt>Kind</dt>
      <dd>
        {KINDS[report.kind]}
        {report.isDamagedCopy && ' of a damaged copy, made on purpose'}
      </dd>
      <dt>Started</dt>
      <dd>{formatDate(report.startedAt)}</dd>
      {report.restoreSeconds !== null && (
        <>
          <dt>Restore time</dt>
          <dd>{plural(report.restoreSeconds, 'second')}</dd>
        </>
      )}
    </dl>
  );
}

export default function ReportPage() {
  const { id } = useParams();
  const load = useCallback(() => api(`/api/reports/${id}`), [id]);
  const { data, error, reload } = usePolling(load, isDone);
  const report = data?.report;
  useTitle(report ? reportTitle(report) : 'Report');

  return (
    <>
      {/* Says the result aloud when it arrives. */}
      <p role="status" className="visually-hidden">
        {report && reportTitle(report)}
      </p>
      {!report && <h1>Report</h1>}
      {!report && !error && <p role="status">Loading…</p>}
      {error && <ErrorMessage error={error} onRetry={reload} />}
      {report ? (
        <>
          <article className={`certificate ${reportTone(report)}`}>
            {report.status === 'finished' ? (
              // Checkpoint C: <ReportSummary report={report} /> replaces this one line.
              <FinishedResult report={report} />
            ) : (
              <UnfinishedResult report={report} />
            )}
          </article>
          <Facts report={report} />
          <p>
            <Link to={`/databases/${report.databaseId}`}>Back to the database</Link>
          </p>
        </>
      ) : (
        <p>
          <Link to="/">All databases</Link>
        </p>
      )}
    </>
  );
}
