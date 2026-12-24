import { APP_DB } from '../config.js';
import { AppError } from '../errors.js';

export const SAMPLE_DB = 'rr_demo_shop';
export const SAMPLE_MARKER = 'rr_sample_marker';

const TEMP_NAME = /^rr_tmp_[a-f0-9]{24}$/;
const HIDDEN_DBS = ['admin', 'local', 'config', APP_DB];

// The type check matters: a regular expression turns other values into text first.
export const isTempName = (name) => typeof name === 'string' && TEMP_NAME.test(name);

export const isSelectable = (name) =>
  typeof name === 'string' && name !== '' && !HIDDEN_DBS.includes(name) && !isTempName(name);

const notWritable = () =>
  new AppError(
    403,
    'DATABASE_NOT_WRITABLE',
    'RestoreReady only changes its own temporary databases and the sample shop. Nothing was changed.',
  );

const sampleNotOurs = () =>
  new AppError(
    409,
    'SAMPLE_NOT_OURS',
    `A database named ${SAMPLE_DB} exists, but RestoreReady did not create it. Rename or remove it, then try again.`,
  );

export function assertWritable(name) {
  if (!isTempName(name) && name !== SAMPLE_DB) throw notWritable();
}

export function tempNameFor(reportId) {
  const name = `rr_tmp_${reportId}`;
  if (!isTempName(name)) throw notWritable();
  return name;
}

export const getTempDb = (client, reportId) => client.db(tempNameFor(reportId));

// Stricter than assertWritable: the sample is writable, but never dropped automatically.
export async function dropTempDb(client, name) {
  if (!isTempName(name)) throw notWritable();
  await client.db(name).dropDatabase();
}

// Views and other special collections are listed too, so they count as "not empty".
async function collectionNames(db) {
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  return collections.map(({ name }) => name);
}

// Callers hold the lock on SAMPLE_DB, so only another program can write between these steps.
export async function claimSampleDb(client) {
  const db = client.db(SAMPLE_DB);
  const names = await collectionNames(db);
  if (names.includes(SAMPLE_MARKER)) return db;
  if (names.length > 0) throw sampleNotOurs();
  try {
    await db.createCollection(SAMPLE_MARKER);
  } catch (error) {
    // Another claim created the marker first, so the database is still ours.
    if (error.codeName !== 'NamespaceExists') throw error;
    return db;
  }
  // Another program used the name since the first look, so take back only our marker.
  if ((await collectionNames(db)).some((name) => name !== SAMPLE_MARKER)) {
    await db.collection(SAMPLE_MARKER).drop();
    throw sampleNotOurs();
  }
  return db;
}

// Every service that writes to a database calls this first. The name is not enough for the sample.
export async function assertWritableDb(db) {
  assertWritable(db.databaseName);
  if (db.databaseName !== SAMPLE_DB) return;
  const names = await collectionNames(db);
  if (names.includes(SAMPLE_MARKER)) return;
  if (names.length > 0) throw sampleNotOurs();
  throw new AppError(404, 'SAMPLE_MISSING', 'There is no sample shop yet. Create it first.');
}

export async function getSampleDb(client) {
  const db = client.db(SAMPLE_DB);
  await assertWritableDb(db);
  return db;
}
