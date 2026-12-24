import express from 'express';
import { APP_HOSTS, APP_ORIGINS } from './config.js';
import { AppError, databaseUnavailable, errorHandler } from './errors.js';
import { backupRoutes } from './routes/backups.js';
import { databaseRoutes } from './routes/databases.js';
import { healthRoutes } from './routes/health.js';
import { reportRoutes } from './routes/reports.js';
import { sampleRoutes } from './routes/sample.js';

// There is no login, so other websites open in the browser must not be able to call us.
// Tools such as curl send no Origin header and are allowed.
function checkOrigin(req, res, next) {
  const { origin } = req.headers;
  if (origin !== undefined && !APP_ORIGINS.includes(origin)) {
    throw new AppError(403, 'FORBIDDEN_ORIGIN', 'Open RestoreReady at http://localhost:5173.');
  }
  next();
}

// A website can point its own name at this computer (DNS rebinding). Its requests then look like
// they come from the same site, but they still carry that name.
function checkHost(req, res, next) {
  // hostname has no port, and is undefined if the request names no host.
  if (!APP_HOSTS.includes(req.hostname?.toLowerCase())) {
    throw new AppError(403, 'FORBIDDEN_HOST', 'Open RestoreReady at http://localhost:5173.');
  }
  next();
}

export function createApp({ getDbState }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(checkHost);
  app.use(checkOrigin);
  app.use(express.json());

  app.use('/api/health', healthRoutes(getDbState));
  // Every route below this line needs the database.
  app.use('/api', (req, res, next) => {
    const { ready, message } = getDbState();
    if (!ready) throw databaseUnavailable(message);
    next();
  });
  app.use('/api', databaseRoutes());
  app.use('/api/backups', backupRoutes());
  app.use('/api/reports', reportRoutes());
  app.use('/api/sample', sampleRoutes());

  app.use(() => {
    throw new AppError(404, 'NOT_FOUND', 'There is nothing at this address.');
  });
  app.use(errorHandler);
  return app;
}
