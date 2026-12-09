'use strict';
// node tests/scrollmap.test.js - src/scrollmap.js on the real .til maps and
// tile sheets (decoded by tools/formats via the harness).
const assert = require('assert');
const H = require('./action2_harness');


(async () => {
  const fix = H.fixtures();

  await H.test('LoadTMap: every maze map, border, offsets, limits', async () => {
    for (const name of ['mz1a.til', 'mz1b.til', 'mz2a.til', 'mz2b.til', 'mz3a.til', 'mz3b.til']){
      const env = H.load(), {G, C} = env;
      H.stubFiles(env);
      G.BlankTile = 101; G.map_height = 216; G.ScrollYStep = 9;
      assert.strictEqual(await C.LoadTMap(name), 1);
      const raw = fix.maps[name];
      const w = (raw[4] << 8) | raw[5], h = (raw[6] << 8) | raw[7];
      assert.strictEqual(w, 50); assert.strictEqual(h, 37);
      assert.strictEqual(G.TMapLen, 52 * 39 * 2);
      assert.strictEqual(G.TMapH, 39);
      assert.strictEqual(G.TMapW, 51 * 2);          // (bordered width - 1) * TileW words
      assert.strictEqual(G.TileW, 4);               // bytes
      assert.strictEqual(G.TileH, 27);
      assert.strictEqual(G.SYLimit, cdivi(39 * 27 - 216, 9) + 1);
      for (let c = 0; c < 52; c++) for (let r = 0; r < 39; r++){
        const v = G.TMap[c * 39 + r];
        let want = 101 * 2;
        if (c > 0 && c <= 50 && r > 0 && r <= 37){
          const n = (raw[8 + 2 * ((c - 1) * 37 + r - 1)] << 8) | raw[9 + 2 * ((c - 1) * 37 + r - 1)];
          if (n) want = (n - 1) * 2;
        }
        assert.strictEqual(v, want, `${name} col ${c} row ${r}`);
      }
    }
  });

  await H.test('LoadTMap: hospital floors 1 and 2; missing 0flr.til returns 0', async () => {
    const env = H.load(), {G, C} = env;
    H.stubFiles(env);
    G.map_height = 200; G.ScrollYStep = 10; G.BlankTile = 86;
    assert.strictEqual(await C.LoadTMap('2flr.til'), 1);
    assert.strictEqual(G.TMapH, 14);
    assert.strictEqual(G.TMapW, 17 * 3);
    assert.strictEqual(G.TileW, 6);
    assert.strictEqual(G.SYLimit, cdivi(14 * 40 - 200, 10) + 1);
    assert.strictEqual(G.TMap[0], 86 * 2);
    assert.strictEqual(await C.LoadTMap('1flr.til'), 1);
    assert.strictEqual(G.TMapH, 14);
    assert.strictEqual(G.TMapW, 18 * 3);
    const before = G.TMap;
    assert.strictEqual(await C.LoadTMap('0flr.til'), 0);
    assert.strictEqual(G.TMap, before);
  });

  await H.test('LoadTiles: TileOffs address every tile of Tilz.pic / tiles.dat', async () => {
    for (const [file, rows, tw, th, map] of [['Tilz.pic', 8, 2, 27, 'mz1a.til'], ['tiles.dat', 5, 3, 40, '2flr.til']]){
      const env = H.load(), {G, C} = env;
      H.stubFiles(env);
      G.map_height = 200; G.ScrollYStep = 9; G.BlankTile = 1;
      await C.LoadTMap(map);                        // sets TileW (bytes) and TileH
      await C.LoadTiles(file, rows, 5);
      const sheet = fix.sheets[file.toLowerCase()];
      const cols = sheet.bpr / (tw * 2);
      assert.strictEqual(G.STMapW, sheet.bpr);
      assert.strictEqual(G.STMapH, rows);
      assert.strictEqual(G.TOLen, cols * 2 * rows);
      assert.deepStrictEqual(env.blitTile, [tw * 2, th, sheet.bpr]);
      for (let n = 0; n < cols * rows; n++){
        const off = G.TileOffs[n];
        const c = Math.floor(n / rows), r = n % rows;
        assert.strictEqual(off, r * th * sheet.bpr + c * tw * 2);
        // a pixel found through TileOffs (bytes) in STPlanes[0] is the sheet's
        const x = 5, y = 7;
        const pen = G.STPlanes[0].pix[(off + (x >> 3) + y * G.STMapW) * 8 + (x & 7)];
        assert.strictEqual(pen, sheet.pixels[(r * th + y) * sheet.bpr * 8 + c * tw * 16 + x]);
      }
    }
  });

  await H.test('InitScroll / TakeScreens / RestoreScreens', async () => {
    const env = H.load(), {G, C} = env;
    G.map_width = 320; G.map_height = 216;
    await C.InitScroll();
    assert.strictEqual(G.ScrWidth, 40); assert.strictEqual(G.ScrHeight, 216);
    assert.strictEqual(G.SXCount, 15); assert.strictEqual(G.OldJDir, 1);
    const on = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42}), off = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
    for (let i = 0; i < on.pix.length; i++) on.pix[i] = i % 31;
    G.OnBitMap = on; G.OffBitMap = off;
    assert.strictEqual(await C.TakeScreens(), 1);
    assert.strictEqual(G.DPlanes, off); assert.strictEqual(G.DPlanes1, on);
    // the same pixels, read as 320-pixel lines (BytesPerRow 40)
    assert.deepStrictEqual([on.w, on.h, on.BytesPerRow], [320, Math.floor(336 * 216 / 320), 40]);
    assert.strictEqual(on.pix[2 * 320 + 5], (2 * 320 + 5) % 31);
    G.OnBitMap = off; G.OffBitMap = on;            // the VBI swapped them
    await C.RestoreScreens();
    assert.strictEqual(G.OnBitMap, on); assert.strictEqual(G.OffBitMap, off);
    assert.deepStrictEqual([on.w, on.h, on.BytesPerRow], [336, 216, 42]);
    assert.deepStrictEqual([off.w, off.h], [336, 216]);
  });

  H.done();
})();

function cdivi(a, b){ return Math.trunc(a / b); }
