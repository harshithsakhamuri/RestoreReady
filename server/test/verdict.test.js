import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVerdict, canRecover, CHECK_NAMES } from '../src/services/verdict.js';

// All six checks pass, except the named ones.
const checks = (...failed) =>
  CHECK_NAMES.map((name) => ({ name, passed: !failed.includes(name), message: `About ${name}.` }));

const row = (name, expected, differences = {}) => ({
  name, expected, restored: expected, missing: 0, extra: 0, changed: 0, ...differences,
});
const shop = [row('customers', 2000), row('orders', 50000), row('products', 200)];

const verdictOf = (collections, failed = [], restoreSeconds = 14) =>
  buildVerdict({ checks: checks(...failed), collections, restoreSeconds });
const headlineOf = (...args) => verdictOf(...args).headline;

test('the six checks have a fixed order', () => {
  assert.deepEqual(CHECK_NAMES, [
    'file', 'records', 'indexes', 'coverage', 'backup age', 'restore time',
  ]);
});

test('a pass names the time, the total and the largest collection', () => {
  assert.deepEqual(verdictOf(shop), {
    verdict: 'passed',
    headline: 'Recoverable in 14 seconds. All 52,200 documents match, including 50,000 orders.',
  });
});

test('a pass reads well for small numbers', () => {
  assert.equal(
    headlineOf([row('orders', 3), row('empty', 0)], [], 0.2),
    'Recoverable in less than 1 second. All 3 orders match.',
  );
  assert.equal(headlineOf([row('orders', 1)], [], 1), 'Recoverable in 1 second. The only order matches.');
  assert.equal(
    headlineOf([row('orders', 1), row('users', 1)], [], 1.4),
    'Recoverable in 1 second. All 2 documents match, including 1 order.',
  );
});

test('differences in one collection use its name', () => {
  const failed = ['file', 'records'];
  const one = (name, differences) => headlineOf([...shop, row(name, 400, differences)], failed);
  assert.deepEqual(verdictOf([row('orders', 50000, { missing: 320 })], failed), {
    verdict: 'failed',
    headline: '320 orders are missing.',
  });
  assert.equal(one('orders', { missing: 1 }), '1 order is missing.');
  assert.equal(one('orders', { missing: 1200 }), '1,200 orders are missing.');
  assert.equal(one('orders', { extra: 2 }), '2 orders are extra.');
  assert.equal(one('orders', { changed: 1 }), '1 order is changed.');
  assert.equal(one('orders', { missing: 2, changed: 3 }), '5 orders are missing or changed.');
  assert.equal(
    one('orders', { missing: 1, extra: 1, changed: 1 }),
    '3 orders are missing, extra or changed.',
  );
});

test('a collection name becomes a word only if it is a simple plural', () => {
  const missing = (name, count) => headlineOf([row(name, 9, { missing: count })], ['records']);
  assert.equal(missing('orderItems', 2), '2 order items are missing.');
  assert.equal(missing('order_items', 1), '1 order item is missing.');
  assert.equal(missing('Invoices', 1), '1 invoice is missing.');
  for (const name of ['inventory', 'categories', 'addresses', 'status', 'logs.2026', 's', '__s']) {
    assert.equal(missing(name, 2), `2 documents in ${name} are missing.`);
    assert.equal(missing(name, 1), `1 document in ${name} is missing.`);
  }
});

test('differences in several collections are added up', () => {
  const collections = [row('orders', 50000, { missing: 320 }), row('users', 10, { missing: 5 })];
  assert.equal(headlineOf(collections, ['records']), '325 documents are missing across 2 collections.');
  collections[1] = row('users', 10, { changed: 5 });
  assert.equal(
    headlineOf(collections, ['records']),
    '325 documents are missing or changed across 2 collections.',
  );
});

test('a failed target says that the data is fine', () => {
  assert.deepEqual(verdictOf(shop, ['restore time']), {
    verdict: 'failed',
    headline: 'All data recovered, but too slowly.',
  });
  assert.equal(headlineOf(shop, ['backup age']), 'All data recovered, but the backup is too old.');
  assert.equal(
    headlineOf(shop, ['backup age', 'restore time']),
    'All data recovered, but too slowly, and the backup is too old.',
  );
});

test('other failures have their own headline, the most serious first', () => {
  assert.equal(headlineOf(shop, ['file', 'records']), 'The backup files are missing or have changed.');
  assert.equal(headlineOf(shop, ['records', 'indexes']), 'The records could not be proven.');
  assert.equal(headlineOf(shop, ['indexes', 'coverage']), 'The indexes do not match the backup.');
  assert.equal(headlineOf(shop, ['coverage', 'backup age']), 'Some collections were not backed up.');
});

test('a backup without documents has nothing to prove', () => {
  const nothing = {
    verdict: 'nothing_to_prove',
    headline: 'Nothing to prove. This backup has no documents.',
  };
  assert.deepEqual(verdictOf([]), nothing);
  assert.deepEqual(verdictOf([row('orders', 0)]), nothing);
  assert.deepEqual(verdictOf([], ['backup age', 'restore time']), nothing);
});

test('damage is never shown as nothing to prove', () => {
  for (const name of ['file', 'records', 'indexes', 'coverage']) {
    assert.equal(verdictOf([], [name]).verdict, 'failed', name);
  }
  assert.equal(verdictOf([row('orders', 0, { extra: 1 })]).verdict, 'failed');
});

test('anything unknown is not a pass', () => {
  for (const name of CHECK_NAMES) {
    const others = checks().filter((check) => check.name !== name);
    const { verdict } = buildVerdict({ checks: others, collections: shop, restoreSeconds: 1 });
    assert.equal(verdict, 'failed', name);
  }
  // The checks say everything is fine, but the counts do not.
  assert.equal(verdictOf([row('orders', 5, { changed: 1 })]).verdict, 'failed');
});

const report = (failed = [], changes = {}) => ({
  kind: 'test',
  status: 'finished',
  verdict: failed.length > 0 ? 'failed' : 'passed',
  isDamagedCopy: false,
  checks: checks(...failed),
  ...changes,
});
const refused = { allowed: false, warning: null };

test('a passed test allows Recover without a warning', () => {
  assert.deepEqual(canRecover(report()), { allowed: true, warning: null });
});

test('a failed target allows Recover with a warning', () => {
  assert.deepEqual(canRecover(report(['backup age'])), { allowed: true, warning: 'About backup age.' });
  assert.deepEqual(canRecover(report(['restore time'])), { allowed: true, warning: 'About restore time.' });
  assert.equal(
    canRecover(report(['backup age', 'restore time'])).warning,
    'About backup age. About restore time.',
  );
});

test('a failed or absent data check refuses Recover', () => {
  for (const name of ['file', 'records', 'indexes', 'coverage']) {
    assert.deepEqual(canRecover(report([name])), refused, name);
    const others = checks().filter((check) => check.name !== name);
    assert.deepEqual(canRecover(report([], { checks: others })), refused, name);
  }
});

test('only a finished test of a real backup allows Recover', () => {
  assert.deepEqual(canRecover(null), refused);
  assert.deepEqual(canRecover(undefined), refused);
  for (const changes of [
    { status: 'running' },
    { status: 'error' },
    { status: 'interrupted' },
    { kind: 'recovery' },
    { isDamagedCopy: true },
    { verdict: 'nothing_to_prove' },
    { verdict: null },
  ]) {
    assert.deepEqual(canRecover(report([], changes)), refused, JSON.stringify(changes));
  }
});
