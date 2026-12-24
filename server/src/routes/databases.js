import { Router } from 'express';
import mongoose from 'mongoose';
import { AppError, assertId } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Database } from '../models/Database.js';
import { latestTestOf, Report } from '../models/Report.js';
import { dropTempDb, isSelectable, SAMPLE_DB, tempNameFor } from '../safety/guard.js';
import { acquireLock } from '../safety/lock.js';
import { removeBackupFolder } from '../services/backupFiles.js';
import { startBackup } from '../services/backupService.js';
import { backupView, databaseView, reportSummary } from './views.js';

const TEXT_FIELDS = ['name', 'owner'];
const TARGETS = ['maxBackupAgeHours', 'maxRestoreSeconds', 'testEveryDays'];
const MAX_TEXT = 100;

const client = () => mongoose.connection.getClient();
const invalid = (message) => new AppError(400, 'INVALID_INPUT', message);

function assertText(field, value) {
  const isText = typeof value === 'string' && value.trim() !== '' && value.trim().length <= MAX_TEXT;
  if (!isText) throw invalid(`${field}: enter 1 to ${MAX_TEXT} characters.`);
}

function assertTarget(field, value) {
  if (!Number.isFinite(value) || value <= 0) throw invalid(`${field}: enter a number above 0.`);
}

async function serverDatabaseNames() {
  const { databases } = await client().db('admin').command({ listDatabases: 1, nameOnly: true });
  return databases.map(({ name }) => name);
}

async function readNewEntry(body = {}) {
  for (const field of TEXT_FIELDS) assertText(field, body[field]);
  for (const field of TARGETS) assertTarget(field, body[field]);
  const { databaseName } = body;
  if (!isSelectable(databaseName) || !(await serverDatabaseNames()).includes(databaseName)) {
    throw invalid('databaseName: choose a database from the list.');
  }
  const fields = [...TEXT_FIELDS, ...TARGETS, 'databaseName'];
  return Object.fromEntries(fields.map((field) => [field, body[field]]));
}

function readTargets(body = {}) {
  const other = Object.keys(body).find((field) => !TARGETS.includes(field));
  if (other !== undefined) throw invalid(`${other}: only the three targets can be changed.`);
  const given = Object.keys(body);
  if (given.length === 0) throw invalid(`Send at least one of ${TARGETS.join(', ')}.`);
  for (const field of given) assertTarget(field, body[field]);
  return body;
}

async function findDatabase(id) {
  const database = await Database.findById(id);
  if (database) return database;
  throw new AppError(404, 'DATABASE_NOT_FOUND', 'This database is not registered any more.');
}

const alreadyRegistered = () =>
  new AppError(409, 'ALREADY_REGISTERED', 'This database is already registered.');

// Startup only removes temporary databases that match a report, so a report may not be deleted
// while its temporary database still exists.
async function dropTemporaryDatabases(reports) {
  const existing = new Set(await serverDatabaseNames());
  for (const { _id } of reports) {
    const name = tempNameFor(_id);
    if (!existing.has(name)) continue;
    try {
      await dropTempDb(client(), name);
    } catch (error) {
      console.error('Could not remove a temporary database:', error.codeName ?? error.name);
      throw new AppError(
        500,
        'CLEANUP_FAILED',
        'A temporary database of this entry could not be removed, so nothing was deleted. Try again.',
      );
    }
  }
}

// Deletes our records and files. The real database is never touched.
async function removeEntry(database) {
  const release = acquireLock(database.databaseName);
  try {
    const databaseId = database._id;
    await dropTemporaryDatabases(await Report.find({ databaseId }, '_id').lean());
    for (const { _id } of await Backup.find({ databaseId }, '_id').lean()) {
      await removeBackupFolder(_id);
    }
    await Report.deleteMany({ databaseId });
    await Backup.deleteMany({ databaseId });
    await database.deleteOne();
  } finally {
    release();
  }
}

async function history(database) {
  const databaseId = database._id;
  const isSample = database.databaseName === SAMPLE_DB;
  const newestFirst = { startedAt: -1, _id: -1 };
  const backups = await Backup.find({ databaseId }).sort(newestFirst);
  const reports = await Report.find({ databaseId }).sort(newestFirst);
  return {
    database: await databaseView(database),
    backups: await Promise.all(
      backups.map(async (backup) => backupView(backup, await latestTestOf(backup._id), isSample)),
    ),
    reports: reports.map(reportSummary),
  };
}

export function databaseRoutes() {
  const router = Router();
  router.param('id', (req, res, next, id) => {
    assertId(id);
    next();
  });

  router.get('/server-databases', async (req, res) => {
    const registered = new Set(await Database.distinct('databaseName'));
    const names = await serverDatabaseNames();
    res.json({ databases: names.filter((n) => isSelectable(n) && !registered.has(n)).sort() });
  });

  router.get('/databases', async (req, res) => {
    const databases = await Database.find().sort({ name: 1, _id: 1 });
    res.json({ databases: await Promise.all(databases.map(databaseView)) });
  });

  router.post('/databases', async (req, res) => {
    const entry = await readNewEntry(req.body);
    if (await Database.exists({ databaseName: entry.databaseName })) throw alreadyRegistered();
    let database;
    try {
      database = await Database.create(entry);
    } catch (error) {
      // Two requests at the same moment: the unique index stops the second.
      if (error.code === 11000) throw alreadyRegistered();
      throw error;
    }
    res.status(201).json({ database: await databaseView(database) });
  });

  router.get('/databases/:id', async (req, res) => {
    res.json(await history(await findDatabase(req.params.id)));
  });

  router.patch('/databases/:id', async (req, res) => {
    const targets = readTargets(req.body);
    const database = await findDatabase(req.params.id);
    await database.set(targets).save();
    res.json({ database: await databaseView(database) });
  });

  router.delete('/databases/:id', async (req, res) => {
    await removeEntry(await findDatabase(req.params.id));
    res.status(204).end();
  });

  router.post('/databases/:id/backups', async (req, res) => {
    const backup = await startBackup({ client: client(), databaseId: req.params.id });
    res.status(202).json({ backupId: backup.id });
  });

  return router;
}
