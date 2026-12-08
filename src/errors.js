// Errors that map to an HTTP status. Thrown by routes and services.
class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const badRequest = (message) => new HttpError(400, 'bad_request', message);
const notFound = (message) => new HttpError(404, 'not_found', message);
const conflict = (message) => new HttpError(409, 'conflict', message);
const notImplemented = (name) => new HttpError(501, 'not_implemented', `${name} is not implemented yet`);

module.exports = { HttpError, badRequest, notFound, conflict, notImplemented };
