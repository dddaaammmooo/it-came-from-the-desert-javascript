'use strict';
// tests/play/story.js - the story oracle (tools/story, tests/emu/pathways.py)
// from node, through tests/play/story_bridge.py (one python3 process per
// call, JSON on stdin/stdout, saves as base64). See story_bridge.py.
//
//   decode(buf)                         -> the saved story fields (state.decode)
//   seed(pathway, templateBuf)          -> {save: Buffer, unsaved: {...}}
//   compare(pathway, endBuf, {unsaved, transcript, game_lines, printed})
//                                       -> {bad: [...], text: [...], strict: [...]}
//   diff(portBuf, originalBuf)          -> {diffs: [...], minutes}
//   encode(templateBuf, fields, flags)  -> a synthesized save (Buffer)
//   load()                              -> build/story/pathways.json (cached)
const fs = require('fs'), path = require('path');
const {execFileSync} = require('child_process');

const {ORACLE: ROOT, CACHE: OUT, PORT} = require('../paths.js');   // ROOT: read-only ~/icftd; OUT: this port's .cache
const BRIDGE = path.join(__dirname, 'story_bridge.py');
const PATHWAYS = path.join(ROOT, 'build', 'story', 'pathways.json');
const COVERAGE = path.join(ROOT, 'build', 'emutest', 'coverage.json');

function call(req){
  const out = execFileSync('python3', [BRIDGE], {input: JSON.stringify(req), maxBuffer: 64 << 20});
  const res = JSON.parse(out.toString());
  if (res.error) throw new Error('story_bridge ' + req.op + ': ' + res.error + '\n' + (res.traceback || ''));
  return res;
}
const b64 = b => Buffer.from(b).toString('base64');

let DATA = null, COV = null;
function load(){
  if (!DATA) DATA = JSON.parse(fs.readFileSync(PATHWAYS, 'utf8'));
  return DATA;
}
// build/emutest/coverage.json: what the ORIGINAL game did per pathway id
// coverage.json was built from runs that predate the tests/emu fixes; the
// original's later reruns (per-case result.json, no results.json) win where
// they pass: build/emutest/runs/<run>/pathways/<case>/result.json
const RERUNS = (process.env.ICFTD_EMU_RERUNS || 'gfix1,ab-original').split(',').filter(Boolean);
function coverage(){
  if (COV) return COV;
  COV = fs.existsSync(COVERAGE) ? JSON.parse(fs.readFileSync(COVERAGE, 'utf8')) : {pathways: {}};
  COV.pathways = COV.pathways || {};
  for (const run of RERUNS){
    const dir = path.join(ROOT, 'build', 'emutest', 'runs', run, 'pathways');
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir).sort()){
      let r;
      try { r = JSON.parse(fs.readFileSync(path.join(dir, d, 'result.json'), 'utf8')); } catch (e) { continue; }
      const old = COV.pathways[r.id];
      if (!r.id || r.status !== 'pass' || (old && old.status === 'pass')) continue;
      COV.pathways[r.id] = {status: 'pass', reason: '', seconds: r.seconds, dir: path.join(dir, d), kind: r.kind,
        superseded: old ? {status: old.status, reason: old.reason, dir: old.dir} : null};
    }
  }
  // an id that failed (an emulator-harness flake: steering, a blank
  // screen) may have passed in another run of the original with the
  // same id: use that run (its end save is what the original did)
  const runs = path.join(ROOT, 'build', 'emutest', 'runs');
  if (fs.existsSync(runs)){
    for (const run of fs.readdirSync(runs).sort()){
      const dir = path.join(runs, run, 'pathways');
      if (!fs.existsSync(dir)) continue;
      for (const d of fs.readdirSync(dir).sort()){
        let r;
        try { r = JSON.parse(fs.readFileSync(path.join(dir, d, 'result.json'), 'utf8')); } catch (e) { continue; }
        const old = COV.pathways[r.id];
        if (!r.id || r.status !== 'pass' || !old || (old.status !== 'fail' && old.status !== 'timeout')) continue;
        if (!fs.existsSync(path.join(dir, d, 'end.ICFTD'))) continue;
        COV.pathways[r.id] = {status: 'pass', reason: '', seconds: r.seconds, dir: path.join(dir, d), kind: r.kind,
          superseded: {status: old.status, reason: old.reason, dir: old.dir}};
      }
    }
  }
  // an id the original never passed (emulator harness trouble, see
  // tests/emu/triage.json) borrows the passing run of a pathway with the
  // same precondition and inputs (minus 'how'): same start save, same stick
  const key = p => JSON.stringify([p.precondition, (p.inputs || []).map(i => { const {how, ...r} = i; return r; })]);
  const donors = new Map();
  for (const p of load().pathways){
    const c = COV.pathways[p.id];
    if (!c || c.status !== 'pass' || c.sibling || !c.dir || !fs.existsSync(path.join(c.dir, 'end.ICFTD'))) continue;
    if (!donors.has(key(p))) donors.set(key(p), {id: p.id, c});
  }
  for (const p of load().pathways){
    const old = COV.pathways[p.id];
    // keep what the original did run: only failed or timed-out runs borrow
    if (old && old.status !== 'fail' && old.status !== 'timeout') continue;
    const d = donors.get(key(p));
    if (!d) continue;
    COV.pathways[p.id] = {status: 'pass', reason: '', seconds: d.c.seconds, dir: d.c.dir, kind: p.kind, sibling: d.id,
      superseded: old ? {status: old.status, reason: old.reason, dir: old.dir} : null};
  }
  return COV;
}
function byId(id){
  const p = load().pathways.find(x => x.id === id);
  if (!p) throw new Error('no pathway ' + id);
  return p;
}

module.exports = {
  ROOT, OUT, PORT, load, coverage, byId,
  decode: buf => call({op: 'decode', save: b64(buf)}).fields,
  seed(p, template){
    const r = call({op: 'seed', pathway: p, template: b64(template)});
    return {save: Buffer.from(r.save, 'base64'), unsaved: r.unsaved};
  },
  compare: (p, end, o = {}) => call({op: 'compare', pathway: p, save: b64(end), unsaved: o.unsaved || {},
    transcript: o.transcript || [], game_lines: o.game_lines || [], printed: o.printed || []}),
  diff: (a, b) => call({op: 'diff', a: b64(a), b: b64(b)}),
  // a synthesized save: a new game with these story fields / flags set
  encode: (template, fields = {}, flags = []) =>
    Buffer.from(call({op: 'encode', template: b64(template), fields, flags}).save, 'base64'),
};
