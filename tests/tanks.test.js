'use strict';
require('./esm.js');
// node tests/tanks.test.js - tanks.js and plane.js with stubbed callees.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const ctx = vm.createContext({ console });
const load = f => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
load('runtime/core.js');
load('src/tanks.js');
load('src/plane.js');
vm.runInContext('startUnits()', ctx);
const { G, C } = vm.runInContext('({G, C})', ctx);
const eq = (a, b) => assert.strictEqual(JSON.stringify(Array.from(a)), JSON.stringify(b));

(async () => {
  const calls = [];
  let rnd = 0;
  C.LoadGroup = async (n, k, arr) => { for (let i = 0; i < k; i++) arr[i] = { Flags: 32, Rows: 20 }; };
  C.Range = n => (rnd++ % 2) ? 700 : 100;
  C.BlitClip = (x, y, bm) => calls.push(['clip', x, y]);
  C.BlitShadow = () => {};
  C.BlitBMap = () => {};
  C.CheckObs = () => 0;
  C.PlaySample = () => {}; C.RealQuiet = () => {}; C.Abs = v => Math.abs(v);
  C.SetSampVals = () => {};

  // LoadTanks: placement from ants coming from the north (CurrAntDir -1 -> 3)
  G.CurrAntDir = -1; G.StartXPos = 100; G.StartYPos = 50;
  await C.InitTanks();
  await C.LoadTanks(6);
  assert.strictEqual(G.ActiveTanks, 4);
  assert.strictEqual(G.CurrAntDir, 3);
  eq(G.TankX, [160 + 1600, 220 + 1600, 100 + 1600, 160 + 1600]);
  eq(G.TankY, [600, 610, 610, 660]);
  eq(G.TankDir, [8, 9, 10, 4]);
  eq(G.TankCounter, [0, 1, 7, 4]);
  eq(G.TurretDir, [1, -1, 1, -1]);
  assert.strictEqual(G.CurrTank, -1);

  // CheckTank: in range and touching; 25 touches destroy the tank
  G.WGameFlag = 8;
  C.InitTankColl();
  for (let i = 0; i < 24; i++) assert.strictEqual(C.CheckTank(1765, 605), 1);
  assert.strictEqual(G.TankDead[0], 0);
  assert.strictEqual(C.CheckTank(1765, 605), 1);
  assert.strictEqual(G.TankDead[0], 1);
  assert.strictEqual(G.TankCount, 3);
  assert.strictEqual(C.CheckTank(0, 0), 0);

  // SetGunOff / TurnTurret wrap and limit
  G.CurrTank = 1; G.TankGunDir[1] = 7;
  assert.strictEqual(C.SetGunOff(8, 1), G.RealOffs[1]);     // heading 0 -> 2: gun 7 -> 1
  G.GunDlay[2] = 0; G.TurretLimit[2] = 2;
  assert.strictEqual(C.TurnTurret(2, 1), 0);
  G.GunDlay[2] = 0; G.TankGunDir[2] = 0; G.TurretLimit[2] = 0;
  assert.strictEqual(C.TurnTurret(2, -1), 1);
  assert.strictEqual(G.TankGunDir[2], 7);
  assert.strictEqual(C.TurnTurret(2, -1), undefined);       // waiting: GunDlay counts down
  assert.strictEqual(G.GunDlay[2], 1);

  // MoveTank: stick right on a hull facing up turns clockwise one step
  G.CurrTank = 1; G.TankDir[1] = 8; G.TankCounter[1] = 0; G.TankDly = 0;
  G.TrigRelease = 0; G.JoyTrig = 0; G.JDir = 1; G.DudeX = 150; G.DudeY = 100;
  await C.MoveTank();
  assert.strictEqual(G.TankCounter[1], 1);
  assert.strictEqual(G.TankDir[1], 9);
  assert.strictEqual(G.ChkX, 31);

  // plane: heading -> unit step, and the shape chosen on a new stick position
  G.DDay = 14; G.Flights = 1;
  await C.InitPlane();
  assert.strictEqual(G.PuffCount, 2);
  assert.strictEqual(G.PFuelDlay, 220);
  G.PlaneMove = 0; G.PlaneX = 1; G.SXSpeed = 3; G.SYSpeed = 0; G.PlaneY = 0;
  G.JDir = 1; G.OldJDir = 1000; G.PDirCnt = 1; G.PlaneCrash = 0; G.CrashPlane = 0;
  G.TrigRelease = 0; G.JoyTrig = 0; G.DudeX = 150; G.DudeY = 100; G.ShadOff = 1;
  await C.PlaneShadow();
  assert.strictEqual(G.PDirCnt, 2);                         // turned clockwise
  assert.strictEqual(G.PlaneDir, 4);
  eq([G.PlaneX, G.PlaneY, G.PlaneOff], [0, 1, 1]);
  eq([G.PX1[0].x, G.PX1[0].y], [169, 100]);
  console.log('tanks/plane tests passed');
})().catch(e => { console.error(e); process.exit(1); });
