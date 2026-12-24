import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server-core';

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
      memory = await MongoMemoryServer.create();
    } catch {
      throw new Error('No temporary MongoDB could start. Set TEST_MONGODB_URI to a test server.');
    }
  }
  const uri = testUri || memory.getUri();
  const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();

  async function stop() {
    await client.close();
    await memory?.stop();
  }
  return { client, uri, stop };
}
