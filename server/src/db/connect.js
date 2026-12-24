import mongoose from 'mongoose';
import { APP_DB, LOCAL_DB_PATH, mongoUri } from '../config.js';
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

// A secondary can be behind, so it must never be backed up or compared. This wins over the URI.
// The text 'primary' would be refused together with maxStalenessSeconds in the URI.
const PRIMARY = new mongoose.mongo.ReadPreference('primary');

let state = { ready: false, message: CONNECTING };
let local = null;
let isPreparing = false;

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
  if (!isPreparing) setReady();
});

export function getDbState() {
  return { ...state };
}

// beforeReady runs once connected, while the API still answers "not ready".
export async function connect({ beforeReady = async () => {} } = {}) {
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
  isPreparing = true;
  try {
    await beforeReady();
  } catch (error) {
    console.error('The work before the start failed:', error.name);
  }
  isPreparing = false;
  // The connection can be lost during that work.
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) setReady();
  else setNotReady(LOST);
}

export async function disconnect() {
  await mongoose.disconnect();
  await local?.stop();
  local = null;
}
