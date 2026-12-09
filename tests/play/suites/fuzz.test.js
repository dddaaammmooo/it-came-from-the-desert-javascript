#!/usr/bin/env node
'use strict';
// node tests/play/suites/fuzz.test.js [TASK ...] [--all] [--list] [--frames N]
//                                      [--jobs J] [--timeout SEC] [--out RUN] [--quiet]
//
// Robustness: seeded random play of the JS port, with the keyboard (the
// stick keys, fire, the pause key, raw key codes) and with the mouse
// (runtime/mouse.js: pointer moves, left/right clicks, drags, the wheel,
// clicks aimed at menu lines and map places, the pause key, leaving
// fullscreen), for long runs from many saves across the story. Each run
// asserts:
//   - no exception: the game's own errors (C.main rejecting) and unhandled
//     rejections end the run as a failure;
//   - no hang: every step advances E.clock.frame by one, the rendered frame
//     or the screen shown (play.js screen kind/lines, or the mouse mode)
//     changes at least every --hang frames (default 15000, 5 minutes of
//     PAL time) while the fuzzer keeps pressing, and a synchronous lock-up
//     is caught by the parent's wall-clock timeout (status timeout);
//   - no NaN / undefined in the globals: every G field that is a number
//     after the load stays a finite number, every array of numbers keeps
//     finite numbers; the clock and the place stay in range (DDay -1..14,
//     DHour 0..23, game_minutes 0..59, CurrMapLoc 0..38, WinLoseFlag 0..3);
//   - memory bounded: with --expose-gc, the heap after a gc is sampled ten
//     times; growth after the first fifth over --mem MB (default 16, also
//     for the marathons' sessions) is a failure (the --all run's sessions
//     grow at most 6 MB in 40000 frames; a leak of 1 KB a frame, 37 MB, was
//     passing at the old 48); the live E.clock tasks and the play.js
//     context stack stay below 64.
//
// Tasks (--list prints them all):
//   keys:<id>:<n>, mouse:<id>:<n>   start from the ORIGINAL run's seed save
//       of pathway <id> (build/emutest, coverage.json dir, read in place,
//       never copied), with the pathway's unsaved start fields set at the
//       load requester as tests/emu poked them; every DISTINCT seed save of
//       the original runs is one id (1026 saves over all 15 days); n is the
//       random seed (mulberry32 of the task name, so a task repeats exactly)
//   keys:new:<n>, mouse:new:<n>     a new game (NO at the load requester)
//   marathon:keys:<n>, marathon:mouse:<n>   --marathon frames (default
//       1,000,000) in one worker: sessions of a quarter of that each (a new
//       game, then seeds spread over the story), the heap after a gc inside
//       every session and after each one - the long-run memory check
//   repro:<name>   short deterministic runs of what the fuzzing found (see
//       REPROS below); they fail until the port is fixed
// Default (no task, no --all): a smoke set of 2 new games, 6 seeds spread
// over the days in both modes (20000 frames each) and the repros. --all:
// every seed in both modes, 8 new games per mode, the two marathons, the
// repros; --frames (default 40000).
//
// The clock is NOT frozen (unlike the pathway runner): time passes as in a
// real game, so the hourly and midnight rules, fatigue and the deadlines
// run too. Nothing writes G: the input goes through E.input only, the only
// writes are the seed save and its unsaved start fields at the load
// requester (seeding a start state). The game reaching its ending (the
// ending scene never ends) stops a run as 'ended' (a pass).
//
// Output: build/webport/play/fuzz/<RUN>/results.json, summary.txt and, per
// failing task, tasks/<task>.json (failures, the last 60 fuzz actions with
// their frames, the screen at the end, stats). A failing task repeats with
//   node tests/play/suites/fuzz.test.js '<task>' --frames <frames>
// Exit 1 when a task fails.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const {fork, execFileSync} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');
const H = require('../../game_harness.js');

const OUT = path.join(story.OUT, 'play', 'fuzz');
const SEEDS_CACHE = path.join(OUT, 'seeds.json');
const SAVE_KEYS = play.SAVE_KEYS;
const CHECK = 200;                  // frames between the cheap checks
const ARRAY_CHECK = 2000;           // frames between the array scans
const MAX_TASKS = 64;               // live E.clock tasks / context entries
const DIRS8 = [1, 2, 4, 8, 5, 9, 6, 10];
let IN_WORKER = false;

// ---- the seeds ---------------------------------------------------------------
// One per distinct seed.ICFTD of the original's runs: {id, file, md5, DDay,
// DHour, game_minutes, CurrMapLoc, unsaved}. Decoded by tools/story in one
// python3 call; cached (keyed by coverage.json's mtime).
const SEEDS_PY = `
import json, os, sys, hashlib
root = sys.argv[1]
sys.path.insert(0, root)
from tools.story import state as ost
cov = json.load(open(os.path.join(root, 'build', 'emutest', 'coverage.json')))['pathways']
ps = json.load(open(os.path.join(root, 'build', 'story', 'pathways.json')))['pathways']
seen = set(); out = []
for p in ps:
    c = cov.get(p['id']) or {}
    d = c.get('dir')
    if not d: continue
    f = os.path.join(d, 'seed.ICFTD')
    if not os.path.exists(f): continue
    b = open(f, 'rb').read()
    h = hashlib.md5(b).hexdigest()
    if h in seen: continue
    seen.add(h)
    st = ost.decode(b)
    pre = p.get('precondition') or {}
    uns = {k: v for k, v in (pre.get('fields') or {}).items() if k not in ost.FIELDS}
    out.append({'id': p['id'], 'file': f, 'md5': h, 'DDay': st.DDay, 'DHour': st.DHour,
                'game_minutes': st.game_minutes, 'CurrMapLoc': st.CurrMapLoc, 'unsaved': uns})
print(json.dumps(out))
`;
let SEEDS = null;
function seeds(){
  if (SEEDS) return SEEDS;
  const cov = path.join(story.ROOT, 'build', 'emutest', 'coverage.json');
  const pw = path.join(story.ROOT, 'build', 'story', 'pathways.json');
  // no original runs: the seeded tasks would silently drop out of the
  // sweep (the smoke set and --all would pass on new games alone)
  if (!fs.existsSync(cov) || !fs.existsSync(pw)) throw new Error(`fuzz: no seeds (${cov} or ${pw} missing)`);
  const mtime = fs.statSync(cov).mtimeMs + '/' + fs.statSync(pw).mtimeMs;
  try {
    const c = JSON.parse(fs.readFileSync(SEEDS_CACHE, 'utf8'));
    if (c.mtime === mtime && c.seeds.length) return (SEEDS = c.seeds);
  } catch (e) { /* no cache */ }
  const out = execFileSync('python3', ['-c', SEEDS_PY, story.ROOT], {maxBuffer: 64 << 20});
  SEEDS = JSON.parse(out.toString());
  if (!SEEDS.length) throw new Error('fuzz: no seed.ICFTD found in the original runs (build/emutest)');
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(SEEDS_CACHE, JSON.stringify({mtime, seeds: SEEDS}));
  return SEEDS;
}
const seedById = id => seeds().find(s => s.id === id) || null;

// ---- random --------------------------------------------------------------------
function mulberry32(a){
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function rngFor(task){
  const h = crypto.createHash('md5').update(task).digest();
  const r = mulberry32(h.readInt32LE(0));
  const R = {
    f: r,
    int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
    pick: a => a[Math.floor(r() * a.length)],
    // weighted choice over [[weight, value], ...]
    w(list){ let s = 0; for (const [w] of list) s += w; let x = r() * s; for (const [w, v] of list){ if ((x -= w) < 0) return v; } return list[list.length - 1][1]; },
  };
  return R;
}

// ---- the checker shared by both modes ----------------------------------------
// sess: {E, G, step1() (one frame), screenKey() (what is shown, as text),
//        describe(), ended(), paused()}
class Checker {
  constructor(task, sess, opt){
    this.task = task; this.sess = sess; this.opt = opt;
    this.failures = []; this.findings = [];
    this.actions = [];               // the last fuzz actions (ring)
    this.stats = {screens: {}, modes: {}, entries: {}, places: new Set(), days: new Set(), checks: 0,
      heap: [], maxTasks: 0, maxStack: 0, endedAt: null, winLose: null};
    const {G} = sess;
    // the baseline: G fields that are numbers, arrays of numbers
    this.nums = Object.keys(G).filter(k => typeof G[k] === 'number');
    this.arrays = Object.keys(G).filter(k => Array.isArray(G[k]) && G[k].length && G[k].length <= 65536 &&
      G[k].every(v => typeof v === 'number'));
    this.bad = new Set();            // fields already reported
    this.lastSig = null; this.lastChange = sess.E.clock.frame;
    this.frame0 = sess.E.clock.frame;
    this.pausedSince = null;
  }
  // fatal: the run cannot go on (hang, frame, exception); a bad global is
  // recorded once per field and the run goes on
  fail(m, fatal = true){ if (this.failures.length < 40) this.failures.push(`[${this.sess.E.clock.frame}] ${m}`); if (fatal) this.fatal = true; }
  find(m){ if (this.findings.length < 40 && !this.findings.some(f => f.endsWith(m))) this.findings.push(`[${this.sess.E.clock.frame}] ${m}`); }
  act(desc){
    this.actions.push(`${this.sess.E.clock.frame} ${desc}`); if (this.actions.length > (+process.env.FUZZ_ACTIONS || 60)) this.actions.shift();
    // a worker tells the parent, so a synchronous lock-up (timeout) still says where
    if (IN_WORKER) process.send({progress: `${this.sess.E.clock.frame} ${desc} | ${this.sess.describe().slice(0, 160)}`});
  }
  async step(n){
    const {E} = this.sess;
    for (let i = 0; i < n; i++){
      const f0 = E.clock.frame;
      await this.sess.step1();
      if (E.clock.frame !== f0 + 1) this.fail(`frame did not advance by one (${f0} -> ${E.clock.frame})`);
      if (E.clock.frame % CHECK === 0) this.check();
      if (this.fatal) throw new Halt();
      if (this.stats.endedAt !== null && E.clock.frame - this.stats.endedAt > 4000) throw new Halt('ended');
    }
  }
  check(){
    const {G, E} = this.sess, st = this.stats;
    st.checks++;
    // NaN / undefined
    for (const k of this.nums){
      const v = G[k];
      // a C pointer starts as 0 and becomes an object, a string or null: fine
      if (v === undefined || (typeof v === 'number' && !Number.isFinite(v))){
        if (!this.bad.has(k)){ this.bad.add(k); this.fail(`G.${k} is ${String(v)}`, false); }
      }
    }
    if (E.clock.frame % ARRAY_CHECK === 0){
      for (const k of this.arrays){
        const a = G[k];
        // (a pointer to a table may be set to another object: not checked then)
        if (a === undefined){ if (!this.bad.has(k)){ this.bad.add(k); this.fail(`G.${k} is undefined`, false); } continue; }
        if (!Array.isArray(a)) continue;
        for (let i = 0; i < a.length; i++){
          if (a[i] === undefined || (typeof a[i] === 'number' && !Number.isFinite(a[i]))){
            if (!this.bad.has(k)){ this.bad.add(k); this.fail(`G.${k}[${i}] is ${String(a[i])}`, false); }
            break;
          }
        }
      }
    }
    // ranges
    const range = (k, lo, hi) => {
      const v = G[k];
      if (typeof v === 'number' && (v < lo || v > hi) && !this.bad.has('range:' + k)){
        this.bad.add('range:' + k);
        this.fail(`G.${k} = ${v} out of ${lo}..${hi}`, false);
      }
    };
    range('DDay', -1, 14); range('DHour', 0, 23); range('game_minutes', 0, 59); range('CurrMapLoc', 0, 38);
    range('WinLoseFlag', 0, 3);
    st.places.add(G.CurrMapLoc); st.days.add(G.DDay);
    // the ending: the scene never ends; the run stops 4000 frames later
    if (G.WinLoseFlag >= 1 && G.WinLoseFlag <= 3 && st.endedAt === null){ st.endedAt = E.clock.frame; st.winLose = G.WinLoseFlag; }
    // live tasks, context stack
    const nt = this.sess.liveTasks(), ns = this.sess.stackDepth();
    st.maxTasks = Math.max(st.maxTasks, nt); st.maxStack = Math.max(st.maxStack, ns);
    if (nt > MAX_TASKS && !this.bad.has('tasks')){ this.bad.add('tasks'); this.fail(`${nt} live E.clock tasks (frame tasks leak)`); }
    if (ns > MAX_TASKS && !this.bad.has('stack')){ this.bad.add('stack'); this.fail(`context stack ${ns} deep (calls never return)`); }
    // progress: the rendered frame or the screen shown changes
    const key = this.sess.screenKey();
    st.screens[key.split('|')[0]] = (st.screens[key.split('|')[0]] || 0) + 1;
    const fr = E.screen.frame && E.screen.frame.buffer
      ? crypto.createHash('md5').update(Buffer.from(E.screen.frame.buffer)).digest('hex') : '';
    const sig = fr + '|' + key;
    if (sig !== this.lastSig){ this.lastSig = sig; this.lastChange = E.clock.frame; }
    else if (E.clock.frame - this.lastChange > this.opt.hang && st.endedAt === null)
      this.fail(`hang: nothing changed for ${E.clock.frame - this.lastChange} frames on ${this.sess.describe()}`);
    // paused: remembered so the fuzzer resumes
    if (this.sess.paused()){ if (this.pausedSince === null) this.pausedSince = E.clock.frame; }
    else this.pausedSince = null;
  }
  heap(){
    if (typeof global.gc !== 'function') return;
    global.gc();
    this.stats.heap.push([this.sess.E.clock.frame - this.frame0, Math.round(process.memoryUsage().heapUsed / 1048576)]);
  }
  memoryVerdict(){
    const h = this.stats.heap;
    if (h.length < 5) return;
    const warm = h.slice(Math.floor(h.length / 5));
    const lo = Math.min(...warm.slice(0, 2).map(x => x[1])), end = h[h.length - 1][1];
    // growing at every sample after the warm-up and by more than the limit
    if (end - lo > this.opt.mem) this.fail(`memory: heap ${lo} MB -> ${end} MB after gc (${JSON.stringify(h)})`);
    else if (end - lo > this.opt.mem / 2) this.find(`memory: heap ${lo} MB -> ${end} MB after gc`);
  }
}
class Halt extends Error { constructor(why){ super(why || 'halt'); this.name = 'Halt'; this.why = why; } }

// ---- clock task counting (both modes) ------------------------------------------
function countTasks(E){
  const live = new Set();
  const every = E.clock.every.bind(E.clock), stop = E.clock.stopEvery.bind(E.clock);
  E.clock.every = (fn, pri) => { const t = every(fn, pri); live.add(t); return t; };
  E.clock.stopEvery = t => { live.delete(t); return stop(t); };
  return () => live.size;
}

// a Map-backed localStorage with the seed save under both keys
function storage(ctx, buf){
  const store = new Map();
  store.reads = 0;                   // reads of the seed save (the game took it)
  ctx.localStorage = {
    getItem: k => { if (SAVE_KEYS.includes(k) && store.has(k)) store.reads++; return store.has(k) ? store.get(k) : null; },
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    clear: () => store.clear(),
    key: i => [...store.keys()][i] || null,
    get length(){ return store.size; },
  };
  if (buf) for (const k of SAVE_KEYS) store.set(k, Buffer.from(buf).toString('base64'));
  return store;
}

// ---- the keyboard: play.js's Player (the stick and fire as E.input) --------------
async function keysSession(task, seed, frames, opt){
  const p = new play.Player({freeze: false});
  const liveTasks = countTasks(p.E);
  await p._start();
  await p.waitFor('requester', {max: 10000});
  if (seed){
    p.setSave(fs.readFileSync(seed.file));
    p.setUnsaved(seed.unsaved);
    await p.yes();
  } else await p.no();
  for (let i = 0; i < 4000 && p._on('LoadGame'); i++) await p.step(1);
  const sess = {
    E: p.E, G: p.G, liveTasks, stackDepth: () => p.stack.length,
    async step1(){
      await p.step(1);
      // play.js's bookkeeping grows with the run: keep its tail only
      if (p.transcript.length > 400) p.transcript.splice(0, 200);
      if (p.printed.length > 400) p.printed.splice(0, 200);
      if (p.gameLines.length > 400) p.gameLines.splice(0, 200);
    },
    screenKey(){ const s = p.screen(); return s.kind + '|' + (s.lines || []).join('/').slice(0, 120) + '|' + (s.selected === undefined ? '' : s.selected); },
    describe: () => play.describe(p.screen()) + ` (stack ${p.stack.map(e => e.name).join('>')})`,
    paused: () => p.G.PauseClock === 1 || p._on('PauseGame'),
    entries: () => p.stack.map(e => e.name),
    close: () => p.close(),
  };
  return {sess, loaded: seed ? loadedCheck(p.G, seed) : null, kind: () => p.screen().kind};
}
function loadedCheck(G, seed){
  const got = {DDay: G.DDay, CurrMapLoc: G.CurrMapLoc};
  return got.DDay === seed.DDay && got.CurrMapLoc === seed.CurrMapLoc ? null
    : `the seed save did not load: DDay ${got.DDay} (save ${seed.DDay}), CurrMapLoc ${got.CurrMapLoc} (save ${seed.CurrMapLoc})`;
}
const RAW_KEYS = [0x00, 0x01, 0x0A, 0x10, 0x19, 0x20, 0x31, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x4C, 0x4D,
  0x4E, 0x4F, 0x50, 0x59, 0x5F, 0x60, 0x63, 0x64, 0x66];
async function keysAction(c, R, sess){
  const E = sess.E, inj = o => E.input.inject(o);
  // resume a pause the fuzzer left on
  if (c.pausedSince !== null && E.clock.frame - c.pausedSince > 600){
    c.act('pause tap (resume)'); inj({pause: true}); await c.step(3); inj({pause: false}); await c.step(30); return;
  }
  const a = R.w([[30, 'fire'], [22, 'stick'], [8, 'stickfire'], [4, 'firehold'], [6, 'idle'], [1, 'pause'],
    [3, 'key'], [8, 'menu'], [4, 'diag']]);
  switch (a){
  case 'fire': { const n = R.int(1, 8), m = R.int(1, 20); c.act(`fire ${n}`); inj({fire: true}); await c.step(n); inj({fire: false}); await c.step(m); break; }
  case 'stick': { const d = R.pick(DIRS8), n = R.int(1, 60); c.act(`stick ${d} ${n}`); inj({dirs: d}); await c.step(n); inj({dirs: 0}); await c.step(R.int(0, 10)); break; }
  case 'diag': { const d = R.pick([5, 9, 6, 10]), n = R.int(60, 300); c.act(`stick ${d} ${n}`); inj({dirs: d}); await c.step(n); inj({dirs: 0}); break; }
  case 'stickfire': { const d = R.pick(DIRS8), n = R.int(5, 120); c.act(`stick ${d}+fire ${n}`); inj({dirs: d, fire: true}); await c.step(n); inj({dirs: 0, fire: false}); await c.step(R.int(1, 10)); break; }
  case 'firehold': { const n = R.int(30, 200); c.act(`fire hold ${n}`); inj({fire: true}); await c.step(n); inj({fire: false}); await c.step(R.int(1, 20)); break; }
  case 'idle': { const n = R.int(20, 600); c.act(`idle ${n}`); await c.step(n); break; }
  case 'pause': { const n = R.int(30, 300); c.act(`pause tap, ${n}, pause tap`); inj({pause: true}); await c.step(1); inj({pause: false}); await c.step(n); inj({pause: true}); await c.step(3); inj({pause: false}); await c.step(10); break; }
  case 'key': { const k = R.pick(RAW_KEYS); c.act(`key ${k.toString(16)}`); inj({key: k}); await c.step(R.int(1, 6)); inj({key: k | 0x80}); await c.step(R.int(1, 10)); break; }
  case 'menu': {
    // a menu walk: taps of the stick one frame each, then fire
    const d = R.pick([1, 2]), n = R.int(0, 5);
    c.act(`menu ${d === 1 ? 'up' : 'down'} x${n} + fire`);
    for (let i = 0; i < n; i++){ inj({dirs: d}); await c.step(1); inj({dirs: 0}); await c.step(R.int(3, 8)); }
    inj({fire: true}); await c.step(R.int(2, 6)); inj({fire: false}); await c.step(R.int(5, 30));
    break;
  }
  }
}

// ---- the mouse: runtime/mouse.js on the whole game ---------------------------------
async function mouseSession(task, seed, frames, opt){
  const g = H({mouse: true, main: false});
  const {E, G, C} = g;
  const liveTasks = countTasks(E);
  const store = storage(g.ctx, seed ? fs.readFileSync(seed.file) : null);
  let error = null;
  C.main(1, ['dshell']).catch(e => { if (!(e && e.constructor && e.constructor.name === 'GameExit')) error = e; });
  const off = () => { const cur = E.screen && E.screen.current; return [cur && cur.x !== undefined ? cur.x : 32, cur && cur.y !== undefined ? cur.y : 44]; };
  const step1 = async () => { await E.clock.step(1); if (error) throw error; };
  const click = async (x, y, b = 'left', hold = 3) => {
    const [ox, oy] = off();
    E.input.inject({px: ox + x, py: oy + y, [b]: true}); for (let i = 0; i < hold; i++) await step1();
    E.input.inject({[b]: false}); await step1();
  };
  // the opening skipped by clicks, then YES / NO by hovering and a click
  for (let i = 0; i < 40 && E.mouse.current !== 'yesno'; i++){
    for (let k = 0; k < 100 && E.mouse.current !== 'yesno'; k++) await step1();
    if (E.mouse.current !== 'yesno') await click(160, 100);
  }
  if (E.mouse.current !== 'yesno') throw new Error('mouse: no load requester (mode ' + E.mouse.current + ')');
  for (let i = 0; i < 60; i++) await step1();
  // the pathway's unsaved start fields, at the load requester (as play.js's
  // setUnsaved and tests/emu: LoadGame decodes only its blocks over G)
  if (seed) for (const [k, v] of Object.entries(seed.unsaved || {})){
    if (!(k in G)) throw new Error('unknown unsaved field ' + k);
    G[k] = (v << 16) >> 16;
  }
  const y = seed ? 141 : 151;
  { const [ox, oy] = off(); E.input.inject({px: ox + 160, py: oy + y}); }
  for (let i = 0; i < 30; i++) await step1();
  await click(160, y);
  for (let i = 0; i < 600 && E.mouse.current === 'yesno'; i++) await step1();
  for (let i = 0; i < 2000 && !G.MapActive; i++) await step1();
  const sess = {
    E, G, liveTasks, stackDepth: () => 0, step1,
    screenKey: () => String(E.mouse.current) + '|' + G.CurrMapLoc + '|' + G.InScene,
    describe: () => `mouse mode ${E.mouse.current}, CurrMapLoc ${G.CurrMapLoc}, InScene ${G.InScene}, GamePaused ${G.GamePaused}`,
    paused: () => G.PauseClock === 1,
    close(){},
  };
  const loaded = !seed ? null : !store.reads ? 'the seed save was never read (the YES click missed?)' : loadedCheck(G, seed);
  return {sess, loaded, kind: () => String(E.mouse.current)};
}
async function mouseAction(c, R, sess){
  const {E, G} = sess, inj = o => E.input.inject(o);
  const cur = E.screen && E.screen.current;
  const ox = cur && cur.x !== undefined ? cur.x : 32, oy = cur && cur.y !== undefined ? cur.y : 44;
  const clickAt = async (x, y, b = 'left', hold = R.int(1, 8)) => {
    inj({px: x, py: y}); await c.step(R.int(1, 4));
    inj({[b]: true}); await c.step(hold); inj({[b]: false}); await c.step(R.int(1, 15));
  };
  if (c.pausedSince !== null && E.clock.frame - c.pausedSince > 600){
    c.act('left click (resume)'); await clickAt(R.int(0, 383), R.int(0, 271), 'left', 3); await c.step(30); return;
  }
  const a = R.w([[20, 'move'], [10, 'walk'], [22, 'left'], [4, 'right'], [5, 'drag'], [3, 'wheel'], [24, 'aim'],
    [5, 'idle'], [1, 'pause'], [1, 'fsexit'], [5, 'stick']]);
  switch (a){
  case 'move': { const x = R.int(0, 383), y = R.int(0, 271); c.act(`move ${x},${y}`); inj({px: x, py: y}); await c.step(R.int(1, 30)); break; }
  case 'walk': { const n = R.int(10, 60), dx = R.int(-6, 6), dy = R.int(-6, 6); c.act(`walk ${dx},${dy} x${n}`);
    for (let i = 0; i < n; i++){ inj({dx, dy}); await c.step(1); } break; }
  case 'left': { const x = R.int(0, 383), y = R.int(0, 271); c.act(`left ${x},${y}`); await clickAt(x, y); break; }
  case 'right': { const x = R.int(0, 383), y = R.int(0, 271); c.act(`right ${x},${y}`); await clickAt(x, y, 'right'); break; }
  case 'drag': { const n = R.int(10, 100), dx = R.int(-4, 4), dy = R.int(-4, 4); c.act(`drag ${dx},${dy} x${n}`);
    inj({left: true}); for (let i = 0; i < n; i++){ inj({dx, dy}); await c.step(1); } inj({left: false}); await c.step(R.int(1, 10)); break; }
  case 'wheel': { const w = R.pick([-3, -2, -1, 1, 2, 3]); c.act(`wheel ${w}`); inj({wheel: w}); await c.step(R.int(1, 20)); break; }
  case 'idle': { const n = R.int(20, 600); c.act(`idle ${n}`); await c.step(n); break; }
  case 'pause': { c.act('pause tap'); inj({pause: true}); await c.step(1); inj({pause: false}); await c.step(R.int(30, 300)); break; }
  case 'fsexit': { c.act('fullscreen exit'); inj({fsExit: true}); await c.step(R.int(30, 300)); break; }
  case 'stick': { const d = R.pick(DIRS8), n = R.int(1, 60); c.act(`stick ${d} ${n}`); inj({dirs: d}); await c.step(n); inj({dirs: 0}); break; }
  case 'aim': {
    // a click aimed at what the mode shows: a menu line, a map place, YES/NO
    const m = E.mouse.current, s = E.mouse.state || {};
    if (m === 'menu' && Array.isArray(s.items) && s.items.some(Boolean)){
      const lines = s.items.filter(Boolean), r = R.pick(lines);
      const x = ox + R.int(40, 200), y = oy + ((r.y0 + r.y1) >> 1);
      c.act(`menu line ${s.items.indexOf(r)} at ${x},${y}`); await clickAt(x, y);
    } else if (m === 'map' && G.MapLocs){
      // a place in view (else any place: the pointer is clamped to the edge, the map scrolls)
      const all = [...Array(39).keys()], at = i => { const L = G.MapLocs[i];
        return [L.x + G.MapX + ((L.x1 - L.x) >> 1), L.y + G.MapY + ((L.y1 - L.y) >> 1)]; };
      const seen = all.filter(i => { const [x, y] = at(i); return x >= 0 && x < 320 && y >= 0 && y < 200; });
      const i = R.f() < 0.8 && seen.length ? R.pick(seen) : R.pick(all);
      const x = ox + at(i)[0], y = oy + at(i)[1];
      c.act(`map place ${i} at ${x},${y}`);
      inj({px: x, py: y}); await c.step(R.int(30, 200));
      inj({left: true}); await c.step(3); inj({left: false}); await c.step(R.int(5, 30));
    } else if (m === 'yesno'){
      const y = oy + R.pick([141, 151]); c.act(`yes/no at ${y}`); inj({px: ox + 160, py: y}); await c.step(30); await clickAt(ox + 160, y);
    } else { const x = R.int(0, 383), y = R.int(0, 271); c.act(`left ${x},${y} (mode ${m})`); await clickAt(x, y); }
    break;
  }
  }
}

// ---- repros: what the fuzzing found, as short deterministic runs ----------------------
// Each returns a list of failures (empty = the port does what the original
// did). They stay in the suite until the port is fixed.
const REPROS = {
  // A map message (fatigue, the mayor's alert, the woke-up text) while the
  // arrow is over no place: MapTarget is 39 (NUMLOCS), MapMessage draws the
  // location box, DrawLocBox reads MapLocs[39].name. The original reads
  // past the table (D_21FCE + 39 * 18 = D_2228C, the distance table: a
  // garbage name pointer) and goes on; the port must not throw.
  async 'map-message-off-place'(){
    const p = await play.boot({answer: null, freeze: false});
    p.setSave(story.encode(p.template(), {DDay: 10, DHour: 15, game_minutes: 50, CurrMapLoc: 31, Fatigue: 17}, []));
    await p.yes();
    await p.mapReady();
    for (const d of ['left', 'left', 'up', 'up', 'right', 'down', 'down', 'down']){
      if (p.G.MapTarget === 39) break;
      await p.hold(d, 8); await p.step(5);
    }
    if (p.G.MapTarget !== 39) return ['set-up: the arrow did not leave the places'];
    // the hour turns (Tire: Fatigue 18 > 17): "I was starting to feel a bit tired."
    try { await p.step(6000); } catch (e) { return [`exception: ${e.name}: ${e.message} (${String(e.stack).split('\n')[1].trim()})`]; }
    return p.transcript.some(x => x.kind === 'map_message' && /bit tired/.test(x.message)) ? [] : ['the fatigue message did not come'];
  },
  // The hospital escape, caught: hosp.c calls WTextBox(text, 7) with no
  // third argument; WTextBox stores its flag word (14(A5)) in SmallBox.
  // In the original that word is HospGame's local -6(A5), which holds 2
  // (MOVE.W #2,-6(A5) before the loop): SmallBox 2, the small box
  // (ScreenPrint's TST.W D_29A62). The port passes nothing: undefined.
  async 'hosp-caught-smallbox'(){
    const pathways = require('../pathways.js');
    const seen = [];
    const boot = play.boot;
    play.boot = async opt => {
      const p = await boot(opt);
      const wb = p.C.WaitButton;
      p.C.WaitButton = function(...a){ if (p.stack.some(e => e.name === 'HospGame')) seen.push(p.G.SmallBox); return wb.apply(this, a); };
      return p;
    };
    let r;
    try { r = await pathways.run('game/escape/*30/0/0/caught', {out: path.join(OUT, 'repro', 'hosp-caught-smallbox')}); }
    finally { play.boot = boot; }
    if (!seen.length) return [`set-up: no text box in the hospital game (pathway ${r && r.status}: ${r && r.reason})`];
    return seen.every(v => v === 2) ? [] : [`G.SmallBox at the caught text box is ${seen.map(String).join(', ')} (the original: 2, the small box)`];
  },
  // Mouse play: the pause line (P, or leaving fullscreen) while a text
  // waits for the button outside a FlipAniDisplay loop (a phone line here;
  // also a war game's WTextBox, found by mouse:default/1-20A:1). The
  // ClockVBI latches GamePaused = 1; only PauseGame (from FlipAniDisplay)
  // or the war loop clears it, and neither runs while WaitButton waits. The
  // mouse adapter used to take G.GamePaused === 1 as "the pause screen is
  // shown" (dropping every press as fire, turning left presses into the
  // pause line), so with the mouse alone the port could never leave it. In
  // the original the pause button only latched GamePaused and the fire
  // button still ended the text; the adapter now takes GamePaused &&
  // PauseClock (PauseGame / CheckTilePause waiting) as the pause screen.
  async 'mouse-pause-in-text'(){
    const g = H({mouse: true, main: false});
    const {E, G, C} = g;
    storage(g.ctx, null);
    let error = null, inWait = 0, waits = 0;
    const wb = C.WaitButton;
    C.WaitButton = async function(...a){ inWait++; waits++; try { return await wb.apply(this, a); } finally { inWait--; } };
    let phone = 0;
    const pc = C.PhoneCall;
    C.PhoneCall = async function(...a){ phone++; try { return await pc.apply(this, a); } finally { phone--; } };
    C.main(1, ['dshell']).catch(e => { if (!(e && e.constructor && e.constructor.name === 'GameExit')) error = e; });
    const step = async n => { for (let i = 0; i < n; i++){ await E.clock.step(1); if (error) throw error; } };
    const OX = 32, OY = 44;
    const click = async (x, y, b = 'left') => { E.input.inject({px: OX + x, py: OY + y, [b]: true}); await step(3); E.input.inject({[b]: false}); await step(1); };
    for (let i = 0; i < 40 && E.mouse.current !== 'yesno'; i++){ await step(100); if (E.mouse.current !== 'yesno') await click(160, 100); }
    await step(60); E.input.inject({px: OX + 160, py: OY + 151}); await step(30); await click(160, 151);
    for (let k = 0; k < 60 && E.mouse.current !== 'menu'; k++){ await step(100); if (E.mouse.current !== 'menu') await click(8, 8); }
    if (E.mouse.current !== 'menu') return ['set-up: no menu (mode ' + E.mouse.current + ')'];
    await step(20);
    const line = E.mouse.state.items[1];       // the door menu: Go to Map, Make a Call, ...
    await click(100, (line.y0 + line.y1) >> 1);
    // the phone book: fire on the number under the arrow (the stick's fire button)
    for (let k = 0; k < 600 && E.mouse.current !== 'phone'; k++) await step(1);
    await step(30);
    E.input.inject({fire: true}); await step(8); E.input.inject({fire: false});
    for (let k = 0; k < 3000 && !(phone && inWait); k++) await step(1);
    if (!(phone && inWait)) return ['set-up: no phone line waiting (mode ' + E.mouse.current + ')'];
    // the control: a left click ends a line (the next one waits)
    const c0 = waits;
    await click(150, 100);
    for (let k = 0; k < 400 && !(waits > c0 && inWait); k++) await step(1);
    if (!(waits > c0 && inWait)) return ['set-up: a left click did not bring the next phone line'];
    // a pause tap while the line waits, then left clicks (resume, then fire)
    const w0 = waits;
    E.input.inject({pause: true}); await step(2); E.input.inject({pause: false}); await step(60);
    for (let k = 0; k < 6; k++){ await click(150, 100); await step(120); }
    if (waits === w0 && inWait) return [`stuck: after a pause tap and 6 left clicks the phone line still waits (GamePaused ${G.GamePaused}, PauseClock ${G.PauseClock}, mode ${E.mouse.current})`];
    return [];
  },
};

// ---- one task -------------------------------------------------------------------------
async function runRepro(name){
  const t0 = Date.now();
  const res = {task: name, mode: 'repro', status: 'pass', failures: [], findings: [], seconds: 0};
  const fn = REPROS[name.slice('repro:'.length)];
  if (!fn){ res.status = 'error'; res.failures.push('no repro ' + name); return res; }
  try { res.failures = await fn(); } catch (e) { res.failures = [`exception: ${e.name}: ${e.message}`]; res.stack = String(e.stack).split('\n').slice(0, 8); }
  if (res.failures.length) res.status = 'fail';
  res.seconds = Math.round((Date.now() - t0) / 100) / 10;
  return res;
}
function parseTask(name){
  const parts = name.split(':');
  if (parts[0] === 'marathon') return {mode: parts[1], seedId: 'new', n: +parts[2], marathon: true};
  if (parts.length < 3 || !['keys', 'mouse'].includes(parts[0])) throw new Error('no task ' + name);
  return {mode: parts[0], seedId: parts.slice(1, -1).join(':'), n: +parts[parts.length - 1]};
}
async function runTask(name, o){
  if (name.startsWith('repro:')) return runRepro(name);
  const t = parseTask(name);
  if (t.marathon) return runMarathon(name, t, o);
  const seed = t.seedId === 'new' ? null : seedById(t.seedId);
  if (t.seedId !== 'new' && !seed) return {task: name, status: 'error', failures: ['no such seed: ' + t.seedId], findings: [], seconds: 0};
  return runSession(name, t.mode, seed, o.frames, {hang: o.hang, mem: o.mem});
}
// A marathon: one worker plays session after session (fresh game contexts;
// a new game, then seeds spread over the story), `--marathon` frames in
// all, the heap after a gc at the end of every session. A heap that keeps
// growing over the sessions (the contexts of the finished games are not
// freed) or inside one (the session's own check) is a failure. What the
// sessions themselves found is listed once per kind.
async function runMarathon(name, t, o){
  const t0 = Date.now(), ss = seeds();
  const res = {task: name, mode: t.mode, seed: 'many', frames: o.marathon, status: 'pass', failures: [], findings: [], seconds: 0,
    sessions: [], played: 0};
  const per = Math.min(Math.max(o.frames * 2, Math.floor(o.marathon / 4)), o.marathon);
  const sig = m => m.replace(/^\[\d+\] /, '').replace(/-?\d+/g, 'N');
  const seen = new Set(), heap = [];
  for (let k = 0; res.played < o.marathon; k++){
    const seed = k === 0 || !ss.length ? null : ss[(k * 389) % ss.length];
    const r = await runSession(`${name}#${k}`, t.mode, seed, per, {hang: o.hang, mem: o.mem});
    res.played += r.played || 0;
    if (typeof global.gc === 'function'){ global.gc(); heap.push([res.played, Math.round(process.memoryUsage().heapUsed / 1048576)]); }
    res.sessions.push({session: r.task, seed: r.seed && r.seed.id || r.seed, status: r.status, played: r.played, ended: !!r.ended,
      failures: r.failures.slice(0, 3), heap: r.stats && r.stats.heap});
    for (const f of r.failures){ const g = sig(f); if (!seen.has(g)){ seen.add(g); res.failures.push(`${r.task}: ${f}`); } }
    if (!r.played) break;               // a session that cannot even start: stop
  }
  res.heap = heap;
  if (heap.length >= 4){
    const base = Math.min(heap[1][1], heap[2][1]), end = heap[heap.length - 1][1];
    // (each finished game context stays reachable: tests/game_harness.js
    // compiles the same sources under the same filenames into every new vm
    // context, and V8's compilation cache keeps the old contexts alive.
    // Checked: closing every MessageChannel changes nothing; a context that
    // only loads the units (main: false, nothing played) is retained the
    // same way; the same units under a distinct filename per context are
    // all collected. A host/harness cost of a few MB per session, not the
    // game's; the browser runs one context)
    if (end - base > o.mem / 2) res.findings.push(`memory across sessions: heap after gc ${base} MB -> ${end} MB over ${heap.length} sessions (${JSON.stringify(heap)}) - finished contexts retained (harness: vm compilation cache)`);
  }
  if (res.failures.length) res.status = 'fail';
  res.seconds = Math.round((Date.now() - t0) / 100) / 10;
  return res;
}
async function runSession(name, mode, seed, frames, opt){
  const t = {mode};
  const res = {task: name, mode, seed: seed ? {id: seed.id, DDay: seed.DDay, DHour: seed.DHour, CurrMapLoc: seed.CurrMapLoc} : 'new',
    frames, status: 'pass', failures: [], findings: [], seconds: 0};
  const t0 = Date.now();
  const rejections = [];
  const onRej = e => rejections.push(e);
  process.on('unhandledRejection', onRej);
  let c = null, s = null;
  try {
    s = await (t.mode === 'keys' ? keysSession : mouseSession)(name, seed, frames, opt);
    c = new Checker(name, s.sess, opt);
    if (s.loaded) c.fail(s.loaded);
    const R = rngFor(name);
    const action = t.mode === 'keys' ? keysAction : mouseAction;
    const start = s.sess.E.clock.frame, memEvery = Math.max(CHECK, Math.floor(frames / 10));
    let nextMem = start;
    c.heap();
    if (c.fatal) throw new Halt();
    while (s.sess.E.clock.frame - start < frames){
      await action(c, R, s.sess);
      if (rejections.length) c.fail('unhandled rejection: ' + String(rejections[0] && rejections[0].stack || rejections[0]).split('\n').slice(0, 4).join(' | '));
      if (c.fatal) throw new Halt();
      if (s.sess.E.clock.frame >= nextMem){ c.heap(); nextMem += memEvery; }
      for (const e of (s.sess.entries ? s.sess.entries() : [])) c.stats.entries[e] = (c.stats.entries[e] || 0) + 1;
      c.stats.modes[s.kind()] = (c.stats.modes[s.kind()] || 0) + 1;
    }
    c.heap();
    c.memoryVerdict();
  } catch (e) {
    if (!(e instanceof Halt)){
      const where = c ? c.sess.describe() : 'boot';
      (c ? c.failures : res.failures).push(`exception: ${e && e.name}: ${e && e.message} (on ${where})`);
      res.stack = String(e && e.stack).split('\n').slice(0, 10);
    } else if (e.why === 'ended') res.ended = true;
  } finally {
    process.removeListener('unhandledRejection', onRej);
  }
  if (c){
    res.failures.push(...c.failures);
    res.findings = c.findings;
    res.actions = c.actions;
    res.played = c.sess.E.clock.frame - c.frame0;
    res.end = {screen: c.sess.describe(), DDay: c.sess.G.DDay, DHour: c.sess.G.DHour, game_minutes: c.sess.G.game_minutes,
      CurrMapLoc: c.sess.G.CurrMapLoc, WinLoseFlag: c.sess.G.WinLoseFlag};
    const st = c.stats;
    res.stats = {checks: st.checks, screens: st.screens, modes: st.modes, entries: st.entries, places: [...st.places].sort((a, b) => a - b),
      days: [...st.days].sort((a, b) => a - b), heap: st.heap, maxTasks: st.maxTasks, maxStack: st.maxStack,
      ended: st.endedAt !== null ? {frame: st.endedAt, WinLoseFlag: st.winLose} : null};
    try { c.sess.close && c.sess.close(); } catch (e) { /* nothing */ }
  }
  if (res.failures.length) res.status = 'fail';
  res.seconds = Math.round((Date.now() - t0) / 100) / 10;
  return res;
}

// ---- tasks, workers ----------------------------------------------------------------------
function smokeTasks(){
  const ss = seeds(), t = ['keys:new:1', 'mouse:new:1', ...Object.keys(REPROS).map(r => 'repro:' + r)];
  const byDay = d => ss.filter(s => s.DDay === d);
  for (const d of [14, 11, 8, 6, 3, 0]){ const l = byDay(d); if (l.length){ const s = l[Math.floor(l.length / 2)]; t.push(`keys:${s.id}:1`, `mouse:${s.id}:1`); } }
  return t;
}
function allTasks(){
  const t = [];
  for (const s of seeds()) t.push(`keys:${s.id}:1`, `mouse:${s.id}:1`);
  for (let n = 1; n <= 8; n++) t.push(`keys:new:${n}`, `mouse:new:${n}`);
  t.push('marathon:keys:1', 'marathon:mouse:1');
  for (const r of Object.keys(REPROS)) t.push('repro:' + r);
  return t;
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
const fileName = n => n.replace(/[\/*:]/g, '_');

async function main(){
  const a = args(process.argv.slice(2));
  const o = {frames: +(a.frames || (a.all ? 40000 : 20000)), marathon: +(a.marathon || 1000000),
    hang: +(a.hang || 15000), mem: +(a.mem || 16)};
  if (a.worker){
    IN_WORKER = true;
    process.on('message', async m => {
      if (m.task){ const r = await runTask(m.task, m.o); process.send({result: r}); }
      else if (m.quit) process.exit(0);
    });
    process.send({ready: true});
    return;
  }
  if (a.list){ for (const t of allTasks()) console.log(t); return; }
  const tasks = a._.length ? a._ : a.all ? allTasks() : smokeTasks();
  const run = a.out || (a.all ? 'all' : a._.length ? 'single' : 'default');
  const dir = path.join(OUT, run);
  fs.rmSync(path.join(dir, 'tasks'), {recursive: true, force: true});
  fs.mkdirSync(path.join(dir, 'tasks'), {recursive: true});
  const jobs = Math.max(1, Math.min(47, +(a.jobs || process.env.PLAY_JOBS || 24), tasks.length));
  if (!a.quiet) console.log(`fuzz: ${tasks.length} tasks, ${o.frames} frames each (marathons ${o.marathon}), ${jobs} workers -> ${dir}`);
  const results = [];
  const t0 = Date.now();
  let next = 0, deadStarts = 0;
  const limit = task => (+(a.timeout || 0)) * 1000 || (Math.ceil((task.startsWith('marathon') ? o.marathon : o.frames) / 250) + 180) * 1000;
  await new Promise(done => {
    let live = 0;
    const start = () => {
      if (next >= tasks.length && live === 0) return done();
      if (next >= tasks.length) return;
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], execArgv: ['--expose-gc']});
      let cur = null, timer = null, recent = [];
      const report = r => {
        results.push(r);
        if (!a.quiet) console.log(`${r.status.padEnd(7)} ${r.task} (${r.seconds}s${r.ended ? ', ended' : ''})${r.failures.length ? ': ' + r.failures[0].slice(0, 200) : ''}`);
        if (r.status !== 'pass') fs.writeFileSync(path.join(dir, 'tasks', fileName(r.task) + '.json'), JSON.stringify(r, null, 1));
      };
      const give = () => {
        if (next >= tasks.length){ w.send({quit: true}); return; }
        cur = tasks[next++];
        clearTimeout(timer);
        const ms = limit(cur);
        timer = setTimeout(() => {
          report({task: cur, status: 'timeout', failures: [`no result in ${ms / 1000}s (a synchronous lock-up, or far too slow; last: ${recent[recent.length - 1] || 'nothing'})`], findings: [], seconds: ms / 1000, actions: recent});
          cur = null; w.kill('SIGKILL');
        }, ms);
        recent = [];
        w.send({task: cur, o});
      };
      w.on('message', m => {
        if (m.ready){ w.wasReady = true; return give(); }
        if (m.progress){ recent.push(m.progress); if (recent.length > 30) recent.shift(); return; }
        if (m.result){ clearTimeout(timer); report(m.result); cur = null; give(); }
      });
      w.on('exit', code => {
        clearTimeout(timer);
        if (cur) report({task: cur, status: 'error', failures: [`the worker died (exit ${code})`], findings: [], seconds: 0});
        cur = null;
        // a worker that dies before it is ready would be forked again for ever
        if (!w.wasReady && ++deadStarts > 5) next = tasks.length;
        live--;
        start();
      });
    };
    for (let i = 0; i < jobs; i++) start();
  });
  // every task must have a result: one that never ran is not a pass
  { const got = new Set(results.map(r => r.task));
    for (const t of tasks) if (!got.has(t)) results.push({task: t, status: 'error', failures: ['no result (never ran: workers could not start)'], findings: [], seconds: 0}); }
  results.sort((x, y) => tasks.indexOf(x.task) - tasks.indexOf(y.task));
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
  const sig = m => m.replace(/^\[\d+\] /, '').replace(/"[^"]*"|\([^)]*\)/g, '(…)').replace(/-?\d+/g, 'N').slice(0, 160);
  const groups = {}, fgroups = {};
  for (const r of results){
    for (const f of new Set(r.failures.map(sig))) (groups[f] = groups[f] || []).push(r.task);
    for (const f of new Set((r.findings || []).map(sig))) (fgroups[f] = fgroups[f] || []).push(r.task);
  }
  // coverage: what the runs went through
  const cov = {frames: 0, ended: 0, screens: {}, modes: {}, entries: {}, places: new Set(), days: new Set(), maxHeap: 0, maxTasks: 0, maxStack: 0};
  for (const r of results){
    cov.frames += r.played || 0;
    if (r.ended) cov.ended++;
    const st = r.stats; if (!st) continue;
    for (const [k, v] of Object.entries(st.screens)) cov.screens[k] = (cov.screens[k] || 0) + v;
    for (const [k, v] of Object.entries(st.modes)) cov.modes[k] = (cov.modes[k] || 0) + v;
    for (const k of Object.keys(st.entries)) cov.entries[k] = (cov.entries[k] || 0) + 1;
    for (const p of st.places) cov.places.add(p);
    for (const d of st.days) cov.days.add(d);
    cov.maxHeap = Math.max(cov.maxHeap, ...st.heap.map(x => x[1]), 0);
    cov.maxTasks = Math.max(cov.maxTasks, st.maxTasks); cov.maxStack = Math.max(cov.maxStack, st.maxStack);
  }
  cov.places = [...cov.places].sort((x, y) => x - y); cov.days = [...cov.days].sort((x, y) => x - y);
  const summary = {run, tasks: tasks.length, seconds: Math.round((Date.now() - t0) / 1000), options: o, counts, coverage: cov,
    failures: Object.entries(groups).sort((x, y) => y[1].length - x[1].length).map(([signature, ids]) => ({signature, count: ids.length, ids})),
    findings: Object.entries(fgroups).sort((x, y) => y[1].length - x[1].length).map(([signature, ids]) => ({signature, count: ids.length, ids}))};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run, options: o, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  const txt = [`fuzz ${run}: ${tasks.length} tasks in ${summary.seconds}s, ${cov.frames} frames played, ${cov.ended} reached an ending`,
    'counts ' + JSON.stringify(counts),
    `places ${cov.places.length}/39, days ${JSON.stringify(cov.days)}, max heap ${cov.maxHeap} MB, max clock tasks ${cov.maxTasks}, max stack ${cov.maxStack}`,
    'screens (checks) ' + JSON.stringify(cov.screens), 'mouse modes (actions) ' + JSON.stringify(cov.modes),
    'entries (tasks) ' + JSON.stringify(cov.entries), '', 'failures:',
    ...summary.failures.map(g => `${String(g.count).padStart(4)}  ${g.signature}\n        ${g.ids.slice(0, 6).join(' ')}${g.ids.length > 6 ? ' ...' : ''}`),
    '', 'findings:', ...summary.findings.map(g => `${String(g.count).padStart(4)}  ${g.signature}\n        ${g.ids.slice(0, 6).join(' ')}${g.ids.length > 6 ? ' ...' : ''}`)];
  fs.writeFileSync(path.join(dir, 'summary.txt'), txt.join('\n') + '\n');
  if (!a.quiet) console.log(txt.join('\n'));
  const bad = results.filter(r => r.status !== 'pass').length;
  console.log(`fuzz: ${results.length - bad}/${results.length} passed`);
  process.exit(bad ? 1 : 0);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
module.exports = {runTask, allTasks, smokeTasks, seeds, parseTask};
