import { useCallback, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api.js';
import ActionStatus from '../components/ActionStatus.jsx';
import ErrorMessage from '../components/ErrorMessage.jsx';
import { readTargets, TargetFields } from '../components/RegisterForm.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatBytes, formatDate, KINDS, plural, reportTitle, reportTone } from '../format.js';
import { useAction } from '../useAction.js';
import { usePolling } from '../usePolling.js';
import { useTitle } from '../useTitle.js';

const isRunning = (record) => record.status === 'running';
const noJobRunning = ({ backups, reports }) => !backups.some(isRunning) && !reports.some(isRunning);

const BACKUP_STATUS = {
  running: 'Running',
  complete: 'Complete',
  failed: 'Failed',
  interrupted: 'Interrupted',
};

function deleteOrdersWarning({ databaseName }) {
  return {
    title: 'Delete all live orders?',
    confirmLabel: 'Delete all orders',
    body: (
      <>
        <p>
          Every order in <strong>{databaseName}</strong> is deleted.
        </p>
        <p>
          Customers, products, other databases, backups and reports are not changed. Recover can
          bring the orders back from a backup that has a passing test.
        </p>
      </>
    ),
  };
}

function recoverWarning({ databaseName }, backup) {
  return {
    title: 'Recover the sample shop?',
    confirmLabel: 'Replace the sample shop',
    body: (
      <>
        <p>
          Every collection in <strong>{databaseName}</strong> is replaced by the backup of{' '}
          {formatDate(backup.startedAt)} ({plural(backup.documents, 'document')}). Everything added or
          changed since the backup is lost.
        </p>
        <p>Other databases are not changed. Backups and reports are kept.</p>
        {backup.recover.warning && (
          <p className="warning">
            <strong>Warning:</strong> {backup.recover.warning}
          </p>
        )}
      </>
    ),
  };
}

function removeWarning({ name, databaseName }, backups, reports) {
  return {
    title: `Remove ${name}?`,
    confirmLabel: 'Remove entry',
    body: (
      <>
        <p>
          This deletes the entry, {plural(backups.length, 'backup')} with their files and{' '}
          {plural(reports.length, 'report')}. They cannot be brought back.
        </p>
        <p>
          The real database is not touched: <strong>{databaseName}</strong> stays as it is.
        </p>
      </>
    ),
  };
}

function ReportLink({ report }) {
  return (
    <Link className={`verdict-link ${reportTone(report)}`} to={`/reports/${report.id}`}>
      {reportTitle(report)}
    </Link>
  );
}

function Backup({ backup, isSample, disabled, onTest, onRecover, onDamage }) {
  const { startedAt, status, documents, bytes, skipped, latestTest, recover } = backup;
  const complete = status === 'complete';
  const real = complete && !backup.isDamagedCopy;
  return (
    <li>
      <h3>
        Backup of {formatDate(startedAt)}
        {backup.isDamagedCopy && ' (damaged copy)'}
      </h3>
      <p className="quiet">
        {BACKUP_STATUS[status]}
        {complete && `, ${plural(documents, 'document')}, ${formatBytes(bytes)}`}
      </p>
      {backup.error && <p className="failed">{backup.error}</p>}
      {skipped.length > 0 && (
        <>
          <p>Not backed up, so a test of this backup cannot pass:</p>
          <ul>
            {skipped.map(({ name, reason }) => (
              <li key={name}>
                {name}: {reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {latestTest && (
        <p>
          Latest test: <ReportLink report={latestTest} />
        </p>
      )}
      {complete && (
        <div className="actions">
          <button type="button" disabled={disabled} onClick={onTest}>
            Test restore
          </button>
          {isSample && real && recover.allowed && (
            <button type="button" className="danger" disabled={disabled} onClick={onRecover}>
              Recover
            </button>
          )}
          {isSample && real && (
            <button type="button" disabled={disabled} onClick={onDamage}>
              Make a damaged copy
            </button>
          )}
        </div>
      )}
      {isSample && real && !recover.allowed && (
        <p className="quiet">Recover needs a latest test that proves this backup’s data.</p>
      )}
    </li>
  );
}

function TargetForm({ database, disabled, onSave, onCancel }) {
  function submit(event) {
    event.preventDefault();
    onSave(readTargets(new FormData(event.currentTarget)));
  }
  return (
    <form onSubmit={submit} aria-label="Edit targets">
      <TargetFields values={database} focusFirst />
      <div className="actions">
        <button type="submit" disabled={disabled}>
          Save targets
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function DatabasePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const load = useCallback(() => api(`/api/databases/${id}`), [id]);
  const { data, error, loading, reload } = usePolling(load, noJobRunning);
  const action = useAction(reload);
  const [editing, setEditing] = useState(false);
  const editButton = useRef(null);
  const [sawJob, setSawJob] = useState(false);
  useTitle(data?.database.name ?? 'Database');

  const backupRunning = data?.backups.some(isRunning);
  const runningReport = data?.reports.find(isRunning);
  const jobRunning = Boolean(backupRunning || runningReport);
  if (jobRunning && !sawJob) setSawJob(true);

  if (!data) {
    return (
      <>
        <h1>Database</h1>
        {error ? (
          <ErrorMessage error={error} onRetry={reload} />
        ) : (
          <p role="status">Loading…</p>
        )}
        <Link to="/">All databases</Link>
      </>
    );
  }

  const { database, backups, reports } = data;
  const { isSample } = database;
  // After a failed request the page may be out of date, so nothing can be started.
  const disabled = Boolean(action.busy) || jobRunning || loading || Boolean(error);

  let jobText = sawJob ? 'The job has ended. The result is below.' : '';
  if (backupRunning) jobText = 'A backup is running…';
  if (runningReport) jobText = `A ${KINDS[runningReport.kind].toLowerCase()} is running…`;

  const send = (label, path, options, done, extra) =>
    action.start({
      label,
      ...extra,
      run: () => api(path, options),
      done,
    });

  const backUp = () =>
    send('Starting a backup…', `/api/databases/${id}/backups`, { method: 'POST' }, () => null);

  // Tests and recoveries are followed on their report page.
  const openReport = ({ reportId }) => navigate(`/reports/${reportId}`);
  const test = (backup) =>
    send('Starting a test restore…', `/api/backups/${backup.id}/tests`, { method: 'POST' }, openReport);
  const recover = (backup) =>
    send('Starting the recovery…', `/api/backups/${backup.id}/recover`, { method: 'POST' }, openReport, {
      confirm: recoverWarning(database, backup),
    });

  const damage = (backup) =>
    send(
      'Making a damaged copy…',
      `/api/backups/${backup.id}/damaged-copy`,
      { method: 'POST' },
      () => 'Made a damaged copy with 320 orders cut out. Test it to see it fail.',
    );

  const deleteOrders = () =>
    send(
      'Deleting the orders…',
      '/api/sample/orders',
      { method: 'DELETE' },
      ({ deleted }) => `Deleted ${plural(deleted, 'order')}.`,
      { confirm: deleteOrdersWarning(database) },
    );

  const saveTargets = (targets) =>
    send(
      'Saving the targets…',
      `/api/databases/${id}`,
      { method: 'PATCH', body: targets },
      () => {
        setEditing(false);
        return 'The targets are saved.';
      },
      { retry: false },
    );

  const remove = () =>
    send(
      'Removing the entry…',
      `/api/databases/${id}`,
      { method: 'DELETE' },
      () => navigate('/'),
      { confirm: removeWarning(database, backups, reports) },
    );

  return (
    <>
      <p>
        <Link to="/">All databases</Link>
      </p>
      <div className="hero">
        <h1>{database.name}</h1>
        <StatusBadge status={database.status} />
        <p className="quiet">
          Database {database.databaseName}, owned by {database.owner}
        </p>
        <p>
          Targets: backup no older than {plural(database.maxBackupAgeHours, 'hour')}, restore within{' '}
          {plural(database.maxRestoreSeconds, 'second')}, tested every{' '}
          {plural(database.testEveryDays, 'day')}.
        </p>

        <div className="actions">
          <button type="button" disabled={disabled} onClick={backUp}>
            Back up now
          </button>
          {isSample && (
            <button type="button" className="danger" disabled={disabled} onClick={deleteOrders}>
              Delete live orders
            </button>
          )}
          <button type="button" ref={editButton} disabled={disabled} onClick={() => setEditing(true)}>
            Edit targets
          </button>
          <button type="button" className="danger" disabled={disabled} onClick={remove}>
            Remove entry
          </button>
        </div>
        {editing && (
          <TargetForm
            database={database}
            disabled={disabled}
            onSave={saveTargets}
            onCancel={() => {
              setEditing(false);
              editButton.current.focus();
            }}
          />
        )}
      </div>

      <p role="status" className="notice">
        {jobText}
      </p>
      <ActionStatus action={action} disabled={disabled} />
      {error && <ErrorMessage error={error} onRetry={reload} />}

      <section aria-labelledby="backups-heading">
        <h2 id="backups-heading">Backups</h2>
        <p className="quiet">
          The newest 5 are kept, plus the newest one that can be recovered. Older ones are deleted
          after a new backup.
        </p>
        {backups.length === 0 && <p className="empty">No backups yet. Back up now to start.</p>}
        <ul className="ledger stacked">
          {backups.map((backup) => (
            <Backup
              key={backup.id}
              backup={backup}
              isSample={isSample}
              disabled={disabled}
              onTest={() => test(backup)}
              onRecover={() => recover(backup)}
              onDamage={() => damage(backup)}
            />
          ))}
        </ul>
      </section>

      <section aria-labelledby="history-heading">
        <h2 id="history-heading">History</h2>
        {reports.length === 0 && <p className="empty">Nothing has been tested yet.</p>}
        <ul className="ledger stacked">
          {reports.map((report) => (
            <li key={report.id}>
              <ReportLink report={report} />
              <p className="quiet">
                {KINDS[report.kind]}, {formatDate(report.startedAt)}
                {report.isDamagedCopy && ', damaged copy'}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
