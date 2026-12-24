import { SAMPLE_DB, SAMPLE_MARKER } from '../safety/guard.js';

// MongoDB's own collections and our marker are never backed up or restored.
export const isUserCollection = (name) =>
  typeof name === 'string' && name !== '' && !name.startsWith('system.') && name !== SAMPLE_MARKER;

// Users can put data in these two, so they are reported. The other system collections, such as
// system.views, only describe collections that are listed themselves.
const holdsUserData = (name, databaseName) =>
  name === 'system.js' || (name === SAMPLE_MARKER && databaseName !== SAMPLE_DB);

function skipReason({ name, type, options = {} }) {
  if (name === 'system.js') return 'It holds stored functions, which RestoreReady does not back up.';
  if (name === SAMPLE_MARKER) return 'RestoreReady uses this name itself. Rename the collection.';
  if (type === 'view') return 'It is a view, which holds no data of its own.';
  if (type === 'timeseries') return 'It is a time-series collection.';
  if (options.capped) return 'It is a capped collection, which has a fixed size.';
  if (options.validator) return 'It has validation rules.';
  // Anything else we do not know could be lost by a restore, so it is never ignored.
  const others = Object.keys(options);
  if (others.length > 0) return `It has special settings: ${others.join(', ')}.`;
  if (type !== 'collection') return `It has an unknown type: ${type}.`;
  return null;
}

export async function listCollections(db) {
  const found = await db.listCollections().toArray();
  const included = [];
  const skipped = [];
  for (const collection of found) {
    if (!isUserCollection(collection.name) && !holdsUserData(collection.name, db.databaseName)) continue;
    const reason = skipReason(collection);
    if (reason) skipped.push({ name: collection.name, reason });
    else included.push(collection.name);
  }
  included.sort();
  return { included, skipped };
}
