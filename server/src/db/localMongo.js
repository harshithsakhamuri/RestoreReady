import { mkdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { LOCAL_MONGO_VERSION } from '../config.js';

const IN_USE =
  'Another MongoDB is still using the .data/mongo folder. Close other copies of this app ' +
  'and restart, or set MONGODB_URI in .env to a MongoDB you can reach.';

const BLOCKED =
  'The local MongoDB could not start. Windows may have blocked it (Smart App Control). ' +
  'Set MONGODB_URI in .env to a MongoDB you can reach, then restart.';

// The library prints the raw error as a warning. Hide only that one warning.
async function createQuietly(options) {
  const warn = console.warn;
  console.warn = (first, ...rest) => {
    if (!String(first).startsWith('Starting the MongoMemoryServer Instance failed')) {
      warn(first, ...rest);
    }
  };
  try {
    return await MongoMemoryServer.create(options);
  } finally {
    console.warn = warn;
  }
}

export async function startLocalMongo({ create = createQuietly, dbPath, retryMs = 15000 }) {
  const deadline = Date.now() + retryMs;
  for (;;) {
    try {
      await mkdir(dbPath, { recursive: true });
      const server = await create({
        instance: { dbPath, storageEngine: 'wiredTiger' },
        binary: { version: LOCAL_MONGO_VERSION },
      });
      // doCleanup: false keeps the data folder for the next start.
      return { uri: server.getUri(), stop: () => server.stop({ doCleanup: false }) };
    } catch (error) {
      // After a crash the old MongoDB can hold the folder for a few seconds.
      const inUse = String(error.message).includes('DBPathInUse');
      if (!inUse) throw new Error(BLOCKED);
      if (Date.now() >= deadline) throw new Error(IN_USE);
      await sleep(500);
    }
  }
}
