import { Link } from 'react-router';
import { api } from '../api.js';
import ActionStatus from '../components/ActionStatus.jsx';
import ErrorMessage from '../components/ErrorMessage.jsx';
import RegisterForm, { DEFAULT_TARGETS } from '../components/RegisterForm.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { useAction } from '../useAction.js';
import { usePolling } from '../usePolling.js';
import { useTitle } from '../useTitle.js';

const SAMPLE = 'rr_demo_shop';
const RISKIEST_FIRST = ['Failing', 'Never tested', 'Overdue', 'Ready'];

async function load() {
  const [registered, unregistered] = await Promise.all([
    api('/api/databases'),
    api('/api/server-databases'),
  ]);
  return { databases: registered.databases, names: unregistered.databases };
}

// Nothing on this page waits for a job.
const once = () => true;

async function registerSample() {
  const entry = { name: 'Sample shop', owner: 'Demo', databaseName: SAMPLE, ...DEFAULT_TARGETS };
  try {
    await api('/api/databases', { method: 'POST', body: entry });
  } catch (error) {
    if (error.code !== 'ALREADY_REGISTERED') throw error;
  }
  return 'The sample shop is ready.';
}

const RESET_WARNING = {
  title: 'Reset the sample shop?',
  confirmLabel: 'Replace with new data',
  body: (
    <>
      <p>
        Everything in <strong>{SAMPLE}</strong> is replaced with the starting data: 50,000 orders,
        2,000 customers and 200 products. All changes made to it are lost.
      </p>
      <p>Other databases are not changed. Backups and reports are kept.</p>
    </>
  ),
};

function DatabaseList({ databases }) {
  const rank = (database) => RISKIEST_FIRST.indexOf(database.status);
  const sorted = [...databases].sort((a, b) => rank(a) - rank(b));
  return (
    <ul className="ledger" aria-label="Registered databases">
      {sorted.map(({ id, name, databaseName, owner, status }) => (
        <li key={id}>
          <div>
            <h3>
              <Link to={`/databases/${id}`}>{name}</Link>
            </h3>
            <p className="quiet">
              Database {databaseName}, owned by {owner}
            </p>
          </div>
          <StatusBadge status={status} />
        </li>
      ))}
    </ul>
  );
}

function Attention({ databases }) {
  const count = databases.filter((database) => database.status !== 'Ready').length;
  return (
    <div className={`tile ${count > 0 ? 'late-tile' : 'good-tile'}`}>
      <p className="figure">
        {count} of {databases.length}
      </p>
      <p>{count === 1 ? 'needs' : 'need'} attention</p>
    </div>
  );
}

export default function Dashboard() {
  const { data, error, loading, reload } = usePolling(load, once);
  const action = useAction(reload);
  useTitle('Databases');

  const disabled = Boolean(action.busy) || loading || Boolean(error);
  // Also ask if the database exists without being registered: creating would overwrite it.
  const registered = data?.databases.some((database) => database.databaseName === SAMPLE);
  const sampleExists = registered || data?.names.includes(SAMPLE);

  function sample() {
    const reset = Boolean(sampleExists);
    action.start({
      label: 'Creating the sample shop…',
      confirm: reset ? RESET_WARNING : undefined,
      // The page reloads after a failure, so its own button then knows whether to ask.
      retry: false,
      async run() {
        await api('/api/sample', { method: 'POST', body: { reset } });
        // The data is there now, so "Try again" must only register it.
        Object.assign(this, { run: registerSample, confirm: undefined, retry: true });
        return registerSample();
      },
    });
  }

  const register = (entry) =>
    action.start({
      label: 'Registering…',
      retry: false,
      run: async () => {
        await api('/api/databases', { method: 'POST', body: entry });
        return `${entry.name} is registered.`;
      },
    });

  return (
    <>
      <div className="tiles">
        <div className="hero wide">
          <h1>Your databases</h1>
          <p className="lead">A backup counts only after it has been restored and compared.</p>
        </div>
        {data?.databases.length > 0 && <Attention databases={data.databases} />}
      </div>
      <ActionStatus action={action} disabled={disabled} />
      {error && <ErrorMessage error={error} onRetry={reload} />}
      {!data && loading && <p role="status">Loading…</p>}
      {data && (
        <>
          {data.databases.length > 0 ? (
            <DatabaseList databases={data.databases} />
          ) : (
            <p className="empty">No databases are registered yet.</p>
          )}

          <div className="tiles">
            <section aria-labelledby="sample-heading">
              <h2 id="sample-heading">Sample shop</h2>
              <p>A made-up shop with 50,000 orders, safe to break and recover.</p>
              <button type="button" disabled={disabled} onClick={sample}>
                {sampleExists ? 'Reset sample shop' : 'Create sample shop'}
              </button>
            </section>

            <section className="wide" aria-labelledby="register-heading">
              <h2 id="register-heading">Register a database</h2>
              {/* A new key after each entry empties the form. */}
              <RegisterForm
                key={data.databases.length}
                databaseNames={data.names}
                disabled={disabled}
                onRegister={register}
              />
            </section>
          </div>
        </>
      )}
    </>
  );
}
