'use strict';
// tests/play/drivers/menus.js - the "menus-story" family: the pathway kinds
// choice (every menu choice of every scene: label shown, branch taken,
// eventToSet set) and default (a record's default branch), 1533 pathways,
// and the menu edge cases around them.
//
// As a driver it adds two decisions of its own; the pathways' own inputs
// (menu, door, wells, homemenu, look, phone, sleep, sitmap, random, game)
// stay with the reference drivers (menu.js, ...) - registering one again
// would be an error (index.js):
//   'menus:empty'    an EMPTY menu (DoMenu with no items: the police's
//                    7-32A scene 2, 10-32A scene 2; the oracle stops there:
//                    "the choice is undefined (stack garbage)"): nothing is
//                    drawn and DoMenu waits for fire like any menu; the
//                    handler fires, as a player would, and notes what the
//                    port chose (menu_choice, the action)
//   'menus:observe'  the end of a pathway the oracle cannot model: wait for
//                    the next screen the game waits on, record it and stop
//                    (status 'observed', with the screen in the reason)
//
// As a test it
//   1. runs ALL choice and default pathways through the port
//      (tests/play/sweep.js, the original's seed saves) and checks per
//      pathway: status pass or as-original (same end save as the
//      original's); the menu driver's notes (stick pushes vs the oracle's
//      taps, menu_choice vs the oracle's choice) are none; where the
//      original run did not pass (an emulator-harness limit) the screens
//      it saw before it stopped come up in the port in order; a skip only
//      where the oracle marks the pathway unreachable or its model errors;
//   2. runs those skipped pathways anyway ("beyond the oracle": the
//      original was never run on them, there is no reference save):
//      - unreachable from a new game: from their seed save, which a save
//        file can hold; checked against the oracle's expectation;
//      - the oracle's model errors (empty menu, phone on DDay 0): played to
//        the point the oracle stops and observed ('menus:empty',
//        'menus:observe'); a harness error fails the test, a difference
//        from the oracle is reported;
//   3. reports the menu edge cases by category (one-choice menus that do
//      not wait, hidden choices, blinking preselected choices, universal
//      records, go-to-location branches, scene events, the door and home
//      menus, Dr Wells' menu, the police's situation map, entries by
//      AutoLoc), with counts per status;
//   4. one map edge the beyond runs led to: a map message while the arrow
//      points at no place, in normal play (a save, the real-time clock,
//      the stick) - the port must not stop there (KNOWN_CRASH).
// Port bugs (the port differs from what the original game did) fail the
// test; KNOWN lists the ones found so far with their evidence (--known-ok:
// they do not fail it).
//
//   node tests/play/drivers/menus.js [--out RUN] [--jobs J] [--reuse]
//        [--ids ID,..] [--known-ok] [--no-beyond] [--no-edge]
//   RUN defaults to 'menus' (build/webport/play/menus/: the sweep there,
//   the beyond-the-oracle runs in menus/beyond/); --reuse checks existing
//   results without running anything.
const fs = require('fs'), path = require('path');

const KINDS = ['choice', 'default'];

// the port's differences from the original found by this suite
const KNOWN = {};

// ---- the two decisions of this driver ---------------------------------------
async function emptyMenu(ctx){
  const p = ctx.player, G = p.G;
  const s = await ctx.next(['menu']);
  if ((s.items || []).length) throw new ctx.Fail(`expected an empty menu, the game shows ${JSON.stringify(s.items)}`);
  const count = s.data ? s.data.count : null;
  await p.press();
  await p.step(2);
  ctx.note(`empty menu (count ${count}): fire taken; menu_choice ${G.menu_choice}, menu_action ${G.menu_action}, ` +
    `UniversalFlag ${G.UniversalFlag}, AutoLoc ${G.AutoLoc}`);
}

async function observe(ctx){
  const p = ctx.player, {describe} = require('../play.js');
  const s = await p.waitFor('*', {stuck: 1 << 30, allowEnd: true});
  const texts = p.transcript.filter(t => ['status', 'narration', 'map_message', 'message'].includes(t.kind)).slice(-2)
    .map(t => JSON.stringify((t.lines || []).join(' / ') || t.message).slice(0, 80));
  throw new ctx.Skip(`observed: ${describe(s)} (CurrMapLoc ${p.G.CurrMapLoc}, WinLoseFlag ${p.G.WinLoseFlag}); ` +
    `last texts ${texts.join(', ')}`);
}

// port crashes (the port's own exception where the original reads past an
// array and goes on), by a pattern of the crash's reason
const KNOWN_CRASH = [
  // (DrawLocBox with MapTarget == NUMLOCS, the arrow over no place, is fixed
  // in src/map.js: an empty name, AMenAtLoc[39] read as destroyed[])
];
// After a save the map reads FireDown before the clock VBI has polled the
// stick once: game.c's new_game runs StartClockVBI, CheckRead and
// CreateLocTable (disk reads: many vertical blanks on the Amiga, the
// button long up and FireDown cleared by PollJoystick) and then TownMap;
// in the port all of that takes no frame, so MapTick sees the press that
// answered YES. With the arrow on the save sign (a place off the map,
// 9 or 10, entered by AutoLoc) the save requester comes back every time
// it is answered: the game cannot go on. (Over a place it is the trip
// play.js records as post_save_trips.)
const KNOWN_STALE_FIRE = 'after a save MapTick reads the stale FireDown of the YES press (the clock VBI restarted ' +
  'in the same frame, no PollJoystick yet; the original reads the disk first): with the arrow on the save sign the ' +
  'save requester comes back after every answer';
const knownCrash = reason =>(KNOWN_CRASH.find(([re]) => re.test(reason || '')) || [])[1] || null;

// A map message while the arrow points at no place, in normal play: Home
// Base on June 5th at 9:50 with Fatigue 17 (a save, as a player's), the
// real-time clock running (not frozen), the arrow pushed down off every
// place with the stick; at 10:00 Tire() makes Fatigue 18 and the map says
// "I was starting to feel a bit tired." The original shows it with the
// location box drawn from MapLocs[39]; the port must not stop.
async function mapMessageOffPlace(){
  const story = require('../story.js'), play = require('../play.js');
  const pl = await play.boot({answer: null, freeze: false});
  try {
    pl.setSave(story.encode(pl.template(), {DDay: 10, DHour: 9, game_minutes: 50, CurrMapLoc: 23, Fatigue: 17, TiredState: 1}));
    await pl.yes();
    await pl.mapReady();
    const G = pl.G, onSign = () => G.CursorX - G.MapX <= 59 && G.CursorY - G.MapY <= 40;
    for (let n = 0; n < 400; n++){
      const [mx, my] = pl.arrowPoint();
      if (pl.locAt(mx, my) === 39 && !onSign()) break;
      pl.inject({dirs: 2});
      await pl.step(1);
    }
    pl.inject({dirs: 0});
    if (G.MapTarget !== 39) return `setup: the arrow is still over place ${G.MapTarget}`;
    const s = await pl.waitFor('mapmessage', {max: 12000, stuck: 1 << 30});
    return s.message && /bit tired/.test(s.message) ? null : `unexpected map message ${s.message}`;
  } catch (x){
    return `${x.name}: ${x.message}` + (x.stack ? ' ' + x.stack.split('\n').slice(1, 3).map(l => l.trim()).join(' < ') : '');
  } finally { try { pl.close(); } catch (e) { /* closed */ } }
}

module.exports = {family: 'menus', handles: {'menus:empty': emptyMenu, 'menus:observe': observe},
  skip: () => null, KINDS, KNOWN, KNOWN_CRASH, KNOWN_STALE_FIRE};

// ---- pathways beyond the oracle -------------------------------------------------
// How a pathway the runner skips is played anyway (null: it cannot be).
function beyondPlan(p){
  const exp = p.expected || {};
  if (exp.error && /empty menu/.test(exp.error)) return 'empty-menu';
  if (exp.error) return 'observe';
  if (!p.reachable) return 'unreachable';
  return null;
}
// the pathway as it is played (in this process's cache of pathways.json)
function prepare(p, plan){
  p.reachable = true;
  if (plan === 'empty-menu' || plan === 'observe'){
    p.inputs = [...(p.inputs || []), {decision: plan === 'empty-menu' ? 'menus:empty' : 'menus:observe'}];
    const {error, ...exp} = p.expected;
    p.expected = Object.assign(exp, {end: 'map', oracle_error: error});
  }
}

// A place off the town map (rectangle 0,0,0,0; places 9, 10) entered by
// AutoLoc: the scene runs and the map comes back with the arrow in the top
// left corner, over the save sign. The end save is taken as in every run
// (play.save: fire on the sign, YES) and the game writes it. Then the
// button the save left down (FireDown is not polled while the game saves:
// the same stale button that takes the post-save trip recorded in most of
// the sweep's runs, post_save_trips) clicks the sign again, since the
// arrow rests on it, and the save requester comes back; pathways.js run()
// stops there. Here it is answered NO (the player has just saved), the map
// must come back, and the save the game wrote is checked against the
// oracle's expectation (no original run: the original never ran these).
const PEEKABLE = ['WinLoseFlag', 'BulletinShown', 'NextBulletinHour', 'FlightTaken', 'StreetBattle', 'ShowdownFight',
  'FightLevel', 'MayorAlert', 'WEvidence', 'UniversalFlag', 'section_index', 'LabBattleWon', 'BattleDone'];  // as pathways.js
async function offMapSave(p){
  const play = require('../play.js'), story = require('../story.js');
  const res = {notes: [], oracle: [], text: [], end: null, transcript: []};
  const pl = await play.boot({answer: null});
  try {
    const enc = story.seed(p, pl.template());
    pl.setSave(enc.save);
    pl.setUnsaved(enc.unsaved);
    await pl.yes();
    await pl.mapReady();
    const G = pl.G, onSign = G.CursorX - G.MapX <= 59 && G.CursorY - G.MapY <= 40;
    if (!(onSign && pl.locAt(...pl.arrowPoint()) === 39))
      return Object.assign(res, {status: 'fail', reason: `the map came back with the arrow off the save sign (CurrMapLoc ${G.CurrMapLoc})`});
    await pl.save({wait: false});
    const s = await pl.waitFor(['map', 'mapmessage', 'requester'], {max: 20000});
    let stale = null;
    if (s.kind === 'requester' && s.what === 'save'){
      // the button is up (the stick says so) but FireDown still holds the
      // press that answered YES: the VBI that polls it was stopped for the
      // save and restarted in the same frame the map read the button
      stale = `after the save the save requester came back by itself (FireDown ${G.FireDown}, the stick's fire ` +
        `${!!(pl.E.input.stick || {}).fire}, the arrow resting on the save sign); answered NO it comes back again`;
      res.notes.push(stale);
    }
    const unsaved = {};
    for (const k of PEEKABLE) if (k in G) unsaved[k] = G[k];
    const end = res.end = pl.readSave(pl.savedFrom);
    res.transcript = pl.transcript;
    if (!end) return Object.assign(res, {status: 'fail', reason: 'the game wrote no save'});
    const cmp = story.compare(p, end, {unsaved, transcript: pl.transcript, game_lines: pl.gameLines, printed: pl.printed});
    Object.assign(res, {oracle: cmp.bad, text: cmp.text});
    const bad = [...cmp.bad, ...cmp.text.map(t => 'text: ' + t)];
    if (bad.length) return Object.assign(res, {status: 'fail', reason: 'oracle: ' + bad.join('; ')});
    // the end save is as the oracle expects; the requester loop is a port
    // bug (KNOWN_STALE_FIRE)
    return Object.assign(res, stale ? {status: 'port-bug', reason: 'end save as the oracle expects; ' + stale} : {status: 'pass', reason: ''});
  } catch (x){
    return Object.assign(res, {status: 'fail', reason: `off-map save: ${x.name}: ${x.message}`});
  } finally { try { pl.close(); } catch (e) { /* closed */ } }
}

// worker mode: one pathway after another, {id, out} in, the summary out
function worker(){
  const story = require('../story.js');
  const {run} = require('../pathways.js');
  process.on('message', async m => {
    let r;
    try {
      const p = story.byId(m.id), plan = beyondPlan(p);
      prepare(p, plan);
      r = await run(m.id, {out: m.out});
      r.plan = plan;
      if (r.status === 'skip' && /^observed: /.test(r.reason)) r.status = 'observed';
      // the game's own exception (a frame of the port's src/ on top): the
      // port crashed where the original would have gone on
      else if (r.status === 'error' && /^\s*at [^\n]*\(src\//m.test((r.traceback || '').split('\n').slice(1, 2).join('')))
        Object.assign(r, {status: 'port-crash', reason: 'the port threw: ' + r.reason.replace(/^harness: /, '') + ' at ' +
          r.traceback.split('\n').slice(1, 4).map(l => l.trim().replace(/^at /, '')).join(' < ')});
      // a place that is not on the town map entered by AutoLoc: the end
      // save is written, then the save requester comes back (offMapSave);
      // played again with that answered, the save checked by the oracle
      else if (r.status === 'fail' && /the game waits on requester save/.test(r.reason) && r.frames){
        const o = await offMapSave(p);
        Object.assign(r, {status: o.status, reason: o.reason, first_run: r.reason, oracle: o.oracle, text: o.text,
          notes: [...(r.notes || []), ...o.notes], transcript: o.transcript});
        if (o.end) fs.writeFileSync(path.join(m.out, 'end.ICFTD'), o.end);
      }
      fs.writeFileSync(path.join(m.out, 'result.json'), JSON.stringify(r, null, 1));
    } catch (x){ r = {id: m.id, status: 'error', reason: 'harness: ' + x.message}; }
    const {transcript, game_lines, traceback, ...small} = r;
    process.send(small);
  });
  process.send({ready: true});
}

// the beyond-the-oracle runs, jobs workers in parallel
function runBeyond(ids, dir, jobs){
  const {fork} = require('child_process');
  const {dirName} = require('../pathways.js');
  const queue = ids.slice(), results = [];
  return new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(results); return; }
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => { results.push({id: cur, status: 'timeout', reason: 'no result in 300s'}); cur = null; w.kill('SIGKILL'); }, 300000);
        w.send({id: cur, out: path.join(dir, 'pathways', dirName(cur))});
      };
      w.on('message', m => { if (m.ready) return give(); if (cur && m.id === cur){ results.push(m); give(); } });
      w.on('exit', () => {
        clearTimeout(timer); live--;
        if (cur){ results.push({id: cur, status: 'error', reason: 'the worker died'}); cur = null; }
        spawn();
      });
    };
    for (let i = 0; i < Math.min(jobs, ids.length); i++) spawn();
  });
}

// ---- edge-case categories (from the pathway's inputs and oracle segment) ----------
function categories(p){
  const seg = (p.expected && p.expected.segment) || [], inputs = p.inputs || [], pre = p.precondition || {};
  const c = [];
  const has = f => seg.some(f);
  if (has(e => e.kind === 'menu' && e.interactive === false)) c.push('one-choice menu (no wait)');
  if (inputs.some(i => i.hidden)) c.push('hidden choice');
  if (inputs.some(i => (i.shown || []).some(s => /RINGING/i.test(s)))) c.push('blinking preselected choice (@)');
  if (has(e => e.kind === 'scene' && String(e.record).startsWith('*'))) c.push('universal record');
  if (has(e => e.kind === 'default' && e.to === -100)) c.push('default branch to a universal record');
  if (has(e => e.kind === 'default' && e.to >= 0)) c.push('default branch to a scene');
  if (has(e => e.kind === 'choose' && e.branch === -2)) c.push('choice: go to a location (-2)');
  if (has(e => e.kind === 'choose' && e.branch >= 0)) c.push('choice: branch to a scene');
  if (has(e => e.kind === 'choose' && e.event > 0)) c.push('choice sets an event');
  if (has(e => e.kind === 'event')) c.push('scene event jump');
  if (inputs.some(i => i.decision === 'door')) c.push('home base door menu');
  if (inputs.some(i => i.decision === 'homemenu')) c.push('home menu');
  if (inputs.some(i => i.decision === 'wells')) c.push("Dr Wells' menu");
  if (inputs.some(i => i.decision === 'look')) c.push('Main Street look menu');
  if (pre.CurrMapLoc === 31 && (pre.set || []).includes(233)) c.push('police menu in the war (situation map)');
  if (inputs.some(i => i.action === 'ELAPSETIME')) c.push('elapse time (/n)');
  if (inputs.some(i => i.action === 'USERESOURCE')) c.push('use resource (^)');
  if (inputs.some(i => i.decision === 'game')) c.push('menu into an action game');
  if (pre.entry === 'auto') c.push('entry by AutoLoc');
  return c;
}

// ---- the checks on one finished sweep run ---------------------------------------
function checkRun(r, p, cov, norm, compareTranscripts){
  const bad = [];
  if (r.status === 'skip'){
    if (!beyondPlan(p)) bad.push('skipped a reachable pathway: ' + r.reason);
    return bad;
  }
  if (r.status !== 'pass' && r.status !== 'as-original') bad.push(`${r.status}: ${r.reason}`);
  // decide() skips the transcript check for as-original: check it here
  if (r.status === 'as-original' && (r.transcript_vs_original || []).length)
    bad.push('transcript: original screen not seen: ' + r.transcript_vs_original.slice(0, 3).join(' | '));
  for (const n of r.notes || []) bad.push('note: ' + n);
  // the screens of an original run that did not pass, up to where it stopped
  if (cov && cov.status !== 'pass' && cov.dir && fs.existsSync(path.join(cov.dir, 'result.json'))){
    const o = JSON.parse(fs.readFileSync(path.join(cov.dir, 'result.json'), 'utf8'));
    let otr = o.transcript || [];
    // a game the emulator harness could not force (GameError): the texts it
    // clicked while it waited came from an unforced game - left out
    const logf = path.join(cov.dir, 'log.txt');
    if (/GameError/.test(cov.reason || '') && fs.existsSync(logf)){
      const waited = [...fs.readFileSync(logf, 'utf8').matchAll(/^game: line before the game: (['"])(.*)\1$/gm)].map(m => norm(m[2]));
      const unforced = t => (t.lines || t.items || []).some(l => waited.some(w => w.length >= 12 && norm(l).startsWith(w.slice(0, 40))));
      if (otr.some(unforced)) (r.info = r.info || []).push(`original's game not forced (${cov.reason.slice(0, 60)}): its screens while it waited not compared`);
      otr = otr.filter(t => !unforced(t));
    }
    if (otr.length){
      const miss = compareTranscripts(otr, r.transcript || [], p.expected.end !== 'ending');
      if (miss.length) bad.push('original screens not seen (original run ' + cov.status + '): ' + miss.slice(0, 3).join(' | '));
    }
    // the original's "the game ended (WinLoseFlag 8216)" (default/12-15A,
    // choice/10-28A/0/0) was a single read of WinLoseFlag while the game
    // loaded ($2018); tests/emu/pathways.py now reads it twice and ignores
    // such values: not a game ending, so the port's map is right
    if (/WinLoseFlag 8216/.test(cov.reason || ''))
      (r.info = r.info || []).push("the original's 'ended (WinLoseFlag 8216)' is the emulator harness's single-read artefact while loading");
  }
  return bad;
}

async function main(){
  const {spawnSync} = require('child_process');
  const story = require('../story.js');
  const {OUT_ROOT, dirName, compareTranscripts} = require('../pathways.js');
  const {norm} = require('../play.js');
  const {tester} = require('../../os.harness.js');
  const a = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++){
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
  }
  // a repro run (--ids) must not overwrite the full run's results in
  // menus/ (a later --reuse would check one pathway's results as the run)
  const runName = a.out || (a.ids ? 'menus-ids' : 'menus');
  const dir = path.join(OUT_ROOT, runName);
  const jobs = Math.min(47, +(a.jobs || 24));
  if (!a.reuse){
    const args = [path.join(__dirname, '..', 'sweep.js'), '--out', runName, '--kind', KINDS.join(','),
      '--jobs', String(jobs), '--quiet'];
    if (a.ids) args.push('--ids', a.ids);
    const s = spawnSync(process.execPath, args, {stdio: ['ignore', 'ignore', 'inherit']});
    if (s.status !== 0) throw new Error('sweep.js exited ' + s.status);
  }
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')).results;
  const covAll = story.coverage().pathways || {};
  const t = tester('play.menus');
  const counts = {}, bugs = [], cats = {}, crashes = {};
  let all = story.load().pathways.filter(p => KINDS.includes(p.kind));
  // with --ids the pathways asked for (sweep.js's selection: exact ids, a
  // trailing * a prefix), not those that happen to be in results.json
  if (a.ids){
    const want = String(a.ids).split(','), exact = new Set(want.filter(i => !i.endsWith('*')));
    const pre = want.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    all = all.filter(p => exact.has(p.id) || pre.some(x => p.id.startsWith(x)));
  }
  {
    const got = new Set(results.map(r => r.id)), wantIds = new Set(all.map(p => p.id));
    const missing = [...wantIds].filter(i => !got.has(i)), extra = [...got].filter(i => !wantIds.has(i));
    t.ok(results.length === got.size && !missing.length && !extra.length && all.length > 0,
      `every pathway of ${KINDS.join('/')} ran once (${results.length} results, ${all.length} pathways; ` +
      `missing ${missing.slice(0, 5).join(' ')}; extra ${extra.slice(0, 5).join(' ')})`);
  }
  const full = {};
  for (const sum of results){
    const f = path.join(dir, 'pathways', dirName(sum.id), 'result.json');
    const r = full[sum.id] = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : sum;
    const p = story.byId(sum.id);
    counts[r.kind + ' ' + r.status] = (counts[r.kind + ' ' + r.status] || 0) + 1;
    const bad = checkRun(r, p, covAll[sum.id], norm, compareTranscripts);
    for (const i of r.info || []) console.log(`info ${sum.id}: ${i}`);
    if (r.status !== 'skip') for (const c of categories(p)){
      const k = cats[c] = cats[c] || {};
      const st = bad.length ? (KNOWN[sum.id] ? 'known-bug' : 'FAIL') : r.status;
      k[st] = (k[st] || 0) + 1;
    }
    if (!bad.length){ t.ok(true, sum.id); continue; }
    if (KNOWN[sum.id]){
      bugs.push(`${sum.id}: ${bad.join('; ')}\n    known port bug: ${KNOWN[sum.id]}`);
      t.ok(!!a['known-ok'], `${sum.id}: ${bad.join('; ')} (known port bug)`);
    } else t.ok(false, `${sum.id}: ${bad.join('; ')}\n    repro: node tests/play/pathways.js run '${sum.id}'`);
  }
  console.log('counts', JSON.stringify(counts));
  console.log('menu edge cases (pathways run, by status):');
  for (const [c, k] of Object.entries(cats).sort()) console.log(`  ${c.padEnd(42)} ${JSON.stringify(k)}`);
  // 2. beyond the oracle
  if (!a['no-beyond']){
    const ids = results.filter(r => r.status === 'skip' && beyondPlan(story.byId(r.id))).map(r => r.id);
    const bdir = path.join(dir, 'beyond');
    let br;
    if (a.reuse && fs.existsSync(path.join(bdir, 'results.json'))) br = JSON.parse(fs.readFileSync(path.join(bdir, 'results.json'), 'utf8'));
    else {
      fs.mkdirSync(bdir, {recursive: true});
      br = await runBeyond(ids, bdir, jobs);
      br.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
      fs.writeFileSync(path.join(bdir, 'results.json'), JSON.stringify(br, null, 1));
    }
    const bc = {};
    console.log(`beyond the oracle: ${br.length} pathways the runner skips, played from their seed saves (no original reference)`);
    // every pathway the sweep skipped was played beyond it, once (a reused
    // beyond/results.json must belong to this sweep)
    {
      const got = br.map(r => r.id).sort().join(','), want = ids.slice().sort().join(',');
      t.ok(got === want, `beyond: the ${ids.length} skipped pathways were each played once (results for ${br.length})`);
    }
    for (const r of br){
      const plan = r.plan || beyondPlan(story.byId(r.id));
      bc[plan + ' ' + r.status] = (bc[plan + ' ' + r.status] || 0) + 1;
      // the menu driver's findings (stick pushes vs the oracle's taps,
      // menu_choice vs the oracle's choice) fail a beyond run as they do a
      // sweep run
      const menuNotes = (r.notes || []).filter(n => /^menu \d+: /.test(n));
      if (menuNotes.length) t.ok(false, `beyond ${r.id}: ${menuNotes.join('; ')}`);
      // a beyond run passes the oracle's check, or (only where the oracle
      // has no model: plan 'observe') is observed; a port crash is
      // asserted below; fail/skip/error/timeout fail the test
      if (r.status === 'port-bug'){
        crashes[KNOWN_STALE_FIRE] = (crashes[KNOWN_STALE_FIRE] || []).concat(r.id);
        t.ok(!!a['known-ok'], `beyond ${r.id}: ${r.reason} (known port bug)`);
      } else if (r.status !== 'port-crash')
        t.ok(r.status === 'pass' || (r.status === 'observed' && plan === 'observe'), `beyond ${r.id} [${plan}]: ${r.status} ${r.reason}`);
      if (plan === 'empty-menu')
        t.ok((r.notes || []).some(n => /^empty menu .*fire taken/.test(n)), `beyond ${r.id}: the empty menu was reached and fire taken`);
      if (r.status === 'port-crash'){
        const k = knownCrash(r.reason);
        if (k) crashes[k] = (crashes[k] || []).concat(r.id);
        t.ok(k ? !!a['known-ok'] : false, `beyond ${r.id}: ${r.reason}${k ? ' (known port bug)' : ''}\n    repro: node tests/play/drivers/menus.js --ids '${r.id}'`);
      }
      if (r.status !== 'pass') console.log(`  beyond ${r.id} [${plan}] ${r.status}: ${String(r.reason).slice(0, 220)}` +
        ((r.notes || []).length ? '\n      ' + r.notes.join('\n      ') : ''));
    }
    console.log('beyond counts', JSON.stringify(bc));
  }
  // 3. the map message with the arrow off every place (the reachable form
  // of the DrawLocBox crash)
  if (!a['no-edge']){
    const bad = await mapMessageOffPlace();
    const k = bad && knownCrash(bad);
    if (k) crashes[k] = (crashes[k] || []).concat('map message, arrow off every place');
    t.ok(!bad || (k && a['known-ok']), `map message, arrow off every place: ${bad || 'ok'}${k ? ' (known port bug)' : ''}`);
    console.log(`edge: map message with the arrow off every place: ${bad || 'ok'}`);
  }
  for (const [k, ids] of Object.entries(crashes)) bugs.push(`port bug (${ids.length}: ${ids.slice(0, 4).join(', ')}${ids.length > 4 ? ', ...' : ''})\n    known port bug: ${k}`);
  if (bugs.length) console.log('port bugs:\n  ' + bugs.join('\n  '));
  t.done();
}

if (require.main === module){
  if (process.argv.includes('--worker')) worker();
  else main().catch(e => { console.error(e); process.exit(2); });
}
