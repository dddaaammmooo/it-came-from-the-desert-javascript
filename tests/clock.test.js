'use strict';
// node tests/clock.test.js - clock.js: the per-vblank arithmetic of ClockVBI
// (80 PAL frames a game minute, an E.clock.every task), AdvanceClock's hour/midnight rules,
// TimePenalty, the 12-hour dial, LocClosed, PrintDate, the pause request.
const assert = require('assert');
const ctx = require('./storyb_harness.js')(['src/clock.js']);
const { G, C, E } = ctx;

const calls = [];
for (const n of ['ShadeCMap', 'Tire', 'AntBattle', 'DestroyLocs', 'ForgetCalls', 'RandomDayEvent', 'PollJoystick'])
  C[n] = () => { calls.push(n); };
C.ClearEvent = e => { calls.push('ClearEvent' + e); };
const count = n => calls.filter(c => c === n).length;

function fresh(){
  Object.assign(G, { DDay: 14, DHour: 9, game_minutes: 0, PauseClock: 0, GamePaused: 0, DayOver: 0,
    FlightTaken: 1, WinLoseFlag: 0, Hour12: 9, AmPm: 'a.m.', LeftMouseButt: 0 });
  calls.length = 0;
}

(async () => {
  // ---- ClockVBI on the PAL vblank: one game minute every 80 frames ----
  fresh();
  C.StartClockVBI();
  assert.strictEqual(G.TicksPerMinute, 80);
  assert.strictEqual(E.clock.tasks.length, 1);
  assert.strictEqual(E.clock.tasks[0].pri, -60);
  const run = n => E.clock.step(n);
  await run(79);
  assert.strictEqual(G.game_minutes, 0);
  assert.strictEqual(count('PollJoystick'), 79);
  await run(1);
  assert.strictEqual(G.game_minutes, 1);
  await run(59 * 80);                 // the rest of the hour
  assert.strictEqual(G.DHour, 10);
  assert.strictEqual(G.game_minutes, 0);
  assert.deepStrictEqual(['ShadeCMap', 'Tire', 'ClearEvent53', 'AntBattle'].map(n => calls.filter(c => c === n).length), [1, 1, 1, 1]);
  // calendar rate: 80 * 71051 colour clocks per game minute
  const secPerMinute = 80 * 71051 / 3546895;
  assert(Math.abs(secPerMinute - 1.60255) < 1e-4, secPerMinute);

  // ---- the pause line (the left mouse button on the Amiga): pause request, frames not counted meanwhile ----
  E.input.pause = true;
  await run(1);
  assert.strictEqual(G.GamePaused, 1);
  assert.strictEqual(G.LeftMouseButt, 1);
  const tc = G.TickCount;
  await run(200);
  assert.strictEqual(G.TickCount, tc);
  assert.strictEqual(G.game_minutes, 0);
  E.input.pause = false; G.GamePaused = 0;
  await run(1);
  assert.strictEqual(G.LeftMouseButt, 0);
  assert.strictEqual(G.TickCount, tc + 1);
  C.StopClockVBI();
  assert.strictEqual(E.clock.tasks.length, 0);
  const m = G.game_minutes; await run(400); assert.strictEqual(G.game_minutes, m);

  // ---- the 12-hour dial ----
  const dial = [];
  for (let h = 0; h < 24; h++){ fresh(); G.DHour = h; G.game_minutes = 0; C.AdvanceClock(); dial.push(G.Hour12 + ctx.jstr(G.AmPm)[0]); }
  assert.deepStrictEqual(dial, ['12a', '1a', '2a', '3a', '4a', '5a', '6a', '7a', '8a', '9a', '10a', '11a',
    '12p', '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '10p', '11p']);

  // ---- midnight, and the end of the fifteen days ----
  fresh(); G.DHour = 23; G.game_minutes = 59; G.DDay = 5;
  C.AdvanceClock();
  assert.deepStrictEqual([G.DHour, G.game_minutes, G.DDay, G.DayOver, G.FlightTaken, G.WinLoseFlag], [0, 0, 4, 1, 0, 0]);
  assert.deepStrictEqual(calls, ['ShadeCMap', 'Tire', 'ClearEvent53', 'AntBattle', 'DestroyLocs', 'ForgetCalls', 'RandomDayEvent']);
  fresh(); G.DHour = 23; G.game_minutes = 59; G.DDay = 0;
  C.AdvanceClock();
  assert.deepStrictEqual([G.DDay, G.WinLoseFlag], [0, 3]);

  // ---- TimePenalty: minutes + 1, every hour crossed runs its rules ----
  fresh(); G.DHour = 22; G.game_minutes = 30;
  C.TimePenalty(8 * 60);              // a sleep of 8 hours
  assert.deepStrictEqual([G.DHour, G.game_minutes, G.DDay, G.GamePaused], [6, 31, 13, 0]);
  assert.strictEqual(count('Tire'), 8);
  assert.strictEqual(count('DestroyLocs'), 1);
  fresh(); G.PauseClock = 1; C.TimePenalty(30);
  assert.strictEqual(G.game_minutes, 30);      // raised, not yet accounted
  assert.strictEqual(G.DHour, 9);

  // ---- LocClosed ----
  G.MapLocs = [{ open: 10, close: 2 }, { open: 9, close: 17 }, { open: 0, close: 25 }, { open: 18, close: 24 }];
  const closedAt = loc => Array.from({ length: 24 }, (_, h) => { G.DHour = h; return C.LocClosed(loc); }).join('');
  assert.strictEqual(closedAt(0), '001111111100000000000000');   // the pub: 10 to 2
  assert.strictEqual(closedAt(1), '111111111000000001111111');
  assert.strictEqual(closedAt(2), '000000000000000000000000');
  assert.strictEqual(closedAt(3), '111111111111111111000000');

  // ---- PrintDate ----
  let printed;
  C.DPrintCentred = (t, x, y, pen) => { printed = [os_cstr(t), x, y, pen]; };
  const os_cstr = t => ctx.jstr(t);
  fresh(); G.DDay = 12; G.Hour12 = 9; G.game_minutes = 5; G.AmPm = 'a.m.';
  await C.PrintDate(82, 100, 0);
  assert.deepStrictEqual(printed, ['June 3, 1951 - 09:05 a.m.', 82, 100, 0]);

  // ---- PauseGame: release, swap pages, show, click, restore the message ----
  const shownText = [];
  C.ScreenPrint = (t, pen) => { shownText.push([ctx.jstr(t), pen]); };
  C.UpdateColors = () => {}; C.waitBeam = () => E.clock.nextFrame(); let flips = 0; C.FlipAniDisplay = () => { flips++; };
  Object.assign(G, { OnBitMap: 'A', OffBitMap: 'B', OnView: 'vA', OffView: 'vB', InputToSystem: 0, InScene: 0,
    text_top: 150, LastMessage: 'msg', LeftMouseButt: 1, GamePaused: 1, PauseClock: 0 });
  E.log.length = 0;
  let done = false;
  const p = C.PauseGame().then(() => { done = true; });
  const feed = async (lmb, n) => { for (let i = 0; i < n; i++){ G.LeftMouseButt = lmb; await E.clock.step(1); } };
  await feed(1, 3); await feed(0, 5);
  assert.deepStrictEqual([G.OnBitMap, G.OnView, G.PauseClock], ['B', 'vB', 1]);
  assert.strictEqual(JSON.stringify(E.log), JSON.stringify([['show', 'vB']]));
  assert.deepStrictEqual(shownText[0], ['Game Paused. Press left mouse button to continue.', 27]);
  await feed(1, 2); await feed(0, 2); await p;
  assert(done);
  assert.deepStrictEqual([G.GamePaused, G.PauseClock, flips], [0, 0, 1]);
  assert.deepStrictEqual(shownText.slice(1), [['msg', 27], ['msg', 27]]);

  console.log('clock.test.js: all passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
