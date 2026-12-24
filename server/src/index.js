import { createApp } from './app.js';
import { HOST, PORT } from './config.js';
import { connect, disconnect, getDbState } from './db/connect.js';

// Listen first, so the page can show advice while MongoDB is starting or blocked.
const server = createApp({ getDbState }).listen(PORT, HOST, (error) => {
  if (error) {
    console.error(`Port ${PORT} is not free. Close the other copy of the app, then try again.`);
    process.exit(1);
  }
  console.log(`Server listening on http://${HOST}:${PORT}`);
  connect();
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10000).unref();
  server.close();
  await disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
