export default function ErrorMessage({ error, onRetry, disabled }) {
  return (
    <div className="error" role="alert">
      <p>{error.message}</p>
      {onRetry && (
        <button type="button" disabled={disabled} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
