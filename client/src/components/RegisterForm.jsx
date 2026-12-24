export const TARGETS = [
  ['maxBackupAgeHours', 'Oldest backup allowed (hours)'],
  ['maxRestoreSeconds', 'Longest restore allowed (seconds)'],
  ['testEveryDays', 'Test at least every (days)'],
];

export const DEFAULT_TARGETS = { maxBackupAgeHours: 24, maxRestoreSeconds: 60, testEveryDays: 7 };

// The server wants JSON numbers, not the text of an input.
export const readTargets = (form) =>
  Object.fromEntries(TARGETS.map(([field]) => [field, Number(form.get(field))]));

export function TargetFields({ values, focusFirst = false }) {
  return TARGETS.map(([field, label], index) => (
    <label key={field}>
      {label}
      <input
        name={field}
        type="number"
        min="0.01"
        step="any"
        required
        defaultValue={values[field]}
        autoFocus={focusFirst && index === 0}
      />
    </label>
  ));
}

export default function RegisterForm({ databaseNames, disabled, onRegister }) {
  function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onRegister({
      name: form.get('name'),
      owner: form.get('owner'),
      databaseName: form.get('databaseName'),
      ...readTargets(form),
    });
  }

  if (databaseNames.length === 0) {
    return <p>There is no other database on this server to register.</p>;
  }

  return (
    <form onSubmit={submit}>
      <label>
        Database
        <select name="databaseName">
          {databaseNames.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label>
        Name
        <input name="name" required maxLength={100} />
      </label>
      <label>
        Owner
        <input name="owner" required maxLength={100} />
      </label>
      <TargetFields values={DEFAULT_TARGETS} />
      <button type="submit" disabled={disabled}>
        Register database
      </button>
    </form>
  );
}
