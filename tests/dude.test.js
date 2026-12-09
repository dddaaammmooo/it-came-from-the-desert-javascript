'use strict';
require('./esm.js');
// node tests/dude.test.js - DrawDude's #asm walk (step, edge zones, CheckObs
// classes, DudeStart grace, walk cycle) and ThrowArm's direction decode,
// with stubbed blits and terrain.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(root, 'runtime/core.js'), 'utf8') +
  '\n' + fs.readFileSync(path.join(root, 'src/dude.js'), 'utf8') +
  '\nthis.G = G; this.C = C; startUnits();', ctx);
const { G, C } = ctx;

let obs = 0, blits = [], explosions = [];
C.CheckObs = (x, y) => (typeof obs === 'function' ? obs(x, y) : obs);
C.BlitBMap = (...a) => blits.push(a);
C.BlitClip = (...a) => blits.push(a);
C.Explosion = (...a) => explosions.push(a);
C.LoadGroup = (n, k, arr) => { for (let i = 0; i < k; i++) arr[i] = { id: i }; };

function reset(){
  Object.assign(G, { StartXPos: 50, StartYPos: 40, RealDudeX: 0, RealDudeY: 0,
    RealSXPos: 0, RealSYPos: 0, OldJDir: 1, JDir: 0, WJX: 0, WJY: 0, SXSpeed: 2, SYSpeed: 2,
    TrigRelease: 0, GameOver: 0, DPlanes: [], ExpBMaps: [{}], GrenadeCount: 3, DynaCount: 2 });
}

(async () => {
  reset();
  await C.LoadDude();
  assert.strictEqual(G.DudeX, 160); assert.strictEqual(G.StartDudeX, 50 * 16 + 160);
  G.RealDudeX = G.StartDudeX; G.RealDudeY = G.StartDudeY;

  // walk right on open ground: full speed, DudeStart cleared, cycle 0->1
  G.JDir = 1; G.WJX = 1; obs = 0;
  await C.DrawDude();
  assert.strictEqual(G.DudeX, 162); assert.strictEqual(G.DudeStart, 0);
  assert.strictEqual(G.DudeOff, 1); assert.strictEqual(G.DudeCnt, 1); assert.strictEqual(G.ScrollDir, 0);
  // cycle turns at 3
  await C.DrawDude(); await C.DrawDude();
  assert.strictEqual(G.DudeCnt, 3); assert.strictEqual(G.DudeDir, -1);
  await C.DrawDude();
  assert.strictEqual(G.DudeCnt, 2); assert.strictEqual(G.DudeOff, 2);

  // blocked (class 1 with breakable bit): step taken back, no animation
  const x0 = G.DudeX, off0 = G.DudeOff;
  obs = 0x81;
  await C.DrawDude();
  assert.strictEqual(G.DudeX, x0); assert.strictEqual(G.DudeOff, off0);
  // rough ($80 alone or class 2): speed 1
  obs = 0x80;
  await C.DrawDude();
  assert.strictEqual(G.SXSpeed, 1); assert.strictEqual(G.DudeX, x0 + 2);  // step used last frame's speed 2
  obs = 3;                              // harmless class: full speed
  await C.DrawDude();
  assert.strictEqual(G.SXSpeed, 2); assert.strictEqual(G.DudeX, x0 + 3);

  // edge zones: right edge at 240, up-left diagonal at the top-left box
  G.DudeX = 239; obs = 0;
  await C.DrawDude();
  assert.strictEqual(G.ScrollDir & 1, 1);
  G.JDir = 10; G.WJX = -1; G.WJY = -1; G.DudeX = 82; G.DudeY = 62;
  await C.DrawDude();
  assert.strictEqual(G.ScrollDir, 2 | 8); assert.strictEqual(G.DudeOff, 6 * 4 + 1);

  // ThrowArm: OldJDir 10 (left-up) -> -4, -3; grenade flies 15 frames then explodes
  G.TrigRelease = 1; G.JDir = 0; G.RealDudeX = 1000; G.RealDudeY = 700;
  G.StartDudeX = 1000; G.StartDudeY = 700;
  await C.DrawDude();
  assert.strictEqual(G.GXOff, -4); assert.strictEqual(G.GYOff, -3);
  assert.strictEqual(G.GrenadeCount, 2); assert.strictEqual(G.ArmCount, 14);
  for (let i = 0; i < 14; i++) await C.DrawDude();
  assert.strictEqual(explosions.length, 1);
  assert.deepStrictEqual(explosions[0], [1000 - 60, 700 - 45, 2, 0, 1, 6, 6]);

  // wandering more than 960 pixels: GameOver, DudeStranded
  G.RealDudeX = G.StartDudeX + 961;
  await C.DrawDude();
  assert.strictEqual(G.GameOver, 1); assert.strictEqual(G.DudeStranded, 1);
  console.log('dude.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
