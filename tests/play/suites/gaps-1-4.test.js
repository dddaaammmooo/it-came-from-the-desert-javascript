#!/usr/bin/env node
'use strict';
// tests/play/suites/gaps-1-4.test.js - three coverage gaps closed by playing
// the port (tests/play/play.js: stick and fire only, start states seeded
// through saves, state read back from the game's globals and its saves).
//
//   node tests/play/suites/gaps-1-4.test.js [--jobs J] [--only NAME[,NAME|PREFIX*]] [--list] [--quiet]
//   node tests/play/suites/gaps-1-4.test.js --unreachable [RUN] [--jobs J] [--timeout SEC]
//
// 1. chicken/*  (F-065, car.c TryChicken) the whole ChickenDays x places
//    table, played on the map: for every chicken day (from the oracle's
//    chicken/* pathways, cross-checked against the port's ChickenDays /
//    ChickenPlaces), a trip from Home Base to every listed place starts the
//    run (the two story messages, ChickenRun; forced 'swerved' as
//    tests/emu/games.py forces the chicken game: run_done, IceSwerved 0,
//    swerve_time 1): chicken_done[day's entry] = 1, hit_left/right
//    120/260 (+-10 per run already played), ShowdownDue 1, chicken_count
//    +1 in the save the game writes; the hero ends at Home Base (the swerve
//    sends him there). The same trip again on the same day: no run (the
//    entry is done). Trips that do not start a run: an unlisted place, a
//    trip between two of the day's places (both ends), a day that is not a
//    chicken day, IceBeaten (saved). Trips that do: the reverse direction
//    (from a listed place, car.c: exactly one end, from OR to). The Mine
//    Tunnel (place 16, day 14) cannot be a destination (map.c's no-entry
//    message comes before TryChicken) but starts a run as the origin.
// 2. teardown/* main.c's exit path, never run by the game (PlayGame never
//    returns): InitFailed when OpenInputHandler fails (the one start-up
//    failure the port can have: a stub OpenInputHandler returning 0) runs
//    shutdown in main.c's order, ends in GameExit(20), never reaches
//    StartVBI or PlayGame, leaves no game task on E.clock and the music
//    driver down. teardown/shutdown: C.shutdown() after a short story run
//    (the intro with its song, through the real audio worklet: av.test.js's
//    rig) stops the input and VBI tasks (StopVBI, CloseInputHandler), frees
//    the display (ReallyCloseAniDisplay: free_view x2, FreeBitMap x2), the
//    LZW tables, QuitSonix (StopSonix) - and the voices must go silent
//    (the driver's QuitSonix = StopSound + timer off). Also game.c's
//    never-reached cleanup tail (FreeSilence, FreeULocs) called once.
// 3. unreachable/* the 176 pathways the oracle marks unreachable from a new
//    game: --unreachable runs each with tools/story's encoded seed (the
//    original never ran them: no original save) and checks the oracle only
//    (end save fields, the text segment, the strict text); informational,
//    but no run may end in a harness error or a timeout. dbload/* checks
//    desert.dat's two oddities (docs/formats/desertdat.md, F-043) through
//    the game's own CreateLocTable / LoadLocation: 6-PZ (offset $446D, no
//    location number) is in no LocTable cell for scenario A or Z, and
//    15-26A resolves to its later copy ($1AD56, one scene) not the empty
//    first one ($17830), checked by the first scene's text against
//    tools/formats/desertdat.py.
//
// Outputs: build/webport/play/suites/gaps-1-4/ (results.json; unreachable/).
const fs = require('fs'), path = require('path');
const {fork, execFileSync} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');

const OUT = path.join(story.OUT, 'play', 'suites', 'gaps-1-4');
const MAX_JOBS = 40;
const HOME = 23, POLICE = 31, TUNNEL = 15;
const NO_ENTRY = new Set([0, 1, 2, 3, 4, 15, 29]);     // map.c: the mines, the tunnel, the hospital
const HIT_LEFT = 120, HIT_RIGHT = 260;
const CHICKEN_TEXT1 = /^Ice and the Hellcats came out of nowhere/;

// ---- the chicken table from the oracle (chicken/<run>/<outcome> pathways) ----
function chickenTable(){
  const runs = new Map();
  for (const p of story.load().pathways)
    if (p.kind === 'chicken' && !runs.has(p.run)) runs.set(p.run, {run: p.run, day: p.day, places: p.places.slice()});
  return [...runs.values()].sort((a, b) => a.run - b.run);
}

// ---- helpers on the play API ---------------------------------------------------
async function seeded(fields, flags = [], opt = {}){
  const p = await play.boot({answer: null, freeze: true, log: opt.log});
  p.setSave(story.encode(p.template(), fields, flags));
  p.setUnsaved(opt.unsaved || {});
  await p.yes();
  return spyChicken(p);
}
// observe-only spies: TryChicken (args, return), ChickenRun (entries)
function spyChicken(p){
  const C = p.C;
  p.tries = []; p.runs = 0;
  const tc = C.TryChicken, cr = C.ChickenRun;
  C.TryChicken = async (from, to, win) => {
    const rec = {from, to, ret: null, hit: null};
    p.tries.push(rec);
    rec.ret = await tc(from, to, win);
    return rec.ret;
  };
  C.ChickenRun = async (...a) => {
    p.runs++;
    p.tries[p.tries.length - 1].hit = [p.G.hit_left, p.G.hit_right];
    return cr(...a);
  };
  return p;
}
const done = p => Array.from(p.G.chicken_done);
const EXITS = ['Leave Crash Scene', "Let's Go", 'Offer To Help'];
// on the map, pressing texts and choosing a map item from a menu
async function toMap(p){
  for (let k = 0; k < 10; k++){
    const s = await p.advance(['map', 'menu', 'mapmessage', 'look', 'wells', 'phone']);
    if (s.kind === 'map') return s;
    if (s.kind === 'mapmessage'){ await p.press(); continue; }
    const items = s.items || [];
    let i = items.findIndex(x => /map/i.test(x));
    // day 14 after the swerve: the crash at home (the oracle's chicken/5/swerved route)
    for (const exit of EXITS) if (i < 0) i = items.findIndex(x => play.norm(x) === play.norm(exit));
    if (i < 0) throw new play.PlayError(`no map item in ${items.join('|')}`);
    await p.choose(i);
  }
  throw new play.PlayError('the map does not come');
}
// a trip that must not start a run
async function noRun(t, p, loc, what){
  const runs0 = p.runs, tries0 = p.tries.length, done0 = done(p).join('');
  const r = await p.travel(loc, {arrive: false});
  t.ok(!(r.message && CHICKEN_TEXT1.test(r.message)), `${what}: no chicken story on the map (${r.message || 'took'})`);
  for (let n = 0; n < 200 && p.tries.length === tries0 && !NO_ENTRY.has(loc); n++) await p.step(1);
  t.eq(p.runs, runs0, `${what}: ChickenRun not entered`);
  if (!NO_ENTRY.has(loc)){
    const tr = p.tries[p.tries.length - 1];
    t.ok(p.tries.length === tries0 + 1 && tr.ret === 0, `${what}: TryChicken(${tr && tr.from}, ${tr && tr.to}) = ${tr && tr.ret}`);
  } else {
    t.eq(p.tries.length, tries0, `${what}: no-entry place, TryChicken not called`);
    t.ok(/^Sorry|^You can't|entry|not allowed/i.test(r.message || '') || !!r.message, `${what}: no-entry message (${r.message})`);
  }
  t.eq(done(p).join(''), done0, `${what}: chicken_done unchanged`);
  return r;
}
// a trip that starts the run (forced 'swerved'), back on the map at home
async function oneRun(t, p, loc, which, count0, what){
  const r = await p.travel(loc, {arrive: false});
  t.ok(!!r.message && CHICKEN_TEXT1.test(r.message), `${what}: the chicken story on the map (${(r.message || 'none').slice(0, 40)})`);
  await p.forceOutcome('chicken', 'swerved');
  const tr = p.tries[p.tries.length - 1];
  t.eq(p.runs, 1, `${what}: ChickenRun entered once`);
  t.eq(tr && tr.ret, 1, `${what}: TryChicken returned 1`);
  t.eq(JSON.stringify(tr && tr.hit), JSON.stringify([HIT_LEFT + 10 * count0, HIT_RIGHT - 10 * count0]), `${what}: hit_left/right for run ${count0}`);
  t.eq(done(p).join(''), [0, 1, 2, 3, 4, 5].map(i => i === which ? 1 : 0).join(''), `${what}: chicken_done[${which}] only`);
  t.eq(p.G.ShowdownDue, 1, `${what}: ShowdownDue 1`);
  t.eq(p.G.chicken_count, count0 + 1, `${what}: chicken_count +1`);
  t.eq(p.forced.length && p.forced[0].game, 'chicken', `${what}: the chicken run's loop reached and forced`);
  t.eq(p.G.CurrMapLoc, HOME, `${what}: swerved: the hero ends at Home Base`);
  await toMap(p);
  const save = await p.save();
  t.ok(!!save, `${what}: the game wrote a save`);
  if (save){
    const f = p.decodeSave(save);
    t.eq(f.chicken_count, count0 + 1, `${what}: SAVE chicken_count`);
    t.eq(f.ShowdownDue, 1, `${what}: SAVE ShowdownDue`);
    t.eq(f.CurrMapLoc, HOME, `${what}: SAVE CurrMapLoc home`);
  }
}

const CASES = {};
const add = (name, fn) => { CASES[name] = fn; };

function chickenCases(){
  const table = chickenTable();
  add('chicken/table', async t => {
    const p = await seeded({DDay: 10, DHour: 10, CurrMapLoc: HOME});
    t.eq(table.length, 6, 'six chicken runs in the oracle');
    t.eq(JSON.stringify(Array.from(p.G.ChickenDays)), JSON.stringify(table.map(x => x.day)), 'ChickenDays = the oracle days');
    for (const x of table){
      const s = p.G.ChickenPlaces[x.run], got = [];
      for (let k = 0; ; k++){ const c = s.buf[s.off + k]; if (!c) break; got.push(c); }
      t.eq(JSON.stringify(got), JSON.stringify(x.places), `ChickenPlaces[${x.run}] = the oracle's places for day ${x.day}`);
    }
    p.close();
  });
  for (const x of table){
    const D = x.day - 1;                                  // ChickenDays holds DDay + 1
    for (const P of x.places){
      const loc = P - 1;
      add(`chicken/day${x.day}/to/${P}`, async t => {
        const p = await seeded({DDay: D, DHour: 10, game_minutes: 0, CurrMapLoc: HOME});
        await p.mapReady();
        if (NO_ENTRY.has(loc)){
          await noRun(t, p, loc, `day ${x.day} home -> ${P} (no entry)`);
          p.close();
          return;
        }
        await oneRun(t, p, loc, x.run, 0, `day ${x.day} home -> ${P}`);
        // the same trip again, the same day: the day's entry is done
        t.eq(p.G.DDay, D, 'still the same day');
        await noRun(t, p, loc, `day ${x.day} home -> ${P} again`);
        p.close();
      });
    }
    add(`chicken/day${x.day}/unlisted`, async t => {
      const p = await seeded({DDay: D, DHour: 10, game_minutes: 0, CurrMapLoc: HOME});
      await p.mapReady();
      await noRun(t, p, POLICE, `day ${x.day} home -> ${POLICE + 1} (unlisted)`);
      t.eq(p.G.chicken_count, 0, 'chicken_count 0');
      p.close();
    });
    const from = x.places.find(q => !NO_ENTRY.has(q - 1));
    add(`chicken/day${x.day}/reverse`, async t => {
      const p = await seeded({DDay: D, DHour: 10, game_minutes: 0, CurrMapLoc: from - 1});
      await p.mapReady();
      await oneRun(t, p, HOME, x.run, 0, `day ${x.day} ${from} -> home (reverse)`);
      await noRun(t, p, from - 1, `day ${x.day} home -> ${from} after the run`);
      p.close();
    });
    const two = x.places.filter(q => !NO_ENTRY.has(q - 1));
    if (two.length >= 2)
      add(`chicken/day${x.day}/both-ends`, async t => {
        const p = await seeded({DDay: D, DHour: 10, game_minutes: 0, CurrMapLoc: two[0] - 1});
        await p.mapReady();
        await noRun(t, p, two[1] - 1, `day ${x.day} ${two[0]} -> ${two[1]} (both listed)`);
        p.close();
      });
  }
  // the Mine Tunnel as the origin (day 14 lists place 16)
  const t14 = table.find(x => x.places.includes(TUNNEL + 1));
  if (t14) add(`chicken/day${t14.day}/from-tunnel`, async t => {
    const p = await seeded({DDay: t14.day - 1, DHour: 10, game_minutes: 0, CurrMapLoc: TUNNEL});
    await p.mapReady();
    await oneRun(t, p, HOME, t14.run, 0, `day ${t14.day} Mine Tunnel -> home`);
    p.close();
  });
  // not a chicken day
  const days = new Set(table.map(x => x.day));
  add('chicken/off-day', async t => {
    let dd = 1; while (days.has(dd)) dd++;
    for (const day of [dd]){
      const p = await seeded({DDay: day - 1, DHour: 10, game_minutes: 0, CurrMapLoc: HOME});
      await p.mapReady();
      await noRun(t, p, table[0].places[0] - 1, `day ${day} (no chicken) home -> ${table[0].places[0]}`);
      p.close();
    }
  });
  add('chicken/ice-beaten', async t => {
    const x = table[0];
    const p = await seeded({DDay: x.day - 1, DHour: 10, game_minutes: 0, CurrMapLoc: HOME, IceBeaten: 1});
    t.eq(p.G.IceBeaten, 1, 'IceBeaten loaded from the save');
    await p.mapReady();
    await noRun(t, p, x.places[0] - 1, `day ${x.day} IceBeaten home -> ${x.places[0]}`);
    p.close();
  });
  add('chicken/count2', async t => {
    const x = table[1];
    const p = await seeded({DDay: x.day - 1, DHour: 10, game_minutes: 0, CurrMapLoc: HOME, chicken_count: 2});
    t.eq(p.G.chicken_count, 2, 'chicken_count 2 loaded');
    await p.mapReady();
    await oneRun(t, p, x.places[0] - 1, x.run, 2, `day ${x.day} third run`);
    p.close();
  });
}
chickenCases();

// ---- 2. teardown ---------------------------------------------------------------
const TEARDOWN = ['CloseInputHandler', 'StopVBI', 'ReallyCloseAniDisplay', 'CloseAllStrips', 'FreeAllStrips',
  'FreeAllBrushes', 'FreeLZWTables', 'FreeNewDos', 'QuitSonix'];
const SPIED = [...TEARDOWN, 'StopSonix', 'free_view', 'free_planes', 'StartVBI', 'PlayGame', 'OpenInputHandler',
  'InitFailed', 'shutdown', 'FreeSilence', 'FreeULocs'];
function spyCalls(C, names, log){
  for (const n of names){
    const f = C[n];
    if (typeof f !== 'function'){ log.push('missing:' + n); continue; }
    C[n] = function(...a){ log.push(n); return f.apply(this, a); };
  }
}
// E.clock.every / stopEvery: the live tasks, with the C function that started each
function trackTasks(p){
  const E = p.E, live = new Map();
  const ev = E.clock.every.bind(E.clock), st = E.clock.stopEvery.bind(E.clock);
  E.clock.every = (fn, pri) => {
    const h = ev(fn, pri);
    const top = p.stack && p.stack.length ? p.stack[p.stack.length - 1].name : null;
    const by = (new Error().stack.split('\n').slice(2).map(l => (/at (?:async )?(\w+)/.exec(l) || [])[1]).filter(Boolean)
      .find(n => /^[A-Z]|_int|add_/.test(n) && !/^(Object|Player|Promise|Array)$/.test(n))) || top || '?';
    live.set(h, by);
    return h;
  };
  E.clock.stopEvery = h => { live.delete(h); return st(h); };
  return live;
}

add('teardown/init-failed', async t => {
  const p = new play.Player({});
  const {C, G, E} = p, log = [], aud = [];
  const live = trackTasks(p);
  const before = new Set(live.values());
  spyCalls(C, SPIED, log);
  C.OpenInputHandler = async () => { log.push('OpenInputHandler=0'); return 0; };
  for (const op of ['start', 'queue', 'set', 'stop', 'music']){
    const f = E.audio[op].bind(E.audio);
    E.audio[op] = (...a) => { aud.push(op === 'music' ? a[0] : op); return f(...a); };
  }
  let exit = null, err = null;
  const run = C.main(1, ['dshell']).then(() => {}, e => { if (e && e.constructor && e.constructor.name === 'GameExit') exit = e.code; else err = e; });
  for (let n = 0; n < 50 && exit === null && !err; n++) await E.clock.step(1);
  await run;
  t.eq(err ? String(err.stack || err).split('\n').slice(0, 3).join(' | ') : null, null, 'nothing throws but GameExit');
  t.eq(exit, 20, 'GameExit(RETURN_FAIL = 20)');
  const order = log.filter(n => TEARDOWN.includes(n));
  t.eq(order.join(','), TEARDOWN.join(','), "shutdown's calls in main.c's order");
  // (main calls InitFailed and shutdown inside its own unit, not through C)
  t.ok(log.indexOf('OpenInputHandler=0') >= 0 && log.indexOf('CloseInputHandler') === log.indexOf('OpenInputHandler=0') + 1,
    'OpenInputHandler 0 -> InitFailed -> shutdown at once: ' + log.slice(0, 4).join(','));
  t.ok(!log.includes('StartVBI') && !log.includes('PlayGame'), 'StartVBI and PlayGame never reached');
  t.ok(log.includes('StopSonix'), 'QuitSonix called StopSonix (the driver was up)');
  t.ok(aud.includes('StartSonix') && aud.includes('StopSonix'), 'the worklet got StartSonix then StopSonix: ' + aud.join(','));
  t.eq(G.SonixDriver, 0, 'SonixDriver 0'); t.eq(G.SonixBuffer, 0, 'SonixBuffer freed');
  t.eq(G.prefix_code, 0, 'LZW tables freed');
  t.eq(G.input_open, 0, 'input handler closed');
  t.eq(G.OnBitMap, 0, 'no OnBitMap'); t.eq(G.OffBitMap, 0, 'no OffBitMap');
  const left = [...live.values()].filter(b => !before.has(b));
  t.eq(left.join(','), '', 'no game task left on E.clock');
  t.eq(E.audio.tb.PlayMode, 0, 'E.audio idle (tb.PlayMode 0)');
});

add('teardown/shutdown', async t => {
  const av = require('./av.test.js');
  let p = null;
  // the rig attached before the program starts (bootAV), tasks tracked from the start
  const P0 = play.Player;
  const origStart = P0.prototype._start;
  let live = null;
  P0.prototype._start = async function(){ live = trackTasks(this); return origStart.call(this); };
  try { p = await av.bootAV({answer: null}); } finally { P0.prototype._start = origStart; }
  p.setSave(story.encode(p.template(), {DDay: 10, DHour: 10, CurrMapLoc: HOME}, []));
  await p.yes();
  await p.mapReady();
  const {C, G, E} = p;
  // the map with its song until the voices sound
  let sounding = false;
  for (let n = 0; n < 3000 && !sounding; n++){
    await p.step(1);
    const v = p.av.voices();
    sounding = n > 300 && !!v && v.filter(x => x.on && x.vol > 0).length >= 2 && E.audio.tb.PlayMode !== 0;
  }
  t.ok(sounding, 'the map song plays (voices on, tb_PlayMode set)');
  const tasks0 = [...live.values()];
  t.ok(G.input_open === 1 && tasks0.length > 0, 'input handler and VBI tasks live: ' + tasks0.join(','));
  const log = [];
  spyCalls(C, SPIED, log);
  const calls0 = p.av.calls.length;
  let exit = null, err = null;
  try { await C.shutdown(0); } catch (e){ if (e && e.constructor && e.constructor.name === 'GameExit') exit = e.code; else err = e; }
  t.eq(err ? String(err.stack || err).split('\n').slice(0, 3).join(' | ') : null, null, 'shutdown throws nothing but GameExit');
  t.eq(exit, 0, 'GameExit(0)');
  t.eq(log.filter(n => TEARDOWN.includes(n)).join(','), TEARDOWN.join(','), "shutdown's calls in main.c's order");
  t.eq(log.filter(n => n === 'free_view').length, 2, 'ReallyCloseAniDisplay: free_view(OnView), free_view(OffView)');
  t.ok(log.filter(n => n === 'free_planes').length >= 2, 'ReallyCloseAniDisplay: the views and both bitmaps freed (free_planes)');
  t.ok(G.OnBitMap === 0 && G.OffBitMap === 0 && G.AniRastPort === 0, 'display freed');
  t.eq(G.input_open, 0, 'CloseInputHandler: closed');
  const gameTasks = [...live.entries()].map(([h, by]) => by);
  t.ok(!gameTasks.some(b => /StartVBI|OpenInputHandler/.test(b)), 'StopVBI / CloseInputHandler cleared their E.clock tasks; left: ' + gameTasks.join(','));
  t.eq(G.SonixDriver, 0, 'QuitSonix: SonixDriver 0');
  const after = p.av.calls.slice(calls0).map(c => c.op === 'music' ? c.fn : c.op);
  t.ok(after.includes('StopSonix'), 'StopSonix sent to the worklet: ' + after.join(','));
  // the driver's QuitSonix = StopSound + timer off: the voices stop now.
  // Render the worklet past the shutdown without running the game any
  // further (a program that has exited runs no more code): flush and process
  // the audio for 0.5 s of audio time.
  E.audio.flush();
  const proc = p.av.proc, rate = p.av.rate, L = new Float32Array(128), R = new Float32Array(128);
  let energy = 0;
  const t0 = proc.clock || 0;
  for (let k = 0; k < Math.ceil(rate * 0.5 / 128); k++){
    proc.process([], [[L, R]]);
    if (k > 4) for (let i = 0; i < 128; i++) energy += Math.abs(L[i]) + Math.abs(R[i]);
  }
  const on = proc.v.map(v => v.on && v.vol > 0 ? 1 : 0);
  // evidence: what the driver's StopSound (the first half of its QuitSonix,
  // sonix.asm $101A4) would have done to the same voices
  const probe = () => {
    E.audio.music('StopSound'); E.audio.flush();
    for (let k = 0; k < Math.ceil(rate * 0.2 / 128); k++) proc.process([], [[L, R]]);
    return proc.v.map(v => v.on && v.vol > 0 ? 1 : 0).join('');
  };
  if (on.some(Boolean)) p.log('after shutdown voices ' + on.join(''));
  t.eq(on.join(''), '0000', 'QuitSonix: every voice stopped after shutdown (voices on: ' + on.join('') + ', energy ' + energy.toFixed(3) + ')');
  t.eq(E.audio.tb.PlayMode, 0, 'tb_PlayMode 0 after QuitSonix (the driver reports it)');
  if (on.some(Boolean)) t.ok(true, `(evidence) the worklet's StopSonix only stops the driver's tick; a StopSound (the first half of the driver's QuitSonix) then gives voices on: ${probe()} (the driver itself, S.tb.PlayMode ${proc.S && proc.S.tb.PlayMode})`);
  // game.c's never-reached cleanup tail
  let e2 = null;
  try { await C.FreeSilence(); await C.FreeULocs(); } catch (e){ e2 = e; }
  t.eq(e2 && String(e2), null, 'FreeSilence, FreeULocs run without error');
  p.close();
});

// ---- 3. dbload oddities ----------------------------------------------------------
add('dbload/6-PZ-and-15-26A', async t => {
  const db = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, 'tools/formats')
import desertdat
print(json.dumps(desertdat.parse(open('original/files/B/desert.dat', 'rb').read())))`], {cwd: story.ROOT, maxBuffer: 64 << 20}).toString());
  const rec = off => db.records.find(r => r.offset === off);
  const pz = db.records.find(r => r.name === '6-PZ'), dup = db.records.filter(r => r.name === '15-26A');
  t.ok(pz && pz.offset === 0x446D, '6-PZ at $446D in desert.dat');
  t.eq(dup.map(r => '$' + r.offset.toString(16).toUpperCase() + ':' + r.scenes.length).join(' '), '$17830:0 $1AD56:1', '15-26A twice: empty, then one scene');
  // the game's own table, built when the game starts (scenario A, a loaded
  // save on day 15 at Home Base); then Z as the game rebuilds it
  const p = await seeded({DDay: 0, DHour: 10, CurrMapLoc: HOME});
  await p.mapReady();
  const {C, G} = p;
  const cells = () => { const o = []; for (let d = 0; d < 15; d++) for (let l = 0; l < 39; l++) o.push([d, l, G.LocTable[d][l].fileOffset]); return o; };
  const pzA = cells().filter(c => c[2] === 0x446D);
  t.eq(pzA.length, 0, 'scenario A: 6-PZ in no LocTable cell');
  t.eq(G.LocTable[14][25].fileOffset, 0x1AD56, 'LocTable[15-1][26-1] = the later 15-26A ($1AD56)');
  // its first scene's text, through LoadLocation (desert.dat's disk as the
  // game asks for it before reading the database: CheckRead, as DoMap)
  const step = async pr => { let d = false; pr.then(() => { d = true; }, () => { d = true; }); while (!d) await p.E.clock.step(1); return pr; };
  t.eq(await step(C.CheckRead('Desert2:', 'desert.dat', 1)), 1, 'CheckRead Desert2:desert.dat');
  await C.FreeLocation();
  await C.LoadLocation('desert.dat', G.LocTable[14][25].fileOffset);
  const later = rec(0x1AD56);
  t.eq(G.NumScenes, 1, '15-26A loaded: one scene');
  const br = G.FirstScene && G.FirstScene.firstBranch;
  const first = later.scenes[0].branches[0];
  const want = first.move !== undefined ? first.text : first.thought;
  const got = br ? p.jstr(br.branchType === 100 ? br.branchPtr.speakText : br.branchPtr.text) : null;
  t.eq(got, want, "15-26A's first scene text (the later copy)");
  await C.FreeLocation();
  // scenario Z (the ants seen): 6-PZ is a Z record with no location
  G.ReadUnivLocs = 0;
  await step(C.CreateLocTable('desert.dat', 'Z'.charCodeAt(0)));
  t.eq(cells().filter(c => c[2] === 0x446D).length, 0, 'scenario Z: 6-PZ in no LocTable cell');
  const z6 = db.records.filter(r => /^6-\d+Z$/.test(r.name)).map(r => r.name);
  const z6got = z6.filter(n => { const l = +/^6-(\d+)Z$/.exec(n)[1] - 1; return G.LocTable[5][l].scenario === 25; });
  t.eq(z6got.length, z6.length, `scenario Z: every 6-nZ record in day 6's row (${z6.join(' ')})`);
  t.eq(G.LocTable[14][25].fileOffset, 0x1AD56, 'Z rebuild keeps 15-26A at its later copy');
  p.close();
});

// ---- 3. the unreachable lane -------------------------------------------------------
function unreachableIds(){ return story.load().pathways.filter(p => !p.reachable).map(p => p.id); }
// a worker: pathways.js run() for an unreachable id with the encoded seed
// (story.byId hands run() a copy marked reachable; nothing else changes)
function uworker(){
  const byId = story.byId;
  story.byId = id => Object.assign({}, byId(id), {reachable: true});
  const {run} = require('../pathways.js');
  process.on('message', async m => {
    let r;
    const pw = byId(m.id);
    // a dead record (a phone conversation shadowed by an earlier one) has no
    // start state at all: nothing to drive
    if (!pw.precondition){ process.send({id: m.id, kind: pw.kind, status: 'skip', reason: 'dead: ' + (pw.dead || 'no precondition')}); return; }
    try { r = await run(m.id, {out: m.out, seed: 'encode'}); }
    catch (x){ r = {id: m.id, status: 'error', reason: 'harness: ' + x.message}; }
    const {transcript, game_lines, traceback, ...small} = r;
    process.send(small);
  });
  process.send({ready: true});
}
async function unreachable(a){
  const runName = a.unreachable === true ? 'unreachable' : a.unreachable;
  const dir = path.join(OUT, runName);
  const ids = unreachableIds();
  const jobs = Math.max(1, Math.min(MAX_JOBS, +(a.jobs || process.env.PLAY_JOBS || 32), ids.length));
  const timeout = (+(a.timeout || 300)) * 1000;
  const {dirName} = require('../pathways.js');
  fs.mkdirSync(dir, {recursive: true});
  console.log(`unreachable lane: ${ids.length} pathways, ${jobs} workers -> ${dir}`);
  const queue = ids.slice(), results = [];
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(__filename, ['--uworker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => { results.push({id: cur, status: 'timeout', reason: `no result in ${timeout / 1000}s`}); cur = null; w.kill('SIGKILL'); }, timeout);
        w.send({id: cur, out: path.join(dir, 'pathways', dirName(cur))});
      };
      w.on('message', m => { if (m.ready) return give(); if (cur && m.id === cur){ results.push(m); if (!a.quiet) console.log(`${m.status.padEnd(11)} ${m.id} ${(m.reason || '').slice(0, 100)}`); give(); } });
      w.on('exit', () => { clearTimeout(timer); live--; if (cur){ results.push({id: cur, status: 'error', reason: 'the worker died'}); cur = null; } spawn(); });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  const counts = {}, kinds = {}, groups = {};
  for (const r of results){
    counts[r.status] = (counts[r.status] || 0) + 1;
    const k = r.kind || r.id.split('/')[0];
    kinds[k] = kinds[k] || {}; kinds[k][r.status] = (kinds[k][r.status] || 0) + 1;
    if (r.status !== 'pass'){
      const s = `${r.status}: ` + String(r.reason || '').split(';')[0].replace(/"[^"]*"|'[^']*'|\[[^\]]*\]/g, '…').replace(/-?\d+/g, 'N').slice(0, 120);
      (groups[s] = groups[s] || []).push(r.id);
    }
  }
  const bad = results.filter(r => r.status === 'error' || r.status === 'timeout');
  const summary = {run: runName, pathways: ids.length, counts, kinds, groups: Object.entries(groups).sort((x, y) => y[1].length - x[1].length)
    .map(([signature, ids]) => ({signature, count: ids.length, ids}))};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run: runName, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log('counts ' + JSON.stringify(counts));
  console.log('by kind ' + JSON.stringify(kinds));
  for (const g of summary.groups) console.log(`${String(g.count).padStart(4)}  ${g.signature}\n        ${g.ids.slice(0, 6).join(' ')}${g.ids.length > 6 ? ' ...' : ''}`);
  t0ok(results.length === ids.length, `${ids.length} unreachable pathways, ${results.length} results`);
  for (const r of bad) console.log('FAIL', r.id, r.status, (r.reason || '').slice(0, 160));
  console.log(`unreachable lane (informational): ${bad.length} harness errors/timeouts`);
  return bad.length || results.length !== ids.length ? 1 : 0;
}
function t0ok(c, m){ console.log((c ? 'ok   ' : 'FAIL ') + m); }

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
  try { await CASES[name](t); } catch (e){ error = (e && e.stack || String(e)).split('\n').slice(0, 5).join('\n'); }
  if (!error && !checks.length) error = 'no checks reached';
  return {name, checks, error, seconds: (Date.now() - t0) / 1000};
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.uworker) return uworker();
  if (a.child){
    process.on('message', async m => {
      if (m.name) process.send(await runCase(m.name));
      else process.exit(0);
    });
    process.send({ready: true});
    return;
  }
  if (a.list){ console.log(Object.keys(CASES).join('\n')); process.exit(0); }
  if (a.unreachable) process.exit(await unreachable(a));
  const names = selectCases(a.only);
  const jobs = Math.max(1, Math.min(MAX_JOBS, +(a.jobs || process.env.PLAY_JOBS || 16), names.length));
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
  console.log(`gaps-1-4: ${results.length} cases, ${n - f}/${n} checks passed, ${errs} errors (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  process.exit(f || errs ? 1 : 0);
}

module.exports = {CASES, cases: () => Object.keys(CASES)};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
