import { SAMPLE_MARKER } from '../safety/guard.js';

// MongoDB's own collections and our marker are neither backed up nor reported as skipped.
export const isUserCollection = (name) =>
  typeof name === 'string' && name !== '' && !name.startsWith('system.') && name !== SAMPLE_MARKER;

function skipReason({ type, options = {} }) {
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
  for (const collection of found.filter((c) => isUserCollection(c.name))) {
    const reason = skipReason(collection);
    if (reason) skipped.push({ name: collection.name, reason });
    else included.push(collection.name);
  }
  included.sort();
  return { included, skipped };
}
