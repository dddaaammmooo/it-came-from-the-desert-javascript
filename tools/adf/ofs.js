// tools/adf/ofs.js: the AmigaDOS Old File System of one disk image, read-only. The root block (880)
// holds the volume name and the hash table of the root directory; a directory or file header block chains its
// hash collisions; a file header lists its data blocks, last first, continued in extension blocks; an OFS data
// block holds 488 bytes after a 24-byte header (docs/disk-layout.md, config/fslayout.tsv). Names compare without
// case, as AmigaDOS compares them, and hash as AmigaDOS hashes them (ASCII upper-casing on a DOS\0 disk, the
// international rule when the boot block's flag asks for it). Every block read is checked: its type, its own key,
// its checksum and, for a data block, the file it belongs to and its sequence number; a broken chain throws
// MediaFormatError. The port reads files by the path the game's own code names (a C string of the program, read
// from the disk) or by the header block of assets.js.
import { MediaFormatError } from "./verify.js";
import { BLOCK_BYTES, BLOCKS, block, checkAdf } from "./adf.js";

/** The root block of a double-density disk. */
export const ROOT_BLOCK = 880;
/** Slots of a directory's hash table on a 512-byte block. */
export const HASH_SLOTS = 72;
/** Payload bytes of an OFS data block (512 less its 24-byte header). */
export const OFS_DATA_BYTES = BLOCK_BYTES - 24;

/** Primary block types (offset 0). */
const T_HEADER = 2;
const T_DATA = 8;
const T_LIST = 16;
/** Secondary types (offset 508). */
const ST_ROOT = 1;
const ST_USERDIR = 2;
const ST_FILE = -3;
/** Field offsets inside a 512-byte block (the dos/filehandler.h layout of Kickstart 1.3). */
const OFF = Object.freeze({
  type: 0, key: 4, highSeq: 8, dataSize: 12, nextData: 16, checksum: 20, table: 24,
  byteSize: 324, nameLen: 432, name: 433, hashChain: 496, parent: 500, extension: 504, secType: 508,
});
/** The longest name a header holds. */
const NAME_MAX = 30;

/**
 * The upper case of one character code as AmigaDOS compares names: a..z always; the Latin-1 letters 224..254
 * (but not 247, the division sign) too on an international disk.
 * @param {number} c @param {boolean} intl
 * @returns {number}
 */
function upper(c, intl) {
  if (c >= 0x61 && c <= 0x7a) return c - 32;
  if (intl && c >= 0xe0 && c <= 0xfe && c !== 0xf7) return c - 32;
  return c;
}

/**
 * The AmigaDOS hash of a name for a 72-entry hash table: the length, then hash = hash x 13 + upper(c) kept to 11
 * bits for each character, modulo 72.
 * @param {string} name
 * @param {boolean} [intl] the international upper-casing (a DOS\2 or DOS\3 disk)
 * @returns {number} 0..71
 */
export function hashName(name, intl = false) {
  let h = name.length;
  for (let i = 0; i < name.length; i++) h = (h * 13 + upper(name.charCodeAt(i) & 0xff, intl)) & 0x7ff;
  return h % HASH_SLOTS;
}

/**
 * Whether two names are the same name to AmigaDOS (same length, same characters without case).
 * @param {string} a @param {string} b @param {boolean} intl
 * @returns {boolean}
 */
export function sameName(a, b, intl = false) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (upper(a.charCodeAt(i) & 0xff, intl) !== upper(b.charCodeAt(i) & 0xff, intl)) return false;
  }
  return true;
}

/**
 * The big-endian 32-bit word at offset of a block, unsigned.
 * @param {Uint8Array} b @param {number} off
 * @returns {number}
 */
function u32(b, off) {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

/**
 * The big-endian 32-bit word at offset of a block, signed.
 * @param {Uint8Array} b @param {number} off
 * @returns {number}
 */
function s32(b, off) {
  return u32(b, off) | 0;
}

/**
 * Whether a block's longwords sum to zero, the checksum rule of every header, list and OFS data block.
 * @param {Uint8Array} b
 * @returns {boolean}
 */
export function checksumOk(b) {
  let sum = 0;
  for (let off = 0; off < BLOCK_BYTES; off += 4) sum = (sum + u32(b, off)) >>> 0;
  return sum === 0;
}

/**
 * The longword to store at offset 20 so that a block's longwords sum to zero (for the tests' synthetic disks).
 * @param {Uint8Array} b the block with its checksum field zero
 * @returns {number}
 */
export function checksumFor(b) {
  let sum = 0;
  for (let off = 0; off < BLOCK_BYTES; off += 4) if (off !== OFF.checksum) sum = (sum + u32(b, off)) >>> 0;
  return (0x100000000 - sum) >>> 0;
}

/**
 * The name field of a header block (a length byte, then up to 30 Latin-1 characters).
 * @param {Uint8Array} b
 * @returns {string}
 */
function nameOf(b) {
  const n = Math.min(b[OFF.nameLen], NAME_MAX);
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[OFF.name + i]);
  return s;
}

/** One OFS volume: an ADF whose SHA-256 has been checked. */
export class OfsVolume {
  /**
   * @param {Uint8Array} adf the whole image
   */
  constructor(adf) {
    checkAdf(adf, "the volume");
    this.adf = adf;
    const boot = block(adf, 0);
    if (boot[0] !== 0x44 || boot[1] !== 0x4f || boot[2] !== 0x53) {
      throw new MediaFormatError("the boot block names no AmigaDOS file system");
    }
    /** The boot block's file system flags: bit 0 the fast file system, bit 1 international names. */
    this.flags = boot[3];
    if (this.flags & 1) throw new MediaFormatError("the disk is a fast file system volume, not OFS");
    this.international = (this.flags & 2) !== 0;
    this.headerBlock(ROOT_BLOCK, ST_ROOT);
  }

  /**
   * A header block, checked: primary type header, its own key (0 for the root), the checksum and, when given,
   * the secondary type.
   * @param {number} n @param {number} [secType]
   * @returns {Uint8Array}
   */
  headerBlock(n, secType) {
    const b = block(this.adf, n);
    if (s32(b, OFF.type) !== T_HEADER) throw new MediaFormatError(`block ${n} is no header block`);
    if (n !== ROOT_BLOCK && u32(b, OFF.key) !== n) {
      throw new MediaFormatError(`header block ${n} holds the key ${u32(b, OFF.key)}`);
    }
    if (!checksumOk(b)) throw new MediaFormatError(`header block ${n} fails its checksum`);
    if (secType !== undefined && s32(b, OFF.secType) !== secType) {
      throw new MediaFormatError(`header block ${n} has secondary type ${s32(b, OFF.secType)}, not ${secType}`);
    }
    return b;
  }

  /**
   * The volume name of the root block.
   * @returns {string}
   */
  get name() {
    return nameOf(this.headerBlock(ROOT_BLOCK, ST_ROOT));
  }

  /**
   * What a header block is: "root", "dir" or "file".
   * @param {number} n
   * @returns {"root"|"dir"|"file"}
   */
  kind(n) {
    const st = s32(this.headerBlock(n), OFF.secType);
    if (st === ST_ROOT) return "root";
    if (st === ST_USERDIR) return "dir";
    if (st === ST_FILE) return "file";
    throw new MediaFormatError(`header block ${n} has the unknown secondary type ${st}`);
  }

  /**
   * The entries of a directory block, in hash slot order and, within a slot, chain order.
   * @param {number} dir the root block or a directory header
   * @returns {Array<{name:string, header:number, kind:string}>}
   */
  entries(dir) {
    const d = this.headerBlock(dir);
    const st = s32(d, OFF.secType);
    if (st !== ST_ROOT && st !== ST_USERDIR) throw new MediaFormatError(`header block ${dir} is no directory`);
    const out = [];
    for (let slot = 0; slot < HASH_SLOTS; slot++) {
      let n = u32(d, OFF.table + 4 * slot);
      for (let steps = 0; n; steps++) {
        if (steps > BLOCKS) throw new MediaFormatError(`the hash chain of directory ${dir} loops`);
        const b = this.headerBlock(n);
        if (u32(b, OFF.parent) !== dir) throw new MediaFormatError(`header block ${n} names another parent`);
        out.push({ name: nameOf(b), header: n, kind: this.kind(n) });
        n = u32(b, OFF.hashChain);
      }
    }
    return out;
  }

  /**
   * The header block of one name inside a directory, by its hash slot and chain, or null.
   * @param {number} dir @param {string} name
   * @returns {number|null}
   */
  find(dir, name) {
    const d = this.headerBlock(dir);
    let n = u32(d, OFF.table + 4 * hashName(name, this.international));
    for (let steps = 0; n; steps++) {
      if (steps > BLOCKS) throw new MediaFormatError(`the hash chain of directory ${dir} loops`);
      const b = this.headerBlock(n);
      if (sameName(nameOf(b), name, this.international)) return n;
      n = u32(b, OFF.hashChain);
    }
    return null;
  }

  /**
   * The header block of a path below the root ("data/world.map.z" style, `/` between names), or null. The empty
   * path is the root block itself; a path with an empty name in it is no path.
   * @param {string} path
   * @returns {number|null}
   */
  lookup(path) {
    if (path === "") return ROOT_BLOCK;
    const names = path.split("/");
    let cur = ROOT_BLOCK;
    for (let i = 0; i < names.length; i++) {
      if (!names[i] || names[i].length > NAME_MAX) return null;
      if (i > 0 && this.kind(cur) === "file") return null;
      const next = this.find(cur, names[i]);
      if (next === null) return null;
      cur = next;
    }
    return cur;
  }

  /**
   * The byte size a file header records.
   * @param {number} header
   * @returns {number}
   */
  size(header) {
    return u32(this.headerBlock(header, ST_FILE), OFF.byteSize);
  }

  /**
   * The data block numbers of a file in order: the header's table (filled from its last slot down), then each
   * extension block's.
   * @param {number} header
   * @returns {number[]}
   */
  dataBlocks(header) {
    const h = this.headerBlock(header, ST_FILE);
    const want = Math.ceil(u32(h, OFF.byteSize) / OFS_DATA_BYTES);
    const out = [];
    let b = h;
    let n = header;
    for (let steps = 0; ; steps++) {
      if (steps > BLOCKS) throw new MediaFormatError(`the extension chain of file ${header} loops`);
      const used = u32(b, OFF.highSeq);
      if (used > HASH_SLOTS) throw new MediaFormatError(`block ${n} lists ${used} data blocks`);
      for (let k = 0; k < used && out.length < want; k++) out.push(u32(b, OFF.table + 4 * (HASH_SLOTS - 1 - k)));
      const ext = u32(b, OFF.extension);
      if (out.length >= want || !ext) break;
      b = block(this.adf, ext);
      n = ext;
      if (s32(b, OFF.type) !== T_LIST || u32(b, OFF.key) !== ext || !checksumOk(b) ||
          u32(b, OFF.parent) !== header) {
        throw new MediaFormatError(`extension block ${ext} of file ${header} is broken`);
      }
    }
    if (out.length < want) throw new MediaFormatError(`file ${header} lists ${out.length} of ${want} data blocks`);
    return out;
  }

  /**
   * The bytes of the file whose header is block `header` (its data blocks in order, cut to the file size).
   * @param {number} header
   * @returns {Uint8Array}
   */
  readByHeader(header) {
    const size = this.size(header);
    const out = new Uint8Array(size);
    let at = 0;
    this.dataBlocks(header).forEach((n, i) => {
      const b = block(this.adf, n);
      const len = u32(b, OFF.dataSize);
      if (s32(b, OFF.type) !== T_DATA || u32(b, OFF.key) !== header || u32(b, OFF.highSeq) !== i + 1 ||
          len > OFS_DATA_BYTES || !checksumOk(b)) {
        throw new MediaFormatError(`data block ${n} (number ${i + 1} of file ${header}) is broken`);
      }
      const take = Math.min(len, size - at);
      out.set(b.subarray(24, 24 + take), at);
      at += take;
    });
    if (at !== size) throw new MediaFormatError(`file ${header} holds ${at} of its ${size} bytes`);
    return out;
  }

  /**
   * The bytes of the file at path; throws MediaFormatError when no file has that path.
   * @param {string} path
   * @returns {Uint8Array}
   */
  readFile(path) {
    const n = this.lookup(path);
    if (n === null) throw new MediaFormatError(`no file ${path} on the volume`);
    if (this.kind(n) !== "file") throw new MediaFormatError(`${path} is a directory, not a file`);
    return this.readByHeader(n);
  }

  /**
   * The names in a directory ("" for the root).
   * @param {string} [path]
   * @returns {string[]}
   */
  list(path = "") {
    const n = this.lookup(path);
    if (n === null) throw new MediaFormatError(`no directory ${path || "(root)"} on the volume`);
    return this.entries(n).map((e) => e.name);
  }

  /**
   * Every file and directory below a directory, depth first, with its path, header block and kind (and size for
   * a file).
   * @param {string} [path] where to start ("" the root)
   * @returns {Array<{path:string, header:number, kind:string, size?:number}>}
   */
  walk(path = "") {
    const start = this.lookup(path);
    if (start === null) throw new MediaFormatError(`no directory ${path || "(root)"} on the volume`);
    const out = [];
    /** Visit one directory's entries, recursing into subdirectories. */
    const visit = (dir, prefix, depth) => {
      if (depth > 64) throw new MediaFormatError("the directory tree nests too deep");
      for (const e of this.entries(dir)) {
        const p = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.kind === "file") out.push({ path: p, header: e.header, kind: "file", size: this.size(e.header) });
        else {
          out.push({ path: p, header: e.header, kind: e.kind });
          visit(e.header, p, depth + 1);
        }
      }
    };
    visit(start, path, 0);
    return out;
  }
}
