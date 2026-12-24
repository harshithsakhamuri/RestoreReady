import { Router } from 'express';
import mongoose from 'mongoose';
import { AppError, assertId } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { latestTestOf } from '../models/Report.js';
import { SAMPLE_DB } from '../safety/guard.js';
import { startRecovery } from '../services/recoverService.js';
import { makeDamagedCopy } from '../services/sampleService.js';
import { startTest } from '../services/testService.js';
import { backupView } from './views.js';

const client = () => mongoose.connection.getClient();

export function backupRoutes() {
  const router = Router();
  router.param('id', (req, res, next, id) => {
    assertId(id);
    next();
  });

  router.get('/:id', async (req, res) => {
    const backup = await Backup.findById(req.params.id);
    if (!backup) {
      throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup does not exist any more.');
    }
    const database = await Database.findById(backup.databaseId);
    const isSample = database?.databaseName === SAMPLE_DB;
    res.json({ backup: backupView(backup, await latestTestOf(backup._id), isSample) });
  });

  // startTest and startRecovery return the report that the job is still changing: send only its ID.
  router.post('/:id/tests', async (req, res) => {
    const report = await startTest({ client: client(), backupId: req.params.id });
    res.status(202).json({ reportId: report.id });
  });

  router.post('/:id/recover', async (req, res) => {
    const report = await startRecovery({ client: client(), backupId: req.params.id });
    res.status(202).json({ reportId: report.id });
  });

  router.post('/:id/damaged-copy', async (req, res) => {
    res.status(201).json({ backupId: String(await makeDamagedCopy(req.params.id)) });
  });

  return router;
}
