// lib/png.js: reads the PNG files of assets/ back into the numbers the game draws with. The renderer works in colour
// indices (the game fades and flashes its palettes, so a pixel must stay "colour 7", never a fixed RGB), and a
// browser's own image decoding gives only RGB, which cannot tell two palette entries of the same colour apart. So the
// port reads the PNG itself: the chunks, the zlib stream through the platform's DecompressionStream("deflate"), and
// the five row filters. It handles what tools/png.js writes and what an image editor might save in its place:
// non-interlaced greyscale (colour type 0) or indexed colour (colour type 3) at 1, 2, 4 or 8 bits.
import { FormatError } from "./errors.js";

/** The eight bytes every PNG file starts with. */
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * A big-endian 32-bit value.
 * @param {Uint8Array} b @param {number} at
 * @returns {number}
 */
function u32(b, at) {
  return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}

/**
 * Inflate a zlib stream with the platform's DecompressionStream (browsers, and Node 18 or later).
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The Paeth predictor of PNG filter type 4.
 * @param {number} a left @param {number} b above @param {number} c above left
 * @returns {number}
 */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Undo the row filters in place and return the packed rows back to back (no filter bytes).
 * @param {Uint8Array} raw the inflated image data @param {number} stride bytes of a row @param {number} height
 * @param {number} bpp bytes per pixel for the filters (1 for every format this reads)
 * @returns {Uint8Array}
 */
export function unfilter(raw, stride, height, bpp = 1) {
  if (raw.length < height * (stride + 1)) throw new FormatError("the PNG's image data is shorter than its rows");
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = out.subarray(y * stride, (y + 1) * stride);
    const up = y ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = up ? up[x] : 0;
      const c = up && x >= bpp ? up[x - bpp] : 0;
      switch (type) {
        case 0: row[x] = src[x]; break;
        case 1: row[x] = src[x] + a; break;
        case 2: row[x] = src[x] + b; break;
        case 3: row[x] = src[x] + ((a + b) >> 1); break;
        case 4: row[x] = src[x] + paeth(a, b, c); break;
        default: throw new FormatError(`row ${y} has the unknown PNG filter ${type}`);
      }
    }
  }
  return out;
}

/**
 * Decode a PNG to one value a pixel: the colour index (indexed colour) or the grey level at its bit depth (so a
 * 1-bit mask gives 0 and 1).
 * @param {Uint8Array} bytes the whole file
 * @returns {Promise<{width:number, height:number, bitDepth:number, colorType:number, pixels:Uint8Array,
 *   palette:Array<[number, number, number]>|null}>}
 */
export async function decodePng(bytes) {
  const parsed = parsePng(bytes);
  return pixelsOf(parsed, await inflate(concat(parsed.data)));
}

/**
 * decodePng without a promise, for Node (the tests and tools/verify.js): the zlib stream goes through a synchronous
 * inflate such as node:zlib's inflateSync.
 * @param {Uint8Array} bytes the whole file
 * @param {(z: Uint8Array) => Uint8Array} inflateSync
 */
export function decodePngSync(bytes, inflateSync) {
  const parsed = parsePng(bytes);
  return pixelsOf(parsed, new Uint8Array(inflateSync(concat(parsed.data))));
}

/** The chunks of a PNG: its header, its palette and its IDAT pieces. */
function parsePng(bytes) {
  if (bytes.length < 8 || SIGNATURE.some((v, i) => bytes[i] !== v)) throw new FormatError("not a PNG file");
  let at = 8, header = null, palette = null;
  const data = [];
  while (at + 12 <= bytes.length) {
    const len = u32(bytes, at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      header = { width: u32(body, 0), height: u32(body, 4), bitDepth: body[8], colorType: body[9], interlace: body[12] };
    } else if (type === "PLTE") {
      palette = [];
      for (let i = 0; i + 2 < body.length; i += 3) palette.push([body[i], body[i + 1], body[i + 2]]);
    } else if (type === "IDAT") {
      data.push(body);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + len;
  }
  if (!header) throw new FormatError("a PNG without its IHDR chunk");
  const { width, height, bitDepth, colorType, interlace } = header;
  if (interlace) throw new FormatError("an interlaced PNG (save it non-interlaced)");
  if (colorType !== 0 && colorType !== 3) throw new FormatError(`PNG colour type ${colorType}: only greyscale or indexed`);
  if (![1, 2, 4, 8].includes(bitDepth)) throw new FormatError(`PNG bit depth ${bitDepth}: only 1, 2, 4 or 8`);
  return { header, palette, data };
}

/** The pixels of a parsed PNG, given its inflated image data. */
function pixelsOf({ header, palette }, inflated) {
  const { width, height, bitDepth, colorType } = header;
  const stride = Math.ceil((width * bitDepth) / 8);
  const packed = unfilter(inflated, stride, height);
  const pixels = new Uint8Array(width * height);
  const perByte = 8 / bitDepth, mask = (1 << bitDepth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = packed[y * stride + Math.floor(x / perByte)];
      const shift = 8 - bitDepth * ((x % perByte) + 1);
      pixels[y * width + x] = (byte >> shift) & mask;
    }
  }
  return { width, height, bitDepth, colorType, pixels, palette };
}

/**
 * The chunks' bytes joined.
 * @param {Uint8Array[]} parts
 * @returns {Uint8Array}
 */
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
