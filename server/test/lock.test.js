import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireLock } from '../src/safety/lock.js';

test('a second operation on the same database is refused until release', () => {
  const release = acquireLock('shop');
  assert.throws(() => acquireLock('shop'), { status: 409, code: 'DATABASE_BUSY', message: /shop/ });
  release();
  acquireLock('shop')();
});

test('two databases do not block each other', () => {
  const releaseShop = acquireLock('shop');
  const releaseBlog = acquireLock('blog');
  releaseShop();
  assert.throws(() => acquireLock('blog'), { code: 'DATABASE_BUSY' });
  releaseBlog();
});

test('releasing twice does not free a lock that someone else now holds', () => {
  const first = acquireLock('shop');
  first();
  const second = acquireLock('shop');
  first();
  assert.throws(() => acquireLock('shop'), { code: 'DATABASE_BUSY' });
  second();
});
