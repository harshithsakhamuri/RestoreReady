const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// A missing date or a date later than now counts as too old, so neither can lead to Ready.
const isTooOld = (date, limit, now) => date === null || date > now || now - date > limit;

// Gives the status of one database. The first rule that matches wins.
export function calculateStatus({
  latestTest,
  lastPassedAt,
  newestBackupAt,
  maxBackupAgeHours,
  testEveryDays,
  now,
}) {
  if (latestTest === null) return 'Never tested';
  if (latestTest.verdict !== 'passed') return 'Failing';
  if (isTooOld(lastPassedAt, testEveryDays * DAY, now)) return 'Overdue';
  if (isTooOld(newestBackupAt, maxBackupAgeHours * HOUR, now)) return 'Overdue';
  return 'Ready';
}
