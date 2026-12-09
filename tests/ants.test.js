'use strict';
// tests/ants.test.js - the war game's ant AI (src/ants.js) on a synthetic
// day, with a fixed RNG: determinism, ants walking to their goal, and
// breakable terrain (CheckMapObs bit 7) holding an ant in place.
// Run: node tests/ants.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

const load = () => require('./war_engine')(['src/ants.js']);   // core + real engine + ants.js

function setup(seed, obstacle){
  const ctx = load();
  const { G, C } = ctx;
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 16;
  C.GetRandom = () => rnd();
  C.Range = n => rnd() % n;
  C.Abs = n => (n < 0 ? -n : n);
  C.CheckMapObs = () => (obstacle ? 0x80 : 0);
  C.DoRubble = () => 0;
  C.CheckTank = async () => 0;
  C.InitTankColl = async () => {};
  C.AntSound = async () => {};
  C.StopAntSound = async () => {};
  C.BlitClip = async () => {};
  C.LoadGroup = async (name, n, arr) => { for (let i = 0; i < n; i++) arr[i] = { Flags: 32, Rows: 28 }; };
  const bytes = a => ({ buf: Uint8Array.from(a, v => v & 0xFF), off: 0 });
  G.DDay = 0;
  G.AntMapData = [bytes([24, 9, 0])];       // group 0 -> Home Base (23), group 1 -> nest (8)
  G.AntsAtLocs = [bytes([25, 120, 0xFF])];
  G.AntDirs = [bytes([78, 90, 0])];         // 'N', 'Z'
  G.BigMapData = Array.from({ length: 40 }, () => ({ x: 0, y: 0 }));
  G.BigMapData[23] = { x: 9510, y: 6026 };
  G.BigMapData[8] = { x: 8140, y: 8148 };
  G.Ants = Array.from({ length: 100 }, () => ({ x: 0, y: 0, oldx: 0, oldy: 0, dx: 0, dy: 0, wait: 0,
    currframe: 0, framecnt: 0, dir: 0, oldir: 0, framedir: 0, follow: 0, active: 0, collide: 0, onScreen: 0 }));
  G.AntBMaps = new Array(32).fill(0); G.DAntBMaps = new Array(8).fill(0);
  G.DeadAntX = new Int16Array(30); G.DeadAntY = new Int16Array(30); G.DeadAntFrame = new Int8Array(30);
  Object.assign(G, { RealSXPos: 9510 - 160, RealSYPos: 6026 - 100, RealDudeX: 9910, RealDudeY: 6026,
    DudeX: 160, DudeY: 100, PlaneFlag: 0, ShadOff: 0, TankFlag: 0, TotalAntsKilled: 0, GameOver: 0 });
  return ctx;
}

async function run(seed, frames, obstacle){
  const ctx = setup(seed, obstacle);
  const { G, C } = ctx;
  await C.LoadAnt(0, 23);
  const start = G.Ants.slice(0, 20).map(a => ({ ...a }));
  const trace = [];
  for (let f = 0; f < frames; f++){
    await C.DoAntLogic();
    trace.push(JSON.stringify(G.Ants.slice(0, 20)));
  }
  return { G, start, trace };
}

(async () => {
  // LoadAnt: two groups, the nest group parked AWAY, weapons by AntsHere
  const a = await run(1234, 300, false);
  assert.strictEqual(a.G.MaxAnts, 20);
  assert.strictEqual(a.G.NestGroup, 10);
  assert.strictEqual(a.start[10].wait, -1, 'nest ants wait in the nest');
  assert.strictEqual(a.G.AntsHere, 25, 'DDay 0: all 25 must die');
  assert.strictEqual(a.G.DynaCount, 25 / 2 + 3 | 0);
  assert.strictEqual(a.G.CurrAntDir, 3, "group 0 comes from 'N'");
  for (let i = 0; i < 10; i++)
    assert.ok(!(a.start[i].x - 9350 >= -16 && a.start[i].x - 9350 <= 336 &&
      a.start[i].y - 5926 >= -22 && a.start[i].y - 5926 <= 222), `ant ${i} starts out of view`);
  assert.strictEqual(a.start[0].y, 5898, 'pushed north 4 x 32 lines until off screen');
  assert.strictEqual(a.start[1].x - a.start[0].x, 50, 'spread 50 pixels along the side');

  // determinism: same seed, same trace
  const b = await run(1234, 300, false);
  assert.deepStrictEqual(a.trace, b.trace);
  const c = await run(99, 300, false);
  assert.notDeepStrictEqual(a.trace, c.trace, 'another seed gives another walk');

  // an ant walks towards its goal (Home Base)
  const dist = o => Math.abs(o.x - 9510) + Math.abs(o.y - 6026);
  const end = JSON.parse(a.trace[a.trace.length - 1]);
  for (let i = 0; i < 5; i++)
    assert.ok(dist(end[i]) < 120, `ant ${i} at its goal: ${dist(a.start[i])} -> ${dist(end[i])}`);
  // ants 8 and 9 of the group fought here follow the dude from the start,
  // 5-7 once they come within 160 x 100 of him (goal: dude - 15)
  assert.strictEqual(a.start[9].follow, 1);
  assert.strictEqual(a.start[5].follow, 0);
  for (let i = 5; i < 10; i++) assert.strictEqual(end[i].follow, 1, `ant ${i} follows`);

  // breakable terrain everywhere: every step is taken back
  const o = await run(1234, 50, true);
  const endO = JSON.parse(o.trace[o.trace.length - 1]);
  for (let i = 0; i < 10; i++){
    assert.strictEqual(endO[i].x, o.start[i].x, `ant ${i} held in x`);
    assert.strictEqual(endO[i].y, o.start[i].y, `ant ${i} held in y`);
  }

  // AntCollCheck: overlap and the axes already overlapping
  const { C } = setup(1, false);
  assert.strictEqual(C.AntCollCheck(0, 0, 35, 30, 100, 100, 0, 0), 0);
  assert.strictEqual(C.AntCollCheck(90, 90, 35, 30, 100, 100, 90, 50), 2);
  assert.strictEqual(C.AntCollCheck(90, 90, 35, 30, 100, 100, 50, 90), 1);
  assert.strictEqual(C.AntCollCheck(90, 90, 35, 30, 100, 100, 90, 90), 3);
  console.log('ants.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
