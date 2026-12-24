import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareFingerprints } from '../src/services/compareService.js';

const entry = (id, fingerprint = `print-${id}`) => ({ id, fingerprint });
const expected = () => [entry('a'), entry('b'), entry('c')];

test('identical lists pass', () => {
  assert.deepEqual(compareFingerprints(expected(), expected()), {
    missing: [],
    extra: [],
    changed: [],
    passed: true,
  });
});

test('a missing document is reported by its ID', () => {
  assert.deepEqual(compareFingerprints(expected(), [entry('a'), entry('c')]), {
    missing: ['b'],
    extra: [],
    changed: [],
    passed: false,
  });
});

test('an extra document is reported by its ID', () => {
  assert.deepEqual(compareFingerprints(expected(), [...expected(), entry('d')]), {
    missing: [],
    extra: ['d'],
    changed: [],
    passed: false,
  });
});

test('a changed document is reported by its ID', () => {
  const restored = [entry('a'), entry('b', 'another-print'), entry('c')];
  assert.deepEqual(compareFingerprints(expected(), restored), {
    missing: [],
    extra: [],
    changed: ['b'],
    passed: false,
  });
});

test('all three differences are found together', () => {
  const restored = [entry('b', 'another-print'), entry('c'), entry('d')];
  assert.deepEqual(compareFingerprints(expected(), restored), {
    missing: ['a'],
    extra: ['d'],
    changed: ['b'],
    passed: false,
  });
});

test('order does not matter, and the lists are not changed', () => {
  const first = expected();
  const second = expected().reverse();
  assert.equal(compareFingerprints(first, second).passed, true);
  assert.deepEqual(first, expected());
  assert.deepEqual(second, expected().reverse());
});

test('two empty lists pass', () => {
  assert.equal(compareFingerprints([], []).passed, true);
});

test('one empty list means everything is missing or extra', () => {
  assert.deepEqual(compareFingerprints(expected(), []).missing, ['a', 'b', 'c']);
  assert.deepEqual(compareFingerprints([], expected()).extra, ['a', 'b', 'c']);
});

test('a duplicate ID in either list throws', () => {
  const duplicated = [...expected(), entry('a')];
  assert.throws(() => compareFingerprints(duplicated, expected()), Error);
  assert.throws(() => compareFingerprints(expected(), duplicated), Error);
});

test('200,000 documents are compared in under 2 seconds', () => {
  const many = Array.from({ length: 200_000 }, (_, i) => entry(`id-${i}`));
  const start = performance.now();
  const result = compareFingerprints(many, [...many].reverse());
  assert.ok(performance.now() - start < 2000);
  assert.equal(result.passed, true);
});
