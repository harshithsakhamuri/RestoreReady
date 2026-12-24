import { Backup } from '../models/Backup.js';
import { Report } from '../models/Report.js';
import { dropTempDb, isTempName, tempNameFor } from '../safety/guard.js';
import { removeBackupFolder } from './backupFiles.js';

const interrupted = () => ({
  status: 'interrupted',
  finishedAt: new Date(),
  error: 'The app was closed before this finished. Start it again.',
});

// One failure must not stop the other steps.
async function attempt(what, work) {
  try {
    await work();
  } catch (error) {
    console.error(`Startup could not ${what}:`, error.codeName ?? error.code ?? error.name);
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
    if (found.has(name)) await attempt(`remove ${name}`, () => dropTempDb(client, name));
  }
}

// Includes backups that stopped earlier, because removing their folder can have failed.
async function removePartialBackups() {
  const stopped = await Backup.find({ status: { $in: ['interrupted', 'failed'] } }, '_id').lean();
  for (const { _id } of stopped) {
    await attempt(`remove the files of backup ${_id}`, () => removeBackupFolder(_id));
  }
}

// Only for a start, before any new job: it treats every running job as cut short.
export async function cleanUpAfterRestart(client) {
  // Recoveries first: this one changes live data, so it needs its own message.
  await attempt('mark interrupted recoveries', () =>
    Report.updateMany({ status: 'running', kind: 'recovery' }, {
      ...interrupted(),
      error: 'The app was closed during Recover. The sample shop may be incomplete. Run Recover again.',
    }));
  await attempt('mark interrupted reports', () =>
    Report.updateMany({ status: 'running' }, interrupted()));
  await attempt('look for temporary databases', () => dropLeftovers(client));
  await attempt('mark interrupted backups', () =>
    Backup.updateMany({ status: 'running' }, interrupted()));
  await attempt('look for unfinished backups', removePartialBackups);
}
