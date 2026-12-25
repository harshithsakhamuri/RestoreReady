// Stands in for the server and MongoDB in the browser demo. It answers the same requests, but its
// databases and backups are only variables, so a reload starts again.
// The comparison, the checks, the verdict and the status are the server's own code.
import { calculateStatus } from '../../server/src/services/calculateStatus.js';
import {
  check,
  checkAge,
  checkCoverage,
  checkRestoreTime,
  compareRecords,
} from '../../server/src/services/checks.js';
import { buildVerdict, canRecover, quantity } from '../../server/src/services/verdict.js';
import { LIBRARY_DB, makeLibrary, makeShop, SAMPLE_DB } from './shop.js';

const DAMAGED_ORDERS = 320;
const KEPT_BACKUPS = 5;
const BATCH = 1000;
const TARGETS = ['maxBackupAgeHours', 'maxRestoreSeconds', 'testEveryDays'];

// The story that the guide leads through, in this order.
export const STEPS = ['sample', 'backup', 'passed', 'damaged', 'failed', 'deleted', 'recovered'];

const fail = (status, code, message) => {
  throw Object.assign(new Error(message), { status, code });
};

async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// In batches, so that the page stays usable meanwhile.
async function fingerprintsOf(documents) {
  const entries = [];
  for (let start = 0; start < documents.length; start += BATCH) {
    const batch = documents.slice(start, start + BATCH).map(async (document) => ({
      id: JSON.stringify(document._id),
      fingerprint: await sha256(JSON.stringify(document)),
    }));
    entries.push(...(await Promise.all(batch)));
    await new Promise((resolve) => setTimeout(resolve));
  }
  return entries;
}

async function fingerprintDatabase(collections) {
  const fingerprints = new Map();
  for (const [name, { documents }] of collections) {
    fingerprints.set(name, await fingerprintsOf(documents));
  }
  return fingerprints;
}

// A backup is a Map of collection name -> { indexes, lines }, all as text.
const checksumOf = (file) =>
  sha256([...file].map(([name, { indexes, lines }]) => [name, indexes, ...lines].join('\n')).join('\n'));

function restore(file) {
  const start = performance.now();
  const collections = new Map();
  for (const [name, { indexes, lines }] of file) {
    const documents = lines.map((line) => JSON.parse(line));
    collections.set(name, { indexes: JSON.parse(indexes), documents });
  }
  return { collections, restoreSeconds: Math.round(performance.now() - start) / 1000 };
}

function checkIndexes(file, collections) {
  const different = [...file].filter(
    ([name, { indexes }]) => JSON.stringify(collections.get(name).indexes) !== indexes,
  );
  const message = different.map(([name]) => `${name}: the indexes are different.`).join(' ');
  return check('indexes', different.length === 0, message || 'All indexes match.');
}

export function createDemoServer() {
  const live = new Map([[LIBRARY_DB, makeLibrary()]]);
  const databases = new Map();
  const backups = new Map();
  const reports = new Map();
  const busy = new Set();
  const listeners = new Set();
  let done = new Set();
  let lastId = 0;

  // Later records get higher IDs, as in MongoDB.
  const newId = () => (lastId += 1).toString(16).padStart(24, '0');

  function mark(step, isDone = true) {
    done = new Set(done);
    if (isDone) done.add(step);
    else done.delete(step);
    for (const listener of listeners) listener();
  }

  const find = (records, id, code, what) =>
    records.get(id) ?? fail(404, code, `This ${what} does not exist any more.`);
  const findDatabase = (id) => find(databases, id, 'DATABASE_NOT_FOUND', 'database entry');
  const findBackup = (id) => find(backups, id, 'BACKUP_NOT_FOUND', 'backup');
  const findReport = (id) => find(reports, id, 'REPORT_NOT_FOUND', 'report');

  function assertFree(name) {
    if (!busy.has(name)) return;
    fail(409, 'DATABASE_BUSY', `Another operation is running on ${name}. Wait for it to finish, then try again.`);
  }

  const newestFirst = (records, databaseId) =>
    [...records.values()]
      .filter((record) => record.databaseId === databaseId)
      .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1));

  const latestTestOf = (backup) =>
    newestFirst(reports, backup.databaseId).find(
      (report) => report.kind === 'test' && report.backupId === backup.id,
    ) ?? null;

  const isSample = (databaseId) => databases.get(databaseId)?.databaseName === SAMPLE_DB;

  function databaseView(database) {
    const results = newestFirst(reports, database.id).filter(
      ({ kind, isDamagedCopy, status, verdict }) =>
        kind === 'test' && !isDamagedCopy && status !== 'running' && verdict !== 'nothing_to_prove',
    );
    const newestBackup = newestFirst(backups, database.id).find(
      ({ status, isDamagedCopy }) => status === 'complete' && !isDamagedCopy,
    );
    const status = calculateStatus({
      latestTest: results[0] ? { verdict: results[0].verdict ?? 'error' } : null,
      lastPassedAt: results.find(({ verdict }) => verdict === 'passed')?.startedAt ?? null,
      newestBackupAt: newestBackup?.startedAt ?? null,
      maxBackupAgeHours: database.maxBackupAgeHours,
      testEveryDays: database.testEveryDays,
      now: new Date(),
    });
    return { ...database, isSample: isSample(database.id), status };
  }

  function backupView({ file, fingerprints, checksum, ...backup }) {
    const latestTest = latestTestOf(backup);
    const canReplace =
      isSample(backup.databaseId) && backup.status === 'complete' && !backup.isDamagedCopy;
    return {
      ...backup,
      latestTest,
      recover: canReplace ? canRecover(latestTest) : { allowed: false, warning: null },
    };
  }

  // Saves the record, then works on it in the background. The page asks for the result.
  function startJob(databaseName, records, fields, failedStatus, work) {
    assertFree(databaseName);
    busy.add(databaseName);
    const record = {
      id: newId(),
      status: 'running',
      startedAt: new Date(),
      finishedAt: null,
      error: null,
      ...fields,
    };
    records.set(record.id, record);
    work(record)
      .catch((error) => {
        console.error(error);
        const message = 'This could not finish because of an unexpected problem. Reload the demo to start again.';
        Object.assign(record, { status: failedStatus, error: message });
      })
      .finally(() => {
        record.finishedAt = new Date();
        busy.delete(databaseName);
      });
    return record.id;
  }

  // Keeps the newest 5 real backups, and the newest one that can be recovered if it is older.
  function prune(databaseId) {
    const real = newestFirst(backups, databaseId).filter(
      ({ status, isDamagedCopy }) => status === 'complete' && !isDamagedCopy,
    );
    const recoverable = real.find((backup) => canRecover(latestTestOf(backup)).allowed);
    for (const backup of real.slice(KEPT_BACKUPS)) {
      if (backup !== recoverable) backups.delete(backup.id);
    }
  }

  function startBackup({ id: databaseId, databaseName }) {
    const empty = { documents: 0, bytes: 0, collections: [], skipped: [], isDamagedCopy: false };
    return startJob(databaseName, backups, { databaseId, ...empty }, 'failed', async (backup) => {
      const source = live.get(databaseName);
      const file = new Map();
      let bytes = 0;
      for (const [name, { indexes, documents }] of source) {
        const lines = documents.map((document) => JSON.stringify(document));
        // Everything in the made-up data is one byte for each character.
        for (const line of lines) bytes += line.length;
        file.set(name, { indexes: JSON.stringify(indexes), lines });
      }
      const collections = [...file].map(([name, { lines }]) => ({ name, documents: lines.length }));
      const documents = collections.reduce((sum, row) => sum + row.documents, 0);
      const fingerprints = await fingerprintDatabase(source);
      const checksum = await checksumOf(file);
      Object.assign(backup, { file, fingerprints, checksum, documents, bytes, collections });
      backup.status = 'complete';
      prune(databaseId);
      if (databaseName === SAMPLE_DB) mark('backup');
    });
  }

  // The checks that a test and a recovery share.
  async function proveData(backup, restored) {
    const isSame = (await checksumOf(backup.file)) === backup.checksum;
    const fileMessage = isSame
      ? 'Both checksums match.'
      : 'The backup file has changed since it was made.';
    const { collections, records } = compareRecords(
      backup.fingerprints,
      await fingerprintDatabase(restored),
      0,
    );
    const checks = [check('file', isSame, fileMessage), records, checkIndexes(backup.file, restored)];
    return { collections, checks };
  }

  const newReport = (kind, { id, databaseId, isDamagedCopy }) => ({
    kind,
    databaseId,
    backupId: id,
    isDamagedCopy,
    verdict: null,
    headline: null,
    restoreSeconds: null,
    checks: [],
    collections: [],
    warning: null,
  });

  function startTest(backup) {
    const database = findDatabase(backup.databaseId);
    if (backup.status !== 'complete') {
      fail(409, 'BACKUP_NOT_COMPLETE', 'This backup did not finish, so it cannot be tested.');
    }
    const fields = newReport('test', backup);
    return startJob(database.databaseName, reports, fields, 'error', async (report) => {
      // Lives only in this function: the demo's temporary database.
      const { collections: restored, restoreSeconds } = restore(backup.file);
      const { collections, checks } = await proveData(backup, restored);
      checks.push(
        checkCoverage(backup),
        checkAge(report, backup, database),
        checkRestoreTime(restoreSeconds, database),
      );
      const result = buildVerdict({ checks, collections, restoreSeconds });
      Object.assign(report, { ...result, restoreSeconds, checks, collections, status: 'finished' });
      if (database.databaseName !== SAMPLE_DB) return;
      if (backup.isDamagedCopy) mark('failed');
      else if (report.verdict === 'passed') mark('passed');
    });
  }

  function startRecovery(backup) {
    if (!isSample(backup.databaseId)) {
      fail(403, 'RECOVER_SAMPLE_ONLY', 'Only the sample shop can be recovered.');
    }
    const { allowed, warning } = backupView(backup).recover;
    if (!allowed) {
      fail(
        409,
        'RECOVER_NOT_ALLOWED',
        'Only a backup whose latest test proved its data can be recovered. Test this backup first.',
      );
    }
    const fields = { ...newReport('recovery', backup), warning };
    return startJob(SAMPLE_DB, reports, fields, 'error', async (report) => {
      const { collections: restored, restoreSeconds } = restore(backup.file);
      live.set(SAMPLE_DB, restored);
      const { collections, checks } = await proveData(backup, restored);
      const passed = checks.every((one) => one.passed);
      Object.assign(report, {
        verdict: passed ? 'passed' : 'failed',
        headline: passed
          ? `Recovered. All ${quantity(backup.documents, 'document')} match.`
          : 'The sample shop was not fully recovered.',
        restoreSeconds,
        checks,
        collections,
        status: 'finished',
      });
      if (passed) mark('recovered');
    });
  }

  // 320 orders are cut out, but the fingerprints and the checksum stay, so that a test can catch it.
  function makeDamagedCopy(source) {
    assertFree(SAMPLE_DB);
    if (!isSample(source.databaseId) || source.status !== 'complete' || source.isDamagedCopy) {
      fail(409, 'DAMAGED_COPY_NOT_POSSIBLE', 'Choose a finished backup of the sample shop.');
    }
    const orders = source.file.get('orders');
    if (orders.lines.length < DAMAGED_ORDERS) {
      fail(
        409,
        'DAMAGED_COPY_NOT_POSSIBLE',
        `This backup has fewer than ${DAMAGED_ORDERS} orders. Create the sample shop again.`,
      );
    }
    const file = new Map(source.file);
    file.set('orders', { ...orders, lines: orders.lines.slice(DAMAGED_ORDERS) });
    const collections = [...file].map(([name, { lines }]) => ({ name, documents: lines.length }));
    const documents = source.documents - DAMAGED_ORDERS;
    const copy = { ...source, id: newId(), finishedAt: new Date(), isDamagedCopy: true };
    backups.set(copy.id, { ...copy, file, collections, documents });
    mark('damaged');
    return copy.id;
  }

  function readTargets(body) {
    for (const field of TARGETS) {
      if (!(Number.isFinite(body[field]) && body[field] > 0)) {
        fail(400, 'INVALID_INPUT', `${field}: enter a number above 0.`);
      }
    }
    return Object.fromEntries(TARGETS.map((field) => [field, body[field]]));
  }

  function register(body) {
    const { databaseName } = body;
    const [name, owner] = ['name', 'owner'].map((field) => {
      const text = body[field].trim();
      return text || fail(400, 'INVALID_INPUT', `${field}: enter 1 to 100 characters.`);
    });
    if (!live.has(databaseName)) {
      fail(400, 'INVALID_INPUT', 'databaseName: choose a database from the list.');
    }
    if ([...databases.values()].some((entry) => entry.databaseName === databaseName)) {
      fail(409, 'ALREADY_REGISTERED', 'This database is already registered.');
    }
    const id = newId();
    const entry = { id, name, owner, databaseName, ...readTargets(body), createdAt: new Date() };
    databases.set(id, entry);
    if (databaseName === SAMPLE_DB) mark('sample');
    return { database: databaseView(entry) };
  }

  function removeEntry({ id, databaseName }) {
    assertFree(databaseName);
    for (const records of [backups, reports]) {
      for (const record of newestFirst(records, id)) records.delete(record.id);
    }
    databases.delete(id);
    // The story needs the entry with its backups.
    if (databaseName === SAMPLE_DB) for (const step of STEPS) mark(step, false);
  }

  const routes = {
    'GET /api/databases': () => ({
      databases: [...databases.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(databaseView),
    }),
    'GET /api/server-databases': () => {
      const registered = new Set([...databases.values()].map(({ databaseName }) => databaseName));
      return { databases: [...live.keys()].filter((name) => !registered.has(name)).sort() };
    },
    'POST /api/databases': (_, body) => register(body),
    'GET /api/databases/:id': (id) => ({
      database: databaseView(findDatabase(id)),
      backups: newestFirst(backups, id).map(backupView),
      reports: newestFirst(reports, id),
    }),
    'PATCH /api/databases/:id': (id, body) => ({
      database: databaseView(Object.assign(findDatabase(id), readTargets(body))),
    }),
    'DELETE /api/databases/:id': (id) => removeEntry(findDatabase(id)),
    'POST /api/databases/:id/backups': (id) => ({ backupId: startBackup(findDatabase(id)) }),
    'POST /api/backups/:id/tests': (id) => ({ reportId: startTest(findBackup(id)) }),
    'POST /api/backups/:id/recover': (id) => ({ reportId: startRecovery(findBackup(id)) }),
    'POST /api/backups/:id/damaged-copy': (id) => ({ backupId: makeDamagedCopy(findBackup(id)) }),
    'GET /api/reports/:id': (id) => ({ report: findReport(id) }),
    'POST /api/sample': () => {
      assertFree(SAMPLE_DB);
      live.set(SAMPLE_DB, makeShop());
      return { databaseName: SAMPLE_DB };
    },
    'DELETE /api/sample/orders': () => {
      assertFree(SAMPLE_DB);
      const orders = live.get(SAMPLE_DB).get('orders');
      const deleted = orders.documents.length;
      orders.documents = [];
      mark('recovered', false);
      mark('deleted');
      return { deleted };
    },
  };

  // Has the shape of window.fetch, so the pages do not know the difference.
  async function demoFetch(path, { method = 'GET', body } = {}) {
    // A pause for the page to show that it is working.
    await new Promise((resolve) => setTimeout(resolve));
    const id = path.match(/\/([a-f0-9]{24})(?=\/|$)/)?.[1];
    const route = routes[`${method} ${id ? path.replace(id, ':id') : path}`];
    try {
      if (!route) fail(404, 'NOT_FOUND', 'There is nothing at this address.');
      const answer = route(id, body && JSON.parse(body));
      if (answer === undefined) return new Response(null, { status: 204 });
      return Response.json(answer);
    } catch (error) {
      if (!error.status) console.error(error);
      const { status = 500, code = 'INTERNAL', message } = error;
      return Response.json({ error: { code, message } }, { status });
    }
  }

  return {
    fetch: demoFetch,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // The steps done so far. A new Set after each change.
    getDone: () => done,
  };
}
