import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.js';
import CollectionDetails from '../components/CollectionDetails.jsx';
import DocumentFlow from '../components/DocumentFlow.jsx';
import ErrorMessage from '../components/ErrorMessage.jsx';
import ProofSteps from '../components/ProofSteps.jsx';
import ReportSummary from '../components/ReportSummary.jsx';
import { formatDate, KINDS, plural, reportTitle, reportTone } from '../format.js';
import { usePolling } from '../usePolling.js';
import { useTitle } from '../useTitle.js';

const isDone = ({ report }) => report.status !== 'running';

const EXPLANATIONS = {
  test: {
    running: 'The backup is being restored into a temporary database and compared.',
    interrupted: 'The app was closed, or lost MongoDB, before this test finished. Test the backup again.',
  },
  recovery: {
    running: 'The sample shop is being replaced with the backup and compared.',
    interrupted:
      'The app was closed, or lost MongoDB, before this recovery finished. The sample shop may be incomplete. Run Recover again.',
  },
};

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
              <>
                <ReportSummary report={report} />
                <DocumentFlow report={report} />
              </>
            ) : (
              <UnfinishedResult report={report} />
            )}
            {['finished', 'running'].includes(report.status) && <ProofSteps report={report} />}
          </article>
          <Facts report={report} />
          {report.collections.length > 0 && <CollectionDetails collections={report.collections} />}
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
