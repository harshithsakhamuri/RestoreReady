import { Router } from 'express';
import { databaseUnavailable } from '../errors.js';

export function healthRoutes(getDbState) {
  const router = Router();
  router.get('/', (req, res) => {
    const { ready, message } = getDbState();
    if (!ready) throw databaseUnavailable(message);
    res.json({ ok: true, database: 'connected' });
  });
  return router;
}
