// tools/extract/fonts.js: the game's disk font, for data/fonts.js (lib/store/fonts.js) and one 1-bit PNG per glyph
// file under assets/fonts/. Every font contents file on the disks (a FontContentsHeader: $0F00, a count, then one
// 260-byte entry a size: the glyph file's name relative to FONTS:, YSize, Style, Flags) gives its entries; each
// glyph file named there (an Amiga load file holding a DiskFontHeader and its TextFont) is read by
// runtime/engine/gfx.js's own fontFromHunk on the oracle. data/fonts.js keeps the TextFont's metrics (tf_YSize,
// tf_Style, tf_Flags, tf_XSize, tf_Baseline, tf_BoldSmear, tf_LoChar, tf_HiChar, tf_Modulo) and its tables (CharLoc as
// [bit offset, bit width] a glyph, CharSpace and CharKern) for each of the HiChar - LoChar + 2 glyphs (the last is
// the glyph of characters outside the range); the PNG is the glyph strike: tf_Modulo * 8 pixels by tf_YSize rows,
// white where a bit is set.

const be16 = (b, o) => (b[o] << 8) | b[o + 1];

/** The entries of a font contents file, or null when it is not one. */
function contentsOf(c) {
  if (!c || c.length < 4 || be16(c, 0) !== 0x0f00) return null;
  const list = [];
  for (let i = 0; i < be16(c, 2); i++) {
    const o = 4 + i * 260;
    let file = "";
    for (let j = 0; j < 256 && c[o + j]; j++) file += String.fromCharCode(c[o + j]);
    list.push({ file, ySize: be16(c, o + 256), style: c[o + 258], flags: c[o + 259] });
  }
  return list;
}

export async function extract(ctx) {
  const { E } = ctx.oracle();
  const spelling = new Map(Object.keys(ctx.raw.files).map((p) => [p.toLowerCase(), p]));
  const fontsDir = E.assets.resolve("FONTS:");
  const CONTENTS = {}, FONTS = {};
  let strikes = 0;
  for (const p of Object.keys(ctx.raw.files)) {
    if (!/\.font$/i.test(p) || !E.assets.resolve(p).startsWith(`${fontsDir}/`)) continue;
    const list = contentsOf(E.assets.data(p));
    if (!list) continue;
    CONTENTS[p] = list;
    const name = E.assets.resolve(p).slice(fontsDir.length + 1);    // as the game names it: FONTS:newnem.font
    for (const entry of list) {
      const key = spelling.get(E.assets.resolve(`FONTS:${entry.file}`));
      if (!key || FONTS[key]) continue;
      const tf = E.gfx.fontFromHunk(E.assets.font(entry.file), name);
      if (!tf) throw new Error(`${key}: not a font hunk file`);
      const mod = tf.tf_Modulo, data = tf.tf_CharData;
      const png = ctx.emit.bitPng(`fonts/${entry.file.replace(/[^A-Za-z0-9._-]/g, "-")}.png`, mod * 8, tf.tf_YSize,
        (x, y) => (data[y * mod + (x >> 3)] >> (7 - (x & 7))) & 1);
      FONTS[key] = {
        ySize: tf.tf_YSize, style: tf.tf_Style, flags: tf.tf_Flags, xSize: tf.tf_XSize, baseline: tf.tf_Baseline,
        boldSmear: tf.tf_BoldSmear, loChar: tf.tf_LoChar, hiChar: tf.tf_HiChar, modulo: mod,
        charLoc: Array.from(tf.tf_CharLoc, (v) => [v >>> 16, v & 0xffff]),
        charSpace: tf.tf_CharSpace ? Array.from(tf.tf_CharSpace) : null,
        charKern: tf.tf_CharKern ? Array.from(tf.tf_CharKern) : null,
        png,
      };
      strikes++;
    }
  }
  ctx.emit.module("fonts", { CONTENTS, FONTS }, [
    "the disk fonts (lib/store/fonts.js rebuilds runtime/engine/gfx.js's TextFont from them).",
    "CONTENTS: each .font file's entries (glyph file, ySize, style, flags). FONTS: each glyph file's TextFont metrics",
    "and tables (charLoc as [bit offset, bit width] a glyph) with png, its glyph strike (modulo * 8 by ySize, one bit",
    "a pixel).",
  ]);
  return `${Object.keys(CONTENTS).length} contents files, ${strikes} glyph strikes`;
}
