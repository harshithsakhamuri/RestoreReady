import { createHash } from 'node:crypto';
import mongoose from 'mongoose';

const { BSON } = mongoose.mongo;
const { EJSON } = BSON;

// Canonical: every value is written with its exact type.
const CANONICAL = { relaxed: false };

export const fingerprint = (rawBuffer) => createHash('sha256').update(rawBuffer).digest('hex');

// By default a double 5.0 becomes the number 5, which is saved again as an integer.
export const readDocument = (rawBuffer) =>
  BSON.deserialize(rawBuffer, { promoteValues: false, bsonRegExp: true });

export const idOf = (doc) => EJSON.stringify(doc._id, CANONICAL);

export const encodeLine = (collection, rawBuffer) =>
  EJSON.stringify({ collection, doc: readDocument(rawBuffer) }, CANONICAL);

// Works for document lines and index lines: both are one canonical JSON object.
export const decodeLine = (line) => EJSON.parse(line, CANONICAL);
