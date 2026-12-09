#!/usr/bin/env node
'use strict';
// node tests/play/suites/saveload.test.js [SECTION ...] [--list] [--jobs N]
//                                          [--all | --sample N | --ids ID,..|@FILE|PREFIX*]
//                                          [--out RUN] [--quiet]
//
// Saving and loading in the JS port, played through the real game screens
// with the play API (tests/play/play.js): the load requester (YES / NO,
// the stick, the opening skipped on a load), the save requester on the map
// (YES writes, NO writes nothing, the map comes back as after a load),
// missing, empty, short, long and damaged save files read the way the
// original LoadGame reads them (dos Read over the current state: the bytes
// the file has overwrite the image, the rest stays), and round trips at
// many points of the game:
//
//   A plays to a point and saves on the map (the save sign, YES). The
//   state at the moment of saving (both saved blocks, taken when game.c
//   stops the clock VBI right before SaveGame) must be the file's bytes.
//   B is a fresh game that loads A's file: the image LoadGame leaves (taken
//   when game.c restarts the clock VBI right after LoadGame) must be the
//   file's bytes again, and the pointers the port could not save are
//   listed. Then A (continuing) and B (reloaded) play the same leg: settle,
//   press through texts to the map, a trip to a second place, its screens,
//   to the map, save. The screens (transcript), the rendered frame at
//   every screen (frame hash) and the end save must be identical. The
//   globals outside the save that differ are listed (they are not saved by
//   the original either: BulletinShown, the random seed, the song...). A
//   leg difference is accepted as one the original shows too only when a
//   control replay confirms it: a third game C loads the same file, is
//   given A's values of the differing unsaved story globals and of the
//   random seed at the load requester (as tests/emu poked unsaved fields
//   there) and answers YES so that its clock restarts at A's frame (the
//   CIA TODs); C must then play the leg exactly as A did, else it fails.
//
// Points: every place (39, a save with CurrMapLoc there), every hour of a
// day (24, after a real trip so the clock line is set), every day (15),
// and every story pathway (build/story/pathways.json) played by
// tests/play/pathways.js to its end save (after its events), with the
// original game's saves of that pathway (build/emutest: seed.ICFTD,
// end.ICFTD, read in place) loaded too: their image must be the file
// except the saved pointers (which the original restores raw and the port
// keeps; wsave.js header).
//
// Nothing writes G to make anything happen. The only writes are a
// pathway's seed save (the start state), as the other suites do, and the
// control replay's unsaved globals (above), which can only confirm an
// excuse, never pass a leg on its own. Hooks
// observe: C.StopClockVBI / C.StartClockVBI are wrapped to copy the image.
//
// Sections run in workers (fork of this file, --worker), at most --jobs
// (default 8; capped at 47); `--list` prints the section names (for a
// sweep). Default: every fixed section and 24 pathways (evenly spaced);
// --all: every pathway; --sample N; --ids. Output under
// build/webport/play/saveload/<RUN>/ (results.json, summary.txt, one
// JSON per failing task). Exit 1 when a check fails.
const fs = require('fs'), path = require('path');
const {fork} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');

const OUT = path.join(story.OUT, 'play', 'saveload');
const HOME = 'Home Base', POLICE = 'Lizard Breath Police';
const SAVE_KEY = 'icftd.save.ICFTD';   // DSAVE:ICFTD, E.assets' key (wsave.js goes through CheckRead / arc_open)
const SHELL_KINDS = ['menu', 'map', 'look', 'wells', 'phone', 'sleep', 'sitmap'];
// globals outside the save that the story reads (pathways.py PEEKABLE)
const STORY_UNSAVED = ['WinLoseFlag', 'BulletinShown', 'NextBulletinHour', 'FlightTaken', 'StreetBattle',
  'ShowdownFight', 'FightLevel', 'MayorAlert', 'WEvidence', 'UniversalFlag', 'section_index', 'LabBattleWon',
  'BattleDone', 'chicken_done',
  'nobody_index'];   // locmenu.c: which "nobody here" map message comes next (not saved)

// ---- a check list ------------------------------------------------------------------
function checker(name){
  const r = {name, checks: 0, fails: [], findings: [], info: {}};
  r.ok = (c, m) => { r.checks++; if (!c) r.fails.push(m); return !!c; };
  r.eq = (a, b, m) => r.ok(a === b, `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  r.find = m => { if (!r.findings.includes(m)) r.findings.push(m); };
  return r;
}

// ---- the save image ----------------------------------------------------------------
function image(p){
  const c = p.C.SaveGame.codec;
  return Buffer.concat([Buffer.from(c.encode(0)), Buffer.from(c.encode(1))]);
}
// byte offset in the file -> variable name (+ offset in it)
function varAt(p, off){
  const L = p.C.SaveGame.codec.blocks();
  const b = off < L[0].size ? 0 : 1, o = b ? off - L[0].size : off;
  let best = null;
  for (const v of L[b].vars) if (v.off <= o) best = v;
  return best ? {name: best.name, rel: o - best.off, v: best} : {name: '?', rel: o};
}
// the variables whose bytes differ between two images (names, in order)
function diffVars(p, a, b){
  const out = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]){
    const v = varAt(p, i).name;
    if (out[out.length - 1] !== v) out.push(v);
  }
  return [...new Set(out)];
}
// Do two images differ in variable `name` only in saved pointers? A
// pointer variable always; a long (or a struct with longs) when at every
// differing byte one of the two images holds the port's pointer token
// 0x00C00000 in a long covering it (a counter such as unused_2688A or
// LocTable's visitFlag is not a pointer).
const TOKEN = 0x00C00000;
function ptrOnly(p, name, a, b){
  const L = p.C.SaveGame.codec.blocks();
  let base = 0, v = null;
  for (const blk of L){ v = blk.vars.find(x => x.name === name); if (v) break; base += blk.size; }
  if (!v) return false;
  if (v.et.kind === 'ptr') return true;
  if (!holdsPointer(v.et)) return false;
  const start = base + v.off, end = start + v.et.size * v.dims.reduce((x, y) => x * y, 1);
  const tok = (buf, i) => i >= 0 && i + 4 <= buf.length && buf.readUInt32BE(i) === TOKEN;
  for (let i = start; i < end; i++){
    if (a[i] === b[i]) continue;
    let ok = false;
    for (let k = i - 3; k <= i && !ok; k++) if (k >= start && (tok(a, k) || tok(b, k))) ok = true;
    if (!ok) return false;
  }
  return true;
}
// The image after LoadGame against the file read: LoadGame's bytes are
// the file's, but (1) MapActive, which main sets to 1 right after LoadGame
// (game.c; saved as 0), and (2) the variables holding pointers: the port
// keeps its own pointer for any non-NULL saved one (wsave.js header; the
// original restores the raw address). Checks the rest is byte-exact;
// returns the pointer variables that differ.
function loadCheck(r, p, at, file, what){
  if (!r.ok(at, `${what}: LoadGame ran`)) return [];
  const byName = {};
  for (const b of p.C.SaveGame.codec.blocks()) for (const v of b.vars) byName[v.name] = v;
  const dv = diffVars(p, at.bytes, file);
  const ptr = dv.filter(n => n !== 'MapActive' && ptrOnly(p, n, at.bytes, file));
  const bad = dv.filter(n => n !== 'MapActive' && !ptr.includes(n));
  r.ok(!bad.length, `${what}: the image after LoadGame is the file (but MapActive and pointers): differs in ${bad.join(',')}`);
  return ptr;
}
// does variable v hold pointers somewhere (a pointer, a long kept as a
// pointer, a struct with pointer fields)?
function holdsPointer(et){
  if (et.kind === 'ptr') return true;
  if (et.kind === 'struct') return et.fields.some(f => holdsPointer(f.et));
  return et.kind === 'scalar' && et.size === 4;
}
// the pointers of the saved blocks, as text (0, a number, a string, an object)
function pointers(p){
  const {G} = p, out = {};
  const jstr = p.jstr;
  const say = v => {
    if (!v) return '0';
    if (typeof v === 'number') return 'n' + v;
    if (typeof v === 'string') return 's:' + v;
    if (v && v.buf && typeof v.off === 'number'){
      let s = ''; try { s = jstr(v).slice(0, 24); } catch (e) { s = '?'; }
      return 'p:' + s;
    }
    return 'o:' + ((v.constructor && v.constructor.name) || typeof v);
  };
  const walk = (et, dims, v, name) => {
    if (dims.length){
      for (let i = 0; i < dims[0]; i++) walk(et, dims.slice(1), v && typeof v === 'object' ? v[i] : 0, name + '[' + i + ']');
      return;
    }
    if (et.kind === 'ptr') out[name] = say(v);
    else if (et.kind === 'struct'){
      for (const f of et.fields) if (holdsPointer(f.et)) walk(f.et, f.dims, v ? v[f.name] : 0, name + '.' + f.name);
    } else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) out[name] = say(v);
  };
  for (const L of p.C.SaveGame.codec.blocks())
    for (const v of L.vars) if (holdsPointer(v.et)) walk(v.et, v.dims, G[v.name], v.name);
  return out;
}
// the globals outside the saved blocks (numbers, strings, typed arrays)
function unsaved(p){
  const names = new Set();
  for (const L of p.C.SaveGame.codec.blocks()) for (const v of L.vars) names.add(v.name);
  const o = {};
  for (const k of Object.keys(p.G)){
    if (names.has(k) || k === 'FireDown') continue;
    let v;
    try { v = p.G[k]; } catch (e) { continue; }
    if (typeof v === 'number' || typeof v === 'string') o[k] = v;
    else if (v && ArrayBuffer.isView(v) && v.length <= 4096) o[k] = Array.from(v).join(',');
  }
  return o;
}
const diffKeys = (a, b) => Object.keys(Object.assign({}, a, b)).filter(k => a[k] !== b[k]).sort();

// Copy the image (and pointers, and the unsaved globals) at game.c's
// StopClockVBI (right before SaveGame: what is saved) and StartClockVBI
// (right after LoadGame or SaveGame: what was loaded); every transcript
// entry gets the hash of the frame rendered when it was recorded.
// Observing only.
function watch(p){
  const C = p.C, cap = p.cap = {stops: [], starts: [], startFrames: []};
  const wrap = (name, list) => {
    const f = C[name];
    C[name] = function(...a){
      if (name === 'StartClockVBI') cap.startFrames.push(p.frame);
      list.push({frame: p.frame, bytes: image(p), ptrs: pointers(p), unsaved: unsaved(p),
        clock: (p.G.AmPm ? p.jstr(p.G.AmPm) : '0') + ' ' + p.G.Hour12});
      if (list.length > 4) list.shift();
      return f.apply(this, a);
    };
  };
  wrap('StopClockVBI', cap.stops);
  wrap('StartClockVBI', cap.starts);
  // every TownMap call (the frames it came up and ended), to see whether
  // the map that comes up after a save or a load ends by itself, before
  // any input (game.c: StartClockVBI ... TownMap)
  cap.maps = [];
  const tm = C.TownMap;
  C.TownMap = async function(...a){
    const e = {start: p.frame, end: null, loc: p.G.CurrMapLoc};
    cap.maps.push(e);
    if (cap.maps.length > 64) cap.maps.shift();
    try { return await tm.apply(this, a); } finally { e.end = p.frame; e.locAfter = p.G.CurrMapLoc; e.mapActive = p.G.MapActive; }
  };
  // the random numbers drawn (wrandom.c mixes in the CIA time-of-day
  // clocks: frames since boot, which differ between A and B as they do
  // between two Amiga sessions)
  p.rand = [];
  for (const name of ['GetRandom', 'Range']){
    const f = C[name];
    if (typeof f !== 'function') continue;
    C[name] = function(...a){ const v = f.apply(this, a); p.rand.push({frame: p.frame, name, v}); return v; };
  }
  // the hash of the frame shown HASH_AFTER frames after the screen was
  // recorded (the frame a player looks at; the one of the record itself
  // may not be flipped yet), or when the next screen is recorded
  p.hashed = [];
  const prev = p.opt.onScreen;
  const settle = () => { for (const e of p.hashed) if (e.h === null && p.frame >= e.due) e.h = p.g.hash(); };
  p.opt.onScreen = (t, q) => {
    for (const e of p.hashed) if (e.h === null) e.h = q.g.hash() + '<';
    p.hashed.push({t, h: null, due: q.frame + HASH_AFTER});
    if (prev) prev(t, q);
  };
  const fp = p._framePoll.bind(p);
  p._framePoll = () => { const r = fp(); settle(); return r; };
  return cap;
}

// ---- players -------------------------------------------------------------------------------
async function bootAt(save, opt = {}){
  const p = await play.boot(Object.assign({answer: null}, opt));
  watch(p);
  p.t0 = p.template();
  if (save) p.setSave(typeof save === 'function' ? save(p) : save);
  return p;
}
// a save made from a new game's state (tools/story's encoding over the
// port's own blocks at the load requester)
const encoded = (fields, flags = []) => p => story.encode(p.template(), fields, flags);

// The leg both A and B play after the save point, from the frame the
// clock VBI was started again after the save (A) or the load (B) - the
// nStarts-th StartClockVBI - so both act at the same game frames: 60
// frames, then press texts to the map, a trip to a second place, its
// screens, to the map, the save sign, YES. Returns what it saw: the
// screens from that frame on (leading map screens dropped) with the frame
// hash of each, how it stopped, the save it wrote.
const LEG_DELAY = 60;
const HASH_AFTER = 3;
async function leg(p, nStarts, second){
  const out = {screens: [], hashes: [], error: null, end: null};
  try {
    while (p.cap.startFrames.length < nStarts) await p.step(1);
    const sf = p.cap.startFrames[nStarts - 1];
    out.from = sf;
    if (p.frame > sf + LEG_DELAY) throw new Error(`the leg starts late: frame ${p.frame}, the clock restarted at ${sf}`);
    while (p.frame < sf + LEG_DELAY) await p.step(1);
    // no input has been given since the clock restarted: the map that came
    // up after the save / load must still be up (the original stays on
    // the map, game.c resumed = 1)
    const m = p.cap.maps.find(e => e.start >= sf);
    if (m && m.end !== null)
      out.selfEnd = `the map ended by itself ${m.end - m.start} frames after it came up, no input given` +
        ` (${m.mapActive ? 'a trip to ' + m.locAfter : 'the save requester'})`;
    await toMap(p);
    let dest = p.placeIndex(second);
    if (dest === p.G.CurrMapLoc) dest = p.placeIndex(second === HOME ? POLICE : HOME);
    const r = await p.travel(dest);
    if (r.message) out.refused = r.message;
    await toMap(p);
    out.end = await p.save();
  } catch (e) {
    out.error = `${e.name}: ${e.message}`;
  }
  let seg = p.hashed.filter(e => out.from !== undefined && e.t.frame >= out.from);
  while (seg.length && seg[0].t.kind === 'map') seg = seg.slice(1);
  out.screens = seg.map(e => play.describe(Object.assign({waiting: true}, e.t)));
  out.hashes = seg.map(e => e.t.kind + ':' + e.h);
  out.rand = p.rand.filter(e => out.from !== undefined && e.frame >= out.from).map(e => e.name + ':' + e.v);
  return out;
}
class LegStop extends Error { constructor(m){ super(m); this.name = 'LegStop'; } }
// press texts to a shell screen; the map, or a menu item to it
async function toMap(p){
  for (let k = 0; k < 6; k++){
    const s = await p.advance(SHELL_KINDS.concat(['mapmessage']), {max: 20000});
    if (s.kind === 'mapmessage'){ await p.press(); continue; }
    if (s.kind === 'map') return p.mapReady();
    const it = s.items && s.items.find(x => /\bmap\b/i.test(x));
    if (it && ['menu', 'look', 'wells'].includes(s.kind)){ await p.choose(it, {kinds: [s.kind]}); continue; }
    throw new LegStop(`no way to the map from ${play.describe(s)}`);
  }
  throw new LegStop('the map does not come');
}

const LOOP_BUG = ' [port bug: G.FireDown, latched 1 by the press on the save sign while the clock VBI was stopped (and saved as 1),' +
  ' is still 1 at the first MapTick after SaveGame / LoadGame: StartClockVBI, CheckRead, CreateLocTable and TownMap run in the same' +
  ' frame, before the restarted ClockVBIServer has polled the released button; on the Amiga the disk reads take many frames and the' +
  ' VBI clears FireDown first. The map then takes a trip to CurrMapLoc, or - when CenterMap leaves the arrow on the save sign' +
  ' (CurrMapLoc 8-10, the Creature Caves) - opens the save requester again, forever]';

// A save that brings the save requester back by itself (the arrow left on
// the sign): answer NO a few times, then try the file in a fresh game.
async function saveLoop(r, A, tag){
  let n = 0;
  for (let k = 0; k < 4; k++){
    const s = await A.waitFor(['requester', 'map'], {max: 3000, stuck: 3000}).catch(() => null);
    if (!s || s.kind !== 'requester') break;
    n++;
    await A.answer(false);
  }
  r.ok(false, `${tag}after the save the save requester comes back by itself (${n} more times, answered NO; the original stays on the map)` + LOOP_BUG);
  const file = A.readSave(A.savedFrom) || A.readSave();
  if (file){
    const B = await bootAt(file);
    await B.yes();
    const s = await B.waitFor(['requester', 'map', 'narration', 'status', 'menu'], {max: 5000}).catch(e => ({kind: e.message}));
    r.ok(s.kind !== 'requester', `${tag}loading that save: ${s.kind === 'requester' ? 'the save requester at once' : s.kind}` + LOOP_BUG);
    B.close();
  }
  A.close();
}

// One round trip from a player A standing on the map at the save point:
// A saves, continues; B loads A's file, continues; compared into r.
async function roundTrip(r, A, second, tag = ''){
  let fileA;
  try { fileA = await A.save(); }
  catch (e) {
    if (e instanceof play.PlayError && /requester save/.test(e.message)) return saveLoop(r, A, tag);
    throw e;
  }
  return afterSave(r, A, fileA, second, tag);
}
async function afterSave(r, A, fileA, second, tag = ''){
  if (!r.ok(fileA && fileA.length === 12444, `${tag}A's save: 12444 bytes`)) return;
  const atSave = A.cap.stops[A.cap.stops.length - 1];
  r.ok(atSave && atSave.bytes.equals(fileA), `${tag}the file is the state at the moment of saving` +
    (atSave ? ': differs in ' + diffVars(A, atSave.bytes, fileA).join(',') : ''));
  if (A.postSaveTrips.length) r.info.postSaveTrip = A.postSaveTrips[A.postSaveTrips.length - 1];
  // A's state as the clock restarts after its save (what A continues from)
  const aStart = A.cap.starts[A.cap.starts.length - 1];
  const legA = await leg(A, A.cap.startFrames.length, second);
  const B = await bootAt(fileA);
  const yesFrame = B.frame;
  await B.yes();
  const atLoad = B.cap.starts[0];
  const ptrLoad = loadCheck(r, B, atLoad, fileA, `${tag}reload`);
  r.eq((B.G.AmPm ? B.jstr(B.G.AmPm) : '0') + ' ' + B.G.Hour12, atSave.clock, `${tag}reload: AmPm and Hour12 as saved`);
  if (ptrLoad.length) r.info.pointerVarsReset = ptrLoad;
  let storyUd = [];
  if (atSave && atLoad){
    const pd = diffKeys(atSave.ptrs, atLoad.ptrs);
    if (pd.length) r.info.pointersNotRestored = pd.slice(0, 40).map(k => `${k}: ${atSave.ptrs[k]} -> ${atLoad.ptrs[k]}`);
    const ud = diffKeys(atSave.unsaved, atLoad.unsaved);
    r.info.unsavedDiffers = ud;
    // section_index is read only under UniversalFlag (scene.c, script.c),
    // always after being set: with the flag clear on both sides it
    // explains nothing
    const univ = !!(atSave.unsaved.UniversalFlag || atLoad.unsaved.UniversalFlag);
    storyUd = r.info.storyUnsavedDiffers = ud.filter(k => STORY_UNSAVED.includes(k) && (k !== 'section_index' || univ))
      .map(k => `${k} ${atSave.unsaved[k]} -> ${atLoad.unsaved[k]}`);
  }
  const legB = await leg(B, 1, second);
  r.ok(legA.screens.length > 0, `${tag}leg: the continuing game showed screens to compare (${legA.error || 'no error'})`);
  // A leg that compares equal is not enough: both must behave as the
  // original after a save / a load (the map stays until the player moves)
  r.ok(!legA.selfEnd, `${tag}after the save (continuing) the map stays, as in the original: ${legA.selfEnd}` + LOOP_BUG);
  r.ok(!legB.selfEnd, `${tag}after the load the map stays, as in the original: ${legB.selfEnd}` + LOOP_BUG);
  // A difference that unsaved globals or the CIA clocks would explain is
  // only accepted when a control replay shows it: C is a fresh game that
  // loads the same file, given A's values of the differing unsaved story
  // globals and of the random seed at the load requester (where tests/emu
  // poked a pathway's unsaved fields; play.js setUnsaved), and answers YES
  // at the frame that makes its clock restart at A's frame (the CIA TODs).
  // C must then play the leg exactly as A did: whatever still differs is
  // not explained by state the original does not save.
  let control = null;
  if (legDiffs(A, legA, legB).any && (storyUd.length || randDiff(legA, legB) >= 0) && aStart && atLoad)
    control = await controlLeg(r, A, fileA, aStart, atLoad, legA.from, B.cap.startFrames[0] - yesFrame, second);
  compareLegs(r, A, legA, legB, storyUd, tag, control);
  r.info.unsavedDiffersAfterLeg = diffKeys(unsaved(A), unsaved(B));
  A.close(); B.close();
}
const randDiff = (legA, legB) => { for (let i = 0; i < Math.max(legA.rand.length, legB.rand.length); i++) if (legA.rand[i] !== legB.rand[i]) return i; return -1; };
async function controlLeg(r, A, fileA, aStart, atLoad, fromA, yesToStart, second){
  // the story globals outside the save, and the random seed (rand.asm's
  // ring), that differ between A after its save and B after its load
  const names = STORY_UNSAVED.concat(['Seed']).filter(k => k in aStart.unsaved && aStart.unsaved[k] !== atLoad.unsaved[k]);
  const C = await bootAt(fileA);
  for (const k of names){
    const v = aStart.unsaved[k];
    if (typeof v === 'number') C.setUnsaved({[k]: v});
    else { const a = String(v).split(',').map(Number); for (let i = 0; i < a.length; i++) C.G[k][i] = a[i]; }
  }
  const target = fromA - yesToStart;
  while (C.frame < target) await C.step(1);
  await C.yes();
  const out = {names, aligned: C.cap.startFrames[0] === fromA};
  const cs = C.cap.starts[0];
  out.sameUnsaved = !!cs && names.every(k => cs.unsaved[k] === aStart.unsaved[k]);
  out.leg = await leg(C, 1, second);
  C.close();
  return out;
}

// ---- sections ------------------------------------------------------------------------------
const SECTIONS = {};

// the load requester: its lines, the pens, the stick, NO / YES
SECTIONS.requester = async r => {
  let p = await bootAt(null);
  let s = p.screen();
  r.eq(s.kind, 'requester', 'boot: the load requester');
  r.eq(s.what, 'load', 'boot: what');
  r.eq(s.lines.slice(0, 3).join('|'), "Lizard Breath has been awaiting your return.|If you want to load a saved game, select 'YES'.|If you want to start a new game, select 'NO'.", 'load requester: its three lines');
  r.eq(s.selected, 'NO', 'load requester: NO lit first');
  await p.hold('up', 6);
  s = await p.waitFor('requester', {pred: x => x.selected === 'YES', max: 60});
  r.eq(s.selected, 'YES', 'stick up: YES lit');
  await p.step(20);
  r.eq(p.screen().selected, 'YES', 'stick centred: YES stays lit');
  await p.hold('down', 6);
  s = await p.waitFor('requester', {pred: x => x.selected === 'NO', max: 60});
  r.eq(s.selected, 'NO', 'stick down: NO lit');
  await p.hold('left+right', 6);
  r.eq(p.screen().selected, 'NO', 'stick sideways: no change');
  r.eq(p.store.size, 0, 'no save in storage');
  await p.no();
  s = await p.waitFor('narration');
  r.ok(/small desert town/.test(s.lines[0]), 'NO: the opening narration of a new game');
  r.eq(p.G.DDay, 14, 'NO: June 1st');
  r.eq(p.cap.starts.length, 1, 'NO: the clock VBI started once');
  p.close();

  // YES with no save file at all
  p = await bootAt(null);
  await p.yes();
  s = await p.waitFor(['narration', 'map'], {max: 20000});
  // the DSAVE: disk is always in (diskreq.js): CheckFile creates ICFTD as
  // one NUL byte, LoadGame reads it and returns 1: the fresh game's map, no opening
  r.eq(s.kind, 'map', 'YES, no file: the map of a new game (CheckFile\'s one-byte ICFTD read, resumed)');
  r.eq(p.G.DDay, 14, 'YES, no file: June 1st');
  r.eq(p.store.get(SAVE_KEY), 'AA==', 'YES, no file: CheckFile created DSAVE:ICFTD as one NUL byte');
  p.close();

  // a save exists, but NO: it is not read
  p = await bootAt(encoded({DDay: 6, DHour: 15, CurrMapLoc: 31}));
  const stored = p.store.get(SAVE_KEY);
  await p.no();
  s = await p.waitFor('narration');
  r.ok(/small desert town/.test(s.lines[0]), 'NO with a save: the opening of a new game');
  r.eq(p.G.DDay, 14, 'NO with a save: June 1st, the save not read');
  r.eq(p.store.get(SAVE_KEY), stored, 'NO with a save: the file is left alone');
  p.close();

  // YES, then back to NO with the stick before the press
  p = await bootAt(encoded({DDay: 6, DHour: 15, CurrMapLoc: 31}));
  await p.hold('up', 6);
  await p.waitFor('requester', {pred: x => x.selected === 'YES', max: 60});
  await p.no();
  s = await p.waitFor('narration');
  r.eq(p.G.DDay, 14, 'YES then NO: a new game');
  p.close();

  // YES with a save: the map at once, no opening narration, the saved state
  p = await bootAt(encoded({DDay: 6, DHour: 15, CurrMapLoc: 31, Fatigue: 4}, [51]));
  const reqAt = p.transcript.length;
  await p.yes();
  s = await p.mapReady();
  r.eq(s.place, POLICE, 'YES: the map on the saved place');
  r.ok(/^June 9, 1951/.test(s.date || ''), 'YES: the saved day in the box: ' + s.date);
  r.ok(!p.transcript.slice(reqAt).some(t => t.kind === 'narration' || t.kind === 'status'), 'YES: no scene before the map (resumed)');
  r.eq(p.G.DHour, 15, 'YES: DHour');
  r.eq(p.G.Fatigue, 4, 'YES: Fatigue');
  r.eq(p.G.Events[51], 1, 'YES: event 51');
  loadCheck(r, p, p.cap.starts[0], Buffer.from(p.store.get(SAVE_KEY), 'base64'), 'YES');
  p.close();
};

// the save requester on the map
SECTIONS.savereq = async r => {
  const p = await bootAt(encoded({DDay: 9, DHour: 11, CurrMapLoc: 31}));
  await p.yes();
  await p.mapReady();
  await p.travel(HOME);                       // a real trip: the clock line set
  await toMap(p);
  const boxBefore = (p.screen().lines || []).join(' / ');
  const before = p.store.get(SAVE_KEY);
  // NO: nothing written
  let buf = await p.save({yes: false});
  const req = p.transcript.filter(t => t.kind === 'requester' && t.what === 'save');
  r.ok(req.length >= 1, 'save sign: the save requester');
  if (req.length){
    r.eq(req[0].lines.slice(0, 3).join('|'), "Is something more important than saving|mankind from annihilation? If so, select 'YES'.|If you pushed save game by mistake, choose 'NO'.", 'save requester: its lines');
    r.eq(req[0].selected, 'NO', 'save requester: NO lit first');
  }
  r.eq(buf, null, 'NO: no save written');
  r.eq(p.store.get(SAVE_KEY), before, 'NO: the file is unchanged');
  const tripNo = p.postSaveTrips.slice();
  // YES: written, 12444 bytes, the state at the moment of saving
  await toMap(p);
  const clock0 = p.clock(), loc0 = p.G.CurrMapLoc;
  const mark = p.transcript.length;
  buf = await p.save();
  r.ok(buf && buf.length === 12444, 'YES: 12444 bytes written');
  const at = p.cap.stops[p.cap.stops.length - 1];
  r.ok(buf && at && at.bytes.equals(buf), 'YES: the file is the state at StopClockVBI (both blocks, original layout)');
  const f = buf && p.decodeSave(buf);
  if (f){
    r.eq(f.CurrMapLoc, loc0, 'YES: SAVE:CurrMapLoc');
    r.eq(f.DDay, 9, 'YES: SAVE:DDay');
    r.eq(f.DHour * 60 + f.game_minutes, clock0, 'YES: SAVE: the clock at the save');
  }
  r.eq(p.store.get(SAVE_KEY), buf && buf.toString('base64'), 'YES: the file is E.assets\' DSAVE:ICFTD');
  // the original goes on "as if a game had just been loaded": the map,
  // no scene (game.c: resumed = 1); its emulator run arrive/0 shows the
  // map still up seconds after the save (last.png)
  const after = p.transcript.slice(mark);
  const tripYes = p.postSaveTrips.slice(tripNo.length);
  for (const [what, trips] of [['NO', tripNo], ['YES', tripYes]])
    r.ok(!trips.length, `after the save requester (${what}) the map stays, as in the original: ${trips.join('; ')}` + LOOP_BUG);
  r.info.afterSave = after.map(t => play.describe(Object.assign({waiting: true}, t))).slice(0, 8);
  // a second save replaces the first
  await toMap(p);
  await p.travel(POLICE);
  await toMap(p);
  const buf2 = await p.save();
  r.ok(buf2 && !buf2.equals(buf), 'a second save replaces the first');
  r.eq(buf2 && p.decodeSave(buf2).CurrMapLoc, 31, 'the second save: CurrMapLoc');
  r.info.boxBefore = boxBefore;
  p.close();

  // the map box after a reload shows the saved clock (Hour12/AmPm saved)
  const B = await bootAt(buf2);
  await B.yes();
  await B.step(40);
  const s = await B.waitFor(['map', 'narration', 'status', 'menu'], {max: 20000});
  if (r.eq(s.kind, 'map', 'reloaded: the map')) r.ok(/p\.m\.|a\.m\./.test(s.date || ''), 'reloaded: the clock line with a.m./p.m.: ' + s.date);
  B.close();
};

// files: missing, empty, one byte, short, long, damaged
SECTIONS.files = async r => {
  const full = {DDay: 7, DHour: 15, CurrMapLoc: 31, Fatigue: 5, FuelBatches: 2};
  const cases = [
    ['empty', 0], ['one NUL byte (CheckFile\'s new file)', 1], ['6 bytes', 6], ['8 bytes', 8], ['block 1 only', 120],
    ['block 1 + 100', 220], ['half', 6222], ['one byte short', 12443], ['exact', 12444], ['64 bytes too long', 12508],
  ];
  for (const [what, len] of cases){
    let fileF = null;
    const p = await bootAt(q => {
      const F = story.encode(q.template(), full, [51]);
      fileF = len <= 12444 ? F.subarray(0, len) : Buffer.concat([F, Buffer.alloc(len - 12444, 0xA5)]);
      // an empty file: the value '' (the port reads 0 bytes)
      return fileF;
    });
    const T = p.t0;
    const F = len <= 12444 ? Buffer.concat([fileF, T.subarray(len)]) : fileF.subarray(0, 12444);
    const mark = p.transcript.length;
    await p.yes();
    const at = p.cap.starts[0];
    loadCheck(r, p, at, F, `${what} (${Math.min(len, 12444)} bytes read over the current state)`);
    let s;
    try { s = await p.waitFor(['map', 'narration'], {max: 20000}); } catch (e) { r.ok(false, `${what}: ${e.message}`); p.close(); continue; }
    r.eq(s.kind, 'map', `${what}: LoadGame returns 1 (resumed): the map, no opening`);
    r.ok(!p.transcript.slice(mark).some(t => t.kind === 'narration'), `${what}: no narration before the map`);
    const dday = F.readInt16BE(6), loc = p.G.CurrMapLoc;
    r.eq(p.G.DDay, dday, `${what}: DDay from the image`);
    if (s.kind === 'map'){
      r.eq(s.place, p._str(p.G.MapLocs[loc].name), `${what}: the map on CurrMapLoc of the image`);
      r.ok(new RegExp('^June ' + (15 - dday) + ', 1951').test(s.date || ''), `${what}: the day in the box: ${s.date}`);
    }
    p.close();
  }
  // a damaged storage value (not base64): the original has no such case
  // (a file is bytes); the port must not die
  {
    const p = await bootAt(null);
    p.store.set(SAVE_KEY, '%%% not base64 %%%');
    let err = null, s = null;
    try { await p.yes(); s = await p.waitFor(['map', 'narration'], {max: 20000}); } catch (e) { err = e; }
    r.info.notBase64 = err ? err.message.split('\n')[0] : play.describe(s);
    r.ok(!err, 'a damaged storage value does not stop the game: ' + r.info.notBase64);
    p.close();
  }
  // the save as it stands in E.assets' key only (what assets.js documents)
  {
    const p = await bootAt(null);
    const F = story.encode(p.template(), full, [51]);
    p.store.clear();
    p.store.set(SAVE_KEY, F.toString('base64'));
    await p.yes();
    const s = await p.waitFor(['map', 'narration'], {max: 20000});
    r.eq(s.kind, 'map', `a save stored through E.assets.save('ICFTD') (key ${SAVE_KEY}) is read by LoadGame`);
    r.info.assetsKeyOnly = s.kind;
    p.close();
  }
};

// a save at every place (39): load at the place, save, round trip
function placeTask(loc){
  return async r => {
    const A = await bootAt(encoded({DDay: 10, DHour: 12, CurrMapLoc: loc}));
    await A.yes();
    const s = await A.mapReady();
    r.eq(A.G.CurrMapLoc, loc, `place ${loc}: CurrMapLoc after the load`);
    // CenterMap puts the arrow on the place's corner; another rectangle may
    // hold that point (Main Street 34-37) or the arrow is held at the
    // screen margin (the caves 8-10 at 0,0): as the original
    r.info.arrowOn = s.place;
    await roundTrip(r, A, HOME, `place ${loc}: `);
  };
}
// every hour (24): a real trip first (AdvanceClock sets Hour12 / AmPm),
// then the round trip; the reloaded clock line (Hour12, AmPm, the map box
// in the leg) as before the save
function hourTask(h){
  return async r => {
    const A = await bootAt(encoded({DDay: 9, DHour: h, CurrMapLoc: 31}));
    await A.yes();
    await A.mapReady();
    await A.travel(HOME);
    const s = await toMap(A);
    const want = `${A.G.Hour12}:${A.jstr(A.G.AmPm)}`;
    r.ok(new RegExp(' (a|p)\\.m\\.$').test(s.date || ''), `hour ${h}: the box's clock line after a trip: ${s.date}`);
    r.eq(A.jstr(A.G.AmPm), (A.G.DHour >= 12 ? 'p.m.' : 'a.m.'), `hour ${h}: AmPm`);
    await roundTrip(r, A, POLICE, `hour ${h}: `);
    r.info.clock = want;
  };
}
// every day (15, 14 = June 1st .. 0 = June 15th)
function dayTask(d){
  return async r => {
    const A = await bootAt(encoded({DDay: d, DHour: 10, CurrMapLoc: 31}));
    await A.yes();
    await A.mapReady();
    await roundTrip(r, A, HOME, `day ${d}: `);
  };
}

// a story pathway: the original's saves of it loaded, then the port's own
// play of it to its end save, round trip from there
function pathwayTask(id){
  return async r => {
    const cov = (story.coverage().pathways || {})[id] || null;
    const dir = cov && cov.dir;
    r.info.original = cov ? cov.status : null;
    // every pathway the original ran has its start save
    if (cov && cov.status !== 'skip') r.ok(dir && fs.existsSync(path.join(dir, 'seed.ICFTD')), `original run ${cov.status}: its seed.ICFTD exists`);
    for (const f of ['seed.ICFTD', 'end.ICFTD']){
      const file = dir && path.join(dir, f);
      if (!file || !fs.existsSync(file)) continue;
      const buf = fs.readFileSync(file);
      const p = await bootAt(buf);
      await p.yes();
      const at = p.cap.starts[0];
      if (!at){ r.ok(false, `${f} (original): LoadGame ran`); p.close(); continue; }
      const dv = loadCheck(r, p, at, buf, `${f} (original)`);
      const d = story.diff(at.bytes, buf);
      r.ok(!d.diffs.length, `${f} (original): every story field loaded (${d.diffs.join('; ')})`);
      if (dv.length) r.info[f + ' pointers'] = dv;
      p.close();
    }
    // the port plays the pathway to its end save (tests/play/pathways.js)
    const pathways = require('../pathways.js');
    let A = null;
    const realBoot = play.boot;
    play.boot = async opt => {
      const p = await realBoot(opt);
      watch(p);
      A = p;
      return p;
    };
    let res;
    try {
      res = await pathways.run(id, {out: path.join(r.outDir, 'pathways', id.replace(/\//g, '_'))});
    } finally { play.boot = realBoot; }
    r.info.pathway = res.status + (res.reason ? ': ' + res.reason.slice(0, 160) : '');
    // a pathway the port does not play must be one the original skipped too
    if (!['pass', 'as-original', 'fail'].includes(res.status))
      r.ok(cov && cov.status === 'skip', `pathways.js ${res.status} (original ${cov ? cov.status : 'not run'}): no round trip`);
    if (!A || !['pass', 'as-original', 'fail'].includes(res.status) || !A.cap.stops.length || !A.readSave()){
      r.info.roundTrip = 'no save point (' + res.status + ')';
      return;
    }
    // A stands where pathways.js left it: right after its end save
    const fileA = A.readSave(A.savedFrom);
    const second = A.G.CurrMapLoc === A.placeIndex(HOME) ? POLICE : HOME;
    await afterSave(r, A, fileA, second, 'end save: ');
  };
}
// the differences between two legs: screens, frame hashes, how they
// stopped, the end saves (pointer-only variables apart)
const FRAME_SLACK = 1;
const UNUSED_2688A = 120 + 0x2688A - 0x2686C;   // its offset in the file
const frameCount = buf => buf.readInt16BE(UNUSED_2688A);   // the high word: frames
function legDiffs(A, legA, legB){
  const firstDiff = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return `#${i}: A ${a[i]} | B ${b[i]}`; return ''; };
  const d = {screens: firstDiff(legA.screens, legB.screens), hashes: firstDiff(legA.hashes, legB.hashes),
    error: firstDiff([legA.error], [legB.error]), end: '', ptr: [], ends: !!(legA.end && legB.end)};
  if (!!legA.end !== !!legB.end) d.end = `one leg saved, the other not (A ${!!legA.end}, B ${!!legB.end})`;
  if (legA.end && legB.end){
    const dv = legA.end.equals(legB.end) ? [] : diffVars(A, legA.end, legB.end);
    d.ptr = dv.filter(n => ptrOnly(A, n, legA.end, legB.end));
    // unused_2688A counts the frames the clock VBI ran (play.js THE CLOCK,
    // tests/emu's patch). Its phase after SaveGame (CheckWrite's
    // CloseRequester blit, the disk time on the Amiga) is not the phase
    // after LoadGame, so a leg may run one frame more or less on either side
    d.frames = dv.includes('unused_2688A') ? (frameCount(legA.end) - frameCount(legB.end)) : 0;
    if (Math.abs(d.frames) <= FRAME_SLACK) d.timing = dv.filter(n => n === 'unused_2688A');
    else d.timing = [];
    if (dv.filter(n => !d.ptr.includes(n) && !d.timing.includes(n)).length) d.end = 'in ' + dv.join(',');
  }
  d.any = !!(d.screens || d.hashes || d.error || d.end);
  return d;
}
function compareLegs(r, A, legA, legB, storyUd, tag = '', control = null){
  const why = [];
  if (storyUd.length) why.push(`unsaved story globals differ: ${storyUd.join(', ')}`);
  const rd = randDiff(legA, legB);
  if (rd >= 0) why.push(`random numbers differ from draw #${rd} (${legA.rand[rd]} / ${legB.rand[rd]}: the CIA clocks count frames since boot)`);
  const d = legDiffs(A, legA, legB);
  // the excuse holds only when the control replay (controlLeg) played the
  // leg exactly as A did
  let excuse = '';
  if (d.any && why.length){
    const c = control && control.leg ? legDiffs(A, legA, control.leg) : null;
    r.info.control = control ? {names: control.names, aligned: control.aligned, sameUnsaved: control.sameUnsaved,
      differs: c ? ['screens', 'hashes', 'error', 'end'].filter(k => c[k]).map(k => `${k} ${c[k]}`) : null} : null;
    if (c && !c.any) excuse = ` (expected: ${why.join('; ')}; confirmed: a reload given A's ${control.names.join(',')}` +
      `${control.aligned ? ' and frame count' : ''} plays the leg as A)`;
    else r.ok(false, `${tag}leg: continuing and reloaded differ and the control replay with A's unsaved globals` +
      ` (${control ? control.names.join(',') : 'not run'}) does not explain it (${why.join('; ')}): ` +
      (c ? ['screens', 'hashes', 'error', 'end'].filter(k => c[k]).map(k => `${k} ${c[k]}`).join(' / ') : 'no control'));
  }
  const one = (diff, what) => {
    if (diff && why.length){ r.checks++; if (excuse) r.find(`${tag}${what} differ${excuse}: ${diff}`); return; }
    r.ok(!diff, `${tag}${what}: continuing and reloaded differ ${diff}`);
  };
  one(d.screens, 'leg screens');
  if (d.screens) r.info.legScreens = {A: legA.screens, B: legB.screens, Aerror: legA.error, Berror: legB.error};
  one(d.hashes, 'leg frame hashes');
  one(d.error, 'leg end');
  one(d.end, 'leg end saves');
  // pointers: the port saves a non-NULL pointer as a token and keeps its
  // own on loading, so a pointer the reloaded game has not set again is
  // saved as NULL (the original saves and restores raw addresses)
  if (d.ptr.length){
    r.find(`${tag}leg end saves differ only in pointers (${d.ptr.join(',')}): saved non-NULL after continuing, NULL after the reload` +
      ' (wsave.js keeps the port\'s own pointer on loading; the original restores the saved address)');
    r.info.endSavePointerDiffs = d.ptr;
  }
  r.info.leg = {screens: legA.screens.length, error: legA.error, end: !!legA.end};
}

// ---- tasks, workers ----------------------------------------------------------------------------
function fixedTasks(){
  const t = ['requester', 'savereq', 'files'];
  for (let l = 0; l < 39; l++) t.push('place/' + l);
  for (let h = 0; h < 24; h++) t.push('hour/' + h);
  for (let d = 0; d <= 14; d++) t.push('day/' + d);
  return t;
}
function taskFn(name){
  if (SECTIONS[name]) return SECTIONS[name];
  const [kind, ...rest] = name.split('/'), arg = rest.join('/');
  if (kind === 'place') return placeTask(+arg);
  if (kind === 'hour') return hourTask(+arg);
  if (kind === 'day') return dayTask(+arg);
  if (kind === 'pathway') return pathwayTask(arg);
  throw new Error('no task ' + name);
}
async function runTask(name, outDir){
  const r = checker(name);
  r.outDir = outDir;
  const t0 = Date.now();
  try { await taskFn(name)(r); }
  catch (e) { r.checks++; r.fails.push(`${name}: ${e.name}: ${e.message}`); r.info.stack = String(e.stack).split('\n').slice(0, 6); }
  r.seconds = Math.round((Date.now() - t0) / 100) / 10;
  delete r.ok; delete r.eq; delete r.find; delete r.outDir;
  return r;
}

function args(argv){
  const a = {_: []};
  for (let i = 0; i < argv.length; i++){
    if (argv[i].startsWith('--')){
      const k = argv[i].slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--') && !['all', 'list', 'quiet', 'worker'].includes(k)) a[k] = argv[++i];
      else a[k] = true;
    } else a._.push(argv[i]);
  }
  return a;
}
function pathwayIds(a){
  let ps = story.load().pathways.map(p => p.id);
  if (a.ids){
    let ids = String(a.ids);
    ids = ids.startsWith('@') ? fs.readFileSync(ids.slice(1), 'utf8').split('\n').map(s => s.trim()).filter(Boolean) : ids.split(',');
    const exact = new Set(ids.filter(i => !i.endsWith('*')));
    const pre = ids.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    ps = ps.filter(id => exact.has(id) || pre.some(x => id.startsWith(x)));
  } else if (!a.all){
    const n = a.sample ? +a.sample : 24;
    if (n < ps.length){ const step = ps.length / n; ps = Array.from({length: n}, (_, i) => ps[Math.floor(i * step)]); }
  }
  return ps;
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker){
    process.on('message', async m => {
      if (m.task){ const r = await runTask(m.task, m.out); process.send({result: r}); }
      else if (m.quit) process.exit(0);
    });
    process.send({ready: true});
    return;
  }
  if (a.list){
    for (const t of fixedTasks()) console.log(t);
    console.log('pathway/<id> (every id of build/story/pathways.json: --all)');
    return;
  }
  const run = a.out || (a.all ? 'all' : 'default');
  const dir = path.join(OUT, run);
  fs.mkdirSync(dir, {recursive: true});
  let tasks;
  const pw = () => pathwayIds(a).map(id => 'pathway/' + id);
  if (a._.length){
    tasks = [];
    for (const n of a._){
      if (n === 'pathways') tasks.push(...pw());
      else if (n.endsWith('*')) tasks.push(...fixedTasks().filter(t => t.startsWith(n.slice(0, -1))));
      else tasks.push(n);
    }
  } else tasks = fixedTasks().concat(a.ids || a.all || a.sample ? pw() : pw());
  const jobs = Math.max(1, Math.min(47, +(a.jobs || process.env.PLAY_JOBS || 8), tasks.length));
  if (!a.quiet) console.log(`saveload: ${tasks.length} tasks, ${jobs} workers -> ${dir}`);
  const results = [];
  const t0 = Date.now();
  let next = 0;
  await new Promise(done => {
    let live = 0;
    const start = () => {
      if (next >= tasks.length && live === 0) return done();
      if (next >= tasks.length) return;
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        if (next >= tasks.length){ w.send({quit: true}); return; }
        cur = tasks[next++];
        clearTimeout(timer);
        timer = setTimeout(() => { results.push({name: cur, checks: 1, fails: [`${cur}: timeout`], findings: [], info: {}}); cur = null; w.kill('SIGKILL'); }, (+(a.timeout || 600)) * 1000);
        w.send({task: cur, out: dir});
      };
      w.on('message', m => {
        if (m.ready) return give();
        if (m.result){
          clearTimeout(timer);
          results.push(m.result);
          const r = m.result;
          if (!a.quiet) console.log(`${r.fails.length ? 'FAIL' : 'ok  '} ${r.name} (${r.checks} checks, ${r.seconds}s)${r.fails.length ? ': ' + r.fails[0].slice(0, 200) : ''}`);
          if (r.fails.length) fs.writeFileSync(path.join(dir, 'fail_' + r.name.replace(/[\/*]/g, '_') + '.json'), JSON.stringify(r, null, 1));
          cur = null;
          give();
        }
      });
      w.on('exit', code => {
        clearTimeout(timer);
        if (cur) results.push({name: cur, checks: 1, fails: [`${cur}: the worker died (exit ${code})`], findings: [], info: {}});
        live--;
        start();
      });
    };
    for (let i = 0; i < jobs; i++) start();
  });
  results.sort((x, y) => tasks.indexOf(x.name) - tasks.indexOf(y.name));
  const checks = results.reduce((s, r) => s + r.checks, 0);
  const fails = results.reduce((s, r) => s + r.fails.length, 0);
  // failures grouped by signature (numbers and quoted text folded)
  const sig = m => m.replace(/^[^:]*?(place|hour|day) \d+: /, '$1 N: ').replace(/^pathway\/\S+: /, '').replace(/"[^"]*"/g, '"…"').replace(/-?\d+/g, 'N').slice(0, 160);
  const groups = {};
  for (const r of results) for (const f of r.fails){ const k = sig(f); (groups[k] = groups[k] || []).push(r.name); }
  const fgroups = {};
  for (const r of results) for (const f of r.findings){ const k = sig(f); (fgroups[k] = fgroups[k] || []).push(r.name); }
  const lines = [`saveload ${run}: ${results.length} tasks, ${checks} checks, ${fails} failed, ${Math.round((Date.now() - t0) / 1000)} s`,
    `tasks with failures: ${results.filter(r => r.fails.length).length}`, '', 'FAILURES (by signature):'];
  for (const [k, ids] of Object.entries(groups).sort((x, y) => y[1].length - x[1].length))
    lines.push(`  ${ids.length}x ${k}\n      ${[...new Set(ids)].slice(0, 12).join(' ')}${ids.length > 12 ? ' ...' : ''}`);
  lines.push('', 'FINDINGS:');
  for (const [k, ids] of Object.entries(fgroups).sort((x, y) => y[1].length - x[1].length))
    lines.push(`  ${ids.length}x ${k}\n      ${[...new Set(ids)].slice(0, 12).join(' ')}${ids.length > 12 ? ' ...' : ''}`);
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  process.exit(fails ? 1 : 0);
}

module.exports = {SECTIONS, runTask, fixedTasks, roundTrip, leg, watch, image, pointers, unsaved};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
