export default function ReportSummary({ report }) {
  return (
    <>
      <h1>{report.headline}</h1>
      {report.warning !== null && (
        <p className="warning">
          <strong>Warning:</strong> {report.warning}
        </p>
      )}
      <ul className="checks">
        {report.checks.map(({ name, passed, message }) => (
          <li key={name} className={passed ? 'passed' : 'failed'}>
            <strong>{passed ? 'Passed' : 'Failed'}</strong> <span>{name}</span>: {message}
          </li>
        ))}
      </ul>
    </>
  );
}
