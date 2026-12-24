import { AppError } from '../errors.js';

const busy = new Set();

export function acquireLock(databaseName) {
  if (busy.has(databaseName)) {
    throw new AppError(
      409,
      'DATABASE_BUSY',
      `Another operation is running on ${databaseName}. Wait for it to finish, then try again.`,
    );
  }
  busy.add(databaseName);

  let released = false;
  return function release() {
    // A second call must not free a lock that a later operation holds.
    if (released) return;
    released = true;
    busy.delete(databaseName);
  };
}
