export class ApiException extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (status, code, message) => new ApiException(status, code, message);
export const bad = (message, code = 'validation') => new ApiException(400, code, message);
