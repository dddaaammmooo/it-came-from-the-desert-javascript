// tools/verify/fonts.js: every font of the store as runtime/engine/gfx.js gives it in store mode (a headless game
// with no raw files, as in the browser) against the oracle's font from the disk files (tools/oracle.js): for each
// contents file and every size from 1 to 24 (so the choice of the nearest height is checked too), E.gfx.font's
// TextFont (its metrics, CharLoc, CharSpace and CharKern, the glyph strike of tf_Modulo * tf_YSize bytes), the width
// and the drawing of a line holding every character from 0 to 255.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("../../tests/esm.js");
const harness = require("../../tests/game_harness.js");

const FIELDS = ["name", "tf_YSize", "tf_Style", "tf_Flags", "tf_XSize", "tf_Baseline", "tf_BoldSmear", "tf_LoChar",
  "tf_HiChar", "tf_Modulo"];
const same = (a, b) => (!a || !b ? a === b : a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]));

/** The fields of two TextFonts that differ. */
function fontDiff(a, b) {
  if (!a || !b) return a === b ? [] : ["font"];
  const d = FIELDS.filter((k) => a[k] !== b[k]);
  for (const k of ["tf_CharLoc", "tf_CharSpace", "tf_CharKern"]) if (!same(a[k], b[k])) d.push(k);
  const n = b.tf_Modulo * b.tf_YSize;
  if (!same(a.tf_CharData.subarray(0, n), b.tf_CharData.subarray(0, n))) d.push("tf_CharData");
  return d;
}

/** Every character 0 to 255 drawn with a font in a fresh bitmap, and the line's width. */
function drawn(g, f) {
  const line = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)).join("");
  const bm = g.E.gfx.bitmap(4096, f.tf_YSize * 2, 1);
  g.E.gfx.text(bm, f, 0, f.tf_Baseline, line, 1, g.E.gfx.JAM1, { noCharge: true, count: 256 });
  return { width: g.E.gfx.textWidth(f, line, 256), pix: bm.pix };
}

export async function verify(ctx) {
  const failures = [];
  const oracle = ctx.oracle();
  const store = harness({ main: false, mouse: false, raw: false });
  store.E.store = ctx.store;                 // the store under test, as tools/verify.js built it
  const fontsDir = oracle.E.assets.resolve("FONTS:");
  let checked = 0;
  for (const p of ctx.store.fonts.names) {
    const name = oracle.E.assets.resolve(p).slice(fontsDir.length + 1);
    for (let size = 1; size <= 24; size++) {
      checked++;
      const s = store.E.gfx.font(name, size), o = oracle.E.gfx.font(name, size);
      const d = fontDiff(s, o);
      if (!o) d.push("no font in the oracle");
      if (!d.length) {
        const a = drawn(store, s), b = drawn(oracle, o);
        if (a.width !== b.width) d.push("textWidth");
        if (!same(a.pix, b.pix)) d.push("text");
      }
      if (d.length) failures.push(`${p} size ${size}: ${d.join(", ")}`);
    }
  }
  return { checked, failures };
}
