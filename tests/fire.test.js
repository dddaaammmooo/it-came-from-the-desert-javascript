'use strict';
require('./esm.js');
// node tests/fire.test.js - fire.js hand physics, spreading and dousing with a fixed rng.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console, Math, Int16Array, Int32Array, Int8Array, Array, Object, String, Promise });
for (const f of ['runtime/core.js', 'runtime/engine/clock.js', 'runtime/engine/gfx.js', 'src/fire.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
vm.runInContext('startUnits(); this.G = G; this.C = C; this.os = os;', ctx);
const { G, C } = ctx;
vm.runInContext(`E.audio = { set(v, o){ (E.audio.sets ||= []).push([v, o]); } };   // stub: needs an AudioContext
  this.E = E;`, ctx);
const { E } = ctx;
const realSpend = E.clock.spend, spent = [];
E.clock.spend = f => { spent.push(f); realSpend(f); };      // spy on the real clock

const drawn = new Map(), key = (s, i) => (s && s.name) + '#' + i;
C.FindStrip = n => ({ name: n, NumLines: 10 });
C.FindBrush = n => ({ name: n });
C.CommandObj = (op, s, i, x, y, d) => { if (!drawn.has(key(s, i))) drawn.set(key(s, i), { CurrLine: 0, x, y }); };
C.Command = (op, s, i) => { if (op === 2) drawn.delete(key(s, i)); };
C.FindDLE = (h, s, i) => drawn.get(key(s, i)) || 0;
let rngs = [];
C.rng = n => { const v = rngs.length ? rngs.shift() : 0; assert(v < n); return v; };
G.ShotLive = new Int16Array(5); G.ShotX = new Int16Array(5); G.ShotY = new Int16Array(5);

(async () => {
  // hand: accelerate 2/frame to 8, then decay |d|/4+1 when released
  G.HandX = 160; G.HandY = 180; G.HandDX = 0; G.HandDY = 0; G.HandBrush = {};
  G.WJX = 1; G.WJY = 0;
  const dx = [];
  for (let i = 0; i < 5; i++) { await C.FireMoveHand(); dx.push(G.HandDX); }
  assert.deepStrictEqual(dx, [2, 4, 6, 8, 8]);
  assert.strictEqual(G.HandX, 160 + 28);
  G.WJX = 0; dx.length = 0;
  for (let i = 0; i < 4; i++) { await C.FireMoveHand(); dx.push(G.HandDX); }
  assert.deepStrictEqual(dx, [5, 3, 2, 1]);
  // negative speed decays the same way (C division toward zero)
  G.HandDX = -7; await C.FireMoveHand(); assert.strictEqual(G.HandDX, -5);
  // pushing at the edge with no speed drifts back inwards
  G.HandX = 300; G.HandDX = 0; G.WJX = 1; await C.FireMoveHand(); assert.strictEqual(G.HandDX, -1);
  G.HandY = 165; G.HandDY = 0; G.WJY = -1; G.WJX = 0; await C.FireMoveHand(); assert.strictEqual(G.HandDY, 1);

  // UpdateFires: a new fire at the first free random site; growth; loss at 20
  for (let i = 0; i < 8; i++) { G.FireAlive[i] = 0; G.FireSize[i] = 0; G.FireTimer[i] = 80; }
  G.FireStrips = [0, 1, 2, 3, 4, 5].map(i => ({ name: 'F' + i, NumLines: 10 }));
  G.FireAlive[0] = 1; G.FireSize[0] = 5; G.ant_done = 0; G.Success = 1;
  G.SpreadTimer = 0;
  rngs = [3, 0, 0, 4];     // next timer 3+4=7; chance hit; site 0 busy; site 4 free
  await C.UpdateFires();
  assert.strictEqual(G.SpreadTimer, 7);
  assert.deepStrictEqual([G.FireAlive[4], G.FireSize[4], G.FireTotal, G.ant_done], [1, 1, 6, 0]);
  // growth: site 4 timer runs out -> size 2 (max 2), timer FireDelay[2]
  G.FireTimer[4] = 0; G.SpreadTimer = 5;
  await C.UpdateFires();
  assert.deepStrictEqual([G.FireSize[4], G.FireTimer[4]], [2, 60]);
  // at FireMax it does not grow further
  G.FireTimer[4] = 0; await C.UpdateFires();
  assert.strictEqual(G.FireSize[4], 2);
  // FIRE_LIMIT
  for (let i = 0; i < 8; i++) { G.FireAlive[i] = 1; G.FireSize[i] = G.FireMax[i]; G.FireTimer[i] = 50; }
  G.SpreadTimer = 5; await C.UpdateFires();
  assert.deepStrictEqual([G.FireTotal, G.ant_done, G.Success], [24, 1, 0]);
  // nothing burning: won
  for (let i = 0; i < 8; i++) G.FireAlive[i] = 0;
  G.Success = 1; G.SpreadTimer = 5; await C.UpdateFires();
  assert.deepStrictEqual([G.ant_done, G.Success], [1, 1]);

  // ThrowWater: a throw from (130, 135+60) douses site 0 once its strip is done
  for (let i = 0; i < 8; i++) { G.FireAlive[i] = 0; G.FireSize[i] = 0; }
  G.FireAlive[0] = 1; G.FireSize[0] = 2;
  G.HandFlash = { name: 'Water', NumLines: 10 }; G.CmdDLE = { HeadDLE: null };
  G.HandX = 130 + 7; G.HandY = 135 + 57; G.JoyTrig = 1; G.ShotsFired = 0; G.ShotLive.fill(0);
  rngs = [0];
  await C.ThrowWater();
  assert.deepStrictEqual([G.ShotLive[0], G.ShotX[0], G.ShotY[0], G.ShotsFired], [1, 137, 192, 1]);
  G.JoyTrig = 0;
  await C.ThrowWater();                       // still in flight
  assert.strictEqual(G.FireSize[0], 2);
  drawn.get(key(G.HandFlash, 0)).CurrLine = 9;
  await C.ThrowWater();
  assert.deepStrictEqual([G.ShotLive[0], G.FireSize[0], G.FireAlive[0]], [0, 1, 1]);
  // out of reach (dx = 8) misses
  G.ShotLive[1] = 1; G.ShotX[1] = 138; G.ShotY[1] = 192; drawn.set(key(G.HandFlash, 1), { CurrLine: 9 });
  await C.ThrowWater();
  assert.strictEqual(G.FireSize[0], 1);
  // a hit on size 1 puts it out
  G.ShotLive[2] = 1; G.ShotX[2] = 130; G.ShotY[2] = 206; drawn.set(key(G.HandFlash, 2), { CurrLine: 9 });
  await C.ThrowWater();
  assert.deepStrictEqual([G.FireSize[0], G.FireAlive[0]], [0, 0]);

  // FireTick: FS_INIT -> FS_INTRO; the prelude ends when FireTick sees the zero
  C.ReadJoystick = () => {}; C.ReleaseChannels = () => {}; C.UpdateDrawList = () => {};
  C.PlaySample = () => {}; C.Quiet = () => {};
  G.game_state = 0; G.WJX = G.WJY = G.JoyTrig = 0; drawn.clear();
  rngs = [];
  const dle = { HeadDLE: null };
  await C.FireTick(dle, 0, 0, 0);
  assert.deepStrictEqual([G.game_state, G.SpreadTimer, G.Success, G.HandBrush], [1, 39, 1, 0]);
  let frames = 1;
  while (G.game_state === 1 && frames < 200) { rngs = [frames < 60 ? 1 : 2, 1]; await C.FireTick(dle, 0, 0, 0); frames++; }
  // odd restart values (rng 1 -> 5) keep the zero in UpdateFires; an even one hands it over
  assert.strictEqual(G.game_state, 2);
  assert.ok(frames > 60);
  assert.ok(G.HandBrush && G.HandBrush.name === 'Gunhanda.win');
  // FireGame: E.gfx's per-draw charge is off while the ViewRunStrip loop runs, restored after
  for (const k of ['OpenNewDos', 'LoadMovE', 'ReadyObjects', 'NewBrush', 'AnimsLoadBrush', 'FreeBrushMask',
    'FreeNewDos', 'StopAllSound', 'FreeAllBrushes', 'MessageWait']) C[k] = () => 1;
  C.ReadIFFSample = () => 1234;
  let during;
  C.ViewRunStrip = async (s, cb) => { during = E.gfx.charging; G.Success = 1; };
  assert.strictEqual(E.gfx.charging, true);
  await C.FireGame();
  assert.deepStrictEqual([during, E.gfx.charging], [false, true]);

  console.log('fire.test.js: all passed (prelude ' + frames + ' frames)');
})().catch(e => { console.error(e); process.exit(1); });
