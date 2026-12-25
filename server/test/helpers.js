import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';
import { APP_DB, LOCAL_MONGO_VERSION } from '../src/config.js';

// "host:port" for each server in a connection string, with the spellings of this computer unified.
function servers(uri) {
  const afterScheme = uri.trim().toLowerCase().replace(/^mongodb(\+srv)?:\/\//, '');
  const address = afterScheme.split(/[/?]/)[0];
  const hosts = address.slice(address.lastIndexOf('@') + 1).split(',');
  return hosts.map((host) => {
    const full = /:\d+$/.test(host) ? host : `${host}:27017`;
    return full.replace(/^(localhost|\[::1\])(?=:)/, '127.0.0.1');
  });
}

// Two addresses can lead to the same server, but only the app itself creates this database.
async function refuseDevelopmentServer(client) {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  if (!databases.some(({ name }) => name === APP_DB)) return;
  throw new Error(
    `The test server has a database named ${APP_DB}, so it looks like the development server. ` +
      'Set TEST_MONGODB_URI to a MongoDB used only for tests. If this is really a test server, ' +
      'remove that database, then try again.',
  );
}

export async function startTestDb() {
  const { TEST_MONGODB_URI: testUri, MONGODB_URI: devUri } = process.env;
  if (testUri && devUri && servers(testUri).some((s) => servers(devUri).includes(s))) {
    throw new Error(
      'TEST_MONGODB_URI is the same server as MONGODB_URI. Tests need their own MongoDB.',
    );
  }

  let memory = null;
  if (!testUri) {
    try {
      // The version the app starts by itself, so it is downloaded only once.
      memory = await MongoMemoryServer.create({ binary: { version: LOCAL_MONGO_VERSION } });
    } catch {
      throw new Error('No temporary MongoDB could start. Set TEST_MONGODB_URI to a test server.');
    }
  }
  const uri = testUri || memory.getUri();
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });

  async function stop() {
    await client.close();
    await memory?.stop();
  }
  try {
    await client.connect();
    await refuseDevelopmentServer(client);
  } catch (error) {
    await stop();
    throw error;
  }
  return { client, uri, stop };
}
