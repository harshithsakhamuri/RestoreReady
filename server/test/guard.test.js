import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  SAMPLE_DB,
  SAMPLE_MARKER,
  assertWritable,
  assertWritableDb,
  claimSampleDb,
  dropTempDb,
  getSampleDb,
  getTempDb,
  isSelectable,
  isTempName,
  tempNameFor,
} from '../src/safety/guard.js';
import { startTestDb } from './helpers.js';

const HEX = 'abcdef0123456789abcdef01';
const TEMP = `rr_tmp_${HEX}`;
const PROBE = 'rr_guard_test';

// Names a server can hold, so each can really exist while the drop is refused.
const UNSAFE_NAMES = [
  'shop',
  'rr_tmp_',
  'rr_tmp_123',
  `rr_tmp_${HEX.toUpperCase()}`,
  `${TEMP}0`,
  `x${TEMP}`,
  `${TEMP}\n`,
  'admin',
  SAMPLE_DB,
];
const NOT_NAMES = [undefined, null, '', 5, {}, [TEMP], { toString: () => TEMP }];

let testDb;
let client;

async function databaseNames() {
  const { databases } = await client.db('admin').admin().listDatabases({ nameOnly: true });
  return databases.map((d) => d.name);
}

before(async () => {
  testDb = await startTestDb();
  client = testDb.client;
});

// The test server is only for tests, so a sample left by a crashed run can go.
beforeEach(() => client.db(SAMPLE_DB).dropDatabase());

after(async () => {
  await client?.db(SAMPLE_DB).dropDatabase();
  await testDb?.stop();
});

test('only rr_tmp_ and 24 lowercase hex characters is a temporary name', () => {
  assert.equal(isTempName(TEMP), true);
  for (const name of [...UNSAFE_NAMES, ...NOT_NAMES]) {
    assert.equal(isTempName(name), false, JSON.stringify(name));
  }
});

test('tempNameFor accepts a report ID and refuses anything else', () => {
  const id = new mongoose.mongo.ObjectId();
  assert.equal(tempNameFor(id), `rr_tmp_${id.toHexString()}`);
  assert.equal(tempNameFor(HEX), TEMP);
  for (const bad of [undefined, null, '', '123', `${HEX}\n`, HEX.toUpperCase()]) {
    assert.throws(() => tempNameFor(bad), { code: 'DATABASE_NOT_WRITABLE' });
    assert.throws(() => getTempDb(client, bad), { code: 'DATABASE_NOT_WRITABLE' });
  }
});

test('assertWritable allows only temporary databases and the sample', () => {
  assertWritable(TEMP);
  assertWritable(SAMPLE_DB);
  const refused = [...UNSAFE_NAMES.filter((n) => n !== SAMPLE_DB), ...NOT_NAMES, 'restoreready'];
  for (const name of refused) {
    assert.throws(() => assertWritable(name), { status: 403, code: 'DATABASE_NOT_WRITABLE' });
  }
});

test('system, app and temporary databases cannot be selected', () => {
  for (const name of ['admin', 'local', 'config', 'restoreready', TEMP, '', undefined]) {
    assert.equal(isSelectable(name), false, String(name));
  }
  assert.equal(isSelectable('shop'), true);
  assert.equal(isSelectable(SAMPLE_DB), true);
});

for (const name of UNSAFE_NAMES) {
  test(`dropTempDb refuses ${JSON.stringify(name)} and the database still exists`, async () => {
    // admin always exists, so it needs no test data. A database that was already here is kept.
    const create = !(await databaseNames()).includes(name);
    const db = client.db(name);
    try {
      if (create) await db.collection(PROBE).insertOne({ _id: 1 });
      await assert.rejects(dropTempDb(client, name), { code: 'DATABASE_NOT_WRITABLE' });
      assert.ok((await databaseNames()).includes(name));
      if (create) assert.equal(await db.collection(PROBE).countDocuments(), 1);
    } finally {
      if (create) await db.dropDatabase();
    }
  });
}

test('dropTempDb refuses values that are not text, even if they turn into a safe name', async () => {
  const temp = getTempDb(client, HEX);
  await temp.collection(PROBE).insertOne({ _id: 1 });
  try {
    for (const name of NOT_NAMES) {
      await assert.rejects(dropTempDb(client, name), { code: 'DATABASE_NOT_WRITABLE' });
    }
    assert.ok((await databaseNames()).includes(TEMP));
  } finally {
    await temp.dropDatabase();
  }
});

test('dropTempDb drops the temporary database and no other', async () => {
  const other = getTempDb(client, HEX.replace('a', 'b'));
  try {
    await other.collection(PROBE).insertOne({ _id: 1 });
    await getTempDb(client, HEX).collection(PROBE).insertOne({ _id: 1 });
    await dropTempDb(client, TEMP);
    const names = await databaseNames();
    assert.ok(!names.includes(TEMP));
    assert.ok(names.includes(other.databaseName));
  } finally {
    await other.dropDatabase();
  }
});

test('an unmarked sample database is refused and unchanged', async () => {
  const db = client.db(SAMPLE_DB);
  await db.collection('orders').insertOne({ _id: 1, total: 5 });
  await assert.rejects(claimSampleDb(client), { status: 409, code: 'SAMPLE_NOT_OURS' });
  await assert.rejects(getSampleDb(client), { status: 409, code: 'SAMPLE_NOT_OURS' });
  const collections = await db.listCollections().toArray();
  assert.deepEqual(collections.map((c) => c.name), ['orders']);
  assert.deepEqual(await db.collection('orders').find().toArray(), [{ _id: 1, total: 5 }]);
});

test('a sample database holding only an empty or special collection is not ours', async () => {
  const special = {
    empty: {},
    aView: { viewOn: 'nothing', pipeline: [] },
    series: { timeseries: { timeField: 'at' } },
    capped: { capped: true, size: 4096 },
  };
  const db = client.db(SAMPLE_DB);
  for (const [name, options] of Object.entries(special)) {
    await db.createCollection(name, options);
    await assert.rejects(claimSampleDb(client), { code: 'SAMPLE_NOT_OURS' }, name);
    await db.dropDatabase();
  }
});

test('an empty sample database is claimed and stays ours', async () => {
  await assert.rejects(getSampleDb(client), { status: 404, code: 'SAMPLE_MISSING' });
  const db = await claimSampleDb(client);
  assert.equal(db.databaseName, SAMPLE_DB);
  assert.deepEqual(
    (await db.listCollections().toArray()).map((c) => c.name),
    [SAMPLE_MARKER],
  );
  await db.collection('orders').insertOne({ _id: 1 });
  assert.equal((await claimSampleDb(client)).databaseName, SAMPLE_DB);
  assert.equal((await getSampleDb(client)).databaseName, SAMPLE_DB);
  assert.equal(await db.collection('orders').countDocuments(), 1);
});

test('claims at the same moment all succeed', async () => {
  const claims = await Promise.all(Array.from({ length: 5 }, () => claimSampleDb(client)));
  assert.equal(claims.length, 5);
  await getSampleDb(client);
});

test('assertWritableDb needs a temporary database, or the sample with our marker', async () => {
  const sample = client.db(SAMPLE_DB);
  await assertWritableDb(getTempDb(client, HEX));
  await assert.rejects(assertWritableDb(client.db('shop')), { code: 'DATABASE_NOT_WRITABLE' });
  await assert.rejects(assertWritableDb(sample), { code: 'SAMPLE_MISSING' });
  await sample.createCollection('orders');
  await assert.rejects(assertWritableDb(sample), { code: 'SAMPLE_NOT_OURS' });
  await sample.createCollection(SAMPLE_MARKER);
  await assertWritableDb(sample);
});

test('a claim gives up if another program used the name at the same moment', async (t) => {
  const { createCollection } = mongoose.mongo.Db.prototype;
  t.mock.method(mongoose.mongo.Db.prototype, 'createCollection', async function create(...args) {
    await this.collection('orders').insertOne({ _id: 1 });
    return createCollection.apply(this, args);
  });
  await assert.rejects(claimSampleDb(client), { status: 409, code: 'SAMPLE_NOT_OURS' });
  const db = client.db(SAMPLE_DB);
  assert.deepEqual((await db.listCollections().toArray()).map((c) => c.name), ['orders']);
  assert.equal(await db.collection('orders').countDocuments(), 1);
});
