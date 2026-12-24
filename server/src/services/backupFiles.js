import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { pipeline } from 'node:stream/promises';
import { constants, createGunzip, createGzip } from 'node:zlib';
import { backupsPath } from '../config.js';
import { AppError } from '../errors.js';

const BACKUP_ID = /^[a-f0-9]{24}$/;
const FINGERPRINT = /^[a-f0-9]{64}$/;

// The only place that turns an ID into a path.
export function backupFolder(backupId) {
  const id = String(backupId);
  if (!BACKUP_ID.test(id)) throw new AppError(400, 'INVALID_ID', 'This is not a valid backup ID.');
  return join(backupsPath(), id);
}

export const dataFile = (backupId) => join(backupFolder(backupId), 'data.jsonl.gz');
export const fingerprintFile = (backupId) => join(backupFolder(backupId), 'fingerprints.jsonl.gz');

// The retries are for Windows, where a file closed a moment ago can still be busy.
export const removeBackupFolder = (backupId) =>
  rm(backupFolder(backupId), { recursive: true, force: true, maxRetries: 5 });

async function* withLineEnds(lines) {
  for await (const line of lines) yield `${line}\n`;
}

// Takes any iterable of lines. pipeline waits when the disk is slow, and stops all parts on an error.
export async function writeLines(path, lines) {
  // 'wx' refuses to replace a file that exists.
  const file = createWriteStream(path, { flags: 'wx' });
  const closed = new Promise((resolve) => file.once('close', resolve));
  try {
    await pipeline(withLineEnds(lines), createGzip(), file);
  } finally {
    // Windows cannot delete an open file.
    await closed;
  }
}

const isDamage = (error) => ['Z_DATA_ERROR', 'Z_BUF_ERROR', 'Z_NEED_DICT'].includes(error.code);
const isMissing = (error) => error.code === 'ENOENT';

// Unzips by hand, because a pipeline throws away text it already unzipped when it meets damage.
async function* unzip(path, tolerant) {
  // Z_SYNC_FLUSH: a file that was cut off ends quietly instead of with an error.
  const gunzip = createGunzip(tolerant ? { finishFlush: constants.Z_SYNC_FLUSH } : {});
  const ready = [];
  gunzip.on('data', (piece) => ready.push(piece));
  const ended = once(gunzip, 'end'); // rejects on an error
  ended.catch(() => {}); // it is awaited below; this only avoids an "unhandled" crash
  try {
    for await (const chunk of createReadStream(path)) {
      const written = new Promise((resolve) => gunzip.write(chunk, resolve));
      await Promise.race([written, ended]);
      yield* ready.splice(0);
    }
    gunzip.end();
    await ended;
    yield* ready;
  } catch (error) {
    yield* ready;
    throw error;
  } finally {
    gunzip.destroy();
  }
}

// Gives one line at a time. When tolerant, a damaged or missing file gives its readable part, and
// the place where it breaks counts as one more line. Not node:readline: it also splits at U+2028.
export async function* readLines(path, { tolerant = false } = {}) {
  const decoder = new StringDecoder('utf8');
  let pieces = []; // of the current line
  let isBroken = false;
  try {
    for await (const chunk of unzip(path, tolerant)) {
      const [first, ...others] = decoder.write(chunk).split('\n');
      pieces.push(first);
      for (const next of others) {
        yield pieces.join('');
        pieces = [next];
      }
    }
  } catch (error) {
    if (!tolerant || !(isDamage(error) || isMissing(error))) throw error;
    isBroken = true;
  }
  const rest = pieces.join('') + decoder.end();
  if (rest || isBroken) yield rest;
}

async function checksum(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export const checksumsOf = async (backupId) => ({
  data: await checksum(dataFile(backupId)),
  fingerprints: await checksum(fingerprintFile(backupId)),
});

export async function verifyFiles({ _id, checksums }) {
  const files = [
    ['backup file', dataFile(_id), checksums.data],
    ['fingerprint file', fingerprintFile(_id), checksums.fingerprints],
  ];
  for (const [label, path, expected] of files) {
    try {
      if ((await checksum(path)) !== expected) {
        return { ok: false, message: `The ${label} has changed since it was made.` };
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
      return { ok: false, message: `The ${label} is missing.` };
    }
  }
  return { ok: true, message: 'Both checksums match.' };
}

// A line without an ID names a collection, so empty collections are kept too.
export function* fingerprintLines(fingerprints) {
  for (const [collection, documents] of fingerprints) {
    yield JSON.stringify({ collection });
    for (const { id, fingerprint } of documents) yield JSON.stringify({ collection, id, fingerprint });
  }
}

const fingerprintsUnusable = (problem) =>
  new AppError(
    422,
    'FINGERPRINTS_DAMAGED',
    `The fingerprint file is ${problem}, so the records cannot be proven.`,
  );

// All or nothing: a partial list would hide missing documents.
export async function readFingerprints(backupId) {
  const fingerprints = new Map();
  try {
    for await (const line of readLines(fingerprintFile(backupId))) {
      const { collection, id, fingerprint } = JSON.parse(line) ?? {};
      if (typeof collection !== 'string') throw fingerprintsUnusable('damaged');
      if (id === undefined && fingerprint === undefined) {
        fingerprints.set(collection, []);
      } else if (typeof id === 'string' && FINGERPRINT.test(fingerprint) && fingerprints.has(collection)) {
        fingerprints.get(collection).push({ id, fingerprint });
      } else {
        throw fingerprintsUnusable('damaged');
      }
    }
  } catch (error) {
    if (isMissing(error)) throw fingerprintsUnusable('missing');
    if (isDamage(error) || error instanceof SyntaxError) throw fingerprintsUnusable('damaged');
    throw error;
  }
  return fingerprints;
}
