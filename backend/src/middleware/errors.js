export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Maps PostgreSQL error codes to HTTP statuses
const PG_ERRORS = { '23502': [400, 'Required value missing'], '23505': [409, 'Already exists'], '23503': [409, 'Referenced record missing or in use'], '23514': [400, 'Invalid value'], '22P02': [400, 'Invalid input'],
  '22007': [400, 'Invalid input'], '22008': [400, 'Invalid input'] }; // invalid / out-of-range date

export function errorHandler(err, req, res, _next) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  // A rule raised by our own triggers (posted accounting entries are immutable): its message is meant for the user
  if (err.code === 'P0001') return res.status(409).json({ error: err.message });
  const pgErr = PG_ERRORS[err.code];
  // Key-conflict details name the duplicate key; other details echo the whole row (may hold salary, bank data)
  if (pgErr) return res.status(pgErr[0]).json({
    error: pgErr[1],
    field: err.column ?? err.constraint,
    ...(['23505', '23503'].includes(err.code) && { detail: err.detail }),
  });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
