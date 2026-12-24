import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { decodeLine, encodeLine, fingerprint, idOf } from '../src/services/fingerprint.js';

const { BSON } = mongoose.mongo;
const {
  Binary, BSONRegExp, BSONSymbol, Code, Decimal128, Double, EJSON, Int32, Long, MaxKey, MinKey,
  ObjectId, Timestamp, UUID,
} = BSON;

// Raw bytes of a document, as MongoDB would send them.
const raw = (doc) => BSON.serialize(doc);
const throughFile = (bytes) => raw(decodeLine(encodeLine('things', bytes)).doc);

const wideDocument = {
  _id: new ObjectId('0123456789abcdef01234567'),
  wholeDouble: new Double(5),
  int: new Int32(5),
  long: Long.fromString('9007199254740993'),
  smallLong: Long.fromNumber(5),
  decimal: Decimal128.fromString('1.10'),
  nan: new Double(NaN),
  infinity: new Double(-Infinity),
  minusZero: new Double(-0),
  fraction: new Double(0.1),
  beforeEpoch: new Date('1901-02-03T04:05:06.789Z'),
  after9999: new Date('+012026-01-01T00:00:00.000Z'),
  uuid: new UUID('00112233-4455-4677-8899-aabbccddeeff'),
  binary: new Binary(Buffer.from([0, 1, 255])),
  customBinary: new Binary(Buffer.from([7]), 128),
  regex: new BSONRegExp('^a/b', 'imx'),
  timestamp: new Timestamp({ t: 4000000000, i: 2 }),
  min: new MinKey(),
  max: new MaxKey(),
  code: new Code('return 1'),
  scopedCode: new Code('return x', { x: new Double(1) }),
  symbol: new BSONSymbol('s'),
  yes: true,
  nothing: null,
  text: 'line one\nline two \u2028 é 😀',
  nested: [[new Double(1), [new Int32(1)]], { deep: [{}] }],
  emptyObject: {},
  emptyArray: [],
};

test('the fingerprint is the SHA-256 of the bytes', () => {
  assert.equal(
    fingerprint(Buffer.from('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('the same document matches', () => {
  assert.equal(fingerprint(raw({ a: 1, b: 'x' })), fingerprint(raw({ a: 1, b: 'x' })));
});

test('a changed value, field order or number type gives another fingerprint', () => {
  const pairs = [
    [{ a: 1 }, { a: 2 }],
    [{ a: 1, b: 2 }, { b: 2, a: 1 }],
    [{ a: new Int32(5) }, { a: new Double(5) }],
  ];
  for (const [one, two] of pairs) {
    assert.notEqual(fingerprint(raw(one)), fingerprint(raw(two)));
  }
});

test('every type survives the backup line', () => {
  // One field at a time first, so a failure names the type.
  for (const [name, value] of Object.entries(wideDocument)) {
    const bytes = raw({ [name]: value });
    assert.equal(fingerprint(throughFile(bytes)), fingerprint(bytes), name);
  }
  const bytes = raw(wideDocument);
  assert.equal(fingerprint(throughFile(bytes)), fingerprint(bytes));
});

test('a document inside a larger buffer is read correctly', () => {
  const bytes = raw(wideDocument);
  const slice = Buffer.concat([Buffer.alloc(9, 1), bytes, Buffer.alloc(9, 1)])
    .subarray(9, 9 + bytes.length);
  assert.equal(fingerprint(slice), fingerprint(bytes));
  assert.equal(encodeLine('things', slice), encodeLine('things', bytes));
});

test('a document that loses its form in the file never matches', () => {
  // A Map keeps the order b, 2, 1. A plain object would move the numbers first.
  const numberNames = raw(new Map([['b', 1], ['2', 1], ['1', 1]]));
  const lookAlike = raw({ a: { $oid: '0123456789abcdef01234567' } });
  for (const bytes of [numberNames, lookAlike]) {
    assert.notEqual(fingerprint(throughFile(bytes)), fingerprint(bytes));
  }
});

test('a line is one line and names its collection', () => {
  const line = encodeLine('order "lines"', raw({ text: 'a\nb' }));
  assert.doesNotMatch(line, /\n/);
  assert.deepEqual(decodeLine(line), { collection: 'order "lines"', doc: { text: 'a\nb' } });
});

test('an index line keeps its types', () => {
  const indexes = [
    { v: new Int32(2), key: { at: new Double(1) }, name: 'at', expireAfterSeconds: new Int32(60) },
    { v: new Int32(2), key: { a: new Int32(-1) }, name: 'a', partialFilterExpression: { n: { $gt: Long.fromNumber(5) } } },
  ];
  const line = EJSON.stringify({ collection: 'things', indexes }, { relaxed: false });
  const decoded = decodeLine(line);
  assert.equal(decoded.collection, 'things');
  assert.deepEqual(raw({ indexes: decoded.indexes }), raw({ indexes }));
});

test('a line that was cut off throws', () => {
  const line = encodeLine('things', raw(wideDocument));
  assert.throws(() => decodeLine(line.slice(0, line.length / 2)));
});

test('idOf separates IDs by type and value', () => {
  const ids = [new ObjectId('0123456789abcdef01234567'), '0123456789abcdef01234567', new Int32(5),
    new Double(5), '5', { a: new Int32(1) }];
  assert.equal(idOf({ _id: ids[0], other: 1 }), '{"$oid":"0123456789abcdef01234567"}');
  assert.equal(idOf({ _id: ids[3] }), '{"$numberDouble":"5.0"}');
  assert.equal(new Set(ids.map((_id) => idOf({ _id }))).size, ids.length);
});
