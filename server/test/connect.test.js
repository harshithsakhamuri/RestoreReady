import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { APP_DB } from '../src/config.js';
import { connect, disconnect, getDbState, prepareAgain } from '../src/db/connect.js';
import { startTestDb } from './helpers.js';

async function waitUntilReady() {
  for (let i = 0; i < 500 && !getDbState().ready; i += 1) await sleep(10);
  assert.equal(getDbState().ready, true);
}

const savedUri = process.env.MONGODB_URI;
let testDb;

after(async () => {
  await disconnect();
  await testDb?.stop();
  if (savedUri === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = savedUri;
});

test('before connecting, the message says it is still connecting', () => {
  const state = getDbState();
  assert.equal(state.ready, false);
  assert.match(state.message, /Still connecting.*MONGODB_URI/s);
  assert.doesNotMatch(state.message, /Windows|Smart App Control/);
});

test('an unreachable MONGODB_URI gives advice without the URI or password', async () => {
  const printed = [];
  const original = console.error;
  console.error = (...args) => printed.push(args.join(' '));
  try {
    process.env.MONGODB_URI = 'mongodb://someone:s3cret@127.0.0.1:1/?serverSelectionTimeoutMS=300';
    await connect();
  } finally {
    console.error = original;
  }
  const { ready, message } = getDbState();
  assert.equal(ready, false);
  assert.match(message, /MONGODB_URI/);
  assert.match(message, /running/);
  assert.doesNotMatch(message + printed.join(), /s3cret|ECONNREFUSED|someone/);
  assert.deepEqual(printed, [message]);
});

test('the state follows the connection', async () => {
  // startTestDb compares with the real MONGODB_URI, so put it back first.
  if (savedUri === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = savedUri;
  testDb = await startTestDb();
  process.env.MONGODB_URI = testDb.uri;
  assert.equal(await connect(), undefined);
  assert.deepEqual(getDbState(), { ready: true, message: null });

  mongoose.connection.emit('disconnected');
  assert.equal(getDbState().ready, false);
  assert.match(getDbState().message, /lost/);

  mongoose.connection.emit('reconnected');
  assert.deepEqual(getDbState(), { ready: true, message: null });
});

test('work before the app is ready happens after connecting, and while still not ready', async () => {
  await disconnect();
  process.env.MONGODB_URI = testDb.uri;
  let seen;
  await connect({
    beforeReady: async () => {
      seen = { connected: mongoose.connection.readyState === 1, ready: getDbState().ready };
    },
  });
  assert.deepEqual(seen, { connected: true, ready: false });
  assert.equal(getDbState().ready, true);
});

test('a reconnection during that work does not make the app ready too early', async () => {
  await disconnect();
  let readyDuringWork;
  await connect({
    beforeReady: async () => {
      mongoose.connection.emit('disconnected');
      mongoose.connection.emit('reconnected');
      readyDuringWork = getDbState().ready;
    },
  });
  assert.equal(readyDuringWork, false);
  assert.equal(getDbState().ready, true);
});

test('after a lost connection the work runs again before the app is ready', async () => {
  await disconnect();
  let runs = 0;
  await connect({ beforeReady: async () => { runs += 1; } });
  mongoose.connection.emit('disconnected');
  mongoose.connection.emit('reconnected');
  assert.equal(getDbState().ready, false);
  await waitUntilReady();
  assert.equal(runs, 2);
});

test('work that MongoDB stopped is tried again, and the app is not ready before it succeeds', async () => {
  await disconnect();
  const readyDuringWork = [];
  await connect({
    beforeReady: async () => {
      readyDuringWork.push(getDbState().ready);
      if (readyDuringWork.length < 3) throw new mongoose.mongo.MongoNetworkError('lost');
    },
  });
  assert.deepEqual(readyDuringWork, [false, false, false]);
  assert.equal(getDbState().ready, true);
});

test('work that fails for another reason does not keep the app unavailable', async (t) => {
  const { mock } = t.mock.method(console, 'error', () => {});
  await disconnect();
  let runs = 0;
  await connect({ beforeReady: async () => { runs += 1; throw new Error('secret'); } });
  assert.equal(runs, 1);
  assert.equal(getDbState().ready, true);
  assert.doesNotMatch(mock.calls.flatMap((call) => call.arguments).join(' '), /secret/);
});

test('work that is asked for while it already runs is done once more', async () => {
  await disconnect();
  let runs = 0;
  await connect({
    beforeReady: async () => {
      runs += 1;
      if (runs === 1) prepareAgain();
    },
  });
  assert.equal(runs, 2);
  assert.equal(getDbState().ready, true);
});

test('reads always go to the primary, even if the address asks for a secondary', async () => {
  await disconnect();
  const uri = new URL(testDb.uri);
  uri.pathname = '/';
  uri.search = '?readPreference=secondary&readPreferenceTags=dc:east&maxStalenessSeconds=120';
  process.env.MONGODB_URI = uri.href;
  await connect();
  assert.equal(getDbState().ready, true);
  const db = mongoose.connection.getClient().db('any');
  assert.deepEqual(await db.collection('orders').find().toArray(), []);
  for (const source of [db, db.collection('orders'), mongoose.connection.db]) {
    assert.equal(source.readPreference.mode, 'primary');
  }
});

test('connecting does not create the app database, which would block the next test run', async () => {
  const { databases } = await testDb.client.db('admin').command({ listDatabases: 1, nameOnly: true });
  assert.equal(databases.some((d) => d.name === APP_DB), false);
});
