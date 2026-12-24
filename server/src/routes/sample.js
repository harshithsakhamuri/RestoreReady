import { Router } from 'express';
import mongoose from 'mongoose';
import { createSample, deleteLiveOrders } from '../services/sampleService.js';

const client = () => mongoose.connection.getClient();

export function sampleRoutes() {
  const router = Router();

  router.post('/', async (req, res) => {
    res.status(201).json(await createSample(client(), { reset: req.body?.reset === true }));
  });

  router.delete('/orders', async (req, res) => {
    res.json({ deleted: await deleteLiveOrders(client()) });
  });

  return router;
}
