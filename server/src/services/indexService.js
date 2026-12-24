import mongoose from 'mongoose';
import { assertWritable } from '../safety/guard.js';
import { listCollections } from './collections.js';
import { decodeLine, encodeLine } from './fingerprint.js';

const { BSON, MongoServerError } = mongoose.mongo;
const { EJSON } = BSON;

// MongoDB makes this index itself, for every collection.
const isIdIndex = (index) => index.name === '_id_';

// Returns null if an index would change on its way through the file. JavaScript moves number-like
// field names to the front, and in an index the order of the fields matters.
export async function readIndexes(db, collection) {
  const rawIndexes = await db.collection(collection).listIndexes({ raw: true }).toArray();
  const indexes = [];
  for (const raw of rawIndexes) {
    const index = decodeLine(encodeLine(collection, raw)).doc;
    if (!raw.equals(BSON.serialize(index))) return null;
    indexes.push(index);
  }
  return indexes;
}

export async function readAllIndexes(db) {
  const all = new Map();
  const { included } = await listCollections(db);
  for (const name of included) all.set(name, (await readIndexes(db, name)) ?? []);
  return all;
}

// MongoDB's own messages can contain values from documents, and reports may not.
const failureMessage = ({ code, codeName }) =>
  code === 11000
    ? 'Two or more documents have the same value, but this index allows each value once.'
    : `MongoDB could not build this index (${codeName ?? code}).`;

export async function buildIndexes(db, indexes) {
  assertWritable(db.databaseName);
  const failures = [];
  const start = performance.now();
  for (const [collection, list] of indexes) {
    for (const index of list) {
      if (isIdIndex(index)) continue;
      const { v, ...spec } = index;
      try {
        // The command takes the index exactly as MongoDB listed it. The driver's createIndex
        // would drop options it does not know, and does not accept a listed text index.
        await db.command({ createIndexes: collection, indexes: [spec] });
      } catch (error) {
        // A lost connection says nothing about the index.
        if (!(error instanceof MongoServerError)) throw error;
        failures.push({ collection, name: index.name, message: failureMessage(error) });
      }
    }
  }
  return { failures, milliseconds: Math.round(performance.now() - start) };
}

// Options are sorted, and 60 equals 60.0 there. Inside the key, both order and values count.
function describe({ v, ...index }) {
  const parts = Object.keys(index).sort().map((name) => {
    const value = index[name];
    const isNumber = ['Int32', 'Double', 'Long'].includes(value?._bsontype);
    return [name, isNumber ? Number(value.toString()) : value];
  });
  return EJSON.stringify(parts, { relaxed: false });
}

const byName = (indexes) =>
  new Map(indexes.filter((i) => !isIdIndex(i)).map((index) => [index.name, describe(index)]));

export function compareIndexes(expected, actual) {
  const differences = [];
  for (const collection of new Set([...expected.keys(), ...actual.keys()])) {
    if (!actual.has(collection)) {
      differences.push(`${collection}: the collection was not restored.`);
      continue;
    }
    // Happens when the line that lists the indexes was damaged.
    if (!expected.has(collection)) {
      differences.push(`${collection}: the backup does not say which indexes it had.`);
      continue;
    }
    const before = byName(expected.get(collection));
    const after = byName(actual.get(collection));
    for (const [name, description] of before) {
      if (!after.has(name)) differences.push(`${collection}: index "${name}" is missing.`);
      else if (after.get(name) !== description) differences.push(`${collection}: index "${name}" is different.`);
    }
    for (const name of after.keys()) {
      if (!before.has(name)) differences.push(`${collection}: index "${name}" was not in the backup.`);
    }
  }
  return differences;
}
