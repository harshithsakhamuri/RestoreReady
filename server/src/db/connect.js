import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { APP_DB, LOCAL_DB_PATH, mongoUri } from '../config.js';
import { isConnectionError } from '../errors.js';
import { startLocalMongo } from './localMongo.js';

const CONNECTING =
  'Still connecting to MongoDB. Wait a moment and check again. ' +
  'If this does not change, check MONGODB_URI in .env.';
const STARTING_LOCAL =
  'Still connecting: starting a local MongoDB. The first start downloads about 1 GB. ' +
  'To use your own server instead, set MONGODB_URI in .env and restart.';
const UNREACHABLE =
  'Could not connect using MONGODB_URI. Check that MongoDB is running and that the address ' +
  'in .env is correct, then restart.';
const LOCAL_UNREACHABLE =
  'The local MongoDB started but did not answer. Restart the app, or set MONGODB_URI in .env.';
const LOST =
  'The connection to MongoDB was lost. Check that MongoDB is running (MONGODB_URI in .env). ' +
  'The app reconnects by itself.';
const CLEANING_UP = 'Cleaning up after a job that was cut short. Wait a moment, then try again.';

const RETRY_MS = 1000;

// A secondary can be behind, so it must never be backed up or compared. This wins over the URI.
// The text 'primary' would be refused together with maxStalenessSeconds in the URI.
const PRIMARY = new mongoose.mongo.ReadPreference('primary');

let state = { ready: false, message: CONNECTING };
let local = null;
let prepareWork = null; // what must succeed before the app is ready
let isPreparing = false;
let isWorkDue = false;

const setReady = () => {
  state = { ready: true, message: null };
};
const setNotReady = (message) => {
  state = { ready: false, message };
};

// The driver's own errors can contain the address, so only our messages are shown.
function fail(message) {
  setNotReady(message);
  console.error(message);
}

mongoose.connection.on('disconnected', () => {
  if (state.ready) setNotReady(LOST);
});
mongoose.connection.on('reconnected', () => {
  prepare();
});

// Does the work, then marks the app ready. While MongoDB cannot be reached it tries again. Any other
// failure would come back every time, so it is only printed.
async function prepare() {
  if (isPreparing) return;
  isPreparing = true;
  isWorkDue = true;
  while (isWorkDue && prepareWork) {
    isWorkDue = false;
    try {
      await prepareWork();
    } catch (error) {
      if (isConnectionError(error)) {
        setNotReady(LOST);
        await sleep(RETRY_MS);
        isWorkDue = true;
      } else {
        console.error('The work before the app is ready failed:', error.name);
      }
    }
  }
  isPreparing = false;
  // The connection can be lost during that work.
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) setReady();
  else setNotReady(LOST);
}

// For a job that could not save how it ended: the work is needed once more.
export function prepareAgain() {
  if (!prepareWork) return;
  setNotReady(CLEANING_UP);
  // Also if the work is running now: it can have passed this job's record already.
  isWorkDue = true;
  prepare();
}

export function getDbState() {
  return { ...state };
}

// beforeReady runs after every (re)connection, while the API still answers "not ready".
export async function connect({ beforeReady = null } = {}) {
  let uri = mongoUri();
  setNotReady(uri ? CONNECTING : STARTING_LOCAL);
  if (!uri) {
    try {
      local = await startLocalMongo({ dbPath: LOCAL_DB_PATH });
    } catch (error) {
      return fail(error.message);
    }
    uri = local.uri;
  }
  try {
    await mongoose.connect(uri, { dbName: APP_DB, readPreference: PRIMARY });
  } catch {
    return fail(local ? LOCAL_UNREACHABLE : UNREACHABLE);
  }
  prepareWork = beforeReady;
  await prepare();
}

export async function disconnect() {
  prepareWork = null;
  await mongoose.disconnect();
  await local?.stop();
  local = null;
}
