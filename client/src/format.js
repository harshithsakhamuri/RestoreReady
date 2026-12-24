export const formatNumber = (number) => number.toLocaleString('en-GB');

export const formatDate = (date) =>
  new Date(date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const plural = (number, word) => `${formatNumber(number)} ${word}${number === 1 ? '' : 's'}`;

export const KINDS = { test: 'Test restore', recovery: 'Recovery' };

// The headline of a report, or what to say when it has none.
export function reportTitle({ kind, status, headline }) {
  if (status === 'running') return `${KINDS[kind]} running`;
  if (status === 'interrupted') return `${KINDS[kind]} interrupted`;
  if (status === 'error') return `${KINDS[kind]} could not finish`;
  return headline;
}

// 'passed', 'failed' or 'open', for colour. The words always carry the meaning.
export function reportTone({ status, verdict }) {
  if (status === 'error' || verdict === 'failed') return 'failed';
  return verdict === 'passed' ? 'passed' : 'open';
}
