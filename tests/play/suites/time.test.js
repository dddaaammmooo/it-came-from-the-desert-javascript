#!/usr/bin/env node
'use strict';
// tests/play/suites/time.test.js - the time rules, played through the port
// with the play harness (tests/play/play.js): only the stick and the fire
// button, a start state seeded through a save (tools/story encode over the
// port's own blocks), the state read back from the game's globals and from
// the save the game writes.
//
//   node tests/play/suites/time.test.js [--jobs J] [--only NAME[,NAME|PREFIX*]] [--list]
//                                       [--sweep RUN] [--quiet]
//
// Covered (catalogue items F-0xx):
//   clock/*      F-050 the free-running clock: one game minute = 80 frames
//                exactly (TicksPerMinute), the frozen clock (tests/emu's
//                patch) never moves; F-052 hourly rules (Tire +1, event 53
//                cleared, ShadeCMap = DayCMap dimmed by HourDim[DHour]);
//                F-053 midnight (DDay-1, DHour 0, DayOver, FlightTaken 0,
//                ForgetCalls); F-024 the fatigue message coming up on the
//                map at the hour Fatigue passes 17; F-066 the pause stops
//                the clock; time out at midnight of June 15 (WinLoseFlag 3,
//                the ending text) by the clock alone
//   date/<h>     F-051 PrintDate in the map's location box for every hour
//                0..23 (Hour12/AmPm: 0 -> 12 a.m., 12 -> 12 p.m.), every
//                DDay 1..14 ("June 15-DDay"), and the frozen form before
//                the first AdvanceClock ("hh:mm" with Hour12 0, no am/pm)
//   sleep/<n>    F-057 the sleep chooser for every n = 0..24: the clock
//                (TimePenalty(60n) + 1), Fatigue (+1 per hour crossed, -3
//                per hour slept, floor 0), Exhausted, DDay at midnight,
//                the wake-up narration; sleep/clamp: the chooser keeps 0..24
//   fatigue/<F>/<T>  F-024 the map's fatigue messages for Fatigue
//                17,18,21,22,25 x TiredState 0,1,2 and the TiredState saved
//   fatigue/collapse-by-clock  F-056 Fatigue 24 -> 25 by the clock sets
//                Exhausted, the next trip ends in hospital (event 252)
//   eta/<o>      F-025/F-054 the ETA the location box shows for every
//                pair of places (o -> every later place t, i.e. the whole
//                symmetric table, against tools/story distances_minutes)
//                and one trip from o: the clock moves ETA + 1 (MapTick's
//                AdvanceClock), with every hour crossed run once
//   closed/<loc>/<h>  F-021/F-055 opening hours: every place with hours,
//                arriving at open-1, open, close-1 and close: closed ->
//                "Sorry, X is closed. It will open again at h:00 a.m./p.m."
//                (map.c's formatting, 12 -> "12:00 a.m."), open -> the visit
// The pathway kinds of this scope (sleep, fatigue, hospital, bulletin,
// map/closed, map/woke-up, the endings, hospital scenes *30 and the
// hospital-reason flags) are in PATHWAYS below; --sweep RUN runs them
// through tests/play/sweep.js and checks each against the original game.
//
// Expected values come from the original's rules as tools/story models them
// (engine.py AdvanceClock / TimePenalty / Tire / Rest / LocClosed, the
// tables of build/story/pathways.json) and from map.c / clock.c where the
// oracle has no model (texts, the date line). Nothing here writes game
// state except the seed (save + the unsaved fields at the load requester).
//
// Outputs: build/webport/play/suites/time/ (results.json).
const fs = require('fs'), path = require('path');
const {fork, spawnSync} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');
const {compareTranscripts, dirName} = require('../pathways.js');

const OUT = path.join(story.OUT, 'play', 'suites', 'time');
const MAX_JOBS = 16;

// the pathways of this scope (sweep.js --ids)
const PATHWAYS = ['sleep/*', 'fatigue/*', 'hospital/*', 'bulletin/*', 'map/closed/*', 'map/woke-up',
  'ending/*', 'scene/*30/*', 'choice/*30/*', 'event/*30/*',
  'flag/195', 'flag/196', 'flag/197', 'flag/245', 'flag/246', 'flag/247', 'flag/248', 'flag/249',
  'flag/250', 'flag/251', 'flag/252', 'flag/253', 'flag/254',
  // midnight's RandomDayEvent (AdvanceClock at DHour 24)
  'random/*'];

const TABLES = () => story.load().tables;
const EV_WELLS_OUT = 53;
const HOME = 23, POLICE = 31;
const TIRED_BIT = 'I was starting to feel a bit tired.';
const TIRED_REALLY = 'I was really tired now and my body let me know it.';
const WAKE_LONG = 'I woke up from a much needed sleep and pondered my next move.';
const WAKE_NAP = 'I woke up from my short nap. As my head cleared I thought about my next move.';
const PAUSED = 'Game Paused. Press left mouse button to continue.';
const TIME_OUT_END = /begun, dominated by these huge insects\? Only time would tell\.$/;
const NO_ENTRY = new Set([0, 1, 2, 3, 4, 15, 29]);   // map.c: the mines, the tunnel, the hospital

// ---- the oracle's time model (tools/story/engine.py) ------------------------
function advanceClock(s, minutes){
  s.game_minutes += minutes + 1;          // TimePenalty / a trip: + AdvanceClock's own minute
  while (s.game_minutes > 59){
    s.Fatigue++;                          // Tire
    if (s.Fatigue > 24) s.Exhausted = 1;
    s.game_minutes -= 60;
    s.DHour++;
    if (s.DHour === 24){
      s.DDay--;
      if (s.DDay < 0){ s.WinLoseFlag = 3; s.DDay = 0; }
      s.DHour = 0;
    }
  }
  return s;
}
function rest(s, hours){
  s.Fatigue -= hours * 3;
  if (s.Fatigue < 0) s.Fatigue = 0;
  if (s.Fatigue < 18) s.Exhausted = 0;
  return s;
}
function locClosed(loc, h){
  const {open: o, close: c} = TABLES().places[loc];
  if (c < o) return c <= h && h < o;
  return h < o || h >= c;
}
// clock.c PrintDate after AdvanceClock (Hour12 / AmPm)
function dateLine(dday, hour, min){
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `June ${15 - dday}, 1951 - ${pad(h12)}:${pad(min)} ${hour >= 12 ? 'p.m.' : 'a.m.'}`;
}
// map.c: the reopening hour of a closed place
function closedMsg(loc){
  const P = TABLES().places[loc];
  let hour = P.open, ampm = 'a.m.';
  if (hour > 23) hour = 12;
  if (hour > 12){ ampm = 'p.m.'; hour -= 12; }
  return `Sorry, ${P.name} is closed. It will open again at ${hour}:00 ${ampm}.`;
}
// clock.c ShadeCMap for one colour
function shade(rgb, i, dim, outdoors){
  if (i === 8) return rgb;
  if ((i === 28 || i === 30) && dim) dim = (dim + 2) << 1;
  else if (!outdoors) dim = Math.trunc(dim / 2);
  const c = x => Math.max(0, x - dim);
  return (c(rgb >> 8 & 15) << 8) + (c(rgb >> 4 & 15) << 4) + c(rgb & 15);
}
const pad = n => String(n).padStart(2, '0');
const eta = m => `ETA: ${pad(Math.trunc(m / 60))}:${pad(m % 60)}`;

// ---- helpers on the play API ---------------------------------------------------
// boot, seed (save over the port's own blocks + unsaved fields), YES, the map
async function seeded(fields, flags = [], opt = {}){
  const p = await play.boot({answer: null, freeze: opt.freeze !== false, log: opt.log});
  p.setSave(story.encode(p.template(), fields, flags));
  p.setUnsaved(opt.unsaved || {});
  await p.yes();
  return p;
}
// a point of place loc that MapTick resolves to loc (play.js travel's aim)
// (the arrow's point never gets above-left of (8, 7): the Creature Caves'
// empty rectangles at (0, 0) cannot be pointed at)
const ARROW_MIN = [8, 7];
function aimAt(p, loc){
  const L = p.G.MapLocs[loc];
  if (L.x1 < ARROW_MIN[0] || L.y1 < ARROW_MIN[1]) return null;
  let tx = (L.x + L.x1) >> 1, ty = (L.y + L.y1) >> 1;
  if (p.locAt(tx, ty) === loc) return [tx, ty];
  const pts = [];
  for (let y = L.y; y <= L.y1; y++) for (let x = L.x; x <= L.x1; x++) if (p.locAt(x, y) === loc) pts.push([x, y]);
  return pts.length ? pts[pts.length >> 1] : null;
}
// The arrow onto place loc with the stick (the closed loop of play.js
// travel), no fire; returns the still map screen whose box shows loc.
async function hover(p, loc){
  const aim = aimAt(p, loc);
  if (!aim) return null;
  const [tx, ty] = aim, D = play.DIRS;
  const axis = (rem, sp, pos, neg) => {
    if (!rem) return 0;
    const dir = rem > 0 ? 1 : -1;
    if (sp * dir < 0) return 0;
    if (Math.abs(sp) + 1 <= Math.abs(rem) || !sp) return dir > 0 ? pos : neg;
    return 0;
  };
  let done = false;
  p.steer = (mode, d) => {
    if (mode !== 'map') return;
    const [mx, my] = p.arrowPoint();
    if (p.locAt(mx, my) === loc){ p.inject({dirs: 0}); if (!d.sdx && !d.sdy) done = true; return; }
    p.inject({dirs: axis(tx - mx, d.sdx, D.right, D.left) | axis(ty - my, d.sdy, D.down, D.up)});
  };
  const t0 = p.frame;
  try {
    while (!done){
      if (p.frame - t0 > 3000) throw new play.PlayError(`could not hover over ${loc}`);
      await p.step(1);
    }
  } finally { p.steer = null; p.inject({dirs: 0}); }
  const name = p._str(p.G.MapLocs[loc].name);
  return p.waitFor('map', {max: 200, pred: s => s.still && s.place === name && s.lines[0] === name && !!s.eta});
}
// one game minute by the free-running clock: frames until game_minutes changes
async function untilMinute(p, max = 400){
  const m = p.clock(), d = p.G.DDay, f0 = p.frame;
  while (p.clock() === m && p.G.DDay === d){
    if (p.frame - f0 > max) throw new play.PlayError(`no game minute in ${max} frames`);
    await p.step(1);
  }
  return p.frame - f0;
}
// the box date as the map shows it (the next still tick)
async function mapDate(p){ return (await p.waitFor('map', {max: 400, pred: s => s.still && !!s.date})).date; }
const mapMessages = p => p.transcript.filter(x => x.kind === 'map_message').map(x => x.message);
// on the map (pressing texts), Go to Map from a menu when one comes up
async function toMap(p){
  for (let k = 0; k < 6; k++){
    const s = await p.advance(['map', 'menu', 'mapmessage', 'look', 'wells', 'phone']);
    if (s.kind === 'map') return s;
    if (s.kind === 'mapmessage'){ await p.press(); continue; }
    const items = s.items || [];
    const i = items.findIndex(x => /map/i.test(x));
    if (i < 0) throw new play.PlayError(`no map item in ${items.join('|')}`);
    await p.choose(i);
  }
  throw new play.PlayError('the map does not come');
}

// ---- the cases -------------------------------------------------------------------
// Each case: async (t) with t.ok(cond, msg) / t.eq(a, b, msg); a fresh game.
const CASES = {};
const add = (name, fn) => { CASES[name] = fn; };

// F-050, F-052, F-053, F-024: the free-running clock on the map, from 22:50
// on June 4th (DDay 11) to past midnight
add('clock/run', async t => {
  const calls = Array.from({length: 32}, (_, i) => i < 3 ? 100 + i : 0);
  const p = await seeded({DDay: 11, DHour: 22, game_minutes: 50, CurrMapLoc: HOME, Fatigue: 17, TiredState: 1,
    CallsHeard: calls, NextHeard: 3}, [EV_WELLS_OUT], {freeze: false, unsaved: {FlightTaken: 1}});
  let s = await p.waitFor(['map', 'mapmessage']);
  t.eq(p.G.TickCount < 80, true, 'the clock VBI counts TickCount');
  // every frame (also inside presses): the frame of each new game minute
  const rows = [], step1 = p.step.bind(p);
  let last = p.clock(), lastDay = p.G.DDay;
  p.step = async (n = 1) => {
    for (let i = 0; i < n; i++){
      await step1(1);
      if (p.clock() === last && p.G.DDay === lastDay) continue;
      last = p.clock(); lastDay = p.G.DDay;
      rows.push({frame: p.frame, DDay: p.G.DDay, DHour: p.G.DHour, m: p.G.game_minutes, F: p.G.Fatigue, ev53: p.G.Events[EV_WELLS_OUT],
        FlightTaken: p.G.FlightTaken, DayOver: p.G.DayOver, calls: Array.from({length: 3}, (_, k) => p.G.CallsHeard[k]),
        NextHeard: p.G.NextHeard, msgs: mapMessages(p).length});
    }
  };
  while (rows.length < 90){
    await p.step(1);
    s = p.screen();
    if (s.waiting && s.kind === 'mapmessage') await p.press();
  }
  p.step = step1;
  const steps = rows.slice(1).map((r, i) => r.frame - rows[i].frame);
  t.ok(steps.length === 89 && steps.every(n => n === 80), 'one game minute = 80 frames: ' + JSON.stringify([...new Set(steps)]));
  const at = (h, m) => rows.find(r => r.DHour === h && r.m === m);
  const r2300 = at(23, 0), r0000 = at(0, 0), r2259 = at(22, 59);
  t.ok(r2259 && r2300 && r0000, 'the clock passed 22:59, 23:00 and 0:00');
  if (r2259 && r2300 && r0000){
    t.eq(r2259.F, 17, 'Fatigue 17 before the hour');
    t.eq(r2300.F, 18, 'Tire: Fatigue +1 at 23:00');
    t.eq(r2259.ev53, 1, 'event 53 (Wells out) set before the hour');
    t.eq(r2300.ev53, 0, 'ClearEvent(53) at the hour');
    t.eq(r0000.F, 19, 'Tire: Fatigue +1 at midnight');
    t.eq(r2300.DDay, 11, 'DDay 11 before midnight');
    t.eq(r0000.DDay, 10, 'midnight: DDay - 1');
    t.eq(r2300.FlightTaken, 1, 'FlightTaken (unsaved, seeded 1) before midnight');
    t.eq(r0000.FlightTaken, 0, 'midnight: FlightTaken 0');
    t.eq(r0000.DayOver, 1, 'midnight: DayOver 1');
    t.eq(r2300.calls.join(','), '100,101,102', 'CallsHeard before midnight');
    t.eq(r0000.calls.join(',') + '/' + r0000.NextHeard, '0,0,0/0', 'midnight: ForgetCalls');
    t.eq(r2259.msgs, 0, 'no fatigue message at Fatigue 17');
    t.eq(mapMessages(p).filter(m => m === TIRED_BIT).length, 1, 'the bit-tired message once');
    const firstMsg = rows.find(r => r.msgs > 0);
    t.ok(firstMsg && firstMsg.DDay === 11 && firstMsg.DHour === 23 && firstMsg.F === 18,
      'the bit-tired message came in the hour Fatigue passed 17: ' + JSON.stringify(firstMsg && [firstMsg.DHour, firstMsg.m, firstMsg.F]));
    t.eq(p.G.TiredState, 2, 'TiredState 1 -> 2 after the bit-tired message');
  }
  // the date line follows the clock (12-hour dial)
  t.eq(await mapDate(p), dateLine(p.G.DDay, p.G.DHour, p.G.game_minutes), 'the box date after midnight');
  p.close();
});

// F-050: the frozen clock (tests/emu's patch) never moves on its own
add('clock/frozen', async t => {
  const p = await seeded({DDay: 11, DHour: 22, game_minutes: 50, CurrMapLoc: HOME});
  await p.mapReady();
  const c = p.clock();
  await p.step(80 * 40);
  t.eq(p.clock(), c, 'frozen: no minute in 3200 frames');
  t.eq(p.G.TickCount, 0, 'frozen: TickCount 0');
  t.ok(p.G.unused_2688A >= 0x10000 * 3000, 'frozen: the patched add counts frames in unused_2688A');
  p.close();
});

// F-052: ShadeCMap at each hour in a scene (the map does not shade:
// OKToSetColors 0 there): OnCMap = DayCMap dimmed by HourDim of the hour
// that has just ended (clock.c calls ShadeCMap before DHour++), halved
// indoors, colours 28/30 darker, colour 8 kept; evening to night
add('clock/shade', async t => {
  const p = await seeded({DDay: 11, DHour: 17, game_minutes: 58, CurrMapLoc: HOME, DreamState: 1}, [], {freeze: false});
  await p.travel(HOME, {arrive: false});
  await p.advance(['menu']);
  const dims = TABLES().hour_dim, seen = [];
  const bad = [];
  for (let k = 0; k < 6; k++){
    const h = p.G.DHour;
    for (let n = 0; n < 80 * 61 && p.G.DHour === h; n++) await p.step(1);
    t.eq(p.G.DHour, (h + 1) % 24, `the clock passed the hour after ${h}h`);
    t.ok(p.G.OKToSetColors === 1, 'a scene: OKToSetColors 1');
    for (let i = 0; i < 32; i++){
      const want = shade(p.G.DayCMap[i], i, dims[(p.G.DHour + 23) % 24], p.G.Outdoors);
      if (p.G.OnCMap[i] !== want) bad.push(`${p.G.DHour}h colour ${i}: ${p.G.OnCMap[i].toString(16)} want ${want.toString(16)}`);
    }
    seen.push(`${p.G.DHour}:${dims[(p.G.DHour + 23) % 24]}`);
    const s = p.screen();
    if (s.waiting && play.TEXT_KINDS.has(s.kind)) await p.press();
  }
  t.ok(!bad.length, `ShadeCMap at hours ${seen.join(' ')} (Outdoors ${p.G.Outdoors}): ${bad.slice(0, 4).join('; ')}`);
  t.eq(p.G.Fatigue >= 6, true, 'six hours tired the hero six times');
  p.close();
});

// F-066: the pause stops the clock until it ends
add('clock/pause', async t => {
  const p = await seeded({DDay: 11, DHour: 10, game_minutes: 0, CurrMapLoc: HOME}, [], {freeze: false});
  await p.mapReady();
  await untilMinute(p);
  const tap = async () => { p.inject({pause: true}); await p.step(4); p.inject({pause: false}); };
  await tap();
  const s = await p.waitFor('paused', {max: 400, pred: x => !!x.lines[0]});
  t.eq(s.lines[0], PAUSED, 'the pause line');
  t.eq(p.G.GamePaused, 1, 'GamePaused');
  const c = p.clock();
  await p.step(80 * 20);
  t.eq(p.clock(), c, 'paused: no minute in 1600 frames');
  t.eq(p.screen().kind, 'paused', 'still paused');
  await tap();
  for (let n = 0; n < 400 && p.G.GamePaused; n++) await p.step(1);
  t.eq(p.G.GamePaused, 0, 'the pause ends on the next pause press');
  t.eq(p.G.PauseClock, 0, 'PauseClock 0');
  await untilMinute(p);
  const n = await untilMinute(p);
  t.eq(n, 80, 'the clock runs again at 80 frames a minute');
  t.eq(p.clock(), c + 2, 'two minutes later (the paused time not counted)');
  p.close();
});

// F-053 / F-060: midnight of June 15th by the clock alone: the town is lost
add('clock/time-out', async t => {
  const p = await seeded({DDay: 0, DHour: 23, game_minutes: 58, CurrMapLoc: HOME, ants_seen: 1}, [],
    {freeze: false, unsaved: {BulletinShown: 1, NextBulletinHour: 30}});
  await p.waitFor(['map', 'mapmessage']);
  const f0 = p.frame;
  const e = await p.ending({max: 2000});
  t.eq(e.flag, 3, 'WinLoseFlag 3 (time out) at midnight');
  t.ok(p.frame - f0 >= 80 && p.frame - f0 < 2000, 'after the last two minutes');
  t.ok(TIME_OUT_END.test(e.text || ''), 'the time-out ending text: ' + String(e.text).slice(-70));
  t.eq(p.G.DDay, 0, 'DDay kept at 0');
  p.close();
});

// F-051: the date line for every hour (and DDay 1..14), frozen form first
for (let h = 0; h < 24; h++){
  add(`date/${h}`, async t => {
    const dday = 1 + h % 14;
    const p = await seeded({DDay: dday, DHour: h, game_minutes: 58, CurrMapLoc: HOME}, [], {freeze: false});
    await p.waitFor(['map', 'mapmessage']);
    const d0 = p.transcript.find(x => x.kind === 'map' && x.date);
    t.ok(d0 && /^June \d+, 1951 - 00:58\s*$/.test(d0.date) && d0.date.startsWith(`June ${15 - dday},`),
      `before the first AdvanceClock: Hour12 0, no am/pm: ${d0 && d0.date}`);
    await untilMinute(p);
    t.eq(await mapDate(p), dateLine(dday, h, 59), `${h}:59`);
    await untilMinute(p);
    const nd = h === 23 ? dday - 1 : dday;
    t.eq(await mapDate(p), dateLine(nd, (h + 1) % 24, 0), `${(h + 1) % 24}:00`);
    p.close();
  });
}

// F-057: sleep n hours at Home Base (DDay 10, 9:00, Fatigue 20, no nightmare)
async function homeSleepMenu(p){
  await p.travel(HOME);
  const s = await p.advance(['menu']);
  if (!(s.items || []).includes('Sleep')) throw new play.PlayError('no Sleep item: ' + s.items);
  return s;
}
for (let n = 0; n <= 24; n++){
  add(`sleep/${n}`, async t => {
    const F = 20;
    const p = await seeded({DDay: 10, DHour: 9, game_minutes: 0, CurrMapLoc: HOME, Fatigue: F, DreamState: 1});
    await homeSleepMenu(p);
    const c0 = {DDay: p.G.DDay, DHour: p.G.DHour, game_minutes: p.G.game_minutes, Fatigue: p.G.Fatigue, Exhausted: p.G.Exhausted};
    t.eq(c0.DHour * 60 + c0.game_minutes, 9 * 60 + 1, 'the trip home: 0 minutes + 1');
    await p.choose('Sleep');
    const r = await p.sleepHours(n);
    t.eq(r.text, `Sleep for ${n} hours.`, 'the chooser line');
    const want = rest(advanceClock(Object.assign({}, c0), n * 60), n);
    // the clock right after the sleep (before anything else costs time)
    for (let k = 0; k < 2000 && p.G.SleepHours === n && p.clock() === c0.DHour * 60 + c0.game_minutes && n; k++) await p.step(1);
    await p.step(2);
    const got = {DDay: p.G.DDay, DHour: p.G.DHour, game_minutes: p.G.game_minutes, Fatigue: p.G.Fatigue, Exhausted: p.G.Exhausted};
    for (const k of Object.keys(want)) if (k in got) t.eq(got[k], want[k], `after ${n} h: ${k}`);
    await toMap(p);
    const f = p.decodeSave(await p.save());
    for (const k of ['DDay', 'DHour', 'game_minutes', 'Fatigue', 'Exhausted']) t.eq(f[k], want[k], `save after ${n} h: ${k}`);
    const wake = p.transcript.filter(x => x.kind === 'narration' && /^I woke up/.test(x.lines[0])).map(x => x.lines[0]);
    // engine.py: WakeUp runs either after the sleep or in the restarted
    // scene's DoScene, so every n >= 1 shows it (the original shows it after
    // midnight too: emutest sleep/midnight)
    if (!n) t.eq(wake.length, 0, 'no sleep: no wake-up narration');
    else t.eq(wake.join(' | '), n >= 4 ? WAKE_LONG : WAKE_NAP, 'the wake-up narration (once) for ' + n + ' h');
    p.close();
  });
}
// the sleep chooser keeps 0..24
add('sleep/clamp', async t => {
  const p = await seeded({DDay: 10, DHour: 9, game_minutes: 0, CurrMapLoc: HOME, DreamState: 1});
  await homeSleepMenu(p);
  await p.choose('Sleep');
  await p.advance(['sleep']);
  await p.hold('right', 200);
  await p.step(5);
  t.eq(p.G.SleepHours, 24, 'held right: at most 24 hours');
  await p.waitFor('sleep', {pred: s => s.lines[0] === 'Sleep for 24 hours.', max: 50});
  await p.hold('left', 200);
  await p.step(5);
  t.eq(p.G.SleepHours, 0, 'held left: at least 0 hours');
  await p.waitFor('sleep', {pred: s => s.lines[0] === 'Sleep for 0 hours.', max: 50});
  const r = await p.sleepHours(0);
  t.eq(r.hours, 0, 'chose 0');
  p.close();
});

// F-024: the map's fatigue messages and TiredState
for (const F of [17, 18, 21, 22, 25]) for (const T of [0, 1, 2]){
  add(`fatigue/${F}/${T}`, async t => {
    const p = await seeded({DDay: 12, DHour: 8, game_minutes: 0, CurrMapLoc: HOME, Fatigue: F, TiredState: T});
    await p.mapReady();
    let msgs = [], ts = T;
    if (ts){
      if (F > 21){ msgs.push(TIRED_REALLY); ts = 0; }
      if (F > 17 && ts === 1){ msgs.push(TIRED_BIT); ts = 2; }
    }
    t.eq(mapMessages(p).join(' | '), msgs.join(' | '), `Fatigue ${F} TiredState ${T}: the messages`);
    const f = p.decodeSave(await p.save());
    t.eq(f.TiredState, ts, 'TiredState saved');
    t.eq(f.Fatigue, F, 'Fatigue unchanged');
    p.close();
  });
}
// F-056: the clock tires the hero out; the next trip is the hospital
add('fatigue/collapse-by-clock', async t => {
  const p = await seeded({DDay: 12, DHour: 10, game_minutes: 59, CurrMapLoc: HOME, Fatigue: 24, TiredState: 0}, [], {freeze: false});
  await p.mapReady();
  t.eq(p.G.Exhausted, 0, 'Fatigue 24: not exhausted');
  await untilMinute(p);
  t.eq(p.G.Fatigue, 25, 'the hour: Fatigue 25');
  t.eq(p.G.Exhausted, 1, 'Fatigue > 24: Exhausted');
  await p.travel(POLICE, {arrive: false});
  const s = await p.advance(['menu']);
  t.eq(p.G.CurrMapLoc, 29, 'the trip ended in hospital');
  // reason 252 (asleep at the wheel) picks *30's scene 9 (its event clears the flag again)
  t.ok(p.transcript.some(x => x.kind === 'status' && /fell asleep at the wheel/.test(x.lines[0])), 'reason 252: the asleep-at-the-wheel scene');
  t.ok(p.transcript.some(x => x.kind === 'narration' && /hit by a train/.test(x.lines[0])), 'the hospital narration');
  t.ok((s.items || []).includes('Accept Treatment'), 'the hospital menu');
  p.close();
});

// F-025 / F-054: the ETA box for every pair, one trip's cost per origin
for (let o = 0; o < 39; o++){
  add(`eta/${o}`, async t => {
    const dist = TABLES().distances_minutes;
    // DDay 12: no chicken run on any trip (tables.chicken)
    const start = {DDay: 12, DHour: 12, game_minutes: 50, CurrMapLoc: o, Fatigue: 5, TiredState: 0};
    const p = await seeded(start);
    await p.mapReady();
    // CenterMap puts the arrow on CurrMapLoc's corner: the place found
    // there (34 shadows 35-37; nothing for the caves)
    const under = p.locAt(...p.arrowPoint());
    if (under < 39){
      const s0 = await p.waitFor('map', {pred: s => s.still && !!s.eta});
      t.eq(s0.eta, eta(dist[o][under]), `the arrow starts on ${under}: its ETA`);
    }
    let ok = 0;
    const bad = [], unpointed = [];
    // pair (a, b), a < b: from a when b can be pointed at, else from b
    // when a can (the pairs of two unpointable places cannot be shown)
    const mine = aimAt(p, o) !== null;
    for (let k = 0; k < 39; k++){
      if (k === o || (k < o && mine)) continue;
      const s = await hover(p, k);
      if (!s){ if (k > o) unpointed.push(k); continue; }
      if (s.eta === eta(dist[o][k])) ok++; else bad.push(`${k}: ${s.eta} want ${eta(dist[o][k])}`);
    }
    t.ok(!bad.length, `ETA from ${o}: ${ok} pairs ok; ${bad.join('; ')}`);
    t.pairs = ok;
    if (unpointed.length) t.ok(unpointed.every(k => (k >= 35 && k <= 37) || (k >= 8 && k <= 10)), 'only the caves and Main Street S/W/E cannot be pointed at: ' + unpointed);
    // one trip: to the next place that takes visitors and can be pointed at
    let to = -1;
    for (let k = 1; k < 39 && to < 0; k++){ const c = (o + k) % 39; if (!NO_ENTRY.has(c) && aimAt(p, c)) to = c; }
    const want = advanceClock(Object.assign({}, start), dist[o][to]);
    const r = await p.travel(to, {arrive: false});
    t.ok(r.took || /closed/.test(r.message || ''), `trip ${o} -> ${to} taken: ${r.message || ''}`);
    t.eq([p.G.DDay, p.G.DHour, p.G.game_minutes, p.G.Fatigue].join(' '), [want.DDay, want.DHour, want.game_minutes, want.Fatigue].join(' '),
      `trip ${o} -> ${to} (${dist[o][to]} min): DDay DHour minutes Fatigue`);
    p.close();
  });
}

// F-021 / F-055: opening hours at their edges (from Home Base; arrival h:(d+1))
{
  const places = TABLES().places.filter(P => !(P.open === 0 && P.close >= 25));
  for (const P of places){
    const hrs = new Set([P.open - 1, P.open, P.close - 1, P.close].map(h => ((h % 24) + 24) % 24));
    for (const h of hrs){
      add(`closed/${P.index}/${h}`, async t => {
        const d = TABLES().distances_minutes[HOME][P.index];
        const p = await seeded({DDay: 12, DHour: h, game_minutes: 0, CurrMapLoc: HOME});
        await p.mapReady();
        const map = p._find('TownMap');
        await p.travel(P.index, {arrive: false});
        t.eq(p.clock(), h * 60 + d + 1, `arrived at ${h}:${pad(d + 1)}`);
        const closed = locClosed(P.index, h);
        if (closed){
          const s = await p.waitFor('*');
          t.eq(s.kind === 'mapmessage' ? s.message : play.describe(s), closedMsg(P.index), `${P.name} at ${h}h: closed`);
          t.eq(p.G.CurrMapLoc, P.index, 'closed: CurrMapLoc is the place (map.c sets it before the test)');
          await p.press();
          t.ok(!map.gone, 'closed: the map stays');
        } else {
          for (let n = 0; n < 300 && !map.gone; n++) await p.step(1);
          t.ok(map.gone && !mapMessages(p).some(m => /closed/.test(m)), `${P.name} at ${h}h: open, the visit starts`);
        }
        p.close();
      });
    }
  }
}

// ---- running ---------------------------------------------------------------------
function args(argv){
  const a = {};
  for (let i = 0; i < argv.length; i++){
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
  }
  return a;
}
function selectCases(only){
  const names = Object.keys(CASES);
  if (!only) return names;
  const pats = String(only).split(',');
  return names.filter(n => pats.some(x => x.endsWith('*') ? n.startsWith(x.slice(0, -1)) : n === x));
}
async function runCase(name){
  const checks = [], t0 = Date.now();
  const t = {ok: (c, m) => checks.push({ok: !!c, msg: m}), eq: (a, b, m) => checks.push({ok: a === b, msg: m + (a === b ? '' : `: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`)})};
  let error = null;
  try { await CASES[name](t); } catch (e){ error = (e && e.stack || String(e)).split('\n').slice(0, 4).join('\n'); }
  if (!error && !checks.length) error = 'no checks reached';
  return {name, checks, error, seconds: (Date.now() - t0) / 1000, pairs: t.pairs};
}

function sweep(run){
  const ids = path.join(OUT, 'pathway-ids.txt');
  const sel = story.load().pathways.map(p => p.id).filter(id => PATHWAYS.some(x => x.endsWith('*') ? id.startsWith(x.slice(0, -1)) : id === x));
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(ids, sel.join('\n') + '\n');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'sweep.js'), '--out', run, '--ids', '@' + ids, '--quiet',
    '--jobs', String(Math.min(MAX_JOBS, +(process.env.PLAY_JOBS || 8)))], {stdio: 'inherit'});
  if (r.status) return 1;
  const res = JSON.parse(fs.readFileSync(path.join(story.OUT, 'play', run, 'results.json'), 'utf8')).results;
  let bad = 0, partial = 0;
  if (res.length !== sel.length){ bad++; console.log(`FAIL ${sel.length} pathways selected, ${res.length} results`); }
  for (const x of res){
    // a skip only counts when the original run skipped it too
    const good = x.status === 'pass' || (x.status === 'skip' && !!x.original && x.original.status === 'skip')
      || (x.status === 'as-original' && /^same/.test(x.vs_original || ''));
    if (!good){ bad++; console.log('FAIL pathway', x.id, x.status, (x.reason || '').slice(0, 160)); continue; }
    // pathways.js leaves out the transcript check when the ending comes as
    // play.Ended inside the inputs: compare here wherever the original passed
    if (x.status === 'pass' && x.original && x.original.status === 'pass' && !x.transcript_vs_original){
      const oDir = x.original.dir, mine = path.join(x.dir || path.join(story.OUT, 'play', run, 'pathways', dirName(x.id)), 'result.json');
      const oRes = oDir && path.join(oDir, 'result.json');
      if (!oRes || !fs.existsSync(oRes) || !fs.existsSync(mine)){ bad++; console.log('FAIL pathway', x.id, 'no transcript to compare'); continue; }
      const port = JSON.parse(fs.readFileSync(mine, 'utf8'));
      const miss = compareTranscripts(JSON.parse(fs.readFileSync(oRes, 'utf8')).transcript, port.transcript || [], x.vs_original !== 'n/a (an ending)');
      if (miss.length){ bad++; console.log('FAIL pathway', x.id, 'transcript: original screen not seen:', miss.slice(0, 3).join(' | ')); }
    }
    // where the original's harness failed, what the original did show up to
    // the failure must still come up in the port. The one exception is the
    // June 15th street battle the emulator harness did not force in time
    // (the hero died unforced, hospital 197): tests/play/suites/endings.test.js
    // street-idle replays that unforced battle against the original.
    if (x.original && x.original.status === 'fail' && x.original.dir){
      const oRes = path.join(x.original.dir, 'result.json');
      const mine = path.join(x.dir || path.join(story.OUT, 'play', run, 'pathways', dirName(x.id)), 'result.json');
      if (!fs.existsSync(oRes) || !fs.existsSync(mine)){ bad++; console.log('FAIL pathway', x.id, 'no transcript to compare (original failed)'); continue; }
      const port = JSON.parse(fs.readFileSync(mine, 'utf8'));
      // up to the final save when the original wrote one (the save is the harness's procedure)
      const endSave = fs.existsSync(path.join(x.original.dir, 'end.ICFTD'));
      const miss = compareTranscripts(JSON.parse(fs.readFileSync(oRes, 'utf8')).transcript, port.transcript || [], endSave)
        .filter(m => !/^status "I know there is a battle raging in the streets/.test(m));
      partial++;
      if (miss.length){ bad++; console.log('FAIL pathway', x.id, 'transcript (original harness failed): original screen not seen:', miss.slice(0, 3).join(' | ')); }
    }
  }
  console.log(`original runs that failed in the emulator harness, partial transcripts compared: ${partial}`);
  console.log(`time-rules pathways: ${res.length - bad}/${res.length} as the original`);
  return bad ? 1 : 0;
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.child){
    process.on('message', async m => {
      if (m.name) process.send(await runCase(m.name));
      else process.exit(0);
    });
    process.send({ready: true});
    return;
  }
  if (a.list){ console.log(Object.keys(CASES).join('\n')); process.exit(0); }
  if (a.sweep) process.exit(sweep(a.sweep === true ? 'suite-time' : a.sweep));
  const names = selectCases(a.only);
  const jobs = Math.max(1, Math.min(MAX_JOBS, +(a.jobs || process.env.PLAY_JOBS || 8), names.length));
  const queue = names.slice(), results = [];
  const t0 = Date.now();
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(__filename, ['--child'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null;
      const give = () => { if (!queue.length){ cur = null; w.kill(); return; } cur = queue.shift(); w.send({name: cur}); };
      w.on('message', m => {
        if (m.ready) return give();
        results.push(m);
        const f = m.checks.filter(c => !c.ok).length;
        if (!a.quiet || f || m.error) console.log(`${f || m.error ? 'FAIL' : 'ok  '} ${m.name} (${m.checks.length - f}/${m.checks.length}, ${m.seconds.toFixed(1)}s)`);
        for (const c of m.checks) if (!c.ok) console.log('   FAIL', c.msg);
        if (m.error) console.log('   ERROR', m.error);
        give();
      });
      w.on('exit', () => {
        live--;
        if (cur){ results.push({name: cur, checks: [], error: 'the worker died', seconds: 0}); console.log('FAIL', cur, 'the worker died'); cur = null; }
        spawn();
      });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => names.indexOf(x.name) - names.indexOf(y.name));
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({seconds: (Date.now() - t0) / 1000, results}, null, 1));
  const n = results.reduce((k, r) => k + r.checks.length, 0), f = results.reduce((k, r) => k + r.checks.filter(c => !c.ok).length, 0);
  const errs = results.filter(r => r.error).length;
  const pairs = results.reduce((k, r) => k + (r.pairs || 0), 0);
  if (pairs) console.log(`ETA pairs shown and checked: ${pairs} of ${39 * 38 / 2}`);
  console.log(`time-rules: ${results.length} cases, ${n - f}/${n} checks passed, ${errs} errors (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  process.exit(f || errs ? 1 : 0);
}

module.exports = {PATHWAYS, CASES, cases: () => Object.keys(CASES)};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
