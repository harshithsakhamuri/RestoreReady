import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startLocalMongo } from '../src/db/localMongo.js';

async function withDir(run) {
  const root = await mkdtemp(path.join(tmpdir(), 'rr-local-'));
  try {
    await run(path.join(root, 'data', 'mongo'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const fakeServer = (stops = []) => ({
  getUri: () => 'mongodb://127.0.0.1:1/',
  stop: async (options) => stops.push(options),
});

test('a blocked mongod gives plain advice instead of the raw error', () =>
  withDir(async (dbPath) => {
    const create = async () => {
      throw new Error('spawn UNKNOWN');
    };
    await assert.rejects(startLocalMongo({ create, dbPath, retryMs: 0 }), (error) => {
      assert.match(error.message, /Smart App Control/);
      assert.match(error.message, /MONGODB_URI/);
      assert.doesNotMatch(error.message, /spawn UNKNOWN/);
      return true;
    });
  }));

test('it retries while an old MongoDB still holds the folder', () =>
  withDir(async (dbPath) => {
    let calls = 0;
    const stops = [];
    const create = async (options) => {
      calls += 1;
      if (calls <= 2) throw new Error('DBPathInUse: Unable to lock the lock file');
      assert.equal(options.instance.dbPath, dbPath);
      assert.equal(options.instance.storageEngine, 'wiredTiger');
      assert.equal(options.binary.version, '9.0.9');
      assert.ok((await stat(dbPath)).isDirectory());
      return fakeServer(stops);
    };
    const mongo = await startLocalMongo({ create, dbPath });
    assert.equal(calls, 3);
    assert.equal(mongo.uri, 'mongodb://127.0.0.1:1/');
    await mongo.stop();
    assert.deepEqual(stops, [{ doCleanup: false }]);
  }));

test('it gives up after retryMs and says the folder is in use', () =>
  withDir(async (dbPath) => {
    const create = async () => {
      throw new Error('DBPathInUse');
    };
    await assert.rejects(startLocalMongo({ create, dbPath, retryMs: 50 }), /still using.*MONGODB_URI/s);
  }));
