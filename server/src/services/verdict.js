// These four prove the data. The other two compare a good restore with the user's targets.
const DATA_CHECKS = ['file', 'records', 'indexes', 'coverage'];
const TARGET_CHECKS = ['backup age', 'restore time'];
export const CHECK_NAMES = [...DATA_CHECKS, ...TARGET_CHECKS];

const DIFFERENCES = ['missing', 'extra', 'changed'];

// For failures without a list of documents. The first that applies is used.
const DATA_HEADLINES = {
  file: 'The backup files are missing or have changed.',
  records: 'The records could not be proven.',
  indexes: 'The indexes do not match the backup.',
  coverage: 'Some collections were not backed up.',
};

const format = (number, digits = 0) =>
  number.toLocaleString('en-US', { maximumFractionDigits: digits });

// quantity(1, 'hour') is "1 hour", quantity(2000, 'hour') is "2,000 hours".
export function quantity(number, word, digits = 0) {
  const text = format(number, digits);
  return `${text} ${word}${text === '1' ? '' : 's'}`;
}

export const duration = (number, unit, digits) =>
  number < 1 ? `less than 1 ${unit}` : quantity(number, unit, digits);

// Turns "orderItems" into "order item". Returns null unless removing the last "s" clearly gives
// the singular, so "categories", "status" and "inventory" are not turned into wrong words.
function singular(collection) {
  const words = collection.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase();
  const isSimplePlural = /^[a-z][a-z ]+s$/.test(words) && !/(ie|[sxzov]e|[cs]he|[aiosu ])s$/.test(words);
  return isSimplePlural ? words.slice(0, -1) : null;
}

// "50,000 orders", or "50,000 documents in inventory".
function countIn(collection, number) {
  const word = singular(collection);
  return word ? quantity(number, word) : `${quantity(number, 'document')} in ${collection}`;
}

const differencesIn = (row) => row.missing + row.extra + row.changed;
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

function differencesHeadline(collections) {
  const affected = collections.filter((row) => differencesIn(row) > 0);
  const total = sum(affected.map(differencesIn));
  const kinds = DIFFERENCES.filter((kind) => affected.some((row) => row[kind] > 0));
  const what = new Intl.ListFormat('en-GB', { type: 'disjunction' }).format(kinds);
  if (affected.length === 1) {
    return `${countIn(affected[0].name, total)} ${total === 1 ? 'is' : 'are'} ${what}.`;
  }
  return `${quantity(total, 'document')} are ${what} across ${affected.length} collections.`;
}

function targetHeadline(failed) {
  const problems = [];
  if (failed.includes('restore time')) problems.push('too slowly');
  if (failed.includes('backup age')) problems.push('the backup is too old');
  return `All data recovered, but ${problems.join(', and ')}.`;
}

function passHeadline(collections, restoreSeconds) {
  const total = sum(collections.map((row) => row.expected));
  const filled = collections.filter((row) => row.expected > 0);
  const largest = filled.reduce((a, b) => (b.expected > a.expected ? b : a));
  const start = `Recoverable in ${duration(restoreSeconds, 'second')}.`;
  if (total === 1) return `${start} The only ${countIn(largest.name, 1).slice(2)} matches.`;
  if (filled.length === 1) return `${start} All ${countIn(largest.name, total)} match.`;
  return (
    `${start} All ${quantity(total, 'document')} match, ` +
    `including ${countIn(largest.name, largest.expected)}.`
  );
}

// A check that is absent counts as failed.
const failedChecks = (checks) =>
  CHECK_NAMES.filter((name) => !checks.some((check) => check.name === name && check.passed === true));

export function buildVerdict({ checks, collections, restoreSeconds }) {
  const failed = failedChecks(checks);
  if (collections.some((row) => differencesIn(row) > 0)) {
    return { verdict: 'failed', headline: differencesHeadline(collections) };
  }
  const dataFailure = DATA_CHECKS.find((name) => failed.includes(name));
  if (dataFailure) return { verdict: 'failed', headline: DATA_HEADLINES[dataFailure] };

  // Only now, so damage is never shown as an empty backup.
  if (collections.every((row) => row.expected === 0)) {
    return {
      verdict: 'nothing_to_prove',
      headline: 'Nothing to prove. This backup has no documents.',
    };
  }
  if (failed.length > 0) return { verdict: 'failed', headline: targetHeadline(failed) };
  return { verdict: 'passed', headline: passHeadline(collections, restoreSeconds) };
}

// Expects the latest test report of a backup, or null if it has none.
export function canRecover(report) {
  const isProof =
    report?.kind === 'test' &&
    report.status === 'finished' &&
    ['passed', 'failed'].includes(report.verdict) &&
    !report.isDamagedCopy;
  const failed = isProof ? failedChecks(report.checks) : [];
  if (!isProof || DATA_CHECKS.some((name) => failed.includes(name))) {
    return { allowed: false, warning: null };
  }
  const warnings = report.checks.filter((check) => failed.includes(check.name));
  return { allowed: true, warning: warnings.map((check) => check.message).join(' ') || null };
}
