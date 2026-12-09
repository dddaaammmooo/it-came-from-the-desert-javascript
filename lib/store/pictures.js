// lib/store/pictures.js: the Smash pictures of the disks (data/pictures.js and the PNG files under assets/pictures/)
// in the shape picload.js's store path reads (OpenStoreSmash, ReadStoreSmash). A file or archive member holds one
// picture or a group of them; each picture comes back with the fields of struct SmashHeader as ReadSmash leaves them
// in G.SmashHdr, its 128-byte colour block (struct Colors: cmap[96] as R, G, B bytes, then four struct CRange of 8
// bytes) rebuilt from the $0RGB words and cycle ranges when it has one, and the colour indices of its decoded
// bitmap (BytesPerRow * 8 by h, the padding pixels included) from its PNG. Names are looked up by the lower-case
// path E.assets.resolve gives ("desert3:wani/ants"), as AmigaDOS ignores case.

/** Bytes of struct Colors: 32 colours of R, G, B, then 4 CRanges {short count, rate, flags; UBYTE low, high}. */
const MAXCOL = 32, MAXNCYCS = 4, CRANGE_SIZE = 8, COLORS_SIZE = MAXCOL * 3 + MAXNCYCS * CRANGE_SIZE;

/**
 * The colour block of a picture as ReadSmash reads it from the file: each 4-bit gun of a $0RGB word in the high
 * nibble of its byte (the low nibbles are 0 in every picture of the game, which tools/extract/pictures.js checks),
 * then the cycle ranges big-endian.
 * @param {number[]} colours 32 $0RGB words
 * @param {{count: number, rate: number, flags: number, low: number, high: number}[]} cycles 4 ranges
 * @returns {Uint8Array}
 */
export function colourBlock(colours, cycles) {
  const b = new Uint8Array(COLORS_SIZE);
  colours.forEach((w, i) => {
    b[3 * i] = ((w >> 8) & 15) << 4;
    b[3 * i + 1] = ((w >> 4) & 15) << 4;
    b[3 * i + 2] = (w & 15) << 4;
  });
  cycles.forEach((r, i) => {
    const p = MAXCOL * 3 + CRANGE_SIZE * i;
    for (const [k, v] of [[0, r.count], [2, r.rate], [4, r.flags]]) { b[p + k] = (v >> 8) & 255; b[p + k + 1] = v & 255; }
    b[p + 6] = r.low;
    b[p + 7] = r.high;
  });
  return b;
}

/**
 * @param {{PICTURES: Object<string, object|object[]>, DEFAULT_PALETTE: number[]}} data
 * @param {{png: (rel: string) => {width: number, height: number, pixels: Uint8Array}}} io
 * @param {{disk?: {names: string[], entry: (p: string) => {members?: {name: string}[]}}}} store
 */
export function build(data, io, store) {
  // every name on the disks (files and archive members), to tell a file that holds no picture from a missing name
  const onDisk = new Set();
  if (store.disk) {
    for (const p of store.disk.names) {
      onDisk.add(p.toLowerCase());
      for (const m of store.disk.entry(p).members || []) onDisk.add(`${p}/${m.name}`.toLowerCase());
    }
  }
  const byPath = new Map();
  for (const [p, v] of Object.entries(data.PICTURES)) byPath.set(p.toLowerCase(), { name: p, items: [].concat(v), list: null });

  /** One picture of the data module as the store path reads it; the PNG is decoded on first use. */
  function picture(e) {
    const header = {
      body_size: e.body_size, w: e.w, h: e.h, grabx: e.grabx, graby: e.graby, depth: e.depth, masking: e.masking,
      transparentColor: e.transparentColor, SrcDstMap: e.SrcDstMap, flags: e.flags,
    };
    return {
      header,
      colors: e.colours ? colourBlock(e.colours, e.cycles) : null,
      png: e.png,
      /** The colour indices of the decoded bitmap, row by row (null for a picture without a bitmap). */
      get pix() { return e.png ? io.png(e.png).pixels : null; },
    };
  }

  return {
    /** Every file or member that holds pictures, by its path on the disks ("Desert3:WANI/ANTS"). */
    names: Object.keys(data.PICTURES),
    /** The palette of the PNG files of pictures that carry no colours and share no archive with one that does. */
    DEFAULT_PALETTE: data.DEFAULT_PALETTE,
    /**
     * The pictures of one file or member, in file order: [] for a file on the disks that holds none (a MovE
     * script, an archive, a sample), null for a name that is not on the disks.
     * @param {string} path a path as E.assets.resolve gives it (case is ignored)
     */
    file(path) {
      const lc = String(path).toLowerCase();
      const f = byPath.get(lc);
      if (f) return (f.list ||= f.items.map(picture));
      return onDisk.has(lc) ? [] : null;
    },
  };
}
