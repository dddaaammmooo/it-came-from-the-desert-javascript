// tools/adf/adf.js: the ADF container. An ADF is a plain dump of an Amiga double-density floppy's
// sector payloads: 80 cylinders, 2 heads, 11 sectors of 512 bytes, 901,120 bytes; block b lies at offset b x 512
// (docs/disk-layout.md). Both disks of this game are AmigaDOS OFS volumes, read through loader/ofs.js. A gzip-packed
// .adz is unwrapped first (DecompressionStream in the browser and in Node 18 and later, node:zlib when a platform
// lacks it). Track 159 of disk A, the key track, is zeros in every ADF (its weak bits do not survive the decoding):
// the port reads nothing there.
import { MediaFormatError } from "./verify.js";

/** Bytes per block, blocks per disk and bytes of a whole ADF. */
export const BLOCK_BYTES = 512;
export const BLOCKS = 1760;
export const ADF_BYTES = BLOCK_BYTES * BLOCKS;
/** File-input accept list: a plain ADF or a gzip-packed one. */
export const ADF_ACCEPT = ".adf,.adz";
/** The first two bytes of every gzip stream (RFC 1952). */
const GZIP_MAGIC = [0x1f, 0x8b];

/**
 * Refuse anything that is not a whole double-density ADF.
 * @param {Uint8Array} bytes @param {string} [what] the image's name, for the message
 */
export function checkAdf(bytes, what = "the image") {
  if (!(bytes instanceof Uint8Array)) throw new MediaFormatError(`${what} is not a byte array`);
  if (bytes.length !== ADF_BYTES) {
    throw new MediaFormatError(`${what} is ${bytes.length} bytes; a double-density ADF is ${ADF_BYTES}`);
  }
}

/**
 * One block of an ADF, as a view (no copy).
 * @param {Uint8Array} adf @param {number} n block number 0..1759
 * @returns {Uint8Array}
 */
export function block(adf, n) {
  if (!Number.isInteger(n) || n < 0 || n >= BLOCKS || (n + 1) * BLOCK_BYTES > adf.length) {
    throw new MediaFormatError(`block ${n} is outside the disk (0 to ${BLOCKS - 1})`);
  }
  return adf.subarray(n * BLOCK_BYTES, (n + 1) * BLOCK_BYTES);
}

/**
 * Whether bytes start like a gzip stream.
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
export function isGzip(bytes) {
  return bytes.length >= 2 && bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];
}

/**
 * Inflate a gzip stream with the platform's DecompressionStream, else node:zlib.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
async function gunzip(bytes) {
  if (typeof DecompressionStream === "function" && typeof Response === "function") {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const zlib = await import("node:zlib");
  return new Uint8Array(zlib.gunzipSync(bytes));
}

/**
 * The plain ADF bytes of a picked file: an .adz (gzip) is inflated, anything else is returned as it is.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
export async function unwrapAdf(bytes) {
  if (!isGzip(bytes)) return bytes;
  try {
    return await gunzip(bytes);
  } catch (e) {
    throw new MediaFormatError(`the gzip-packed image cannot be unpacked (${e && e.message ? e.message : e})`);
  }
}
