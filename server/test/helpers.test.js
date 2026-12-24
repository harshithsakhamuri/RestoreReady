import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestDb } from './helpers.js';

test('refuses a test server that is also the development server', async () => {
  const saved = { dev: process.env.MONGODB_URI, test: process.env.TEST_MONGODB_URI };
  const dev = 'mongodb://127.0.0.1:27017';
  const same = [
    dev,
    'mongodb://127.0.0.1:27017/',
    'mongodb://localhost:27017',
    'mongodb://LOCALHOST',
    'mongodb://[::1]:27017/other?directConnection=true',
    'mongodb://someone:secret@127.0.0.1:27017',
  ];
  try {
    process.env.MONGODB_URI = dev;
    for (const uri of same) {
      process.env.TEST_MONGODB_URI = uri;
      await assert.rejects(startTestDb(), /same server as MONGODB_URI/, uri);
    }
  } finally {
    for (const [name, value] of [['MONGODB_URI', saved.dev], ['TEST_MONGODB_URI', saved.test]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// The database is only pretended: a real one, left by a stopped run, would block every later run.
test('refuses a server that holds the app database', async (t) => {
  t.mock.method(mongoose.mongo.Db.prototype, 'command', async () => ({
    databases: [{ name: 'admin' }, { name: 'restoreready' }],
  }));
  const close = t.mock.method(mongoose.mongo.MongoClient.prototype, 'close');
  await assert.rejects(startTestDb(), /restoreready.*development server.*TEST_MONGODB_URI/s);
  assert.equal(close.mock.callCount(), 1);
});
