import { Router } from 'express';
import { AppError, assertId } from '../errors.js';
import { Report } from '../models/Report.js';

export function reportRoutes() {
  const router = Router();

  router.get('/:id', async (req, res) => {
    assertId(req.params.id);
    const report = await Report.findById(req.params.id);
    if (!report) {
      throw new AppError(404, 'REPORT_NOT_FOUND', 'This report does not exist any more.');
    }
    res.json({ report });
  });

  return router;
}
