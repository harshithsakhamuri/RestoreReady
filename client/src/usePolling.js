import { useEffect, useState } from 'react';

// A 4xx answer will not change by asking again. Anything else might.
const worthRetrying = (error) => !(error.status >= 400 && error.status < 500);

// Calls load() and repeats it every ms until isDone(data) is true.
// load and isDone must keep the same identity between renders (useCallback or outside a component).
export function usePolling(load, isDone, ms = 1000) {
  const [round, setRound] = useState(0);
  const [state, setState] = useState({ data: null, error: null, loading: true });

  useEffect(() => {
    // Set by the cleanup, so a late answer for an old page is thrown away.
    let stopped = false;
    let timer;
    let last = null;

    async function ask() {
      try {
        const data = await load();
        if (stopped) return;
        last = data;
        setState({ data, error: null, loading: false });
        if (!isDone(data)) timer = setTimeout(ask, ms);
      } catch (error) {
        if (stopped) return;
        setState((old) => ({ data: old.data, error, loading: false }));
        // A job we know is running must not be forgotten because of one failed request.
        if (last && !isDone(last) && worthRetrying(error)) timer = setTimeout(ask, ms);
      }
    }

    ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [load, isDone, ms, round]);

  function reload() {
    // loading is set here, not in the effect, so buttons never flicker back on in between.
    setState((old) => ({ ...old, loading: true }));
    setRound((number) => number + 1);
  }

  return { ...state, reload };
}
