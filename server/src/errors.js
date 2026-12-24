export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const databaseUnavailable = (message) =>
  new AppError(503, 'DATABASE_UNAVAILABLE', message);

function toAppError(error) {
  if (error instanceof AppError) return error;
  // These two come from Express's JSON body reader.
  if (error.type === 'entity.parse.failed') {
    return new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  }
  if (error.status >= 400 && error.status < 500) {
    return new AppError(error.status, 'BAD_REQUEST', 'The server could not read this request.');
  }
  console.error(error);
  return new AppError(500, 'INTERNAL_ERROR', 'Something went wrong. See the server terminal.');
}

// Express knows this is an error handler because it has four parameters.
export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const { status, code, message } = toAppError(error);
  res.status(status).json({ error: { code, message } });
}
