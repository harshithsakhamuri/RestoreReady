import { copyFile, mkdir } from 'node:fs/promises';
import mongoose from 'mongoose';
import { AppError, describeError } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { assertWritableDb, claimSampleDb, getSampleDb, SAMPLE_DB, SAMPLE_MARKER } from '../safety/guard.js';
import { acquireLock } from '../safety/lock.js';
import {
  backupFolder,
  dataFile,
  fingerprintFile,
  readLines,
  removeBackupFolder,
  verifyFiles,
  writeLines,
} from './backupFiles.js';

const { Binary, Decimal128, Double, Long, ObjectId } = mongoose.mongo.BSON;

export const DAMAGED_ORDERS = 320;
const BATCH = 5000;
const SEED = 20261224;
const FIRST_DAY = Date.UTC(2026, 0, 1);
const STATUSES = ['paid', 'packed', 'shipped', 'delivered', 'returned'];
const CITIES = ['Pune', 'Delhi', 'Chennai', 'Jaipur', 'Kochi'];
const COLOURS = ['red', 'green', 'blue', 'black'];

// A small random generator (mulberry32): the same seed always gives the same numbers.
function randomFrom(seed) {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * limit);
  };
}

// MongoDB would make random IDs. These are the same every time.
const idFor = (kind, number) =>
  new ObjectId(`${kind}${number.toString(16).padStart(23, '0')}`);
const pick = (random, list) => list[random(list.length)];
const day = (random) => new Date(FIRST_DAY + random(350 * 24 * 60) * 60_000);
const money = (paise) => Decimal128.fromString((paise / 100).toFixed(2));

const product = (random, n) => ({
  _id: idFor('1', n),
  sku: `SKU-${n}`,
  name: `${pick(random, COLOURS)} item ${n}`,
  price: money(1000 + random(200_000)),
  weightKg: new Double(1 + random(50) / 10),
  stock: random(500),
  isActive: random(10) > 0,
  tags: [pick(random, COLOURS), pick(random, COLOURS)],
});

const customer = (random, n) => ({
  _id: idFor('2', n),
  handle: `customer-${n}`,
  name: `Customer ${n}`,
  address: { city: pick(random, CITIES), pin: String(100_000 + random(900_000)) },
  joinedAt: day(random),
  points: Long.fromNumber(random(1_000_000)),
  referredBy: null,
  avatar: new Binary(Buffer.from([random(256), random(256), random(256), random(256)])),
});

function order(random, n, sizes) {
  const items = Array.from({ length: 1 + random(3) }, () => ({
    productId: idFor('1', random(sizes.products)),
    quantity: 1 + random(5),
  }));
  return {
    _id: idFor('3', n),
    orderNumber: 100_000 + n,
    customerId: idFor('2', random(sizes.customers)),
    status: pick(random, STATUSES),
    placedAt: day(random),
    items,
    total: money(1000 + random(1_000_000)),
    distanceKm: new Double(random(5000) / 10),
    isGift: random(8) === 0,
    loyaltyPoints: Long.fromNumber(random(1000)),
    shipTo: { city: pick(random, CITIES), pin: String(100_000 + random(900_000)) },
  };
}

const INDEXES = {
  products: [{ key: { sku: 1 }, unique: true }, { key: { tags: 1 } }],
  customers: [{ key: { handle: 1 }, unique: true }, { key: { 'address.city': 1, joinedAt: -1 } }],
  orders: [
    { key: { orderNumber: 1 }, unique: true },
    { key: { customerId: 1 } },
    { key: { status: 1, placedAt: -1 } },
  ],
};

// Leaves only the marker. It refuses a database that is not the marked sample shop.
export async function emptySampleDb(db) {
  await assertWritableDb(db);
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of collections) {
    // MongoDB's own collections cannot be dropped, except the one with stored functions.
    if (name === SAMPLE_MARKER || (name.startsWith('system.') && name !== 'system.js')) continue;
    await db.dropCollection(name);
  }
}

async function fill(db, name, count, make) {
  await db.collection(name).createIndexes(INDEXES[name]);
  for (let start = 0; start < count; start += BATCH) {
    const size = Math.min(BATCH, count - start);
    await db.collection(name).insertMany(Array.from({ length: size }, (_, i) => make(start + i)));
  }
}

async function assertNoSample(client) {
  const markers = await client.db(SAMPLE_DB).listCollections({ name: SAMPLE_MARKER }).toArray();
  if (markers.length === 0) return;
  throw new AppError(
    409,
    'SAMPLE_EXISTS',
    'The sample shop already exists, so nothing was changed. To replace its data, choose "Reset sample shop".',
  );
}

async function replaceSampleData(db, sizes) {
  try {
    await emptySampleDb(db);
    const random = randomFrom(SEED);
    await fill(db, 'products', sizes.products, (n) => product(random, n));
    await fill(db, 'customers', sizes.customers, (n) => customer(random, n));
    await fill(db, 'orders', sizes.orders, (n) => order(random, n, sizes));
  } catch (error) {
    // Our own errors come from the guard, before anything was changed.
    if (error instanceof AppError) throw error;
    console.error(describeError(error));
    throw new AppError(
      500,
      'SAMPLE_INCOMPLETE',
      'The sample shop could not be finished, so it may be incomplete. Reset it again.',
    );
  }
}

// Creates the sample shop. An existing one is put back to how it started, but only if reset is true.
export async function createSample(
  client,
  { orders = 50000, customers = 2000, products = 200, reset = false } = {},
) {
  const release = acquireLock(SAMPLE_DB);
  try {
    if (reset !== true) await assertNoSample(client);
    const db = await claimSampleDb(client);
    const sizes = { orders, customers, products };
    await replaceSampleData(db, sizes);
    return { databaseName: SAMPLE_DB, ...sizes };
  } finally {
    release();
  }
}

export async function deleteLiveOrders(client) {
  const release = acquireLock(SAMPLE_DB);
  try {
    const db = await getSampleDb(client);
    const { deletedCount } = await db.collection('orders').deleteMany({});
    return deletedCount;
  } finally {
    release();
  }
}

const notPossible = (message) => new AppError(409, 'DAMAGED_COPY_NOT_POSSIBLE', message);

async function assertCanDamage(backup) {
  const database = backup && (await Database.findById(backup.databaseId));
  if (!database) {
    throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup does not exist any more. Choose another one.');
  }
  if (database.databaseName !== SAMPLE_DB) {
    throw new AppError(403, 'SAMPLE_ONLY', 'Damaged copies can only be made of the sample shop.');
  }
  if (backup.status !== 'complete' || backup.isDamagedCopy) {
    throw notPossible('Choose a finished backup that is not a damaged copy itself.');
  }
  const orders = backup.collections.find(({ name }) => name === 'orders');
  if (!orders || orders.documents < DAMAGED_ORDERS) {
    throw notPossible(`This backup has fewer than ${DAMAGED_ORDERS} orders. Create the sample shop again.`);
  }
  const files = await verifyFiles(backup);
  if (!files.ok) throw new AppError(409, 'BACKUP_CHANGED', `${files.message} Make a new backup.`);
}

const isOrderLine = (line) => {
  const { collection, doc } = JSON.parse(line);
  return collection === 'orders' && doc !== undefined;
};

// Copies the lines, leaving out the first 320 orders.
async function* withoutSomeOrders(lines) {
  let left = DAMAGED_ORDERS;
  for await (const line of lines) {
    if (left > 0 && isOrderLine(line)) left -= 1;
    else yield line;
  }
}

// A backup with 320 orders cut out but the original checksums, so that a test can catch it.
export async function makeDamagedCopy(backupId) {
  // Locked before the source is read, so that pruning cannot remove it while it is copied.
  const release = acquireLock(SAMPLE_DB);
  const _id = new mongoose.mongo.ObjectId();
  try {
    const source = mongoose.isObjectIdOrHexString(backupId) ? await Backup.findById(backupId) : null;
    await assertCanDamage(source);
    await mkdir(backupFolder(_id));
    await writeLines(dataFile(_id), withoutSomeOrders(readLines(dataFile(source._id))));
    await copyFile(fingerprintFile(source._id), fingerprintFile(_id));
    const { databaseId, startedAt, bytes, skipped, checksums, collections } = source.toObject();
    await Backup.create({
      _id,
      databaseId,
      status: 'complete',
      // The age of the data, not of the copy.
      startedAt,
      finishedAt: new Date(),
      documents: source.documents - DAMAGED_ORDERS,
      bytes,
      collections: collections.map((row) =>
        row.name === 'orders' ? { ...row, documents: row.documents - DAMAGED_ORDERS } : row),
      skipped,
      checksums,
      isDamagedCopy: true,
    });
    return _id;
  } catch (error) {
    await removeBackupFolder(_id);
    throw error;
  } finally {
    release();
  }
}
