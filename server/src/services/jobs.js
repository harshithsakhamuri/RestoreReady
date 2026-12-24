import mongoose from 'mongoose';
import { prepareAgain } from '../db/connect.js';
import { isConnectionError } from '../errors.js';
import { acquireLock } from '../safety/lock.js';

const active = new Set();

// True while a job of this process works on the record with this ID.
export const isActive = (id) => active.has(String(id));

// Locks the database, creates the job's record and runs the job in the background.
// run must reject only if it could not save how the job ended.
export async function startJob({ databaseName, create, run }) {
  const release = acquireLock(databaseName);
  const _id = new mongoose.mongo.ObjectId();
  // Before the record exists, so the cleanup never sees the record of a live job as abandoned.
  active.add(String(_id));

  function end({ needsCleanup }) {
    active.delete(String(_id));
    if (needsCleanup) prepareAgain();
    release();
  }

  let record;
  try {
    record = await create(_id);
  } catch (error) {
    // The record can be saved although the answer was lost.
    end({ needsCleanup: isConnectionError(error) });
    throw error;
  }
  // Not awaited: the page asks for the result later.
  run(record).then(
    () => end({ needsCleanup: false }),
    (error) => {
      console.error('Could not save the end of a job:', error.codeName ?? error.code ?? error.name);
      end({ needsCleanup: true });
    },
  );
  return record;
}
