'use strict';
// node tests/map.test.js - map.js: the triangular travel-time table
// (InitMap + DrawLocBox's lookup), scroll clamping and centring, the
// hourly ant battle, AntsAtLoc, DestroyLocs and the deployment input.
const assert = require('assert');
const ctx = require('./storyb_harness.js')(['src/vars.js', 'src/game.js', 'src/locdata.js', 'src/map.js']);
const { G, C, os } = ctx;

const NUMLOCS = 39;
let events = new Set();
C.CheckEvent = e => (events.has(e) ? 1 : 0);
const drawn = [];
C.Command = (...a) => { drawn.push(a); };
C.UpdateDrawList = () => {};
C.DPrintCentred = (t, x, y, pen) => { drawn.push(['text', ctx.jstr(t), x, y]); };
C.PrintDate = () => {};

const pk = (p, i) => ctx.s8(p.buf[p.off + i]);              // (signed char) p[i]
const po = (p, i, v) => { p.buf[p.off + i] = v & 0xFF; };    // p[i] = v

(async () => {
  // ---- InitMap: dist_rows[i] -> row i of the upper triangle ----
  C.InitMap();
  const off = i => i * NUMLOCS - i * (i + 1) / 2;    // start of row i
  for (let i = 0; i < NUMLOCS; i++) assert.strictEqual(G.dist_rows[i].off, off(i));
  assert.strictEqual(G.dist_rows[37].off, 740);       // one entry, the last byte
  assert.strictEqual(G.dist_rows[38].off, 741);       // empty row, just past the table
  assert.deepStrictEqual([G.CursorMaxY, G.LBoxHomeY, G.MapMinY, G.MapMusicPending], [196, 177, -199, 1]);
  // travel time i<->j is LocDistances[off(min) + max - min - 1] * 5, symmetric
  G.text_top = 200; G.LBoxHomeY = 177; G.LBoxY = 23; G.ant_mode = 0;
  const dle = { HeadDLE: 0 };
  for (const [a, b] of [[0, 1], [5, 30], [30, 5], [37, 38], [23, 23], [0, 38]]){
    G.CurrMapLoc = a; G.MapTarget = b;
    drawn.length = 0;
    await C.DrawLocBox(dle);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const want = a === b ? 0 : G.LocDistances[off(lo) + hi - lo - 1] * 5;
    assert.strictEqual(G.TravelTime, want, `${a}->${b}`);
    const eta = drawn.find(d => d[0] === 'text' && /^ETA/.test(d[1]))[1];
    assert.strictEqual(eta, `ETA: ${String(Math.trunc(want / 60)).padStart(2, '0')}:${String(want % 60).padStart(2, '0')}`);
  }
  // the box lifts above a message paragraph only once per frame
  G.text_top = 150; G.LBoxY = G.LBoxHomeY;
  await C.DrawLocBox(dle); await C.DrawLocBox(dle);
  assert.strictEqual(G.LBoxY, 177 - 50);
  G.text_top = 200;

  // ---- scroll limits and centring ----
  G.MapMinY = -199;
  G.MapX = -500; G.MapY = 30; C.ClampMapScroll();
  assert.deepStrictEqual([G.MapX, G.MapY], [-319, 0]);
  G.CurrMapLoc = 23;                 // Home Base
  C.CenterMap();
  const L = G.MapLocs[23];
  assert.strictEqual(G.CursorX, L.x + G.MapX + 18);
  assert(G.MapX <= 0 && G.MapX >= -319 && G.MapY <= 0 && G.MapY >= -199);
  // the arrow's point is one pixel inside the location's rectangle
  assert.strictEqual(-G.MapX + G.CursorX - 17, L.x + 1);
  assert.strictEqual(-G.MapY + G.CursorY - 18, L.y + 1);

  // ---- ResetArmy ----
  C.ResetArmy();
  assert.deepStrictEqual(Array.from(G.ant_stock), [99, 40, 60, 80]);

  // ---- AntBattle on day 0 (Mines 1, 2, KBUG Radio, Main Street, nest) ----
  G.DDay = 0;
  const day0 = () => Array.from({ length: 5 }, (_, i) => pk(G.AntsAtLocs[0], i));
  assert.deepStrictEqual(day0(), [40, 40, 40, 75, 120]);
  G.AMenAtLoc[34][0] = 3; G.AMenAtLoc[34][3] = 2;   // Main Street: 3 A, 2 T
  G.TotalAntsKilled = 0;
  C.AntBattle();
  // A loses 1 (3->2, a kill), T loses 3 (2 -> below 0: no kill, 0)
  assert.deepStrictEqual([G.AMenAtLoc[34][0], G.AMenAtLoc[34][3]], [2, 0]);
  assert.strictEqual(G.TotalAntsKilled, 1);
  assert.deepStrictEqual(day0(), [40, 40, 40, 74, 120]);
  // the last day never wears a column below 30
  po(G.AntsAtLocs[0], 3, 30);
  C.AntBattle();
  assert.strictEqual(pk(G.AntsAtLocs[0], 3), 30);
  assert.strictEqual(G.TotalAntsKilled, 2);
  po(G.AntsAtLocs[0], 3, 75);

  // ---- AntsAtLoc / DestroyLocs ----
  assert.strictEqual(C.AntsAtLoc(34), 1);
  assert.strictEqual(C.AntsAtLoc(27), 1);   // KBUG Radio
  assert.strictEqual(C.AntsAtLoc(23), 0);
  po(G.AntsAtLocs[0], 2, 0);          // KBUG's column wiped out
  assert.strictEqual(C.AntsAtLoc(27), 0);
  po(G.AntsAtLocs[0], 2, 40);
  G.destroyed.fill(0);
  C.DestroyLocs();                           // war not on: nothing
  assert.strictEqual(Array.from(G.destroyed).reduce((a, b) => a + b), 0);
  events = new Set([233]);
  C.DestroyLocs();
  const ruined = Array.from(G.destroyed).map((d, i) => d ? i : -1).filter(i => i >= 0);
  const reached = [0, 1, 27, 34, 8].filter(l => G.MapLocs[l].okToClose);
  assert.deepStrictEqual(ruined, reached.sort((a, b) => a - b));
  G.DDay = 7; G.destroyed.fill(0); C.DestroyLocs();
  assert.strictEqual(Array.from(G.destroyed).reduce((a, b) => a + b), 0);   // only in the last week

  // ---- deployment input: post 5, take back, Main Street for no-people places ----
  G.DDay = 0; G.ant_stock.set([99, 40, 60, 80]);
  for (let l = 0; l < NUMLOCS; l++) G.AMenAtLoc[l].fill(0);
  G.FireDown = 1; G.JoyX = 0; G.JoyY = -1; G.ArmyJoyDelay = 3; G.ant_sel = 1; G.ArmyDoneState = 0;
  G.MapTarget = 23;                          // Home Base
  const people = G.MapLocs[23].okForPeople ? 23 : 34;
  await C.ArmyOverlay(dle, 1);
  assert.strictEqual(G.AMenAtLoc[people][1], 5);
  assert.strictEqual(G.ant_stock[1], 35);
  for (let f = 0; f < 3; f++) await C.ArmyOverlay(dle, 1);   // repeat delay: nothing
  assert.strictEqual(G.ant_stock[1], 35);
  G.JoyY = 1; await C.ArmyOverlay(dle, 1);
  assert.deepStrictEqual([G.AMenAtLoc[people][1], G.ant_stock[1]], [0, 40]);

  // ---- DrawLocFrame: 4 frames on, 3 off; clipped sides not drawn ----
  const E = ctx.E;
  const bm = E.gfx.bitmap(320, 200);
  G.AniRastPort = E.gl.InitRastPort({});
  G.OffBitMap = bm; G.text_top = 200; G.LocBlink = 0;
  G.MapLocs = G.MapLocs.slice();
  G.MapLocs[23] = Object.assign({}, G.MapLocs[23], { x: 100, y: 50, x1: 130, y1: 70 });
  G.CurrMapLoc = 23; G.MapX = 0; G.MapY = 0;
  const lit = () => { let n = 0; for (const p of bm.pix) if (p === 9) n++; return n; };
  const at = (x, y) => bm.pix[y * 320 + x];
  const on = [];
  for (let f = 0; f < 14; f++){ bm.pix.fill(0); await C.DrawLocFrame(); on.push(lit() ? 1 : 0); }
  assert.deepStrictEqual(on, [1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0]);
  G.LocBlink = 0; bm.pix.fill(0); await C.DrawLocFrame();
  assert.strictEqual(lit(), 2 * 31 + 2 * 19);          // the outline of 31 x 21
  assert.deepStrictEqual([at(100, 50), at(130, 70), at(115, 60), at(99, 50)], [9, 9, 0, 0]);
  G.MapX = -110; G.LocBlink = 0; bm.pix.fill(0); await C.DrawLocFrame();   // left side clipped
  assert.deepStrictEqual([at(0, 60), at(20, 60), at(10, 50), at(10, 70)], [0, 9, 9, 9]);
  G.text_top = 60; G.MapX = 0; G.LocBlink = 0; bm.pix.fill(0); await C.DrawLocFrame();  // under a message box
  assert.deepStrictEqual([at(115, 50), at(115, 59), at(100, 59), at(130, 59)], [9, 0, 9, 9]);
  G.text_top = 200;

  // ---- DrawArmyMenu: filled box for a kind, complement for "done" ----
  const printed = [];
  C.DPrint = (t, x, y, pen) => { printed.push([ctx.jstr(t), x]); };
  G.ant_stock.set([99, 5, 60, 0]);
  G.ant_sel = 1; bm.pix.fill(3); await C.DrawArmyMenu();
  assert.deepStrictEqual([at(106, 186), at(120, 195), at(121, 195), at(106, 185)], [14, 14, 3, 3]);
  assert.strictEqual(JSON.stringify(printed), JSON.stringify([['99', 50], ['5', 113], ['60', 195], ['0', 274]]));
  G.ant_sel = 4; bm.pix.fill(3); await C.DrawArmyMenu();
  // COMPLEMENT inverts the bitmap's 5 planes: 3 -> 28
  assert.deepStrictEqual([at(290, 187), at(306, 194)], [3 ^ 31, 3 ^ 31]);
  assert.deepStrictEqual([at(290, 186), at(307, 190)], [3, 3]);
  assert.strictEqual(G.AniRastPort.DrawMode, 0);         // JAM1 again

  // ---- LocOnMap ----
  assert.deepStrictEqual([7, 8, 9, 10, 11, 38, 39].map(C.LocOnMap), [1, 0, 0, 0, 1, 1, 0]);

  console.log('map.test.js: all passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
