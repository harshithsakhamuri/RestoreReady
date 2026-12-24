import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateStatus } from '../src/services/calculateStatus.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = new Date('2026-12-24T12:00:00.000Z');
const ago = (milliseconds) => new Date(now.getTime() - milliseconds);

// A database that is ready. Each test changes only what it is about.
const status = (changes) =>
  calculateStatus({
    latestTest: { verdict: 'passed' },
    lastPassedAt: ago(DAY),
    newestBackupAt: ago(HOUR),
    maxBackupAgeHours: 24,
    testEveryDays: 7,
    now,
    ...changes,
  });

test('a recent pass and a recent backup are Ready', () => {
  assert.equal(status({}), 'Ready');
});

test('no finished test is Never tested', () => {
  assert.equal(status({ latestTest: null, lastPassedAt: null }), 'Never tested');
});

test('a failed test or one that stopped with an error is Failing', () => {
  assert.equal(status({ latestTest: { verdict: 'failed' } }), 'Failing');
  assert.equal(status({ latestTest: { verdict: 'error' } }), 'Failing');
  assert.equal(status({ latestTest: { verdict: 'failed' }, lastPassedAt: null }), 'Failing');
});

test('a last pass exactly on the limit is not overdue, one millisecond more is', () => {
  assert.equal(status({ lastPassedAt: ago(7 * DAY) }), 'Ready');
  assert.equal(status({ lastPassedAt: ago(7 * DAY + 1) }), 'Overdue');
});

test('a newest backup exactly on the limit is not overdue, one millisecond more is', () => {
  assert.equal(status({ newestBackupAt: ago(24 * HOUR) }), 'Ready');
  assert.equal(status({ newestBackupAt: ago(24 * HOUR + 1) }), 'Overdue');
});

test('limits can be parts of an hour or a day', () => {
  assert.equal(status({ maxBackupAgeHours: 0.5, newestBackupAt: ago(HOUR) }), 'Overdue');
  assert.equal(status({ testEveryDays: 0.5, lastPassedAt: ago(DAY) }), 'Overdue');
});

test('a missing date is Overdue, never Ready', () => {
  assert.equal(status({ newestBackupAt: null }), 'Overdue');
  assert.equal(status({ lastPassedAt: null }), 'Overdue');
});

test('the first status that matches wins', () => {
  const old = { lastPassedAt: ago(100 * DAY), newestBackupAt: ago(100 * DAY) };
  assert.equal(status({ ...old, latestTest: null }), 'Never tested');
  assert.equal(status({ ...old, latestTest: { verdict: 'failed' } }), 'Failing');
  assert.equal(status(old), 'Overdue');
});

test('a date in the future is Overdue, never Ready', () => {
  assert.equal(status({ lastPassedAt: ago(-1) }), 'Overdue');
  assert.equal(status({ newestBackupAt: ago(-1) }), 'Overdue');
  assert.equal(status({ lastPassedAt: ago(-365 * DAY) }), 'Overdue');
});

test('a date exactly now is Ready', () => {
  assert.equal(status({ lastPassedAt: now, newestBackupAt: now }), 'Ready');
});
