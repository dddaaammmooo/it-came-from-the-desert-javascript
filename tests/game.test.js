'use strict';
// node tests/game.test.js - game.js: the DATA globals, and PlayGame's
// set-up and main loop (visit -> CheckWinLose -> town map, AutoLoc, the
// save path) with the stub harness; the loop is left by a TownMap stub
// that throws.
const assert = require('assert');
const {load} = require('./storyA_harness');

(async () => {
  const h = load();
  const {G, C, os, SA} = h;

  // DATA
  assert.strictEqual(G.DDay, 14);
  assert.strictEqual(G.DHour, 9);
  assert.strictEqual(G.last_location, 1000);
  assert.deepStrictEqual([...G.PhonePlaces], [20, 23, 25, 27, 31, 32, -1]);
  assert.strictEqual(G.PlaceOutdoors.length, 42);
  assert.strictEqual(G.alive_lists.length, 74);
  assert.deepStrictEqual([...G.AntMapData[13].buf], [1, 18, 40, 9, 0]);
  assert.strictEqual(SA.js(G.AntDirs[2]), 'NEAESWZ');
  // each day's ant counts line up with its AntMapData string
  for (let d = 0; d < 15; d++) {
    const p = G.AntsAtLocs[d];
    let n = 0; while (p.buf[p.off + n] != 0xFF) n++;
    assert.strictEqual(n, G.AntMapData[d].buf.length - 1, 'day ' + d);
  }
  assert.strictEqual(G.MapLocs.length, 39);
  assert.strictEqual(SA.js(G.MapLocs[38].name), "Beverly's Drive-In");
  assert.strictEqual(G.LocDistances[23 * 38 - (23 * 22) / 2 + 5], 1, 'Home Base -> hospital: row 23 col 5');

  // PlayGame
  let maps = 0, saves = 0;
  const order = [];
  const wrap = (n, f) => { const old = C[n]; C[n] = async (...a) => { order.push(n); return f ? f(...a) : old(...a); }; };
  wrap('VisitLocation', () => {});   // (the real visit is script.test.js's)
  wrap('CheckWinLose');
  wrap('TownMap', () => {
    maps++;
    if (maps == 2) { G.AutoLoc = 1; G.CurrMapLoc = 31; }    // a scene sends us on
    if (maps == 3) G.MapActive = 0;                       // the save-game sign
    if (maps == 5) throw new Error('stop');
  });
  wrap('SaveGame', () => { saves++; });
  await assert.rejects(C.PlayGame(), /stop/);
  assert.strictEqual(saves, 1);
  // visit, check, map; ... AutoLoc skips one map; after the save no visit
  const seq = order.join(' ');
  assert.ok(seq.startsWith('VisitLocation CheckWinLose TownMap VisitLocation CheckWinLose TownMap VisitLocation CheckWinLose VisitLocation CheckWinLose TownMap SaveGame CheckWinLose TownMap'), seq);
  console.log('game.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
