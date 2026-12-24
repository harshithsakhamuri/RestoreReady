import mongoose from 'mongoose';
import { assertWritable } from '../safety/guard.js';
import { dataFile, readLines } from './backupFiles.js';
import { isUserCollection } from './collections.js';
import { decodeLine } from './fingerprint.js';

const { BSON, MongoBulkWriteError } = mongoose.mongo;

const BATCH_DOCUMENTS = 1000;
// Large documents must not add up to the whole database in memory.
const BATCH_BYTES = 16 * 1024 * 1024;

// MongoDB's codes for "this document cannot be stored": wrong value, forbidden field name, wrong
// _id, too large, duplicate. Every other code is a real failure of the server.
const BAD_DOCUMENT_CODES = [2, 52, 53, 10334, 11000];

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

const isIndex = (value) =>
  isPlainObject(value) && typeof value.name === 'string' && isPlainObject(value.key);

// Returns null for a line that is not exactly what a backup writes.
function parseLine(line) {
  try {
    const { collection, indexes, doc } = decodeLine(line);
    if (!isUserCollection(collection)) return null;
    // Serializing also throws on field names that MongoDB cannot hold.
    if (Array.isArray(indexes) && indexes.every(isIndex)) {
      BSON.serialize({ indexes });
      return { collection, indexes };
    }
    if (isPlainObject(doc) && Object.hasOwn(doc, '_id')) {
      return { collection, doc, bytes: BSON.serialize(doc).length };
    }
  } catch {
    // Damaged text. The caller counts it.
  }
  return null;
}

// Returns how many documents MongoDB refused.
async function insertBatch(collection, documents) {
  try {
    await collection.insertMany(documents, { ordered: false });
    return 0;
  } catch (error) {
    const refused = error instanceof MongoBulkWriteError ? [error.writeErrors].flat() : [];
    const areBadDocuments =
      refused.length > 0 && refused.every((e) => BAD_DOCUMENT_CODES.includes(e.code));
    if (!areBadDocuments) throw error;
    return refused.length;
  }
}

// Restores everything that can be read. A damaged file never throws, a failing MongoDB does.
export async function restoreDocuments({ db, backupId }) {
  assertWritable(db.databaseName);
  const start = performance.now();
  const indexes = new Map();
  const usable = new Map(); // collection name -> could it be created
  let unreadableLines = 0;
  let batch = { collection: null, documents: [], bytes: 0 };

  async function flush() {
    if (batch.documents.length === 0) return;
    unreadableLines += await insertBatch(db.collection(batch.collection), batch.documents);
    batch = { collection: null, documents: [], bytes: 0 };
  }

  async function ensureCollection(name) {
    if (!usable.has(name)) {
      try {
        await db.createCollection(name);
        usable.set(name, true);
      } catch (error) {
        if (error.codeName !== 'InvalidNamespace') throw error;
        usable.set(name, false);
      }
    }
    return usable.get(name);
  }

  for await (const line of readLines(dataFile(backupId), { tolerant: true })) {
    const parsed = parseLine(line);
    if (!parsed || !(await ensureCollection(parsed.collection))) {
      unreadableLines += 1;
      continue;
    }
    if (parsed.indexes) {
      indexes.set(parsed.collection, parsed.indexes);
      continue;
    }
    if (batch.collection !== parsed.collection || batch.bytes + parsed.bytes > BATCH_BYTES) await flush();
    batch.collection = parsed.collection;
    batch.documents.push(parsed.doc);
    batch.bytes += parsed.bytes;
    if (batch.documents.length >= BATCH_DOCUMENTS) await flush();
  }
  await flush();
  return { indexes, unreadableLines, milliseconds: Math.round(performance.now() - start) };
}
