import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, truncate, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import {
  dataFile,
  fingerprintFile,
  readFingerprints,
  readLines,
  verifyFiles,
  writeLines,
} from '../src/services/backupFiles.js';
import { createBackup, fingerprintDatabase } from '../src/services/backupService.js';
import { buildIndexes, compareIndexes, readAllIndexes } from '../src/services/indexService.js';
import { restoreDocuments } from '../src/services/restoreService.js';
import { SAMPLE_DB, dropTempDb, getTempDb } from '../src/safety/guard.js';
import { startTestDb } from './helpers.js';

const {
  Binary, BSONRegExp, Code, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp,
  UUID,
} = mongoose.mongo.BSON;
const SOURCE = 'rr_restore_test';
const newId = () => new ObjectId().toHexString();

let testDb;
let client;
let source;
let target;
let folder;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rr-restore-test-'));
  process.env.BACKUPS_PATH = folder;
  testDb = await startTestDb();
  client = testDb.client;
  source = client.db(SOURCE);
  target = getTempDb(client, newId());
});

beforeEach(async () => {
  await source.dropDatabase();
  await dropTempDb(client, target.databaseName);
});

after(async () => {
  await source?.dropDatabase();
  if (target) await dropTempDb(client, target.databaseName);
  await testDb?.stop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

async function backUp() {
  const _id = newId();
  return { _id, ...(await createBackup({ client, databaseName: SOURCE, backupId: _id })) };
}
const restore = (backup) => restoreDocuments({ db: target, backupId: backup._id });

// Random text, so the zipped file is large enough to damage in the middle.
const fillOrders = (count) =>
  source.collection('orders').insertMany(
    Array.from({ length: count }, (_, n) => ({ _id: n, text: new ObjectId().toHexString() + Math.random() })),
  );

test('every type has the same fingerprint after a restore', async () => {
  await source.collection('types').insertOne({
    _id: new ObjectId(),
    double: new Double(5),
    int: new Int32(5),
    long: Long.fromString('9007199254740993'),
    smallLong: Long.fromNumber(5),
    decimal: Decimal128.fromString('1.10'),
    nan: new Double(NaN),
    minusZero: new Double(-0),
    beforeEpoch: new Date('1901-02-03T04:05:06.789Z'),
    objectId: new ObjectId(),
    uuid: new UUID(),
    binary: new Binary(Buffer.from([0, 1, 255])),
    regex: new BSONRegExp('^a/b', 'im'),
    timestamp: new Timestamp({ t: 4000000000, i: 2 }),
    min: new MinKey(),
    max: new MaxKey(),
    code: new Code('return 1'),
    nothing: null,
    nested: [[new Double(1), [new Int32(1)]], { deep: [{}] }],
    emptyObject: {},
    'dotted.name': 1,
  });
  const ids = [new Double(5), '5', new ObjectId(), { b: new Double(1), a: 1 }, null];
  await source.collection('ids').insertMany(ids.map((_id) => ({ _id })));

  const backup = await backUp();
  const { unreadableLines, milliseconds } = await restore(backup);
  assert.equal(unreadableLines, 0);
  assert.ok(milliseconds >= 0);
  const restored = await fingerprintDatabase(target);
  assert.deepEqual(restored, await fingerprintDatabase(source));
  assert.deepEqual(restored, await readFingerprints(backup._id));
});

test('more documents than one batch, in several collections, all come back', async () => {
  await fillOrders(2500);
  await source.collection('second').insertMany([{ _id: 1 }, { _id: 2 }]);
  const backup = await backUp();
  await restore(backup);
  assert.deepEqual(await fingerprintDatabase(target), await readFingerprints(backup._id));
});

test('collections come back with their indexes, even when empty', async () => {
  const empty = source.collection('empty');
  await empty.createIndex({ email: 1 }, { unique: true });
  await empty.createIndex({ b: 1, a: -1 });
  await empty.createIndex({ at: 1 }, { expireAfterSeconds: 60 });
  await empty.createIndex({ n: new Double(1) }, {
    name: 'partial',
    partialFilterExpression: { n: { $gt: Long.fromNumber(5) } },
  });
  await empty.createIndex({ shop: 1, title: 'text', body: 'text' }, { weights: { title: 5 } });
  await empty.createIndex({ c: 1 }, { collation: { locale: 'en', strength: 2 }, sparse: true });
  await empty.createIndex({ '$**': 1 }, { wildcardProjection: { secret: 0 } });
  await empty.createIndex({ place: '2dsphere' });
  await source.createCollection('no_indexes');

  const { indexes } = await restore(await backUp());
  const { failures, milliseconds } = await buildIndexes(target, indexes);
  assert.deepEqual(failures, []);
  assert.ok(milliseconds >= 0);
  const restored = await readAllIndexes(target);
  assert.deepEqual([...restored.keys()].sort(), ['empty', 'no_indexes']);
  assert.equal(restored.get('empty').length, 9);
  assert.deepEqual(compareIndexes(indexes, restored), []);
  assert.deepEqual(compareIndexes(await readAllIndexes(source), restored), []);
});

test('index differences are described, and harmless ones are ignored', () => {
  const compare = (one, two) => compareIndexes(new Map([['c', [one]]]), new Map([['c', [two]]]));
  const base = { v: new Int32(2), key: { a: 1, b: 1 }, name: 'x', expireAfterSeconds: new Int32(60) };

  assert.deepEqual(compare(base, { ...base, v: new Int32(1) }), []);
  assert.deepEqual(compare(base, { ...base, expireAfterSeconds: new Double(60) }), []);
  for (const other of [
    { ...base, key: { b: 1, a: 1 } },
    { ...base, key: { a: 1, b: -1 } },
    { ...base, expireAfterSeconds: 61 },
    { ...base, unique: true },
  ]) {
    assert.deepEqual(compare(base, other), ['c: index "x" is different.']);
  }
  assert.deepEqual(compare(base, { ...base, name: 'y' }), [
    'c: index "x" is missing.',
    'c: index "y" was not in the backup.',
  ]);
});

test('a collection without index information on one side is a difference', () => {
  const one = new Map([['c', []]]);
  assert.equal(compareIndexes(one, new Map()).length, 1);
  assert.equal(compareIndexes(new Map(), one).length, 1);
});

test('an index that cannot be built is reported without document contents', async () => {
  await target.collection('people').insertMany([{ email: 'same-text' }, { email: 'same-text' }]);
  const indexes = new Map([['people', [
    { key: { email: 1 }, name: 'email', unique: true },
    { key: { email: 1 }, name: 'nonsense', madeUpOption: 1 },
    { key: { other: 1 }, name: 'fine' },
  ]]]);
  const { failures } = await buildIndexes(target, indexes);
  assert.deepEqual(failures.map((f) => [f.collection, f.name]), [['people', 'email'], ['people', 'nonsense']]);
  assert.doesNotMatch(JSON.stringify(failures), /same-text/);
  const built = (await readAllIndexes(target)).get('people').map((i) => i.name);
  assert.deepEqual(built.sort(), ['_id_', 'fine']);
});

test('a data file cut to half its bytes gives its readable part', async () => {
  await source.collection('orders').createIndex({ text: 1 });
  await fillOrders(3000);
  const backup = await backUp();
  const path = dataFile(backup._id);
  await truncate(path, Math.floor((await stat(path)).size / 2));

  assert.equal((await verifyFiles(backup)).ok, false);
  const { indexes, unreadableLines } = await restore(backup);
  const restored = (await fingerprintDatabase(target)).get('orders');
  assert.ok(restored.length > 1000 && restored.length < 3000, `${restored.length} restored`);
  assert.equal(unreadableLines, 1);
  assert.equal(indexes.get('orders').length, 2);

  // Everything before the cut is unchanged.
  const expected = (await readFingerprints(backup._id)).get('orders');
  assert.deepEqual(restored, expected.slice(0, restored.length));
});

test('damaged bytes in the middle do not throw, even in a small file', async () => {
  for (const count of [300, 5000]) {
    await source.dropDatabase();
    await dropTempDb(client, target.databaseName);
    await fillOrders(count);
    const backup = await backUp();
    const bytes = await readFile(dataFile(backup._id));
    // 0xff is not a valid block start, so unzipping stops with an error soon after it.
    bytes.fill(0xff, Math.floor(bytes.length / 2), Math.floor(bytes.length / 2) + 200);
    await writeFile(dataFile(backup._id), bytes);

    assert.equal((await verifyFiles(backup)).ok, false);
    const { unreadableLines } = await restore(backup);
    assert.ok(unreadableLines > 0);
    const restored = (await fingerprintDatabase(target)).get('orders') ?? [];
    assert.ok(restored.length < count);
    if (count === 5000) assert.ok(restored.length > 0);
  }
});

test('a missing, empty or unzippable data file restores nothing and does not throw', async () => {
  await fillOrders(3);
  const backup = await backUp();
  const path = dataFile(backup._id);
  await writeFile(path, 'not a gzip file');
  assert.equal((await restore(backup)).unreadableLines, 1);
  await writeFile(path, '');
  assert.equal((await restore(backup)).indexes.size, 0);
  await unlink(path);
  assert.equal((await restore(backup)).unreadableLines, 1);
  assert.equal((await fingerprintDatabase(target)).size, 0);
});

test('odd lines are counted and the good ones are restored', async () => {
  await fillOrders(1);
  const backup = await backUp();
  const good = await Array.fromAsync(readLines(dataFile(backup._id)));
  const bad = [
    '',
    'null',
    '[]',
    '{"collection":"orders"}',
    '{"collection":5,"doc":{"_id":1}}',
    '{"collection":"","doc":{"_id":1}}',
    '{"collection":"a$b","doc":{"_id":1}}',
    '{"collection":"system.views","doc":{"_id":"x"}}',
    '{"collection":"rr_sample_marker","doc":{"_id":1}}',
    '{"collection":"orders","doc":[1]}',
    '{"collection":"orders","doc":{"$oid":"0123456789abcdef01234567"}}',
    '{"collection":"orders","doc":{"noId":1}}',
    '{"collection":"orders","doc":{"_id":[1]}}',
    '{"collection":"orders","doc":{"_id":9,"a\\u0000b":1}}',
    '{"collection":"orders","doc":{"_id":{"$oid":"hello"}}}',
    '{"collection":"orders","indexes":[5]}',
    '{"collection":"orders","indexes":[{"name":"x"}]}',
    good[1], // the same document twice
  ];
  const path = dataFile(backup._id);
  await unlink(path);
  await writeLines(path, [...good, ...bad, '{"collection":"orders","doc":{"_id":"after"}}']);

  const { unreadableLines, indexes } = await restore(backup);
  assert.equal(unreadableLines, bad.length);
  assert.deepEqual([...indexes.keys()], ['orders']);
  const restored = await fingerprintDatabase(target);
  assert.deepEqual([...restored.keys()], ['orders']);
  assert.deepEqual(restored.get('orders').map((d) => d.id), ['{"$numberInt":"0"}', '"after"']);
});

test('a MongoDB failure during a restore is not reported as file damage', async () => {
  await fillOrders(3);
  const backup = await backUp();
  const failure = new mongoose.mongo.MongoServerError({ message: 'disk full', code: 14031 });
  const failing = {
    databaseName: target.databaseName,
    createCollection: async () => {},
    collection: () => ({ insertMany: async () => { throw failure; } }),
  };
  await assert.rejects(restoreDocuments({ db: failing, backupId: backup._id }), /disk full/);
});

test('a damaged fingerprint file fails clearly', async () => {
  await fillOrders(500);
  const backup = await backUp();
  const path = fingerprintFile(backup._id);
  const whole = await readFile(path);
  const isDamaged = { status: 422, code: 'FINGERPRINTS_DAMAGED' };

  for (const length of [0, 5, Math.floor(whole.length / 2), whole.length - 1]) {
    await writeFile(path, whole.subarray(0, length));
    await assert.rejects(readFingerprints(backup._id), isDamaged, `${length} bytes`);
  }
  const changed = Buffer.from(whole);
  changed[Math.floor(whole.length / 2)] ^= 0xff;
  await writeFile(path, changed);
  await assert.rejects(readFingerprints(backup._id), isDamaged);

  for (const line of ['null', '{"collection":"a","id":"1"}', '{"id":"1","fingerprint":"x"}']) {
    await unlink(path);
    await writeLines(path, [line]);
    await assert.rejects(readFingerprints(backup._id), isDamaged, line);
  }
  await unlink(path);
  await assert.rejects(readFingerprints(backup._id), { ...isDamaged, message: /missing/ });
});

test('only our own databases can be written to', async () => {
  await fillOrders(3);
  const backup = await backUp();
  const shop = client.db('shop');
  const refused = { status: 403, code: 'DATABASE_NOT_WRITABLE' };
  await assert.rejects(restoreDocuments({ db: shop, backupId: backup._id }), refused);
  const indexes = new Map([['orders', [{ key: { a: 1 }, name: 'a' }]]]);
  await assert.rejects(buildIndexes(shop, indexes), refused);
  assert.deepEqual(await shop.listCollections().toArray(), []);
});

test('the source is the same after a backup and a restore', async () => {
  await fillOrders(20);
  const documents = await fingerprintDatabase(source);
  const indexes = await readAllIndexes(source);
  const restored = await restore(await backUp());
  await buildIndexes(target, restored.indexes);
  assert.deepEqual(await fingerprintDatabase(source), documents);
  assert.deepEqual(await readAllIndexes(source), indexes);
});

test('a sample shop that is not ours cannot be written to', async () => {
  await fillOrders(3);
  const backup = await backUp();
  const sample = client.db(SAMPLE_DB);
  await sample.dropDatabase();
  try {
    await sample.collection('orders').insertOne({ _id: 'theirs' });
    const documents = await fingerprintDatabase(sample);
    const refused = { status: 409, code: 'SAMPLE_NOT_OURS' };
    await assert.rejects(restoreDocuments({ db: sample, backupId: backup._id }), refused);
    const indexes = new Map([['orders', [{ key: { a: 1 }, name: 'a' }]]]);
    await assert.rejects(buildIndexes(sample, indexes), refused);
    assert.deepEqual(await fingerprintDatabase(sample), documents);
    assert.equal((await readAllIndexes(sample)).get('orders').length, 1);
  } finally {
    await sample.dropDatabase();
  }
});
