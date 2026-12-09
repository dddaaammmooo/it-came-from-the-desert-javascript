// lib/store/fonts.js: the disk fonts (data/fonts.js and the glyph strikes under assets/fonts/) in the shapes
// runtime/engine/gfx.js's font() reads: the entries of a font contents file, and the TextFont of a glyph file as its
// fontFromHunk builds it (tf_CharData the strike of tf_Modulo bytes by tf_YSize rows, tf_CharLoc one long a glyph,
// bit offset in the high word and bit width in the low, tf_CharSpace and tf_CharKern signed words or null). Files are
// looked up by the lower-case path E.assets.resolve gives ("desert1:fonts/newnem/7"), as AmigaDOS ignores case.

/**
 * @param {{CONTENTS: Object<string, object[]>, FONTS: Object<string, object>}} data
 * @param {{png: (rel: string) => {width: number, height: number, pixels: Uint8Array}}} io
 */
export function build(data, io) {
  const lower = (o) => new Map(Object.entries(o).map(([p, v]) => [p.toLowerCase(), v]));
  const contents = lower(data.CONTENTS), fonts = lower(data.FONTS);

  /** The strike bytes of a glyph PNG: each row of modulo bytes, bit 7 of a byte its leftmost pixel. */
  function strike(f) {
    const { width, pixels } = io.png(f.png);
    const bytes = new Uint8Array(f.modulo * f.ySize);
    for (let y = 0; y < f.ySize; y++)
      for (let x = 0; x < f.modulo * 8; x++) if (pixels[y * width + x]) bytes[y * f.modulo + (x >> 3)] |= 0x80 >> (x & 7);
    return bytes;
  }

  return {
    /** Every font contents file, by its path on the disks ("Desert1:fonts/newnem.font"). */
    names: Object.keys(data.CONTENTS),
    /**
     * The entries of a font contents file, in file order ([{file, ysize, style, flags}], a new array each call), or
     * null when the store has no such file.
     * @param {string} path a path as E.assets.resolve gives it (case is ignored)
     */
    contents(path) {
      const list = contents.get(String(path).toLowerCase());
      return list ? list.map((e) => ({ file: e.file, ysize: e.ySize, style: e.style, flags: e.flags })) : null;
    },
    /**
     * The TextFont of a glyph file, a new object each call, or null when the store has no such file.
     * @param {string} path a path as E.assets.resolve gives it (case is ignored)
     * @param {string} name the font's name (gfx.js names a font by the contents file it was asked for)
     */
    textFont(path, name) {
      const f = fonts.get(String(path).toLowerCase());
      if (!f) return null;
      return {
        name, tf_YSize: f.ySize, tf_Style: f.style, tf_Flags: f.flags, tf_XSize: f.xSize, tf_Baseline: f.baseline,
        tf_BoldSmear: f.boldSmear, tf_LoChar: f.loChar, tf_HiChar: f.hiChar, tf_CharData: strike(f), tf_Modulo: f.modulo,
        tf_CharLoc: Uint32Array.from(f.charLoc, ([offset, width]) => ((offset << 16) | width) >>> 0),
        tf_CharSpace: f.charSpace ? Int16Array.from(f.charSpace) : null,
        tf_CharKern: f.charKern ? Int16Array.from(f.charKern) : null,
      };
    },
  };
}
