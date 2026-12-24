import { useEffect, useRef, useState } from 'react';

const IDLE = { busy: null, notice: null, error: null, failed: null };

// Runs one change at a time. An action is { label, run, confirm, retry }:
// confirm opens a dialog first. What run() returns is the message saying what the server did, unless
// done() is given: it gets that result, and is called only if the user is still on the page.
export function useAction(reload) {
  const [state, setState] = useState(IDLE);
  const [asking, setAsking] = useState(null);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(action) {
    // State updates too late to stop a double click.
    if (running.current) return;
    running.current = true;
    setState({ ...IDLE, busy: action.label });
    let answer;
    let failure;
    try {
      answer = await action.run();
    } catch (error) {
      failure = { error, failed: action };
    }
    running.current = false;
    if (!mounted.current) return;
    if (failure) {
      setState({ ...IDLE, ...failure });
    } else {
      const notice = action.done ? action.done(answer) : answer;
      setState({ ...IDLE, notice: notice ?? null });
    }
    // Also after a failure: the server may show something new, such as a running job.
    reload();
  }

  function start(action) {
    if (action.confirm) setAsking(action);
    else run(action);
  }

  return {
    ...state,
    asking,
    start,
    cancel: () => setAsking(null),
    confirm: () => {
      setAsking(null);
      run(asking);
    },
    // Through start(), so a destructive action asks again. Forms retry with their own button.
    retry: state.failed && state.failed.retry !== false ? () => start(state.failed) : undefined,
  };
}
