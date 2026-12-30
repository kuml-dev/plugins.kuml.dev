/** A failed check with a stable code and, where there is one, the way out. */
export class CheckError extends Error {
  constructor(code, message, fix) {
    super(message);
    this.name = 'CheckError';
    this.code = code;
    this.fix = fix;
  }
}
