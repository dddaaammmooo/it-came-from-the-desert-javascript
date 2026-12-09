// lib/errors.js: the error the data helpers throw when bytes do not hold what their format promises (a broken PNG or
// WAV in assets/, a string asked for past its end).

/** Data that cannot be read as its format expects. */
export class FormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "FormatError";
  }
}
