// The parts of a test that only calculate. The browser demo uses them too, so nothing here may
// need Node or MongoDB.
import { compareFingerprints } from './compareService.js';
import { duration, quantity } from './verdict.js';

const MAX_EXAMPLES = 20;
const HOUR = 60 * 60 * 1000;

export const check = (name, passed, message) => ({ name, passed, message });

function compareCollection(name, expected = [], restored = []) {
  const { missing, extra, changed } = compareFingerprints(expected, restored);
  const first = (ids) => ids.slice(0, MAX_EXAMPLES);
  return {
    name,
    expected: expected.length,
    restored: restored.length,
    missing: missing.length,
    extra: extra.length,
    changed: changed.length,
    examples: { missing: first(missing), extra: first(extra), changed: first(changed) },
  };
}

// Returns the counts per collection and the records check.
export function compareRecords(expected, restored, unreadableLines) {
  const names = [...new Set([...expected.keys(), ...restored.keys()])].sort();
  const collections = names.map((name) =>
    compareCollection(name, expected.get(name), restored.get(name)));
  const total = (kind) => collections.reduce((sum, row) => sum + row[kind], 0);
  const [missing, extra, changed] = ['missing', 'extra', 'changed'].map(total);

  // The counts cannot show these: an empty collection has no documents to miss.
  const problems = [];
  const notRestored = names.filter((name) => !restored.has(name));
  const notExpected = names.filter((name) => !expected.has(name));
  if (notRestored.length > 0) problems.push(`Collections not restored: ${notRestored.join(', ')}.`);
  if (notExpected.length > 0) problems.push(`Collections not expected: ${notExpected.join(', ')}.`);
  if (unreadableLines > 0) {
    problems.push(`${quantity(unreadableLines, 'line')} of the backup file could not be restored.`);
  }

  const counts = `${[
    `${missing.toLocaleString('en-US')} missing`,
    `${extra.toLocaleString('en-US')} extra`,
    `${changed.toLocaleString('en-US')} changed`,
  ].join(', ')}.`;
  const passed = missing + extra + changed === 0 && problems.length === 0;
  return { collections, records: check('records', passed, [counts, ...problems].join(' ')) };
}

export function checkCoverage({ skipped }) {
  if (skipped.length === 0) return check('coverage', true, 'No collections were skipped.');
  const list = skipped.map(({ name, reason }) => `${name}: ${reason}`).join(' ');
  return check('coverage', false, `${quantity(skipped.length, 'collection')} not backed up. ${list}`);
}

const limitText = (passed, limit, unit) =>
  `${passed ? 'within' : 'over'} the limit of ${quantity(limit, unit, 3)}.`;

export function checkAge(report, backup, { maxBackupAgeHours }) {
  const hours = (report.startedAt - backup.startedAt) / HOUR;
  if (hours < 0) {
    return check(
      'backup age',
      false,
      'The backup is dated after the start of this test, so its age is unknown. ' +
        "Check this computer's clock, then make a new backup.",
    );
  }
  const passed = hours <= maxBackupAgeHours;
  const limit = limitText(passed, maxBackupAgeHours, 'hour');
  return check('backup age', passed, `The backup was ${duration(hours, 'hour', 1)} old, ${limit}`);
}

export function checkRestoreTime(seconds, { maxRestoreSeconds }) {
  const passed = seconds <= maxRestoreSeconds;
  const limit = limitText(passed, maxRestoreSeconds, 'second');
  return check('restore time', passed, `Restoring took ${quantity(seconds, 'second', 3)}, ${limit}`);
}
