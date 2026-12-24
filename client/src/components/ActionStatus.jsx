import { useEffect, useRef } from 'react';
import ConfirmDialog from './ConfirmDialog.jsx';
import ErrorMessage from './ErrorMessage.jsx';

// What the last action is doing or did, and its confirmation dialog.
export default function ActionStatus({ action, disabled }) {
  const ref = useRef(null);
  const { busy, notice, error, asking } = action;

  // The button that was used is now disabled or gone, so bring the keyboard here.
  useEffect(() => {
    if (!busy && !notice && !error) return;
    const focused = document.activeElement;
    if (focused === document.body || focused?.disabled) ref.current.focus();
  }, [busy, notice, error]);

  return (
    <>
      <div ref={ref} tabIndex={-1}>
        <p role="status" className="notice">
          {busy ?? notice}
        </p>
        {error && <ErrorMessage error={error} onRetry={action.retry} disabled={disabled} />}
      </div>
      {asking && (
        <ConfirmDialog {...asking.confirm} onConfirm={action.confirm} onCancel={action.cancel}>
          {asking.confirm.body}
        </ConfirmDialog>
      )}
    </>
  );
}
