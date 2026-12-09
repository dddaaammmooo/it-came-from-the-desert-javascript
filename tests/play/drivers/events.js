'use strict';
// tests/play/drivers/events.js - the "events" family: the pathway kinds
// event, flag, line, random, wells, bulletin and fatigue (scene event rules
// "if flag F goto B", each settable story flag, conditional lines '+n'
// shown/hidden, the day-8 random event, Dr Wells' menu and evidence, the
// June 15th bulletin, the fatigue map messages).
//
// As a driver it adds no decision handler: every input these pathways
// make (menu, door, wells, look, phone, sleep, random, game) is driven by
// the reference drivers (menu.js, look.js, phone.js, sleep.js, random.js,
// game.js) - registering one again would be an error (index.js).
//
// As a test it runs ALL pathways of these kinds through the port
// (tests/play/sweep.js, the original's seed saves) and checks, per
// pathway:
//   status     pass, or as-original (the oracle check fails exactly as the
//              original's did: the same end save); a skip only where the
//              oracle marks the pathway unreachable or its model errors
//   messages   every map message of the oracle's segment (bulletin, bit /
//              really tired, woke up, mayor's alert, nobody here) came up
//              on the port's town map with its text (the oracle's text
//              check reads lines and menus only, and the original's
//              transcript is compared only where the original passed)
//   hidden     a line the oracle says is hidden ('+n' failing) never
//              appeared on screen (the oracle checks shown lines only)
//   original   where the original run did not pass (a harness limit of
//              the emulator: OCR, a game it could not force), the screens
//              it did see before stopping still come up in the port, in
//              order (where its game could not be forced - GameError -
//              the text it clicked while waiting came from an unforced
//              game: left out, printed as info)
// Port bugs (the port differs from what the original game did) fail the
// test; KNOWN lists the ones found so far, with their evidence, so the
// report names them (--known-ok: they do not fail the test).
//
//   node tests/play/drivers/events.js [--out RUN] [--jobs J] [--reuse]
//        [--ids ID,..] [--seed original|encode] [--known-ok]
//   RUN defaults to 'events' (build/webport/play/events/); --reuse checks
//   an existing sweep's results without running it again.
const fs = require('fs'), path = require('path');

const KINDS = ['event', 'flag', 'line', 'random', 'wells', 'bulletin', 'fatigue'];

// the port's differences from the original found by this suite
const KNOWN = {};

// map messages by the oracle's segment "what": the whole text, as the
// reconstruction's source has it (src/c/wsave.c, src/c/map.c MapMessage;
// the original's OCR read the same texts) - not a prefix, so a cut-short
// message fails
const MESSAGES = {
  bulletin: 'Bulletin: Giant ants attack downtown Lizard Breath... inhabitants make last stand.',
  bit_tired: 'I was starting to feel a bit tired.',
  really_tired: 'I was really tired now and my body let me know it.',
  woke_up: "It felt good to be up and around again. The rest had done me some good, but I'd lost some time. " +
    'I needed to get back to work.',
  mayor_alert: "The mayor has called a general alert. It seems an ant ate his car and he's become a true believer.",
  nobody_here: null,          // NobodyHere: one of the DATA "nobody" texts (nobodyTexts())
};

module.exports = {family: 'events', handles: {}, KINDS, KNOWN, MESSAGES};
// (checkRun, nobodyTexts, hiddenTexts are added below, for probing the checks)

// the four "nobody here" messages, read from the reconstruction's source
// (src/c/locmenu.c, D_21F5C) - not the port's copy of them
function nobodyTexts(ROOT){
  const src = fs.readFileSync(path.join(ROOT, 'src', 'c', 'locmenu.c'), 'latin1');
  const i = src.indexOf("\"There's no one around.\"");
  if (i < 0) throw new Error('src/c/locmenu.c: the nobody-here messages not found');
  const body = src.slice(i, src.indexOf('}', i));
  const texts = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  if (texts.length !== 4) throw new Error('src/c/locmenu.c: ' + texts.length + ' nobody-here messages, expected 4');
  return texts;
}

// the text of each hidden line ('+n' failing) of these pathways: the
// oracle's segment leaves it out (tools/story/expect.py compact), so it is
// read here from desert.dat through tools/story (record, scene, branch
// index; the leading flag ops dropped as pathways.py _printable does).
// Returns {"record/scene/index": text}; a line that does not resolve to
// exactly one text is missing from the map (and fails the check).
function hiddenTexts(ROOT, pathways){
  const keys = new Set();
  for (const p of pathways)
    for (const e of (p.expected && p.expected.segment) || [])
      if (e.kind === 'line' && e.shown === false) keys.add(JSON.stringify([e.record, e.scene, e.index]));
  if (!keys.size) return {};
  const py = `
import json, sys, collections
sys.path.insert(0, ${JSON.stringify(ROOT)}); sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'tests', 'emu'))})
from tools.story import data
import pathways as pw
byname = collections.defaultdict(list)
for r in data.desert().records: byname[r["name"]].append(r)
out = {}
for rec, scene, index in json.load(sys.stdin):
    texts = set()
    for r in byname.get(rec, []):
        for sc in r["scenes"]:
            if sc["num"] == scene and 0 <= index < len(sc["branches"]):
                b = sc["branches"][index]
                texts.add(pw._printable(b["text"] if "move" in b else b["thought"]))
    if len(texts) == 1: out[json.dumps([rec, scene, index], separators=(",", ":"))] = texts.pop()
json.dump(out, sys.stdout)
`;
  const {execFileSync} = require('child_process');
  const res = JSON.parse(execFileSync('python3', ['-c', py], {input: JSON.stringify([...keys].map(k => JSON.parse(k))),
    maxBuffer: 64 << 20}).toString());
  const out = {};
  for (const [k, v] of Object.entries(res)){ const [rec, sc, ix] = JSON.parse(k); out[`${rec}/${sc}/${ix}`] = v; }
  return out;
}

// ---- the checks on one finished run ---------------------------------------
function checkRun(r, p, cov, norm, compareTranscripts, hidden = {}, stats = {}){
  const bad = [];
  const tr = r.transcript || [];
  const seg = (p.expected && p.expected.segment) || [];
  stats.hidden = stats.hidden || 0; stats.messages = stats.messages || 0; stats.origScreens = stats.origScreens || 0;
  if (r.status === 'skip'){
    // the original's emulator run must have skipped it as well
    if (cov && cov.status !== 'skip') bad.push(`skipped, but the original's run was ${cov.status}`);
    if (p.reachable && !(p.expected && p.expected.error))
      bad.push('skipped a reachable pathway: ' + r.reason);
    return bad;
  }
  if (r.status !== 'pass' && r.status !== 'as-original') bad.push(`${r.status}: ${r.reason}`);
  // every shown line printed whole (story_bridge compare's strict list;
  // decide() does not look at it)
  if ((r.text_strict || []).length) bad.push('text: ' + r.text_strict.slice(0, 3).join('; '));
  // a driver note: the port needed other input than the oracle's recipe
  // (stick taps, sleep pushes, a phone arrow) or a game run went
  // elsewhere - none is expected in these kinds
  if ((r.notes || []).length) bad.push('driver notes: ' + r.notes.slice(0, 3).join('; '));
  // map messages
  const msgs = tr.filter(t => t.kind === 'map_message').map(t => norm(t.message || (t.lines || []).join(' ')));
  let j = 0;
  for (const ev of seg){
    if (ev.kind !== 'map_message') continue;
    if (!MESSAGES[ev.what]){ bad.push(`map message ${ev.what}: no text known to the test`); continue; }
    stats.messages++;
    const wants = [].concat(MESSAGES[ev.what]).map(norm);
    let k = j;
    while (k < msgs.length && !wants.some(w => msgs[k].includes(w))) k++;
    if (k >= msgs.length) bad.push(`map message ${ev.what} not seen (port: ${JSON.stringify(msgs.slice(j))})`);
    else j = k + 1;
  }
  // hidden lines
  const seen = tr.filter(t => ['narration', 'status', 'menu', 'gametext', 'message'].includes(t.kind))
    .map(t => norm([...(t.lines || []), ...(t.items || [])].join(' '))).join(' ') + ' ' +
    (r.game_lines || []).map(norm).join(' ');
  const shownTexts = new Set(seg.filter(e => e.kind === 'line' && e.shown).map(e => e.text));
  // (the oracle's segment carries no text for a hidden line: it comes
  // from desert.dat, hiddenTexts(); a line shown elsewhere in the segment
  // with the same opening is not one the port may leave out)
  const shownHeads = new Set([...shownTexts].map(x => norm(x).slice(0, 24)));
  for (const ev of seg){
    if (ev.kind !== 'line' || ev.shown !== false) continue;
    const text = ev.text || hidden[`${ev.record}/${ev.scene}/${ev.index}`];
    if (!text){ bad.push(`hidden line ${ev.record}/${ev.scene}/${ev.index}: no text in desert.dat`); continue; }
    const t = norm(text).slice(0, 24);
    if (shownTexts.has(text) || shownHeads.has(t)) continue;
    if (t.length < 8){ bad.push(`hidden line ${ev.record}/${ev.scene}/${ev.index}: text too short to check`); continue; }
    stats.hidden++;
    if (seen.includes(t)) bad.push(`hidden line shown: ${JSON.stringify(text.slice(0, 40))}`);
  }
  // the screens of an original run that did not pass, up to where it stopped
  if (cov && cov.status !== 'pass' && cov.dir && fs.existsSync(path.join(cov.dir, 'result.json'))){
    const o = JSON.parse(fs.readFileSync(path.join(cov.dir, 'result.json'), 'utf8'));
    // a run whose game could not be forced (GameError): the text the
    // emulator harness clicked through while it waited for the game came
    // from an unforced (or never started) game - not comparable with the
    // port's forced outcome; it is reported as info (r.info)
    let otr = o.transcript || [];
    const logf = path.join(cov.dir, 'log.txt');
    if (/GameError/.test(cov.reason || '') && fs.existsSync(logf)){
      const waited = [...fs.readFileSync(logf, 'utf8').matchAll(/^game: line before the game: '(.*)'$/gm)].map(m => norm(m[1]));
      const unforced = t => (t.lines || t.items || []).some(l => waited.some(w => w.length >= 12 && norm(l).startsWith(w.slice(0, 40))));
      const dropped = otr.filter(unforced);
      if (dropped.length) (r.info = r.info || []).push(`original's game not forced (${cov.reason.slice(0, 60)}); its screens ` +
        dropped.map(t => JSON.stringify((t.lines || t.items || []).join(' / ').slice(0, 60))).join(', ') + ' not compared');
      otr = otr.filter(t => !unforced(t));
    }
    if (otr.length){
      stats.origScreens++;
      const miss = compareTranscripts(otr, tr, p.expected.end !== 'ending');
      if (miss.length) bad.push('original screens not seen (original run ' + cov.status + '): ' + miss.slice(0, 3).join(' | '));
    }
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
  const run = a.out || 'events';
  const dir = path.join(OUT_ROOT, run);
  if (!a.reuse){
    const args = [path.join(__dirname, '..', 'sweep.js'), '--out', run, '--kind', KINDS.join(','),
      '--jobs', String(a.jobs || 24), '--quiet'];
    if (a.seed) args.push('--seed', a.seed);
    if (a.ids) args.push('--ids', a.ids);
    const s = spawnSync(process.execPath, args, {stdio: 'inherit'});
    if (s.status !== 0) throw new Error('sweep.js exited ' + s.status);
  }
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')).results;
  const cov = story.coverage().pathways || {};
  const t = tester('play.events');
  const counts = {}, bugs = [];
  let all = story.load().pathways.filter(p => KINDS.includes(p.kind));
  if (a.ids) all = all.filter(p => results.some(r => r.id === p.id));
  // the very ids of the oracle's pathways of these kinds, each run once
  const ran = results.map(r => r.id), want = all.map(p => p.id);
  t.eq(JSON.stringify([...ran].sort()), JSON.stringify([...want].sort()), `every pathway of ${KINDS.join('/')} ran, once`);
  MESSAGES.nobody_here = nobodyTexts(story.ROOT);
  const hidden = hiddenTexts(story.ROOT, all), stats = {};
  for (const sum of results){
    const f = path.join(dir, 'pathways', dirName(sum.id), 'result.json');
    // the run's own result file: a missing one, or one left over from an
    // earlier sweep into the same RUN (this sweep's run timed out or its
    // worker died), is not this run's result
    let r = sum;
    const pre = [];
    if (fs.existsSync(f)){
      r = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (r.id !== sum.id || r.status !== sum.status || r.reason !== sum.reason)
        pre.push(`result.json (${r.status}) is not this sweep's result (${sum.status}: ${sum.reason})`);
    } else if (sum.status !== 'skip' || !sum.status) pre.push(`no result.json (${sum.status}: ${sum.reason})`);
    const p = story.byId(sum.id);
    counts[r.kind + ' ' + r.status] = (counts[r.kind + ' ' + r.status] || 0) + 1;
    const bad = [...pre, ...checkRun(pre.length ? sum : r, p, cov[sum.id], norm, compareTranscripts, hidden, stats)];
    for (const i of r.info || []) console.log(`info ${sum.id}: ${i}`);
    if (!bad.length){ t.ok(true, sum.id); continue; }
    if (KNOWN[sum.id]){
      bugs.push(`${sum.id}: ${bad.join('; ')}\n    known port bug: ${KNOWN[sum.id]}`);
      t.ok(!!a['known-ok'], `${sum.id}: ${bad.join('; ')} (known port bug)`);
    } else t.ok(false, `${sum.id}: ${bad.join('; ')}\n    repro: node tests/play/pathways.js run '${sum.id}'`);
  }
  console.log('counts', JSON.stringify(counts));
  console.log('checked', JSON.stringify(stats));
  // the extra checks must have had something to check (a full run)
  if (!a.ids){
    t.ok(stats.hidden >= 100, `hidden lines checked: ${stats.hidden}`);
    t.ok(stats.messages >= 25, `map messages checked: ${stats.messages}`);
    t.ok(stats.origScreens >= 8, `original runs that did not pass compared screen by screen: ${stats.origScreens}`);
  }
  if (bugs.length) console.log('port bugs:\n  ' + bugs.join('\n  '));
  t.done();
}

Object.assign(module.exports, {checkRun, nobodyTexts, hiddenTexts});

if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
