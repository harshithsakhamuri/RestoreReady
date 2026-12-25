import { useSyncExternalStore } from 'react';
import { STEPS } from './demoServer.js';

const PROJECT = 'https://github.com/harshithsakhamuri/RestoreReady';

const WHAT_TO_DO = {
  sample: <>Choose <strong>Create sample shop</strong>.</>,
  backup: <>Open <strong>Sample shop</strong>, then choose <strong>Back up now</strong>.</>,
  passed: <>Choose <strong>Test restore</strong> to prove that the backup works.</>,
  damaged: (
    <>
      Go <strong>back to the database</strong> and choose <strong>Make a damaged copy</strong>. It
      loses 320 orders.
    </>
  ),
  failed: <>Choose <strong>Test restore</strong> on the damaged copy. Is the loss found?</>,
  deleted: (
    <>
      Go <strong>back to the database</strong>, choose <strong>Delete live orders</strong> and
      confirm.
    </>
  ),
  recovered: <>Disaster! Choose <strong>Recover</strong> on the good backup and confirm.</>,
};

// Says what this page is and which click comes next.
export default function DemoGuide({ server }) {
  const done = useSyncExternalStore(server.subscribe, server.getDone);
  const next = STEPS.findIndex((step) => !done.has(step));
  return (
    <>
      <aside className="demo-guide" aria-label="Demo guide">
        <p role="status">
          {next === -1 ? (
            <>
              <span className="demo-step">All {STEPS.length} steps done</span> The loss was found and
              the shop is back.
            </>
          ) : (
            <>
              <span className="demo-step">
                Step {next + 1} of {STEPS.length}
              </span>{' '}
              {WHAT_TO_DO[STEPS[next]]}
            </>
          )}
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          Start over
        </button>
      </aside>
      <p className="demo-note">
        This is a demo with made-up data. It has no server and no MongoDB: everything happens in this
        browser tab and is gone after a reload. <a href={PROJECT}>The real app is on GitHub</a>.
      </p>
    </>
  );
}
