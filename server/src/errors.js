import mongoose from 'mongoose';

export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function assertId(id) {
  if (/^[a-f0-9]{24}$/.test(id)) return;
  throw new AppError(400, 'INVALID_ID', 'This is not a valid ID.');
}

export const databaseUnavailable = (message) =>
  new AppError(503, 'DATABASE_UNAVAILABLE', message);

// MongoDB's codes for "this server is stopping, starting or not the primary at the moment".
const UNAVAILABLE_CODES = [91, 189, 10107, 11600, 11602, 13435, 13436];

// True if MongoDB could not be reached, so the same work can succeed later.
export function isConnectionError(error) {
  const { MongoNetworkError, MongoServerSelectionError } = mongoose.mongo;
  return (
    error instanceof MongoNetworkError ||
    error instanceof MongoServerSelectionError ||
    UNAVAILABLE_CODES.includes(error.code) ||
    // Mongoose holds operations back while disconnected, then gives up with this plain error.
    (error instanceof mongoose.Error && /buffering timed out/.test(error.message))
  );
}

// For the terminal: what failed and where, without the message, which can hold document values.
export function describeError(error) {
  const { name = 'Unknown error', codeName, code, message = '', stack = '' } = error ?? {};
  const kind = codeName ?? code;
  const text = String(stack);
  // The stack starts with the message, which can have several lines.
  const start = text.indexOf(message);
  const frames = text
    .slice(start === -1 ? 0 : start + message.length)
    .split('\n')
    .filter((line) => line.startsWith('    at '));
  return [kind === undefined ? name : `${name} (${kind})`, ...frames].join('\n');
}

function toAppError(error) {
  if (error instanceof AppError) return error;
  // These two come from Express's JSON body reader.
  if (error.type === 'entity.parse.failed') {
    return new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  }
  if (error.status >= 400 && error.status < 500) {
    return new AppError(error.status, 'BAD_REQUEST', 'The server could not read this request.');
  }
  console.error(describeError(error));
  return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong. See the server terminal.');
}

// Express knows this is an error handler because it has four parameters.
export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const { status, code, message } = toAppError(error);
  res.status(status).json({ error: { code, message } });
}
