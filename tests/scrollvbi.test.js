'use strict';
// node tests/scrollvbi.test.js - src/scrollvbi.js (HospCopint): the frame
// handshake, the copper words it writes, and the scroll position kept in
// its two parts (coarse SXPos/SYPos + fine SXCount/SYCount, tile offsets
// LOff/UOff/StartTile, plane pointer offset) consistent while scrolling
// over the maze's map, with the clamps at the edges.
const assert = require('assert');
const H = require('./action2_harness');


function setup(){
  const env = H.load({statics: true}), {G, C} = env;
  // the maze after LoadTMap / LoadTiles / InitScroll / position_view(0, 0)
  Object.assign(G, {TMapW: 51 * 2, TMapH: 39, TileW: 4, TileH: 27, ScrollYStep: 9,
    ScrWidth: 40, STMapW: 76, SYLimit: 94, SXPos: 0, SYPos: 0, SXCount: 15, SYCount: 0,
    SYOff: 0, StartTile: 0, LOff: 0, LOffA: 0, UOff: 0, UOffA: 0, ROff: 0, DOff: 0});
  env.bufA = H.bitmap(320, 226); env.bufB = H.bitmap(320, 226);
  G.DPlanes = env.bufA; G.DPlanes1 = env.bufB;
  G.hosp_copper = {scrollX: 0, buffer: null, scrollY: 0};
  G.CPlanes = {bm: G.DPlanes, line: 10}; G.CPlanes1 = {bm: G.DPlanes1, line: 10};
  env.flips = 0;
  C.FlipBitMaps = () => { env.flips++; };
  return env;
}

// what the blitter draws from: the map pixel at the view's top left
function viewPixel(G){ return {x: G.SXPos * 16 + (15 - G.SXCount), y: G.SYPos * G.ScrollYStep + G.SYCount}; }
function checkTiles(G, tag){
  const colBytes = G.SXPos * 2, lineTop = G.SYPos * G.ScrollYStep;
  assert.strictEqual(G.LOff, colBytes % G.TileW, tag + ' LOff');
  assert.strictEqual(G.LOffA, G.LOff, tag + ' LOffA');
  assert.strictEqual(G.UOff, lineTop % G.TileH, tag + ' UOff');
  assert.strictEqual(G.UOffA, G.UOff * G.STMapW, tag + ' UOffA');
  assert.strictEqual(G.StartTile, 2 * (Math.floor(colBytes / G.TileW) * G.TMapH + Math.floor(lineTop / G.TileH)), tag + ' StartTile');
  assert.strictEqual(G.ROff, G.LOff ? G.TileW - G.LOff : 0, tag + ' ROff');
  assert.strictEqual(G.DOff, G.UOff ? G.TileH - G.UOff : 0, tag + ' DOff');
}

(async () => {
  await H.test('without FlipFlag only VBIWait is cleared', async () => {
    const env = setup(), {G, C} = env;
    G.FlipFlag = 0; G.VBIWait = 1; G.ScrollDir = 1; G.SXSpeed = 4;
    C.HospCopint();
    assert.strictEqual(G.VBIWait, 0); assert.strictEqual(env.flips, 0);
    assert.strictEqual(G.SXCount, 15); assert.strictEqual(G.hosp_copper.buffer, null);
  });

  await H.test('a frame: flip, BPLCON1, the drawn buffer shown, buffers exchanged', async () => {
    const env = setup(), {G, C} = env;
    G.FlipFlag = 1; G.ScrollDir = 0; G.SXCount = 9;
    const drawn = G.CPlanes, shown = G.CPlanes1;
    C.HospCopint();
    assert.strictEqual(env.flips, 1); assert.strictEqual(G.FlipFlag, 0);
    assert.strictEqual(G.hosp_copper.scrollX, 15 - 9);
    assert.strictEqual(G.hosp_copper.buffer, drawn.bm); assert.strictEqual(G.hosp_copper.scrollY, 10);
    assert.strictEqual(G.CPlanes1.bm, env.bufA); assert.strictEqual(G.CPlanes.bm, shown.bm);
    assert.strictEqual(G.DPlanes, env.bufB); assert.strictEqual(G.DPlanes1, env.bufA);
  });

  await H.test('scrolling about the map keeps coarse, fine and tile offsets in step', async () => {
    const env = setup(), {G, C, hw} = env;
    let seed = 3; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    let prev = viewPixel(G), dir = 0;
    for (let f = 0; f < 5000; f++){
      if (f % 25 === 0){
        const h = [0, 1, 2][rnd(3)], v = [0, 4, 8][rnd(3)];
        dir = h | v;
        G.SXSpeed = 1 + rnd(4); G.SYSpeed = 1 + rnd(3);
      }
      G.ScrollDir = dir; G.FlipFlag = 1;
      C.HospCopint();
      const now = viewPixel(G), tag = `frame ${f}`;
      checkTiles(G, tag);
      assert(G.SXPos >= 0 && G.SXPos < G.TMapW, tag);
      assert(G.SYPos >= 0 && G.SYPos < G.SYLimit, tag);
      assert(G.SXCount >= 0 && G.SXCount < 16, tag);
      assert(G.SYCount >= 0 && G.SYCount < 9, tag);
      // across: SXSpeed pixels a frame, unless stopped at an edge
      const dx = now.x - prev.x, dy = now.y - prev.y;
      if (dir & 1) assert(dx === G.SXSpeed || (G.SXPos === G.TMapW - 1 && G.SXCount === 0), tag + ' dx ' + dx);
      if (dir & 2) assert(dx === -G.SXSpeed || (G.SXPos === 0 && G.SXCount === 15), tag + ' dx ' + dx);
      if (dir & 4) assert(dy === G.SYSpeed || G.SYPos === G.SYLimit - 1, tag + ' dy ' + dy);
      if (dir & 8) assert(dy === -G.SYSpeed || (G.SYPos === 0 && G.SYCount === 0), tag + ' dy ' + dy);
      prev = now;
    }
  });

  await H.test('vertical: picture moves SYSpeed lines a frame via SYOff, one frame late', async () => {
    const env = setup(), {G, C} = env;
    G.SYPos = 20; G.StartTile = 2 * Math.floor(180 / 27); G.UOff = 180 % 27; G.UOffA = G.UOff * 76; G.DOff = 27 - G.UOff;
    G.SYSpeed = 3; G.ScrollDir = 4;
    let lastCount = G.SYCount;
    for (let f = 0; f < 60; f++){
      G.FlipFlag = 1;
      C.HospCopint();
      // the shown buffer starts TOP_MARGIN lines plus the previous frame's SYCount lines down
      const buf = (f & 1) ? env.bufB : env.bufA;
      assert.strictEqual(G.hosp_copper.buffer, buf, `frame ${f}`);
      assert.strictEqual(G.hosp_copper.scrollY, 10 + lastCount, `frame ${f}`);
      lastCount = G.SYCount;
      checkTiles(G, `frame ${f}`);
    }
  });

  await H.test('edges: left/top stop at 0 with count 15/0, right/bottom at the limits', async () => {
    const env = setup(), {G, C} = env;
    G.SXSpeed = 4; G.SYSpeed = 3;
    G.ScrollDir = 2 | 8; G.FlipFlag = 1; C.HospCopint();
    assert.deepStrictEqual([G.SXPos, G.SXCount, G.SYPos, G.SYCount, G.SYOff], [0, 15, 0, 0, 0]);
    for (let f = 0; f < 2000; f++){ G.ScrollDir = 1 | 4; G.FlipFlag = 1; C.HospCopint(); }
    assert.deepStrictEqual([G.SXPos, G.SXCount], [G.TMapW - 1, 0]);
    assert.deepStrictEqual([G.SYPos, G.SYCount, G.SYOff], [G.SYLimit - 1, 8, 0]);
    checkTiles(G, 'bottom right');
  });

  H.done();
})();
