// tools/adf/verify.js: the check every picked disk image passes before a byte of it is read. The port
// accepts only the three disk images of media.js (from the repository's config/media.tsv): a file of the
// wrong size is refused at once, a file of the right size must have one of the listed SHA-256 hashes, computed with
// SubtleCrypto (globalThis.crypto.subtle; Node 18 without the global falls back to node:crypto's
// webcrypto). Nothing is uploaded.
import { MEDIA } from "./media.js";

/** A picked file that is no accepted disk image (wrong size, or the right size with other contents). */
export class MediaMismatchError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "MediaMismatchError";
  }
}

/** An accepted disk image whose contents cannot be read as the format expects (a broken file system). */
export class MediaFormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "MediaFormatError";
  }
}

/**
 * The SubtleCrypto of this platform: the browser's (and Node 19+'s) global, else node:crypto's webcrypto.
 * @returns {Promise<SubtleCrypto>}
 */
async function subtle() {
  if (globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto.subtle;
  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.webcrypto.subtle;
}

/**
 * The lower-case hex SHA-256 of bytes.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await (await subtle()).digest("SHA-256", bytes));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/**
 * The names of the accepted disks, for a refusal message.
 * @param {ReadonlyArray<object>} media
 * @returns {string}
 */
function acceptedList(media) {
  return media.map((m) => `disk ${m.id} (${m.name})`).join(" or ");
}

/**
 * The media row a picked image is: by size first, then by SHA-256 against every row (so a disk picked in the
 * other slot is still recognised). Throws MediaMismatchError naming the accepted disks otherwise.
 * @param {Uint8Array} bytes the whole image (an .adz already unwrapped)
 * @param {{media?:ReadonlyArray<object>, name?:string}} [opts] the rows (default media.js) and the file's name for
 *   the message
 * @returns {Promise<{id:string, name:string, format:string, size:number, sha256:string}>}
 */
export async function matchMedium(bytes, opts = {}) {
  const media = opts.media || MEDIA;
  const name = opts.name || "the picked file";
  const sized = media.filter((m) => m.size === bytes.length);
  if (!sized.length) {
    throw new MediaMismatchError(`${name} is ${bytes.length} bytes, not a disk image of this game: it needs ` +
      `${acceptedList(media)}, ${[...new Set(media.map((m) => m.size))].join(" or ")} bytes.`);
  }
  const hash = await sha256Hex(bytes);
  const row = sized.find((m) => m.sha256 === hash);
  if (!row) {
    throw new MediaMismatchError(`${name} has the size of a disk image but other contents (SHA-256 ` +
      `${hash.slice(0, 12)}...): the port runs only from ${acceptedList(media)}.`);
  }
  return row;
}
