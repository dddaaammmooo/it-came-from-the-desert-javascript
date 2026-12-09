'use strict';
// tests/assets.picture.test.js - E.assets.picture()/pictures() on top of
// port-move's C.SmashDecode and C.Masker: a single picture and a group
// file decode, with the same results as calling the decoder directly.
const {load, tester} = require('./os.harness.js');
const t = tester('assets.picture');
const {E, C, run} = load(['runtime/engine/gfx.js', 'runtime/engine/topaz8.js', 'src/listmask.js', 'src/mvdisplay.js', 'src/picload.js'], {files: true});
(async () => {
  const g = await E.assets.pictures('Desert3:WANI/DUDE');
  t.ok(g.length > 1, 'group file: several pictures');
  const d = E.assets.data('Desert3:WANI/DUDE');
  let off = 0, n = 0, same = true;
  while (off < d.length) {
    const {next, info} = C.SmashDecode(d, off);
    const p = g[n++];
    if (!p || p.bitmap.w !== info.bitmap.w || p.bitmap.h !== info.bitmap.h ||
        !p.bitmap.pix.every((v, i) => v === info.bitmap.pix[i])) same = false;
    if (!(next > off)) break;
    off = next;
  }
  t.eq(n, g.length, 'same count as SmashDecode');
  t.ok(same, 'same bitmaps as SmashDecode');
  t.ok(g.every(p => p.mask && p.mask.length === p.bitmap.w * p.bitmap.h), 'masks made by Masker');
  const one = await E.assets.picture('Desert3:WANI/DUDE');
  t.ok(one.bitmap.w === g[0].bitmap.w && one.bitmap.h === g[0].bitmap.h, 'picture() is the first');
  t.eq(await E.assets.picture('Desert3:WANI/NOPE'), null, 'missing picture');
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
