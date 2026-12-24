import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { Backup } from '../src/models/Backup.js';
import { Database } from '../src/models/Database.js';
import { Report } from '../src/models/Report.js';
import { SAMPLE_DB } from '../src/safety/guard.js';
import { acquireLock } from '../src/safety/lock.js';
import { startTestDb } from './helpers.js';

// Kept apart from helpers.js: importing the models there would make connect.test.js build their
// indexes in the app database.
// For tests of the services and routes together: a test server, app records in their own database,
// and a temporary backups folder. rr_demo_shop is removed before and after.
export async function startAppTest(appDbName) {
  const folder = await mkdtemp(join(tmpdir(), 'rr-app-test-'));
  process.env.BACKUPS_PATH = folder;
  const testDb = await startTestDb();
  const { client, uri } = testDb;
  await mongoose.connect(uri, { dbName: appDbName });
  const models = [Database, Backup, Report];
  await Promise.all(models.map((model) => model.init()));

  async function reset() {
    await client.db(SAMPLE_DB).dropDatabase();
    await Promise.all(models.map((model) => model.deleteMany({})));
  }
  async function stop() {
    await reset();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await testDb.stop();
    await rm(folder, { recursive: true, force: true });
  }
  await reset();
  // The services get the client that the app itself would use.
  return { client: mongoose.connection.getClient(), uri, reset, stop };
}

// The lock is released last, so a free lock means the background work is over.
export async function waitUntilFree(databaseName) {
  for (let i = 0; i < 3000; i += 1) {
    try {
      return acquireLock(databaseName)();
    } catch {
      await sleep(20);
    }
  }
  throw new Error('The lock was never released.');
}
