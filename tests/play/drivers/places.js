'use strict';
// tests/play/drivers/places.js - the town map and the places (driver family
// "places").
//
// 1. As a driver (loaded by drivers/index.js): the pathway kinds of this
//    family - visit, scene, arrive, nobody, map, door, look - use only the
//    decisions menu/door/wells/homemenu (menu.js), look (look.js), phone,
//    sleep, random, game (their drivers); their map trips are the runner's
//    (pathways.js ctx.trip -> Player.travel). This file registers no
//    decision of its own (a decision handled twice is an error).
//
// 2. As a test (node tests/play/drivers/places.js [--jobs J] [--only
//    eta|trip|destroyed|refused|save] [--sweep RUN] [--strict]): what the pathways do not
//    pin down, for EVERY place of locdata.c's MapLocs, played through the
//    stick and fire from a synthesized save (tools/story encode over the
//    port's own blocks; IceBeaten set so that no chicken run takes a trip):
//
//    eta        from every enterable place (CurrMapLoc), the arrow over
//               every place drawn on the map: the location box shows the
//               place's name, the frozen-clock date line ("June d, 1951 -
//               00:mm " - Hour12/AmPm are not set until AdvanceClock) and
//               "ETA: hh:mm" = LocDistances (map.c DrawLocBox)
//    trip       every enterable place at the hours around its opening
//               hours (LocClosed): closed -> "Sorry, X is closed. It will
//               open again at h:00 a.m./p.m." with the trip charged and
//               CurrMapLoc the place; open -> the map ends with CurrMapLoc
//               the place; the clock moves by the ETA plus MapTick's minute
//    destroyed  every enterable place with destroyed[] set: "Sorry, X has
//               been destroyed.", trip charged
//    refused    the mines 0-4 and the tunnel 15 ("only through the Ore
//               Plant"), the hospital 29 ("no visiting"): nothing charged,
//               CurrMapLoc unchanged; the places that cannot be pointed at
//               (8-10, the caves at 0,0; 35-37 under Main Street 34)
//
//    The expected values come from the original's own tables (tools/story
//    reads them from src/c/locdata.c: build/story/pathways.json "tables"),
//    and the arrow is steered with the original's rectangles, not the
//    port's. --sweep RUN additionally runs every pathway of the family
//    through tests/play/sweep.js and fails on any result that is not
//    pass / as-original / skip (the known port bugs are listed in KNOWN
//    and reported, not failed).
//
// Outputs (with --sweep): build/webport/play/RUN/. Exit 1 on a failure.
const path = require('path');

const KINDS = ['visit', 'scene', 'arrive', 'nobody', 'map', 'door', 'look'];

module.exports = {family: 'places', handles: {}, KINDS};
if (require.main !== module) return;

// ---------------------------------------------------------------------------
const fs = require('fs');
const {fork, spawnSync} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');

const T = story.load().tables;
const PLACES = T.places, DIST = T.distances_minutes;
const NUMLOCS = PLACES.length;
const ENTERABLE = T.map_enterable;
const OFF_LIMITS = [0, 1, 2, 3, 4, 15], HOSPITAL = 29;
const NO_ENTRY = ['Sorry, you can only get there through the Ore Plant.', 'Sorry, no visiting is allowed.'];
const DDAY = 3, START = 23;          // June 12th, Home Base
const DIRS = play.DIRS;

// map.c: the first place whose rectangle holds the point (original table)
const locAt = (x, y) => { for (let i = 0; i < NUMLOCS; i++){ const L = PLACES[i];
  if (x >= L.x && x <= L.x1 && y >= L.y && y <= L.y1) return i; } return NUMLOCS; };
// a point of place i that MapTick resolves to i (centre first), or null
function pointOf(i){
  const L = PLACES[i];
  const cx = (L.x + L.x1) >> 1, cy = (L.y + L.y1) >> 1;
  if (L.x1 > L.x && locAt(cx, cy) === i) return [cx, cy];
  const pts = [];
  for (let y = L.y; y <= L.y1; y++) for (let x = L.x; x <= L.x1; x++) if (locAt(x, y) === i) pts.push([x, y]);
  return pts.length && L.x1 > L.x ? pts[pts.length >> 1] : null;
}
// clock.c LocClosed
const closedAt = (i, h) => { const {open, close} = PLACES[i];
  return close < open ? h >= close && h < open : h < open || h >= close; };
const pad = n => String(n).padStart(2, '0');
const eta = m => `ETA: ${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
// clock.c PrintDate after AdvanceClock (Hour12/AmPm)
function date(dday, h, m){
  const h12 = h >= 12 ? (h > 12 ? h - 12 : 12) : (h === 0 ? 12 : h);
  return `June ${15 - dday}, 1951 - ${pad(h12)}:${pad(m)} ${h >= 12 ? 'p.m.' : 'a.m.'}`;
}
function closedMsg(i){
  let h = PLACES[i].open, ampm;
  if (h > 23) h = 12;
  if (h > 12){ ampm = 'p.m.'; h -= 12; } else ampm = 'a.m.';
  return `Sorry, ${PLACES[i].name} is closed. It will open again at ${h}:00 ${ampm}.`;
}

// a game loaded from a synthesized save, on the town map
async function start(fields){
  const p = await play.boot({answer: null});
  p.setSave(story.encode(p.template(), Object.assign({DDay: DDAY, DHour: 12, game_minutes: 0, CurrMapLoc: START,
    IceBeaten: 1, Fatigue: 0}, fields), []));
  await p.yes();
  await p.mapReady();
  return p;
}
// the arrow onto map point (tx,ty) with the stick (closed loop per MapTick,
// as Player.travel), stopped there; returns the still map screen
async function point(p, tx, ty, what){
  const axis = (rem, sp, pos, neg) => {
    if (!rem) return 0;
    const dir = rem > 0 ? 1 : -1;
    if (sp * dir < 0) return 0;
    if (Math.abs(sp) + 1 <= Math.abs(rem) || !sp) return dir > 0 ? pos : neg;
    return 0;
  };
  let done = false;
  const target = locAt(tx, ty);
  p.steer = (mode, d) => {
    if (mode !== 'map') return;
    const [mx, my] = p.arrowPoint();
    if (locAt(mx, my) === target){ p.inject({dirs: 0}); if (!d.sdx && !d.sdy) done = true; return; }
    p.inject({dirs: axis(tx - mx, d.sdx, DIRS.right, DIRS.left) | axis(ty - my, d.sdy, DIRS.down, DIRS.up)});
  };
  const t0 = p.frame;
  try {
    while (!done){
      if (await p._mapMessage()) continue;
      if (p.frame - t0 > 3000) throw new play.PlayError(`could not point at ${what}; arrow at ${p.arrowPoint()}`);
      await p.step(1);
    }
  } finally { p.steer = null; p.inject({dirs: 0}); }
  await p.step(2);
  return p.waitFor('map', {pred: s => s.still, max: 200});
}

// ---- the cases -------------------------------------------------------------
function cases(only){
  const cs = [];
  const want = k => !only || only === k;
  if (want('eta')) for (const from of ENTERABLE) cs.push({kind: 'eta', from});
  if (want('trip')) for (const i of ENTERABLE){
    const {open, close} = PLACES[i];
    const hs = new Set([12]);
    for (const h of [open - 1, open, close - 1, close]) if (h >= 0 && h <= 23) hs.add(h);
    if (open === 0 && close > 23){ hs.add(0); hs.add(23); }
    for (const h of [...hs].sort((a, b) => a - b)) cs.push({kind: 'trip', to: i, hour: h});
    // LocClosed is asked at the ARRIVAL hour (map.c: the trip's minutes go
    // on the clock first): departures that cross the opening or the
    // closing hour on the way, arriving at h:59 and at (h+1):00 (close
    // 24: past midnight, a new DDay)
    const eta = DIST[i === START ? 31 : START][i] + 1;
    if (close <= 24 && eta < 60) for (const h of [open - 1, close - 1]){
      if (h < 0) continue;
      for (const m of [59 - eta, 60 - eta]) cs.push({kind: 'trip', to: i, hour: h % 24, minute: m});
    }
  }
  if (want('destroyed')) for (const i of ENTERABLE){
    cs.push({kind: 'destroyed', to: i});
    // destroyed is told before closed (map.c)
    if (PLACES[i].close <= 24 && PLACES[i].open > 0) cs.push({kind: 'destroyed', to: i, hour: PLACES[i].open - 1});
  }
  if (want('refused')){
    for (const i of [...OFF_LIMITS, HOSPITAL]) cs.push({kind: 'refused', to: i});
    cs.push({kind: 'unpointable'});
  }
  // the save sign from every enterable place (map.c: MapActive = 0, game.c
  // saves and comes back to the map as after a load: no visit)
  if (want('save')) for (const i of ENTERABLE) cs.push({kind: 'save', from: i, known: KNOWN_CASES.save});
  return cs.map((c, n) => Object.assign(c, {n}));
}

// one case -> [{ok, msg}]
async function runCase(c){
  const out = [];
  const eq = (a, b, msg) => out.push({ok: a === b, msg: `${msg}: ${JSON.stringify(a)}${a === b ? '' : ' !== ' + JSON.stringify(b)}`});
  const ok = (v, msg) => out.push({ok: !!v, msg});
  let p = null;
  try {
    if (c.kind === 'eta'){
      p = await start({CurrMapLoc: c.from});
      const s0 = p.screen();
      eq(s0.place, PLACES[c.from].name, `eta from ${c.from}: the arrow starts on CurrMapLoc`);
      for (let i = 0; i < NUMLOCS; i++){
        const pt = pointOf(i);
        if (!pt) continue;
        const s = await point(p, pt[0], pt[1], PLACES[i].name);
        const tag = `eta ${c.from}->${i}`;
        eq(s.place, PLACES[i].name, `${tag}: MapTarget`);
        eq(s.lines[0], PLACES[i].name, `${tag}: box name`);
        eq(s.date, `June ${15 - DDAY}, 1951 - 00:00 `, `${tag}: box date (frozen clock, no AdvanceClock yet)`);
        eq(s.eta, eta(DIST[c.from][i]), `${tag}: box ETA`);
      }
      eq(p.clock(), 12 * 60, `eta from ${c.from}: pointing costs no time`);
      eq(p.G.CurrMapLoc, c.from, `eta from ${c.from}: CurrMapLoc unchanged`);
    } else if (c.kind === 'trip' || c.kind === 'destroyed' || c.kind === 'refused'){
      const hour = c.hour === undefined ? 12 : c.hour, minute = c.minute || 0;
      const destroyed = Array(NUMLOCS).fill(0);
      if (c.kind === 'destroyed') destroyed[c.to] = 1;
      const from = c.to === START ? 31 : START;
      p = await start({DHour: hour, game_minutes: minute, CurrMapLoc: from, destroyed});
      const tag = `${c.kind} ${from}->${c.to} at ${hour}:${pad(minute)}`;
      eq(p.clock(), hour * 60 + minute, `${tag}: the start clock`);
      const pt = pointOf(c.to);
      const s = await point(p, pt[0], pt[1], PLACES[c.to].name);
      eq(s.eta, eta(DIST[from][c.to]), `${tag}: ETA`);
      const clock = p.clock(), map = p._find('TownMap');
      // observe-only spy: the visits game.c's loop makes after the trip
      const visits = [], VL = p.C.VisitLocation;
      p.C.VisitLocation = function(...x){ visits.push(p.G.CurrMapLoc); return VL.apply(this, x); };
      await p.press();
      let res = null;
      for (let n = 0; n < 600 && !res; n++){
        const x = p.screen();
        if (!map || map.gone) res = {took: true};
        else if (x.waiting && x.kind === 'mapmessage') res = {message: x.message};
        else await p.step(1);
      }
      ok(res, `${tag}: the map reacted to the fire`);
      if (!res) return out;
      const arrive = hour * 60 + minute + DIST[from][c.to] + 1;
      const ah = Math.floor(arrive / 60) % 24, am = arrive % 60;
      if (c.kind === 'refused'){
        eq(res.message, NO_ENTRY[c.to === HOSPITAL ? 1 : 0], `${tag}: message`);
        eq(p.clock(), clock, `${tag}: no time charged`);
        eq(p.G.CurrMapLoc, from, `${tag}: CurrMapLoc unchanged`);
      } else {
        let msg = null;
        if (c.kind === 'destroyed') msg = `Sorry, ${PLACES[c.to].name} has been destroyed.`;
        else if (closedAt(c.to, ah)) msg = closedMsg(c.to);
        eq(res.message || null, msg, `${tag}: ${msg ? 'map message' : 'the map ends (an arrival)'}`);
        eq(p.G.CurrMapLoc, c.to, `${tag}: CurrMapLoc`);
        eq(p.G.DHour * 60 + p.G.game_minutes, (ah * 60 + am), `${tag}: the clock: ETA + MapTick's minute`);
        eq(p.G.DDay, DDAY - (arrive >= 24 * 60 ? 1 : 0), `${tag}: DDay (AdvanceClock's midnight)`);
        if (msg){
          await p.press();
          const m = await p.waitFor('map', {pred: x => x.still, max: 400});
          eq(m.date, date(DDAY - (arrive >= 24 * 60 ? 1 : 0), ah, am), `${tag}: the box's date after the trip`);
          eq(m.eta, eta(0), `${tag}: ETA 00:00 at the place itself`);
        } else {
          await p.waitFor('*', {max: 20000, allowEnd: true});
          eq(visits.join(), String(c.to), `${tag}: game.c visits the place (VisitLocation with CurrMapLoc)`);
        }
      }
    } else if (c.kind === 'save'){
      p = await start({CurrMapLoc: c.from, DHour: 12, game_minutes: 0});
      const tag = `save at ${c.from}`, clock = p.clock();
      const buf = await p.save();
      ok(buf && buf.length === 12444, `${tag}: the game wrote the save`);
      if (buf){
        const f = p.decodeSave(buf);
        eq(f.CurrMapLoc, c.from, `${tag}: saved CurrMapLoc`);
        eq(f.DDay * 10000 + f.DHour * 100 + f.game_minutes, DDAY * 10000 + 1200, `${tag}: saved DDay/DHour/game_minutes`);
      }
      // the map must stay up after the save (the original: resumed = 1,
      // TownMap again; nothing is visited until the player fires)
      eq(p.postSaveTrips.join(), '', `${tag}: the map stays after the save`);
      await p.step(200);
      eq(p.G.CurrMapLoc, c.from, `${tag}: CurrMapLoc after the save`);
      eq(p.clock(), clock, `${tag}: no time passes after the save`);
      const s = p.screen();
      eq(s.kind, 'map', `${tag}: the map waits after the save`);
    } else if (c.kind === 'unpointable'){
      for (const i of [8, 9, 10, 35, 36, 37]) eq(pointOf(i), null, `place ${i} ${PLACES[i].name} has no point of its own (original table)`);
      p = await start({});
      for (const i of [8, 9, 10, 35, 36, 37]){
        let err = null;
        try { await p.travel(i, {arrive: false}); } catch (x){ err = x; }
        // 35-37 lie under 34; the caves' 0,0 is outside the arrow's reach
        ok(err && /cannot be pointed at|could not steer/.test(err.message), `place ${i}: the port's map cannot point at it either (${err ? err.message : 'travelled'})`);
      }
    }
  } catch (x){
    out.push({ok: false, msg: `case ${JSON.stringify(c)}: ${x.name}: ${x.message}`});
  } finally { if (p) try { p.close(); } catch (_){ } }
  return out;
}

// cases that fail on a known port bug: reported as KNOWN, not failed
// (--strict fails them)
// {why, re}: only the checks whose message matches re are excused (the
// other checks of such a case still fail)
const KNOWN_CASES = {
  save: {why: 'PORT BUG: after a save the map takes a trip to CurrMapLoc by itself: the save-sign click left FireDown = 1 while the clock VBI (PollJoystick) was stopped for SaveGame, and the port re-enters TownMap in the frame StartClockVBI restarts it (the original reads desert.dat and !MAP from disk first, so the VBI has cleared FireDown)',
    re: /: (the map stays after the save|CurrMapLoc after the save|no time passes after the save|the map waits after the save): /},
};

// ---- runner: the cases over worker processes ---------------------------------
function args(argv){
  const a = {};
  for (let i = 0; i < argv.length; i++){
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
  }
  return a;
}

// known port bugs in this family's pathways (reported, not failed)
// {why, re}: excused only while the failure is that one (re over the
// reason); any other failure of the same id fails
const KNOWN = {
  'map/save': {why: 'port bug: right after a save the map takes a stale FireDown (the VBI was stopped during SaveGame, and the map comes back in the same frame the clock VBI restarts) as a trip to CurrMapLoc',
    re: /^vs original: .*\(after a save in the route: the map ended by itself \d+ frames after the save \(a trip to 23\)\)$/},
};

function sweep(run, a){
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'sweep.js'), '--out', run, '--kind', KINDS.join(','),
    '--jobs', String(a['sweep-jobs'] || 20), '--quiet'], {stdio: 'inherit'});
  if (r.status) return [{ok: false, msg: `sweep exited ${r.status}`}];
  const res = JSON.parse(fs.readFileSync(path.join(story.OUT, 'play', run, 'results.json'), 'utf8')).results;
  const out = [];
  // every pathway of the family ran, once
  const want = story.load().pathways.filter(p => KINDS.includes(p.kind)).map(p => p.id);
  const got = new Map();
  for (const x of res) got.set(x.id, (got.get(x.id) || 0) + 1);
  for (const id of want) if (got.get(id) !== 1) out.push({ok: false, msg: `pathway ${id}: ran ${got.get(id) || 0} times`});
  if (res.length !== want.length) out.push({ok: false, msg: `sweep ${run}: ${res.length} results for ${want.length} pathways`});
  const cov = story.coverage().pathways || {};
  for (const x of res){
    // the start save must be the original run's seed, story field for field
    if (x.seed_vs_original !== undefined && x.seed_vs_original !== 'same')
      out.push({ok: false, msg: `pathway ${x.id}: seed differs from the original's: ${String(x.seed_vs_original).slice(0, 160)}`});
    if (x.status !== 'skip' && cov[x.id] && cov[x.id].dir && x.seed_vs_original === undefined)
      out.push({ok: false, msg: `pathway ${x.id}: ran without comparing its seed with the original's`});
    if (x.status === 'pass' || x.status === 'as-original') continue;
    // a skip is only a skip where the original was skipped too
    if (x.status === 'skip'){
      const o = cov[x.id];
      if (o && o.status === 'skip') continue;
      out.push({ok: false, msg: `pathway ${x.id}: skipped (${x.reason.slice(0, 120)}) but the original ran it (${o ? o.status : 'no record'})`});
      continue;
    }
    const k = KNOWN[x.id];
    if (k && x.status === 'fail' && k.re.test(x.reason || '') && !a.strict){ console.log(`known  ${x.id}: ${x.status} ${x.reason.slice(0, 160)} [${k.why}]`); continue; }
    out.push({ok: false, msg: `pathway ${x.id}: ${x.status} ${x.reason.slice(0, 200)}`});
  }
  // passes the original run cannot back (it failed or left no end save):
  // checked against the story oracle only - reported, so they are not
  // mistaken for as-the-original
  const oracleOnly = res.filter(x => x.status === 'pass' && !/^same/.test(x.vs_original || '')).length;
  out.push({ok: true, msg: `sweep ${run}: ${res.length} pathways (${oracleOnly} passes against the oracle only, no original end save to compare)`});
  return out;
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker){
    process.on('message', async c => process.send({n: c.n, out: await runCase(c)}));
    process.send({ready: true});
    return;
  }
  const t0 = Date.now();
  const cs = cases(a.only);
  const jobs = Math.max(1, Math.min(+(a.jobs || 16), 47, cs.length));
  const results = new Array(cs.length);
  await new Promise(resolve => {
    let next = 0, live = 0;
    // a worker that dies leaves its case without a result (reported as a
    // failure below) and is replaced, so the run never hangs
    const spawn = () => {
      if (next >= cs.length){ if (live === 0) resolve(); return; }
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
      live++;
      let finished = false;
      const feed = () => {
        if (next >= cs.length){ finished = true; w.kill(); return; }
        w.send(cs[next++]);
      };
      w.on('message', m => { if (!m.ready) results[m.n] = m.out; feed(); });
      w.on('exit', () => { live--; if (finished){ if (live === 0) resolve(); } else spawn(); });
    };
    for (let j = 0; j < jobs; j++) spawn();
  });
  let n = 0, fail = 0, known = 0;
  const counts = {};
  cs.forEach((c, i) => {
    let r = results[i] || [{ok: false, msg: `case ${JSON.stringify(c)}: no result (worker died)`}];
    if (!r.length) r = [{ok: false, msg: `case ${JSON.stringify(c)}: no check reached`}];
    counts[c.kind] = counts[c.kind] || {cases: 0, checks: 0, fail: 0};
    counts[c.kind].cases++;
    for (const x of r){
      n++; counts[c.kind].checks++;
      if (x.ok) continue;
      if (c.known && !a.strict && c.known.re.test(x.msg)){ counts[c.kind].known = (counts[c.kind].known || 0) + 1; known++; console.log('KNOWN', x.msg, `[${c.known.why.slice(0, 60)}...]`); continue; }
      fail++; counts[c.kind].fail++; console.log('FAIL', x.msg);
    }
  });
  if (a.sweep) for (const x of sweep(a.sweep === true ? 'places' : a.sweep, a)){ n++; if (!x.ok){ fail++; console.log('FAIL', x.msg); } else console.log(x.msg); }
  console.log(JSON.stringify(counts));
  console.log(`play.places: ${n - fail - known}/${n} passed${known ? `, ${known} failed on known port bugs` : ''} (${cs.length} cases, ${Math.round((Date.now() - t0) / 1000)} s)`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(2); });
