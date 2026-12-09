'use strict';
// node tests/fonts.store.test.js - the game's disk font on the store alone
// (game_harness raw: false, the browser's situation: no disk bytes at all)
// against the font files with no store (store: false, the oracle):
// E.gfx.font for every size from 1 to 24 (the nearest height chosen the
// same way), text.js's open_font through E.gl.OpenDiskFont, and every
// character drawn through E.gl.Text, the way DPrint draws. Needs
// npm run extract first.
require('./esm.js');
const harness = require('./game_harness.js');
const {tester} = require('./os.harness.js');
const t = tester('fonts.store');

const FIELDS = ['name', 'tf_YSize', 'tf_Style', 'tf_Flags', 'tf_XSize', 'tf_Baseline', 'tf_BoldSmear', 'tf_LoChar',
  'tf_HiChar', 'tf_Modulo'];
const same = (a, b) => !a || !b ? a === b : a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);
function sameFont(a, b){
  if (!a || !b) return false;
  const n = b.tf_Modulo * b.tf_YSize;
  return FIELDS.every(k => a[k] === b[k]) && ['tf_CharLoc', 'tf_CharSpace', 'tf_CharKern'].every(k => same(a[k], b[k])) &&
    same(a.tf_CharData.subarray(0, n), b.tf_CharData.subarray(0, n));
}

(async () => {
  const S = harness({main: false, mouse: false, raw: false});
  const O = harness({main: false, mouse: false, store: false});
  if (!(S.E.store && S.E.store.fonts)) { console.log('fonts.store: no fonts in the store: run npm run extract'); process.exit(1); }

  // no disk bytes in store mode: the font files cannot be read
  let threw = false;
  try { S.E.assets.font('newnem/7'); } catch (e) { threw = /in the store/.test(e.message); }
  t.ok(threw, 'store mode has no raw bytes of the glyph files');

  let sizes = 0;
  for (let size = 1; size <= 24; size++) if (sameFont(S.E.gfx.font('newnem.font', size), O.E.gfx.font('newnem.font', size))) sizes++;
  t.eq(sizes, 24, 'E.gfx.font newnem.font, sizes 1 to 24');
  t.eq(S.E.gfx.font('newnem.font', 7), S.E.gfx.font('newnem.font', 7), 'store fonts are cached as file fonts are');
  t.eq(S.E.gfx.font('nosuch.font', 8), null, 'a font on no disk');

  // open_font and E.gl.Text, every character 1 to 255 in both sizes
  const line = {buf: Uint8Array.from({length: 256}, (_, i) => (i + 1) & 255), off: 0};
  for (const size of [7, 10]) {
    const out = [];
    for (const g of [S, O]) {
      const rp = g.E.gl.InitRastPort({});
      const ok = await g.C.open_font('newnem.font', size);
      rp.BitMap = g.E.gfx.bitmap(4096, 24, 5);
      g.E.gl.SetFont(rp, g.G.MyFont);
      g.E.gl.SetAPen(rp, 3);
      g.E.gl.Move(rp, 0, 12);
      g.E.gl.Text(rp, line, 255);
      out.push({ok, x: rp.cp_x, len: g.E.gl.TextLength(rp, line, 255), pix: rp.BitMap.pix, ysize: g.G.MyFont.tf_YSize});
    }
    const [s, o] = out;
    t.ok(s.ok === 1 && o.ok === 1 && s.ysize === size, `open_font newnem.font ${size}`);
    t.ok(s.x === o.x && s.len === o.len && same(s.pix, o.pix), `E.gl.Text of every character, size ${size}`);
  }
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
