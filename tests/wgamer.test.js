'use strict';
// tests/wgamer.test.js - WGame's frame loop on the engine clock
// (the real runtime/engine) with the real WCopint task: the flip /
// VBIWait handshake and the measured pacing model. Checks the frames per
// loop of every battle in pacing-spec.md's war table (flight 3, ants only 4,
// jets 4 / 5 / 5 by ants alive, jets + tanks 5), that the flip lands in the
// vblank after FlipFlag is set, and one scroll step per flip.
// Run: node tests/wgamer.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

async function run({ flag, maxAnts = 60, alive, tanks = 0, loops, scrollDir = 0 }){
  const ctx = require('./war_engine')(['src/wcoplist.js', 'src/wcopint.js', 'src/wtext.js', 'src/wgamer.js']);
  const { G, C, E } = ctx;
  const real = new Set(Object.keys(C));
  const noop = async () => 0;
  for (const n of ['FreeAllBrushes', 'CheckEvent', 'InitRandom', 'OpenNewDos', 'InitWScreen', 'LoadWTiles',
    'WLoadTMap', 'LoadDude', 'InitRBar', 'InitWRP', 'LoadRockArrow', 'InitExplode', 'LoadJets', 'LoadAnt',
    'LoadNest', 'LoadPlane', 'InitPlane', 'LoadTanks', 'InitTanks', 'FreeNewDos', 'LoadWSamples', 'LoadSong',
    'BlitTileMap', 'PlaySong', 'DoAntLogic', 'SetTMap', 'BlitNewMap', 'BlitScreen', 'DrawRockArrow', 'DoPBar',
    'DoRBar', 'DrawNest', 'DrawDeadAnts', 'DrawDude', 'WaitingPlane', 'DoTanks', 'PlaneShadow', 'DrawPlane',
    'DrawAnts', 'DoExplode', 'DrawJets', 'TurnOffRBar', 'FreeBlitter', 'UnloadSong', 'StopAllSound',
    'OutcomeText', 'WFreeTMap', 'FreeRBar', 'FreePics', 'FreeWScreen', 'Outcome', 'ClearSamples', 'ReadJoystick'])
    if (!real.has(n)) C[n] = noop;
  G.CurrBackGround = 0; G.CurrMapLoc = 17; G.DDay = 13; G.AMenAtLoc = Array.from({ length: 39 }, () => [0, 0, 0, 0]);
  G.BigMapData = Array.from({ length: 40 }, () => ({ x: 1600, y: 1000 }));
  G.SonixBase = {}; G.OffCMap = new Array(33).fill(0);
  G.OnView = {}; G.DPlanes = E.gfx.bitmap(336, 216); G.DPlanes1 = E.gfx.bitmap(336, 216); G.RBarPlanes = E.gfx.bitmap(320, 30);
  G.OnBitMap = {}; G.OffBitMap = {};
  G.MaxAnts = maxAnts; G.ActiveTanks = tanks; G.RealSXPos = 0; G.RealSYPos = 0;
  G.Ants = Array.from({ length: maxAnts }, (_, i) => ({ active: 1, wait: i < alive ? 0 : -1, x: 9000, y: 1100 }));
  G.ExpCount = [-1, -1, -1];
  G.SXCount = 15; G.SYCount = 0; G.SXSpeed = 2; G.SYSpeed = 2; G.ScrollDir = scrollDir;
  G.SXPos = 100; G.SYPos = 100; G.DudeX = 160; G.DudeY = 100;
  const iters = [], flips = [];
  C.ReadJoystick = async () => { iters.push(E.clock.frame); if (iters.length >= loops) G.GameOver = 1; };
  C.FlipBitMaps = () => { flips.push(E.clock.frame); };
  C.CheckTilePause = async () => {};
  C.InitWRP = noop;
  let done = false;
  const p = C.WGame(flag).then(() => { done = true; });
  for (let i = 0; i < 400 && !done; i++) await E.clock.step(1);
  await p;
  const gaps = iters.slice(1).map((f, i) => f - iters[i]);
  return { gaps, iters, flips, G };
}

(async () => {
  const JETSON = 1, ANTSON = 2, PLANEON = 4, TANKSON = 8;
  // the measured battles (pacing-spec.md's war table): frames per loop
  const table = [
    ['plane flight, 20 ants alive', ANTSON | PLANEON, 20, 3],
    ['ants only, 30 alive (3.92)', ANTSON, 30, 4],
    ['jets, 40 alive', ANTSON | JETSON, 40, 4],
    ['jets, 50 alive (4.79)', ANTSON | JETSON, 50, 5],
    ['jets, 60 alive', ANTSON | JETSON, 60, 5],
    ['jets + tanks, 40 alive (Main Street)', ANTSON | JETSON | TANKSON, 40, 5],
  ];
  for (const [name, flag, alive, n] of table){
    const r = await run({ flag, alive, tanks: (flag & TANKSON) ? 1 : 0, loops: 10 });
    assert.ok(r.gaps.slice(1).every(g => g === n), `${name}: ${r.gaps} (want ${n})`);
  }
  // the flip lands in the vblank after FlipFlag = 1: D = 1.2 -> FlipFlag at R + 1, flip at R + 2
  let r = await run({ flag: ANTSON, alive: 30, loops: 8 });
  for (let i = 1; i < r.iters.length - 1; i++)
    assert.ok(r.flips.includes(r.iters[i] + 2), `flip after release ${r.iters[i]}`);
  // one scroll step per flip, not per frame: 10 loops scrolling right at 2 px
  r = await run({ flag: ANTSON, alive: 30, loops: 10, scrollDir: 1 });
  const steps = r.flips.length;                       // each flip applies SXSpeed 2
  assert.strictEqual(((15 - 2 * steps) % 16 + 16) % 16, r.G.SXCount);
  assert.strictEqual(r.G.SXPos, 100 + Math.floor(2 * steps / 16));
  assert.ok(steps >= 9 && steps <= 10, 'one flip per loop: ' + steps);
  console.log('wgamer.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
