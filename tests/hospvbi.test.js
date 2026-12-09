'use strict';
// node tests/hospvbi.test.js - src/hospvbi.js on the engine: the screen
// description that replaces the copper list (window, scroll, colours), the
// HospVBI task, the clean-up, and what E.screen renders from it.
const assert = require('assert');
const H = require('./action2_harness');

function setup(width){
  const env = H.load(), {G, C, E} = env;
  G.map_width = width; G.map_height = 200;
  C.InitScroll();
  G.OnBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
  G.OffBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
  C.TakeScreens();
  env.before = {buffer: H.bitmap(320, 200)};
  E.screen.show(env.before);
  return env;
}

(async () => {
  await H.test('HospNewCopList: the window, black, the drawn buffer TOP_MARGIN down, the task', async () => {
    for (const width of [320, 336]){
      const env = setup(width), {G, C, E} = env;
      await E.clock.step(1);                     // env.before becomes current
      let ran = 0; C.HospCopint = () => { ran++; };
      await C.HospNewCopList();
      const d = G.hosp_copper;
      assert.strictEqual(G.OldCL, env.before);
      assert.deepStrictEqual([d.x, d.y, d.width, d.height], [0x90 - 0x61, 0x2C - 0x1C, 288, 180]);
      assert.strictEqual(d.buffer, G.DPlanes);      // HospInitBPlanes pokes CPlanes (the drawn)
      assert.strictEqual(d.scrollY, 10);
      assert.strictEqual(d.scrollX, 0);             // template BPLCON1 $00FF: delay 15
      assert(d.palette.every(c => c === 0));
      await E.clock.step(2);
      assert.strictEqual(E.screen.current, d);
      assert.strictEqual(ran, 2);                   // the server ran each frame
      assert.strictEqual(G.CPlanes1.bm, G.DPlanes1);
    }
  });

  await H.test('the server shows what HospCopint patched; colours; clean-up', async () => {
    const env = setup(336), {G, C, E} = env;
    await E.clock.step(1);
    await C.HospNewCopList();
    for (let n = 0; n < 32; n++) G.OffCMap[n] = 0x100 + n * 7;
    C.HospInitColors();
    assert.strictEqual(G.hosp_copper.palette[31], 0x100 + 31 * 7);
    // a flip with fine scroll 6
    G.SXCount = 6; G.FlipFlag = 1; G.ScrollDir = 0; C.FlipBitMaps = () => {};
    const drawn = G.DPlanes;
    await E.clock.step(1);
    assert.strictEqual(G.FlipFlag, 0);
    assert.strictEqual(G.hosp_copper.buffer, drawn);
    assert.strictEqual(G.hosp_copper.scrollX, 15 - 6);
    // E.screen renders buffer pixel (scrollX, scrollY) at the window's corner
    drawn.pix[10 * drawn.w + 9] = 7; drawn.pix[10 * drawn.w + 10] = 31;
    E.screen.render();
    const f = E.screen.frame;
    assert.strictEqual(f[16 * 384 + 47], E.screen.rgb(0x100 + 7 * 7));
    assert.strictEqual(f[16 * 384 + 48], E.screen.rgb(0x100 + 31 * 7));
    await C.HospCleanCopList();
    G.FlipFlag = 1;
    await E.clock.step(2);
    assert.strictEqual(G.FlipFlag, 1);           // HospVBI no longer runs
    assert.strictEqual(E.screen.current, env.before);
  });

  H.done();
})();
