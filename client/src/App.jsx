import { useCallback, useEffect, useState } from 'react';
import { getHealth } from './api.js';

const TITLES = {
  connected: 'Connected',
  unavailable: 'Database not ready',
  unreachable: 'Server unreachable',
};

export default function App() {
  const [health, setHealth] = useState({ status: 'loading' });

  const check = useCallback(async () => {
    setHealth({ status: 'loading' });
    setHealth(await getHealth());
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const { status, message } = health;

  return (
    <main>
      <h1>RestoreReady</h1>
      <p className="lead">Proves a MongoDB backup works by restoring it.</p>

      {status === 'loading' ? (
        <p role="status">Checking the server…</p>
      ) : (
        <section className={`panel ${status}`} role={status === 'connected' ? 'status' : 'alert'}>
          <h2>{TITLES[status]}</h2>
          {status === 'connected' && <p>The server can reach MongoDB.</p>}
          {status === 'unavailable' && <p>{message}</p>}
          {status === 'unreachable' && (
            <p>Start the app with npm run dev and look for errors in the terminal.</p>
          )}
          <button type="button" onClick={check}>
            Check again
          </button>
        </section>
      )}
    </main>
  );
}
