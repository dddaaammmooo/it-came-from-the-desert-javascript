'use strict';
require('./esm.js');
// node tests/bigant.test.js - bigant.js ant state machine, hit search, hand, tables.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console, Math, Int16Array, Int32Array, Int8Array, Array, Object, String, Promise });
for (const f of ['runtime/core.js', 'runtime/engine/clock.js', 'runtime/engine/gfx.js', 'src/bigant.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
vm.runInContext('startUnits(); this.G = G; this.C = C; this.os = os;', ctx);
const { G, C, os } = ctx;
vm.runInContext(`E.audio = { set(v, o){ (E.audio.sets ||= []).push([v, o]); } };   // stub: needs an AudioContext
  this.E = E;`, ctx);
const { E } = ctx;
const realSpend = E.clock.spend, spent = [];
E.clock.spend = f => { spent.push(f); realSpend(f); };      // spy on the real clock

const cmds = [];
C.FindStrip = n => ({ name: n });
C.CommandObj = (op, s, i, x, y, d) => cmds.push(['draw', s && s.name, i, x, y, d]);
C.Command = (op, s, i) => cmds.push(['undraw', s && s.name, i]);
C.Quiet = () => {};
let ranges = [], rngs = [];
C.Range = n => ranges.shift() ?? 0;
C.rng = n => rngs.shift() ?? 0;
G.AntStrips = G.AntStripNames.slice(0, 14).map(n => ({ name: n }));
const WALK_IN = 0, LOOK = 1, TURN_TO_FRONT = 2, SHUFFLE_LEFT = 3, SHUFFLE_RIGHT = 4, SHUFFLE_PAUSE = 5,
  SIDE_SHOT = 7, TURN_BACK = 8, FRONT_SHOT = 10, WALK_OFF = 11, BE_BIG = 12, BIG_SHOT = 13;

const reset = () => {
  G.AntAction = WALK_IN; G.ant_x[0] = 340; G.ant_y[0] = 0; G.ant_timer[0] = 108; G.AntActionLen = 108;
  G.ant_state[0] = 0; G.AntVariant = 1; G.ShotsFired = 0; G.AntennaAlive[0] = G.AntennaAlive[1] = 1;
  G.ant_done = 0; G.Success = 0; G.AntWalkedAway = 0; G.AntVolume = 0; G.DreamState = 0; G.AntPriority = 2;
};
const run = async n => { for (let i = 0; i < n && !G.ant_done; i++) await C.MoveBigAnt(); };

(async () => {
  // tables
  assert.strictEqual(G.LocSite.length, 40);
  assert.strictEqual(G.LocSite[38], 7);           // the Drive-In
  assert.strictEqual(G.SiteNames[G.LocSite[0]], 'Mine');
  assert.strictEqual(G.SceneryXs[0][13], 0);       // zero-padded row
  assert.strictEqual(G.TipDX.length, 35);
  assert.strictEqual(G.ActionAntennae[13][2], 255);

  // left alone: walk in 108 frames (18 strides: 360 px), look 24, walk off 100 -> walked away
  reset();
  await run(108);
  assert.deepStrictEqual([G.AntAction, G.ant_x[0], G.AntVolume], [LOOK, -20, 48]);
  await run(24);
  assert.deepStrictEqual([G.AntAction, G.ant_state[0], G.ant_timer[0]], [WALK_OFF, 3, 100]);
  await run(100);
  assert.deepStrictEqual([G.ant_done, G.Success, G.AntWalkedAway, G.AntVolume], [1, 1, 1, 0]);

  // shot while passing, 30 frames in: turn (8), shuffle back to the middle
  reset();
  await run(30);
  G.ShotsFired = 1;
  await C.MoveBigAnt();
  // 30 frames walked at the check: 30 / 6 * 20 = 100 px banked
  assert.deepStrictEqual([G.AntAction, G.ant_state[0], G.ant_x[0]], [TURN_TO_FRONT, 1, 240]);
  await run(7);
  assert.deepStrictEqual([G.AntAction, G.AntActionLen], [SHUFFLE_LEFT, 25]);   // 240/10 + 1
  rngs = [2];
  G.AntScript = 0; G.AntScriptPos = 0; G.AntPatience = 32;
  await run(25);
  assert.deepStrictEqual([G.ant_state[0], G.ant_x[0], G.AntAction, G.AntActionLen], [2, -10, SHUFFLE_LEFT, 2]);
  assert.strictEqual(G.AntPatience, 31);

  // patience runs out: next step turns back, then walk off, then the charge (Range > 300)
  G.AntPatience = 0; G.ant_timer[0] = 1;
  await C.MoveBigAnt();
  assert.deepStrictEqual([G.AntAction, G.ant_state[0], G.AntPatience], [TURN_BACK, 3, -1]);
  await run(4);
  assert.strictEqual(G.AntAction, WALK_OFF);
  ranges = [301];
  await run(100);
  assert.deepStrictEqual([G.AntAction, G.ShotsFired, G.AntActionLen, G.AntPriority, G.text_top], [BE_BIG, 0, 30, 6, 200]);
  await run(30);
  assert.deepStrictEqual([G.ant_done, G.Success], [1, 0]);

  // Range <= 300 lets it leave even after shots
  reset(); G.ant_state[0] = 3; G.AntAction = WALK_OFF; G.AntActionLen = 100; G.ant_timer[0] = 1; G.ShotsFired = 2;
  ranges = [300];
  await C.MoveBigAnt();
  assert.deepStrictEqual([G.ant_done, G.AntWalkedAway], [1, 1]);

  // both antennae gone during the charge: BIG_SHOT for 20 frames, then Success
  reset(); G.ant_state[0] = 3; G.AntAction = BE_BIG; G.AntActionLen = 30; G.ant_timer[0] = 20;
  G.AntennaAlive[0] = G.AntennaAlive[1] = 0;
  await C.MoveBigAnt();
  assert.deepStrictEqual([G.AntAction, G.ant_state[0], G.ant_timer[0]], [BIG_SHOT, 4, 20]);
  await run(20);
  assert.deepStrictEqual([G.ant_done, G.Success], [1, 1]);
  // killed mid-shuffle-right: banked distance is the frames really played
  reset(); G.ant_state[0] = 2; G.AntAction = SHUFFLE_RIGHT; G.AntActionLen = 6; G.ant_timer[0] = 5; G.ant_x[0] = 0;
  G.AntennaAlive[0] = G.AntennaAlive[1] = 0;
  await C.MoveBigAnt();
  assert.deepStrictEqual([G.AntAction, G.ant_x[0]], [FRONT_SHOT, 20]);

  // BigantFindBrush: depth first through strips, hot spot = grab + DrwX/Y
  const target = { Flags: 1, Info: { grabx: 3, graby: 4 } };
  const other = { Flags: 1, Info: { grabx: 0, graby: 0 } };
  const inner = { Object: target, Incarnation: 1, DrwX: 50, DrwY: 60, Next: null };
  const list = { Object: other, Next: { Object: { Flags: 2 }, HeadDLE: inner, PosX: 0, PosY: 0, Next: null } };
  G.HitBrush = target; G.HitX = G.HitY = 0;
  assert.strictEqual(C.BigantFindBrush(list, 0, 0, 0), 1);
  assert.deepStrictEqual([G.HitAntenna, G.HitX, G.HitY], [1, 53, 64]);
  G.HitBrush = { }; assert.strictEqual(C.BigantFindBrush(list, 0, 0, 0), 0);

  // FirePistol: one shot, then the empty gun
  const blits = [], samples = [], prints = [];
  C.BlitDraw = (...a) => blits.push(a);
  C.StartSample = (...a) => samples.push(a);
  C.ParaHeight = () => 20; C.ScreenPrint = m => prints.push(m); C.FlipAniDisplay = () => {};
  const bm = { w: 16, h: 16, BytesPerRow: 2, Rows: 16, mask: 'hm' };
  G.HandFlash = { Info: { grabx: 2, graby: 3, bitmap: bm } }; G.ShotStrip = { name: 'AntBlows' };
  G.HandX = 160; G.HandY = 120; G.ammo = 1; G.ShotsFired = 0; G.FirePressed = 1; G.SaidEmpty = 0; G.AntAction = LOOK;
  await C.FirePistol(null);
  assert.deepStrictEqual([G.ShotLive[0], G.ShotX[0], G.ShotY[0], G.ShotsFired, samples.length], [1, 133, 62, 1, 2]);
  assert.deepStrictEqual([blits[0][4], blits[0][5], blits[0][10]], [145, 111, 'hm']);   // mask = bitmap.mask
  G.AntPatience = 10;
  await C.FirePistol(null);                   // clears the bullet; ShotsFired == ammo -> patience 1
  assert.deepStrictEqual([G.ShotLive[0], G.ShotsFired, G.AntPatience], [0, 2, 1]);
  G.FirePressed = 1; await C.FirePistol(null);
  assert.ok(/clicked on an empty chamber/.test(prints[0]) && prints.length === 2);
  assert.deepStrictEqual([G.text_top, G.text_width, G.SaidEmpty], [177, 280, 1]);

  // BigantMoveHand: same momentum as the fire game's hand; draws at hot spot
  G.HandBrush = { Info: { grabx: 10, graby: 20, bitmap: bm } }; G.HandX = 160; G.HandY = 120;
  G.HandDX = 0; G.HandDY = 0; G.WJX = -1; G.WJY = 1; blits.length = 0;
  await C.BigantMoveHand();
  assert.deepStrictEqual([G.HandX, G.HandY, blits[0][4], blits[0][5]], [158, 122, 148, 102]);

  // a missing scenery piece (Info 0) is read through C.BrushInfo (anims.js's fallback)
  const fallback = { grabx: 0xFC, graby: 0x818, bitmap: { w: 0, h: 0, pix: new Uint8Array(0), mask: 'm0', BytesPerRow: 0xFC, Rows: 0x0C } };
  C.BrushInfo = b => (b && b.Info) || fallback;
  G.ScenerySP[0] = { Info: 0 }; for (let i = 1; i < 7; i++) G.ScenerySP[i] = 0;
  G.SceneryX[0] = 0; G.SceneryY[0] = 0; G.AntSite = 9;   // GenDes: SP1 at 150, 131
  G.game_state = 0; G.DreamState = 0; G.AntStartBig = 0; G.AntVariant = 1;
  C.ReadJoystick = () => {}; C.FindBrush = n => ({ name: n, Info: { grabx: 0, graby: 0, bitmap: bm } });
  C.FindDLE = () => 0; C.PlaySample = () => {}; C.ReleaseChannels = () => {}; C.UpdateDrawList = () => {};
  blits.length = 0; E.audio.sets = []; spent.length = 0;
  G.AntVolume = 0;
  await C.BigAntFrame({ Object: { Flags: 0 }, HeadDLE: null, PosX: 0, PosY: 0, Next: null }, 0, 0, 0);
  assert.deepStrictEqual([G.SceneryX[0], G.SceneryY[0]], [150 - 0xFC, 131 - 0x818]);
  const sb = blits.find(b => b[4] === 150 - 0xFC);
  assert.ok(sb && sb[0] === fallback.bitmap && sb[10] === 'm0', 'scenery blit through the fallback Info');
  assert.strictEqual(JSON.stringify(E.audio.sets[0]), '[2,{"vol":0}]');     // *AUD2VOL = AntVolume
  assert.deepStrictEqual([spent.length, spent[0]], [1, 3.44]);   // BIGANT_FRAME_COST

  // CheckAntennae: the tip of Anten1.win (TipDX -13, TipDY -10) is hit by a bullet inside
  // its BytesPerRow * 8 x Rows rectangle; the blast strip starts and antenna 0 is gone
  const ant1 = { Flags: 1, Info: { grabx: 0, graby: 0, bitmap: bm } };
  const tipbm = { w: 16, h: 8, BytesPerRow: 2, Rows: 8, mask: 'tm' };
  for (let i = 0; i < 35; i++) { G.AntennaWin[i] = { Flags: 1 }; G.AntennaTipWin[i] = { Info: { grabx: 0, graby: 0, bitmap: tipbm } }; }
  G.AntennaWin[0] = ant1;
  const head = { Object: ant1, Incarnation: 0, DrwX: 100, DrwY: 50, Next: null };
  const disp = { Object: { Flags: 0 }, HeadDLE: head, PosX: 0, PosY: 0, Next: null };
  G.AntAction = WALK_IN; G.AntennaAlive[0] = G.AntennaAlive[1] = 1;
  G.ShotLive.fill(0); G.ShotLive[0] = 1; G.ShotX[0] = 87 + 15; G.ShotY[0] = 40 + 7;
  blits.length = 0; cmds.length = 0;
  await C.CheckAntennae(disp, 0, 0, 0);
  assert.deepStrictEqual([blits[0][4], blits[0][5], blits[0][10]], [87, 40, 'tm']);
  assert.ok(cmds.some(c => c[0] === 'draw' && c[1] === 'Anten1blast' && c[3] === 87 && c[4] === 40));
  assert.deepStrictEqual([G.AntennaAlive[0], G.AntennaAlive[1]], [0, 1]);
  // one pixel outside (x = tip + 16) misses
  G.AntennaAlive[0] = 1; G.ShotX[0] = 87 + 16; cmds.length = 0;
  await C.CheckAntennae(disp, 0, 0, 0);
  assert.strictEqual(G.AntennaAlive[0], 1);

  console.log('bigant.test.js: all passed');
})().catch(e => { console.error(e); process.exit(1); });
