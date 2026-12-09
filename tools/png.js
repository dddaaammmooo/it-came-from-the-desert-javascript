// tools/png.js: a small PNG encoder for the extraction tool (Node). It writes the two kinds this port needs, both
// non-interlaced with filter type 0 on every row (the PNG specification's advice for palette images):
// 8-bit indexed colour (colour type 3) for the pictures, whose PLTE holds the Amiga palette they are shown with so
// any image viewer shows them right, and 1-bit greyscale (colour type 0) for the masks and the font strike.
import { deflateSync } from "node:zlib";

/** The eight bytes every PNG file starts with. */
const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** CRC-32 (ISO 3309) lookup table, as PNG chunks use it. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * CRC-32 of a run of bytes.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * One PNG chunk: length, type, data, CRC of type and data.
 * @param {string} type four ASCII letters @param {Uint8Array} data
 * @returns {Buffer}
 */
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * A PNG file from packed rows (each row already at its bit depth, without the filter byte).
 * @param {{width:number, height:number, bitDepth:number, colorType:number, rows:Uint8Array[],
 *   palette?:Array<[number, number, number]>}} img
 * @returns {Buffer}
 */
function encode(img) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = img.bitDepth;
  ihdr[9] = img.colorType;                       // compression, filter and interlace methods stay 0
  const stride = img.rows[0].length;
  const raw = Buffer.alloc(img.height * (stride + 1));
  img.rows.forEach((row, y) => raw.set(row, y * (stride + 1) + 1));   // filter byte 0: None
  const parts = [Buffer.from(SIGNATURE), chunk("IHDR", ihdr)];
  if (img.palette) parts.push(chunk("PLTE", Uint8Array.from(img.palette.flat())));
  parts.push(chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0)));
  return Buffer.concat(parts);
}

/**
 * An Amiga $0RGB colour word as 8-bit red, green and blue (each 4-bit gun times 17, so $F is 255).
 * @param {number} word
 * @returns {[number, number, number]}
 */
export function rgbOf(word) {
  return [((word >> 8) & 15) * 17, ((word >> 4) & 15) * 17, (word & 15) * 17];
}

/**
 * An 8-bit indexed PNG of a chunky picture. The palette has 2^depth entries, so the file also records the picture's
 * depth (a 4-plane cloud strip has 16 colours, every other picture 32).
 * @param {{width:number, height:number, depth:number, indices:Uint8Array}} pic
 * @param {ArrayLike<number>} palette $0RGB words, at least 2^depth of them
 * @returns {Buffer}
 */
export function indexedPng(pic, palette) {
  const colours = 1 << pic.depth;
  const rows = [];
  for (let y = 0; y < pic.height; y++) rows.push(pic.indices.subarray(y * pic.width, (y + 1) * pic.width));
  return encode({ width: pic.width, height: pic.height, bitDepth: 8, colorType: 3, rows,
    palette: Array.from({ length: colours }, (_, i) => rgbOf(palette[i])) });
}

/**
 * A 1-bit greyscale PNG of one-bit pixels (1 white, 0 black).
 * @param {number} width @param {number} height @param {(x:number, y:number) => number} bit
 * @returns {Buffer}
 */
export function bitPng(width, height, bit) {
  const stride = Math.ceil(width / 8);
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(stride);
    for (let x = 0; x < width; x++) if (bit(x, y)) row[x >> 3] |= 0x80 >> (x & 7);
    rows.push(row);
  }
  return encode({ width, height, bitDepth: 1, colorType: 0, rows });
}
