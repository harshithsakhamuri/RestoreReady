// What the API shows of a record. Checksums and other internals stay on the server.
import { SAMPLE_DB } from '../safety/guard.js';
import { getStatusFor } from '../services/testService.js';
import { canRecover } from '../services/verdict.js';

export async function databaseView(database) {
  const { _id, name, owner, databaseName, createdAt } = database;
  const { maxBackupAgeHours, maxRestoreSeconds, testEveryDays } = database;
  return {
    id: String(_id),
    name,
    owner,
    databaseName,
    maxBackupAgeHours,
    maxRestoreSeconds,
    testEveryDays,
    createdAt,
    isSample: databaseName === SAMPLE_DB,
    status: await getStatusFor(database),
  };
}

export const reportSummary = (report) => ({
  id: String(report._id),
  backupId: String(report.backupId),
  kind: report.kind,
  status: report.status,
  verdict: report.verdict,
  headline: report.headline,
  isDamagedCopy: report.isDamagedCopy,
  startedAt: report.startedAt,
  finishedAt: report.finishedAt,
  restoreSeconds: report.restoreSeconds,
  warning: report.warning,
  error: report.error,
});

// latestTest is the newest test report of this backup, or null.
export function backupView(backup, latestTest, isSample) {
  const canReplace = isSample && backup.status === 'complete' && !backup.isDamagedCopy;
  return {
    id: String(backup._id),
    databaseId: String(backup.databaseId),
    status: backup.status,
    startedAt: backup.startedAt,
    finishedAt: backup.finishedAt,
    documents: backup.documents,
    bytes: backup.bytes,
    collections: backup.collections.map(({ name, documents }) => ({ name, documents })),
    skipped: backup.skipped.map(({ name, reason }) => ({ name, reason })),
    isDamagedCopy: backup.isDamagedCopy,
    error: backup.error,
    latestTest: latestTest && reportSummary(latestTest),
    recover: canReplace ? canRecover(latestTest) : { allowed: false, warning: null },
  };
}
