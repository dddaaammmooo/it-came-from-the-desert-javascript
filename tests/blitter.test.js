'use strict';
// tests/blitter.test.js - the war game's drawing and display units on the
// native engine (ENGINE.md v2, the real runtime/engine):
//  - blitter.js: BlitTileMap, BlitScreen, BlitNewMap (all four directions,
//    edge tiles), BlitOneTile, BlitClip (cookie cut, Depth plane mask, left /
//    top / bottom clipping, wholly off), BlitShadow / BlitClipShad, ClearBMap,
//    BlitBackTiles with part tiles;
//  - InitBlitTile's counts; tmap.js SetTMap across four screens;
//  - wcoplist.js / wcopint.js: the display description, and WCopint flips
//    with tile crossings, as an E.clock.every task; the bar split (rbar).
// Run: node tests/blitter.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

const ctx = require('./war_engine')(['src/blitter.js', 'src/tmap.js', 'src/wcoplist.js', 'src/wcopint.js',
  'src/wtext.js', 'src/rbar.js']);
const { G, C, E } = ctx;
const px = (bm, x, y) => bm.pix[y * bm.w + x];

(async () => {
  // ---- tile sheet 560 x 180: tile t (t = col * 18 + row) is colour (t % 31) + 1
  // with a colour-0 column at its left edge
  const sheet = E.gfx.bitmap(560, 180);
  const tcol = t => (t % 31) + 1;
  for (let t = 0; t < 630; t++){
    const col = Math.floor(t / 18), row = t % 18;
    for (let y = 0; y < 10; y++) for (let x = 1; x < 16; x++) sheet.pix[(row * 10 + y) * 560 + col * 16 + x] = tcol(t);
  }
  G.STPlanes = [sheet, sheet, sheet, sheet, sheet];
  G.STMapW = 70; G.STMapH = 18;
  G.TileOffs = new Uint16Array(630);
  G.TileW = 1; G.TileH = 10; G.TMapW = 1200; G.TMapH = 1200;
  for (let i = 0; i < 35; i++) for (let j = 0; j < 18; j++)
    G.TileOffs[i * 18 + j] = j * G.TileH * G.STMapW + G.TileW * 2 * i;
  G.ScrWidth = 40; G.ScrHeight = 200; G.SXPos = 100; G.SYPos = 50;
  await C.InitBlitTile(2, 10, 70);
  assert.deepStrictEqual([G.BlitSize, G.TPerCol, G.TCols, G.TMapW, G.OldSX, G.TOff],
    [(10 << 6) | 1, 19, 19, 1181, 100, (1200 - 19 - 1) * 2]);

  // ---- SetTMap: four screens of distinct tiles; view at (45, 3) ----
  G.ScreenMap = new Uint8Array(3600);
  G.TileScreens = new Array(184).fill(0);
  const types = { '2,0': 1, '3,0': 2, '2,1': 3, '3,1': 4 };
  for (const k of Object.keys(types)){
    const [bx, by] = k.split(',').map(Number), ty = types[k];
    G.ScreenMap[by * 60 + bx] = ty;
    const m = new Uint16Array(400);
    for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++) m[c * 20 + r] = ((ty * 100 + c * 20 + r) % 600) * 2;
    G.TileScreens[ty] = m;
  }
  G.TMap = new Uint16Array(3600);
  G.SXPos = 45; G.SYPos = 3;
  C.SetTMap();
  const tm = (c, r) => G.TMap[c * 20 + r] / 2;
  assert.strictEqual(tm(0, 0), 100 + 5 * 20 + 3);
  assert.strictEqual(tm(0, 16), 100 + 5 * 20 + 19);
  assert.strictEqual(tm(0, 17), 300 + 5 * 20 + 0);
  assert.strictEqual(tm(14, 0), 100 + 19 * 20 + 3);
  assert.strictEqual(tm(15, 0), 200 + 0 * 20 + 3);
  assert.strictEqual(tm(19, 19), (400 + 4 * 20 + 2) % 600);

  // ---- BlitTileMap into BackPlanes, BlitScreen to DPlanes (336-wide buffers) ----
  G.BackPlanes = E.gfx.bitmap(320, 200);
  G.DPlanes = E.gfx.bitmap(336, 216);
  G.DPlanes1 = E.gfx.bitmap(336, 216);
  C.BlitTileMap();
  for (const [c, r] of [[0, 0], [7, 3], [19, 19], [15, 10]]){
    assert.strictEqual(px(G.BackPlanes, c * 16 + 5, r * 10 + 4), tcol(tm(c, r)), `tile ${c},${r}`);
    assert.strictEqual(px(G.BackPlanes, c * 16, r * 10 + 4), 0, 'left edge column');
  }
  C.BlitScreen();
  assert.strictEqual(px(G.DPlanes, 7 * 16 + 9, 3 * 10 + 9), tcol(tm(7, 3)));

  // ---- BlitNewMap: right + down, then left + up ----
  const snap = () => { const a = []; for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++) a.push(tm(c, r)); return a; };
  let before = snap();
  G.OldSX = 45; G.OldSY = 3; G.SXPos = 46; G.SYPos = 4;
  C.SetTMap(); C.BlitNewMap();
  for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++){
    const want = (c === 19 || r === 19) ? tcol(tm(c, r)) : tcol(before[(c + 1) * 20 + (r + 1)]);
    assert.strictEqual(px(G.DPlanes, c * 16 + 8, r * 10 + 5), want, `newmap ${c},${r}`);
    assert.strictEqual(px(G.BackPlanes, c * 16 + 8, r * 10 + 5), want, `backplanes ${c},${r}`);
  }
  assert.deepStrictEqual([G.OldSX, G.OldSY], [46, 4]);
  before = snap();
  G.SXPos = 45; G.SYPos = 3;
  C.SetTMap(); C.BlitNewMap();
  for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++){
    const want = (c === 0 || r === 0) ? tcol(tm(c, r)) : tcol(before[(c - 1) * 20 + (r - 1)]);
    assert.strictEqual(px(G.DPlanes, c * 16 + 8, r * 10 + 5), want, `newmap back ${c},${r}`);
  }
  // horizontal only: the bottom row stays (copied), right column new
  before = snap();
  G.SXPos = 46; C.SetTMap(); C.BlitNewMap();
  assert.strictEqual(px(G.DPlanes, 3 * 16 + 8, 19 * 10 + 5), tcol(before[4 * 20 + 19]));

  // ---- BlitOneTile: tile 7 at (40, 25) -> cell (2, 2); off the right: nothing ----
  C.BlitOneTile(40, 25, 7);
  assert.strictEqual(px(G.BackPlanes, 2 * 16 + 3, 2 * 10 + 1), tcol(7));
  const keep = px(G.BackPlanes, 19 * 16 + 3, 2 * 10 + 1);
  C.BlitOneTile(305, 25, 8);
  assert.strictEqual(px(G.BackPlanes, 19 * 16 + 3, 2 * 10 + 1), keep);

  // ---- shapes: 16 x 4, colour 9 in a 6 x 4 block at its left, mask = those ----
  function shape(depth = 5, colour = 9){
    const bm = E.gfx.bitmap(16, 4);
    bm.mask = new Uint8Array(64);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++){ bm.pix[y * 16 + x] = colour; bm.mask[y * 16 + x] = 1; }
    Object.assign(bm, { BytesPerRow: 2, Rows: 4, Flags: 16, Depth: depth });
    return bm;
  }
  const sh = shape();
  const bg = (x, y) => px(G.BackPlanes, x, y);
  C.BlitScreen();
  C.BlitClip(21, 33, sh);
  for (let x = 18; x < 30; x++) for (let y = 31; y < 39; y++){
    const inside = x >= 21 && x < 27 && y >= 33 && y < 37;
    assert.strictEqual(px(G.DPlanes, x, y), inside ? 9 : bg(x, y), `clip ${x},${y}`);
  }
  C.BlitScreen(); C.BlitClip(-3, 50, sh);
  for (let x = 0; x < 8; x++) assert.strictEqual(px(G.DPlanes, x, 51), x < 3 ? 9 : bg(x, 51), `left clip ${x}`);
  C.BlitScreen(); C.BlitClip(64, -2, sh);
  assert.deepStrictEqual([px(G.DPlanes, 66, 0), px(G.DPlanes, 66, 1), px(G.DPlanes, 66, 2)], [9, 9, bg(66, 2)]);
  C.BlitScreen(); C.BlitClip(64, 198, sh);                       // bottom cut at 200
  assert.deepStrictEqual([px(G.DPlanes, 66, 198), px(G.DPlanes, 66, 199), px(G.DPlanes, 66, 200)], [9, 9, 0]);
  C.BlitScreen();
  C.BlitClip(-40, 10, sh); C.BlitClip(330, 10, sh); C.BlitClip(10, 200, sh); C.BlitClip(10, -4, sh);
  for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++)
    if (px(G.DPlanes, x, y) !== bg(x, y)) assert.fail(`wholly-off clip drew at ${x},${y}`);
  // a 4-plane shape keeps the background's plane-4 bit
  C.BlitScreen();
  const sh4 = shape(4, 9);
  const b0 = bg(102, 101);
  C.BlitClip(100, 100, sh4);
  assert.strictEqual(px(G.DPlanes, 102, 101), (9 & 15) | (b0 & 16));

  // ---- silhouettes ----
  C.BlitScreen();
  C.BlitShadow(150, 60, sh, 5);
  assert.deepStrictEqual([px(G.DPlanes, 151, 61), px(G.DPlanes, 157, 61)], [5, bg(157, 61)]);
  C.BlitClipShad(-2, 70, sh, 17);
  assert.strictEqual(px(G.DPlanes, 0, 71), 17);

  // ---- BlitBMap into another bitmap, ClearBMap ----
  const dst = E.gfx.bitmap(320, 30);
  C.BlitBMap(2, 3, sh, dst);
  assert.strictEqual(px(dst, 4, 4), 9);
  Object.assign(dst, { BytesPerRow: 40, Rows: 30, Depth: 5 });
  C.ClearBMap(dst);
  assert.strictEqual(dst.pix.some(v => v), false);

  // ---- BlitBackTiles: hospital-like tiles (TileW 2 bytes, 10 rows), part tiles ----
  {
    G.TMapH = 30; G.ScrWidth = 40; G.ScrHeight = 200;
    G.TMap = new Uint16Array(30 * 30);
    for (let c = 0; c < 30; c++) for (let r = 0; r < 30; r++) G.TMap[c * 30 + r] = ((c * 30 + r) % 600) * 2;
    G.SXPos = 0; G.SYPos = 0;
    await C.InitBlitTile(2, 10, 70);
    G.DPlanes = E.gfx.bitmap(336, 216);
    // view 2 pixels... the scrollers keep offsets in bytes: 1 tile column in
    // (StartTile = one column), top tile cut by 4 rows
    G.StartTile = 30 * 2; G.UOff = 4; G.UOffA = 4 * 70; G.DOff = 6;
    C.BlitBackTiles();
    const T = (c, r) => tcol((c * 30 + r) % 600);
    // column 0 on screen = TMap column 1; its top tile shows rows 4..9 of tile (1,0)
    assert.strictEqual(px(G.DPlanes, 8, 0), T(1, 0));
    assert.strictEqual(px(G.DPlanes, 8, 5), T(1, 0));
    assert.strictEqual(px(G.DPlanes, 8, 6), T(1, 1));          // next tile starts at row 6
    assert.strictEqual(px(G.DPlanes, 16 * 3 + 8, 6 + 10 * 5 + 2), T(4, 6));
    G.UOff = G.UOffA = G.DOff = 0; G.StartTile = 0;
  }

  // ---- the battle display: what the monitor shows ----
  G.OffCMap = Array.from({ length: 33 }, (_, i) => i * 0x111);
  G.RBarPlanes = E.gfx.bitmap(320, 30);
  G.RBarPlanes.pix.fill(3);                                   // the bar: colour 3
  G.DPlanes = E.gfx.bitmap(336, 216); G.DPlanes1 = E.gfx.bitmap(336, 216);
  const d0 = G.DPlanes, d1 = G.DPlanes1;
  for (const [b, k] of [[d0, 0], [d1, 7]])
    for (let y = 0; y < 216; y++) for (let x = 0; x < 336; x++) b.pix[y * 336 + x] = (x + 2 * y + k) % 31 + 1;
  await C.WNewCopList();
  await E.clock.step(1);                                      // LoadView: shown from the next frame
  // canvas pixel (x, y) of the window, as an index colour via the palette in force
  const shown = (wx, wy) => E.screen.frame[(16 + wy) * 384 + 47 + wx];
  const rgbOf = (pal, c) => E.screen.rgb(pal[c]);
  E.screen.render();
  // all black until WInitColors (palette 0), border outside
  assert.strictEqual(shown(5, 5), E.screen.rgb(0));
  await C.WInitColors();
  E.screen.render();
  const pal = G.OffCMap;
  // the drawn buffer, 10 lines in, unscrolled (BPLCON1 $FF): buffer (wx, 10 + wy)
  for (const [wx, wy] of [[0, 0], [100, 50], [287, 179]])
    assert.strictEqual(shown(wx, wy), rgbOf(pal, d0.pix[(10 + wy) * 336 + wx]), `window ${wx},${wy}`);
  assert.strictEqual(E.screen.frame[16 * 384 + 46], E.screen.rgb(0), 'border left of the window');
  assert.strictEqual(E.screen.frame[(16 + 180) * 384 + 100], E.screen.rgb(0), 'border below');
  // the bar: hidden (split past the window), then shown from window line 158
  await C.TurnOnRBar();
  E.screen.render();
  assert.strictEqual(shown(10, 157), rgbOf(pal, d0.pix[(10 + 157) * 336 + 10]));
  assert.strictEqual(shown(10, 158), rgbOf(pal, 3));
  assert.strictEqual(shown(287, 179), rgbOf(pal, 3));
  await C.TurnOffRBar();
  E.screen.render();
  assert.strictEqual(shown(10, 170), rgbOf(pal, d0.pix[(10 + 170) * 336 + 10]));

  // ---- WCopint as the frame task: flips, fine and coarse scroll ----
  G.OnBitMap = { name: 'on' }; G.OffBitMap = { name: 'off' };
  await C.WInit();
  await C.StartWVBI();
  G.SXCount = 1; G.SYCount = 8; G.SYOff = 0; G.SXSpeed = 3; G.SYSpeed = 2;
  G.ScrollDir = 1 | 4;
  G.SXPos = 100; G.SYPos = 50; G.DudeX = 160; G.DudeY = 100; G.SetTMFlag = 0;
  G.VBIWait = 1;
  await E.clock.step(1);                                      // no flip requested
  assert.deepStrictEqual([G.VBIWait, G.SXCount, G.DPlanes === d0], [0, 1, true]);
  G.FlipFlag = 1;
  await E.clock.step(1);
  assert.strictEqual(G.FlipFlag, 0);
  assert.strictEqual(G.OnBitMap.name, 'off');
  E.screen.render();
  // shown: d0 (just drawn), fine scroll from the old SXCount 1: column 14 at the left
  assert.strictEqual(shown(0, 0), rgbOf(pal, d0.pix[10 * 336 + 14]));
  assert.deepStrictEqual([G.DPlanes === d1, G.DPlanes1 === d0], [true, true]);
  assert.deepStrictEqual([G.SXCount, G.SXPos, G.DudeX], [14, 101, 144]);
  assert.deepStrictEqual([G.SYCount, G.SYPos, G.DudeY], [0, 51, 90]);
  assert.strictEqual(G.SYOff, -(400 - 80));
  assert.strictEqual(G.SetTMFlag, 1);
  assert.deepStrictEqual([G.RealSXPos, G.RealSYPos, G.RealDudeX, G.RealDudeY], [1616, 510, 1760, 600]);
  // next flip: d1 shown, both starts moved by SYOff (-8 lines: line 2), column 1
  G.FlipFlag = 1; G.ScrollDir = 0;
  await E.clock.step(1);
  E.screen.render();
  assert.strictEqual(shown(0, 0), rgbOf(pal, d1.pix[2 * 336 + 1]));
  assert.strictEqual(shown(200, 100), rgbOf(pal, d1.pix[102 * 336 + 201]));
  assert.strictEqual(G.SYOff, 0);
  await C.StopWVBI();
  G.FlipFlag = 1;
  await E.clock.step(1);
  assert.strictEqual(G.FlipFlag, 1, 'no task after StopWVBI');
  await C.WCleanCopList();

  console.log('blitter.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
