import { isConnectionError } from '../errors.js';
import { Backup } from '../models/Backup.js';
import { Report } from '../models/Report.js';
import { dropTempDb, isTempName, tempNameFor } from '../safety/guard.js';
import { removeBackupFolder } from './backupFiles.js';
import { isActive } from './jobs.js';

const CUT_SHORT = 'The app was closed, or lost MongoDB, before this finished. Start it again.';
// A recovery changes live data, so it needs its own message.
const RECOVERY_CUT_SHORT =
  'The app was closed, or lost MongoDB, during Recover. The sample shop may be incomplete. ' +
  'Run Recover again.';

// Marks the records that say "running" although no job of this process works on them.
async function interruptAbandoned(Model, filter, error) {
  const running = await Model.find({ ...filter, status: 'running' }, '_id').lean();
  // Asked after the search: every record found that has a live job is already known here.
  const abandoned = running.map(({ _id }) => _id).filter((_id) => !isActive(_id));
  await Model.updateMany(
    // The status again, because a job can have saved its result since the search.
    { _id: { $in: abandoned }, status: 'running' },
    { status: 'interrupted', finishedAt: new Date(), error },
  );
}

// One failure must not stop the other steps. Without MongoDB they would all fail, so that one is
// passed on and the caller starts again later.
async function attempt(what, work) {
  try {
    await work();
  } catch (error) {
    if (isConnectionError(error)) throw error;
    console.error(`Cleanup could not ${what}:`, error.codeName ?? error.code ?? error.name);
  }
}

// Starts from our own reports, whatever their status, because an earlier drop can have failed.
// Another program may own any other database with such a name.
async function dropLeftovers(client) {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  const found = new Set(databases.map(({ name }) => name).filter(isTempName));
  if (found.size === 0) return;
  for (const { _id } of await Report.find({}, '_id').lean()) {
    const name = tempNameFor(_id);
    if (found.has(name) && !isActive(_id)) await attempt(`remove ${name}`, () => dropTempDb(client, name));
  }
}

// Includes backups that stopped earlier, because removing their folder can have failed.
async function removePartialBackups() {
  const stopped = await Backup.find({ status: { $in: ['interrupted', 'failed'] } }, '_id').lean();
  for (const { _id } of stopped) {
    await attempt(`remove the files of backup ${_id}`, () => removeBackupFolder(_id));
  }
}

// Runs after a start of the app and after every reconnection. Live jobs are left alone.
export async function cleanUpAfterRestart(client) {
  await attempt('mark interrupted recoveries', () =>
    interruptAbandoned(Report, { kind: 'recovery' }, RECOVERY_CUT_SHORT));
  await attempt('mark interrupted tests', () =>
    interruptAbandoned(Report, { kind: 'test' }, CUT_SHORT));
  await attempt('look for temporary databases', () => dropLeftovers(client));
  await attempt('mark interrupted backups', () =>
    interruptAbandoned(Backup, {}, CUT_SHORT));
  await attempt('look for unfinished backups', removePartialBackups);
}
