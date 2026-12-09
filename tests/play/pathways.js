#!/usr/bin/env node
'use strict';
// tests/play/pathways.js - one story pathway (build/story/pathways.json) played
// through the JS port end to end, and compared with what the ORIGINAL game
// did in the emulator (build/emutest: its end save and screen transcript)
// and with the story oracle's expectation. Port of tests/emu/pathways.py.
//
//   node tests/play/pathways.js run ID [--out DIR] [--seed original|encode] [--quiet]
//   node tests/play/pathways.js list [--kind K]
//
// A run:
//   1. the start save: the original run's seed.ICFTD (coverage.json's dir;
//      read from build/emutest, never copied into webport), or with
//      --seed encode (or when there is none) tools/story's encoding of the
//      seed over the port's own blocks at the load requester; both are made
//      and their story fields compared (seed_vs_original). Unsaved start
//      fields are set at the load requester; YES.
//   2. the entry: the route's map trips (or a fire on the current place)
//      for entry 'map', nothing for 'auto';
//   3. each input through its driver (tests/play/drivers); action games are
//      forced as tests/emu/games.py did;
//   4. the end: to the town map, the save sign, YES, the save the game wrote
//      (end.ICFTD); or, for an ending, WinLoseFlag and the ending's text;
//   5. compared with (a) the original's end.ICFTD field by field and its
//      transcript, (b) the oracle (expected final state, effects, segment).
// Output: DIR/result.json, seed.ICFTD, end.ICFTD, log.txt (DIR defaults to
// build/webport/play/single/<id with / as _>).
//
// Status: pass; fail (the port differs from the original, or the oracle
// check fails where the original passed, or the harness could not drive
// it); as-original (the oracle's check fails exactly as it did for the
// original: same end save); skip (as pathways.py: unreachable, the
// oracle's model errors, or an input no driver handles); error (a harness
// exception - see the traceback).
const fs = require('fs'), path = require('path');
const play = require('./play.js');
const story = require('./story.js');
const drivers = require('./drivers/index.js').load();

const OUT_ROOT = path.join(story.OUT, 'play');
const PEEKABLE = ['WinLoseFlag', 'BulletinShown', 'NextBulletinHour', 'FlightTaken', 'StreetBattle', 'ShowdownFight',
  'FightLevel', 'MayorAlert', 'WEvidence', 'UniversalFlag', 'section_index', 'LabBattleWon', 'BattleDone'];
const {norm} = play;

class Fail extends Error { constructor(m){ super(m); this.name = 'Fail'; } }
class Skip extends Error { constructor(m){ super(m); this.name = 'Skip'; } }

const dirName = id => id.replace(/\//g, '_');

function skipReason(p){
  if (!p.reachable) return 'unreachable from a new game (story oracle)';
  if (p.expected && p.expected.error) return "the oracle's model stops with an error: " + p.expected.error;
  for (const i of p.inputs || []){
    if (i.decision === 'game' && play.isSecondHalf(i.game, i.outcome)) continue;
    const r = drivers.skipReason(i);
    if (r) return r;
  }
  return null;
}

// ending.c's EndingTexts, read from the source (as pathways.py does)
let ENDINGS = null;
function endingTexts(){
  if (!ENDINGS){
    const src = fs.readFileSync(path.join(story.ROOT, 'src', 'c', 'ending.c'), 'latin1');
    let body = src.slice(src.indexOf('char *EndingTexts[3]'));
    body = body.slice(0, body.indexOf('};'));
    ENDINGS = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  }
  return ENDINGS;
}

// ---- the original's transcript against the port's -------------------------
// The original's transcript, reduced to what the game showed: no disk
// requesters, no text box read while its text was still being typed (OCR
// of the border: "I   I", games.py _is_message), one entry per menu (the
// selections the harness passed through on its way are its own path, not
// the game's; the choice itself is checked by the end save)
const inkless = t => (t.items || t.lines || []).join(' ').replace(/\bI\b/g, '').replace(/[^A-Za-z0-9]/g, '').length < 4;
function reduce(tr){
  const out = [];
  let last = null;
  for (const t of tr || []){
    if (t.what === 'disk') continue;
    if ((t.kind === 'menu' || t.kind === 'narration' || t.kind === 'status') && inkless(t)) continue;
    const key = JSON.stringify([t.kind, t.lines, t.items, t.kind === 'menu' ? null : t.selected, t.place, t.message, t.what]);
    if (key === last) continue;
    last = key;
    out.push(t);
  }
  return out;
}
// '?' in an OCR'd line is ink the reader could not place: one character
const fuzzy = s => new RegExp(s.split('?').map(x => x.replace(/[.*+^${}()|[\]\\]/g, '\\$&')).join('.'));
const TEXTS = new Set(['narration', 'status', 'gametext', 'message', 'map_message', 'ending']);
function screenMatch(o, p){
  // the original's OCR read a waiting map message as a map with a message
  if (o.kind === 'map_message' || (o.kind === 'map' && o.message)){
    return p.kind === 'map_message' && (!o.message || fuzzy(norm(o.message)).test(norm(p.message)));
  }
  // ... and a one-pen text in the scene's box (a message) as a one-item
  // menu (games.py _is_message): the port knows it is a text
  // (any text box the OCR split into lines in the menu's pen)
  if (o.kind === 'menu' && TEXTS.has(p.kind))
    return (o.items || []).every(l => fuzzy(norm(l)).test(norm((p.lines || []).join(' '))));
  // a game's text, the ending's, a message: the original called them status
  if ((o.kind === 'narration' || o.kind === 'status') && TEXTS.has(p.kind)){
    const text = norm((p.lines || []).join(' '));
    return (o.lines || []).every(l => !norm(l) || fuzzy(norm(l)).test(text));
  }
  // ... and a one-item menu's line in the dark pen as narration
  if ((o.kind === 'narration' || o.kind === 'status') && p.kind === 'menu' && (p.items || []).length === 1)
    return (o.lines || []).every(l => fuzzy(norm(l)).test(norm(p.items[0])));
  if (o.kind !== p.kind) return false;
  switch (o.kind){
  case 'menu':
    return JSON.stringify((o.items || []).map(norm)) === JSON.stringify((p.items || []).map(norm));
  case 'narration': case 'status': {
    const text = norm((p.lines || []).join(' '));
    return (o.lines || []).every(l => !norm(l) || fuzzy(norm(l)).test(text));
  }
  case 'map':
    return (!o.place || norm(o.place) === norm(p.place)) && (!o.date || norm(o.date) === norm(p.date)) &&
      (!o.message || norm(o.message) === norm(p.message));
  case 'requester':
    return o.what === p.what && o.selected === p.selected;
  default:
    return true;
  }
}
// the transcript up to the run's final save (the save sign and what
// follows it are the harness's procedure, the same in every run)
function beforeEndSave(tr){
  let i = tr.length;
  while (i > 0 && !(tr[i - 1].kind === 'requester' && tr[i - 1].what === 'save')) i--;
  if (!i) return tr;
  while (i > 0 && tr[i - 1].kind === 'requester' && tr[i - 1].what === 'save') i--;
  return tr.slice(0, i);
}
// every screen the original showed must come up in the port, in order
function compareTranscripts(orig, port, endSave = true){
  if (endSave){ orig = beforeEndSave(orig || []); port = beforeEndSave(port || []); }
  const o = reduce(orig), pt = reduce(port);
  const missing = [];
  let j = 0;
  for (const t of o){
    // the original may have read one screen twice in two forms (a map
    // with its message, then the message): the last port screen matched
    // may match again
    let k = Math.max(0, j - ((t.kind === 'map_message' || t.message) ? 3 : 1));
    while (k < pt.length && !screenMatch(t, pt[k])) k++;
    if (k < pt.length){ j = k + 1; continue; }
    missing.push(t);
  }
  return missing.map(t => `${t.kind} ${t.items ? JSON.stringify(t.items) + ' sel ' + t.selected : JSON.stringify((t.lines || []).join(' / ').slice(0, 70))}`);
}

// ---- one run ------------------------------------------------------------------
async function run(id, opt = {}){
  const p = story.byId(id);
  const out = opt.out || path.join(OUT_ROOT, 'single', dirName(id));
  fs.mkdirSync(out, {recursive: true});
  const logLines = [];
  const log = m => { logLines.push(m); if (opt.verbose) console.log(m); };
  const t0 = Date.now();
  const result = {id, kind: p.kind, status: null, reason: ''};
  const cov = (story.coverage().pathways || {})[id] || null;
  result.original = cov ? {status: cov.status, reason: cov.reason || '', dir: cov.dir || null} : null;
  const origFile = f => cov && cov.dir && fs.existsSync(path.join(cov.dir, f)) ? path.join(cov.dir, f) : null;
  let player = null;
  try {
    const why = skipReason(p);
    if (why) throw new Skip(why);
    const exp = p.expected, pre = p.precondition, inputs = p.inputs || [];
    // 1. the start save, at the load requester
    const origSeed = origFile('seed.ICFTD') ? fs.readFileSync(origFile('seed.ICFTD')) : null;
    player = await play.boot({log, answer: null});
    const enc = story.seed(p, player.template());
    const useOrig = (opt.seed || 'original') === 'original' && origSeed;
    const seed = useOrig ? origSeed : enc.save;
    result.seed = useOrig ? 'original' : 'encoded';
    if (origSeed){
      const d = story.diff(enc.save, origSeed);
      result.seed_vs_original = d.diffs.length ? 'diff ' + d.diffs.join('; ') : 'same';
    }
    fs.writeFileSync(path.join(out, 'seed.ICFTD'), seed);
    player.setSave(seed);
    player.setUnsaved(enc.unsaved);
    await player.yes();
    // 2.-3. entry and inputs
    const route = [...(pre.route || [])];
    const ctx = {player, pathway: p, inputs, index: -1, route, gameNext: false, gameRun: null, Fail, Skip, log,
      notes: [],
      note(m){ this.notes.push(m); log('note: ' + m); },
      async next(kinds){
        for (;;){
          const s = await player.advance([...kinds, 'map']);
          if (s.kind === 'map' && !kinds.includes('map')){
            if (route.length){ await ctx.trip(route.shift()); continue; }
            throw new Fail(`on the map, expected ${kinds.join('/')}`);
          }
          return s;
        }
      },
      async trip(loc){
        await player.mapReady();
        if (loc === 'save'){ await player.save(); return; }
        const r = await player.travel(loc, {arrive: !ctx.gameNext});
        if (r.message) log(`trip to ${loc}: ${r.message}`);
      },
    };
    if (pre.entry === 'map'){
      const first = route.length ? route.shift() : pre.CurrMapLoc;
      ctx.gameNext = !!(inputs[0] && inputs[0].decision === 'game');
      await ctx.trip(first);
    }
    for (let k = 0; k < inputs.length; k++){
      const inp = inputs[k];
      ctx.index = k;
      ctx.gameRun = null;
      if (inp.decision === 'game'){
        const gr = play.gameRun(inputs, k);
        if (!gr.run.length) continue;                 // a second half, taken with the first
        ctx.gameRun = gr.run;
        k = gr.next - 1;
      }
      const nxt = inputs[k + 1];
      ctx.gameNext = !!(nxt && nxt.decision === 'game');
      log(`input ${ctx.index}: ${JSON.stringify(inp).slice(0, 200)}`);
      await drivers.handler(inp)(ctx, inp);
    }
    result.notes = ctx.notes;
    // 4. the end
    if (exp.end === 'ending'){
      await endCheck(player, p, result);
    } else {
      for (;;){
        const s = await ctx.next(['map']);
        if (route.length){ await ctx.trip(route.shift()); continue; }
        break;
      }
      await player.mapReady();
      const end = await player.save({snapshot: PEEKABLE});
      if (!end) throw new Fail('the game wrote no save');
      fs.writeFileSync(path.join(out, 'end.ICFTD'), end);
      if (player.postSaveTrips.length) result.post_save_trips = player.postSaveTrips;
      result.saves = player.saves;
      // the unsaved globals as the map came back after the save (where
      // pathways.py peeked them)
      const unsaved = player.saveSnapshot;
      // (b) the oracle
      const cmp = story.compare(p, end, {unsaved, transcript: player.transcript, game_lines: player.gameLines,
        printed: player.printed});
      result.oracle = cmp.bad;
      result.text = cmp.text;
      result.text_strict = cmp.strict;
      // (a) the original's end save
      const origEnd = origFile('end.ICFTD');
      if (origEnd){
        const d = story.diff(end, fs.readFileSync(origEnd));
        result.vs_original = d.diffs.length ? 'differs' : 'same';
        result.vs_original_diffs = d.diffs;
        result.minutes_vs_original = d.minutes;
      } else result.vs_original = 'n/a (no original end save)';
    }
    // (a) the original's transcript
    const origRes = origFile('result.json');
    if (origRes && cov.status === 'pass'){
      const o = JSON.parse(fs.readFileSync(origRes, 'utf8'));
      result.transcript_vs_original = compareTranscripts(o.transcript, player.transcript, p.expected.end !== 'ending');
    }
    decide(result);
  } catch (x){
    if (x instanceof Skip) Object.assign(result, {status: 'skip', reason: x.message});
    else if (x instanceof Fail) Object.assign(result, {status: 'fail', reason: x.message});
    else if (x instanceof play.Ended && p.expected && p.expected.end === 'ending'){
      try { await endCheck(player, p, result); decide(result); }
      catch (y){ Object.assign(result, {status: 'error', reason: `harness: ${y.name}: ${y.message}`, traceback: y.stack}); }
    } else if (x instanceof play.Ended)
      Object.assign(result, {status: 'fail', reason: `the game ended (WinLoseFlag ${x.flag}), expected ${p.expected.end}`});
    else if (x instanceof play.PlayError)
      Object.assign(result, {status: 'fail', reason: `play: ${x.message}`, traceback: x.stack});
    else Object.assign(result, {status: 'error', reason: `harness: ${x.name}: ${x.message}`, traceback: x.stack});
  }
  result.seconds = Math.round((Date.now() - t0) / 100) / 10;
  if (player){
    result.frames = player.frame;
    result.forced = player.forced;
    result.transcript = player.transcript;
    result.game_lines = player.gameLines;
    if (!result.notes) result.notes = [];
  }
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(out, 'log.txt'), logLines.join('\n') + '\n');
  result.dir = out;
  return result;
}

// pathways.py check_ending
async function endCheck(player, p, result){
  let want = p.expected.ending;
  if (want == null) want = ((p.expected.effects.unsaved || {}).WinLoseFlag || [0, null])[1];
  const bad = [];
  const r = await player.ending();
  if (r.flag !== want) bad.push(`WinLoseFlag ${r.flag}, expected ${want}`);
  if (r.flag >= 1 && r.flag <= 3){
    const full = norm(endingTexts()[r.flag - 1]), seen = norm(r.text || '');
    if (!(seen.includes(full.slice(0, 20)) || (seen.length >= 16 && full.includes(seen))))
      bad.push(`ending text ${JSON.stringify(full.slice(0, 30))} not seen (last: ${JSON.stringify(seen.slice(0, 60))})`);
  }
  result.oracle = bad;
  result.text = [];
  result.vs_original = 'n/a (an ending)';
}

function decide(r){
  const oracle = [...(r.oracle || []), ...(r.text || []).map(t => 'text: ' + t)];
  const tr = r.transcript_vs_original || [];
  if (r.vs_original === 'differs'){
    r.status = 'fail';
    r.reason = 'vs original: ' + r.vs_original_diffs.join('; ') + (r.saves > 1 && r.post_save_trips ? ' (after a save in the route: ' + r.post_save_trips[0] + ')' : '');
  } else if (oracle.length){
    // the same end save as the original's: the port does what the game did
    r.status = r.vs_original === 'same' ? 'as-original' : 'fail';
    r.reason = oracle.join('; ');
  } else if (tr.length){
    r.status = 'fail';
    r.reason = 'transcript: original screen not seen: ' + tr.slice(0, 3).join(' | ');
  } else { r.status = 'pass'; r.reason = ''; }
  // the original run failed where the port passes: a limit of the
  // emulator harness (OCR, timing), as long as the end saves agree
  if (r.status === 'pass' && r.original && r.original.status !== 'pass')
    r.original_note = `original-harness-limit: the original run was ${r.original.status} (${String(r.original.reason).slice(0, 120)})`;
}

// ---- the CLI ------------------------------------------------------------------
function args(argv){
  const a = {_: []};
  for (let i = 0; i < argv.length; i++){
    if (argv[i].startsWith('--')){
      const k = argv[i].slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
    } else a._.push(argv[i]);
  }
  return a;
}

// worker mode (sweep.js): {id, out, seed} in, the result summary out
function worker(){
  process.on('message', async m => {
    let r;
    try { r = await run(m.id, {out: m.out, seed: m.seed}); }
    catch (x){ r = {id: m.id, status: 'error', reason: 'harness: ' + x.message}; }
    const {transcript, game_lines, traceback, ...small} = r;
    process.send(small);
  });
  process.send({ready: true});
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker) return worker();
  const cmd = a._[0];
  if (cmd === 'list'){
    for (const p of story.load().pathways){
      if (a.kind && p.kind !== a.kind) continue;
      console.log(p.id, '|', skipReason(p) || 'run');
    }
    process.exit(0);
  }
  if (cmd === 'run'){
    const r = await run(a._[1], {out: a.out, seed: a.seed, verbose: !a.quiet});
    const {transcript, game_lines, ...small} = r;
    console.log(JSON.stringify(small, null, 1));
    process.exit(r.status === 'fail' || r.status === 'error' ? 1 : 0);
  }
  console.error('usage: pathways.js run ID [--out DIR] [--seed original|encode] | list [--kind K]');
  process.exit(2);
}

module.exports = {run, skipReason, compareTranscripts, OUT_ROOT, dirName};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
