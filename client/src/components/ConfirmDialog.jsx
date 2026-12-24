import { useEffect, useId, useRef } from 'react';

// Shown while it is rendered. The browser keeps the keyboard inside a modal dialog.
export default function ConfirmDialog({ title, confirmLabel, onConfirm, onCancel, children }) {
  const ref = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      opener?.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      // Esc. The open check ignores the close event of a dialog that was opened again.
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) onCancel();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
      <div className="actions">
        {/* Cancel comes first, so showModal() focuses it and Enter does no harm. */}
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
