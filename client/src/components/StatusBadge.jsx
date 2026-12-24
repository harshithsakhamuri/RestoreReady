const MARKS = {
  Ready: ['✓', 'passed'],
  Failing: ['✕', 'failed'],
  Overdue: ['!', 'late'],
  'Never tested': ['?', 'open'],
};

export default function StatusBadge({ status }) {
  const [mark, tone] = MARKS[status];
  return (
    <span className={`badge ${tone}`}>
      <span aria-hidden="true">{mark}</span> <span>{status}</span>
    </span>
  );
}
