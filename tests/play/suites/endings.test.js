#!/usr/bin/env node
'use strict';
// node tests/play/suites/endings.test.js [SECTION ...] [--list] [--pathways] [--jobs N]
//
// Every ending of the JS port, reached by playing it through the play API
// (tests/play/play.js; the procedures are in tests/play/drivers/endings.js):
//
//   newgame        a NEW game played to its end with the stick and fire only
//   (newgame-live: the same with the game's clock running, not frozen)
//                  (no save, no seeded field, no forced game): sleep at home
//                  every day until midnight of June 15th -> WinLoseFlag 3
//   too-late       from a save the port wrote in such a play (June 14th, on
//                  the map): sleep into June 15th past 18:00 and look at the
//                  map -> no bulletin, the town is lost (3)
//   bulletin-17h   from the June 14th save: the first map at 17:xx on June
//                  15th shows no bulletin and loses nothing (wsave.c's edge);
//                  an hour later it loses the town (3)
//   bulletin-lost  from the June 15th save: the bulletin, home, sleep 6
//                  hours, the map with the downtown column alive -> 3
//   nest-collapsed / nest-escaped / nest-death
//                  from the June 15th save: Main Street's battle into the
//                  nest, the maze blown up with the hero escaping or buried
//                  (1) or buried after the ant got him (2). The war and maze
//                  outcomes are FORCED the way tests/emu/games.py did
//                  (play.js forceOutcome): the only way to an ending 1 or 2
//                  without playing the action games for real
//   street-idle    from the June 15th save: Main Street's battle with the
//                  stick untouched - what the ORIGINAL did in every emulator
//                  run of ending/1/* in build/emutest/runs/game1 (the dude
//                  dies, hospital 197: "I know there is a battle raging in
//                  the streets..."); then Accept Treatment -> a day passes
//                  -> 3
//   pathways       the ending pathways (pathways.json kind 'ending' and the
//                  other pathways whose expected end is an ending without an
//                  action game: bulletin/lost, bulletin/too-late,
//                  sleep/time-out) through tests/play/pathways.js run(), and
//                  ending/1/*, ending/2/* also against the original's passing
//                  runs in build/emutest/runs/gfix1 (coverage.json points at
//                  game1, where the emulator harness failed: see ORIGINAL_REF)
//   winlose-1..4   every other pathway whose oracle outcome sets WinLoseFlag
//                  (66: nest mazes, June 15th battles and hospital stays...),
//                  run() and, where coverage.json's original run failed for
//                  harness reasons, compared with another passing run of the
//                  same id in build/emutest/runs (originalRef)
//
// Sweep: the same pathways through tests/play/sweep.js:
//   node tests/play/suites/endings.test.js --pathways > F; node tests/play/sweep.js --out R --ids @F
//   (--winlose lists all 73 ids whose outcome sets WinLoseFlag; --kind ending: the 4 ending ids)
//
// Each ending is checked for: WinLoseFlag; the ending text screen (kind
// 'ending', EndingTexts[flag - 1] of src/c/ending.c); the scene PlayEnding
// plays (!WIN for 1, !LOS for 2 and 3) and EndSong looping; the settled
// frame against the original's screenshots of that ending (build/emutest,
// read in place); and that the ending is never left (3000 frames after the
// click, fire pressed now and then: no shell screen, CheckWinLose never
// returns).
//
// Port findings met on the way (the port differs from the original, but
// not in an ending) are printed as FINDING and kept in summary.json; they do
// not fail the suite. Sections run in one process each (in parallel, at most --jobs, 8 by
// default); --list prints the section names, --pathways the pathway ids
// (for tests/play/sweep.js --ids @FILE). Outputs (logs, the saves the port
// wrote, the ending frames as .ppm, pathway runs) go to
// build/webport/play/endings/.
const fs = require('fs'), path = require('path');
const {fork} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');
const pathways = require('../pathways.js');
const E = require('../drivers/endings.js');

const OUT = path.join(pathways.OUT_ROOT, 'endings');
const PATHWAYS = ['ending/1/collapsed', 'ending/1/escaped', 'ending/2/collapse_then_ant', 'ending/3/time_out',
  'bulletin/lost', 'bulletin/too-late', 'sleep/time-out'];
// original runs that passed for ids whose coverage.json run failed (the
// emulator harness waited for the map before arming the forced battle, so
// the hero died unforced; see street-idle)
const ORIGINAL_REF = {
  'ending/1/collapsed': 'gfix1/pathways/ending_1_collapsed',
  'ending/1/escaped': 'gfix1/pathways/ending_1_escaped',
  'ending/2/collapse_then_ant': 'gfix1/pathways/ending_2_collapse_then_ant',
};
// what the original showed after an unforced Main Street battle on June
// 15th (build/emutest/runs/game1/pathways/ending_1_collapsed-retry1:
// log.txt "line before the game" and the GameError's menu)
const ORIGINAL_STREET = {
  dir: 'game1/pathways/ending_1_collapsed-retry1',
  lines: ['I know there is a battle raging in the streets, but one must', 'Nurse Judy had cracked. I had to get out of here.'],
  menu: ['Escape Hospital', 'Make a Call', 'Accept Treatment'],
};

// ---- checks ----------------------------------------------------------------------------
let N = 0;
const FAILS = [], LOG = [];
const log = m => { LOG.push(m); if (process.env.ENDINGS_VERBOSE) console.log(m); };
function ok(c, msg){ N++; if (!c){ FAILS.push(msg); console.log('FAIL', msg); } else log('ok ' + msg); return !!c; }
function eq(a, b, msg){ return ok(a === b, `${msg}: ${JSON.stringify(a)}${a === b ? '' : ' !== ' + JSON.stringify(b)}`); }
const at = p => `June ${15 - p.G.DDay} ${String(p.G.DHour).padStart(2, '0')}:${String(p.G.game_minutes).padStart(2, '0')} loc ${p.G.CurrMapLoc}`;

// the checks every ending gets
async function checkEnding(p, want, name){
  const r = await E.ending(p, {dump: path.join(OUT, name + '.ppm')});
  log(`${name}: ending ${JSON.stringify(Object.assign({}, r, {text: (r.text || '').slice(0, 60), expected: undefined}))}`);
  eq(r.flag, want, `${name}: WinLoseFlag`);
  if (r.flag !== want) return r;
  ok(r.textOk, `${name}: the ending text is EndingTexts[${want - 1}] (shown ${JSON.stringify((r.text || '').slice(0, 50))})`);
  eq(r.waiting, 'ending', `${name}: the text waits for a click`);
  eq(r.scene, E.SCENES[want], `${name}: PlayEnding's scene`);
  ok(r.song && r.song.end && r.song.repeat === -1, `${name}: EndSong, looping (${JSON.stringify(r.song)})`);
  ok(r.settled !== null, `${name}: the text screen settles`);
  const best = (r.shots || []).reduce((a, s) => (!a || s.match > a.match ? s : a), null);
  // the whole shot AND its text rows (the three endings share the frame
  // around the text: the whole-shot match alone tells them apart by ~0.12)
  ok(best && best.match >= 0.99 && best.text >= 0.99,
    `${name}: the screen matches the original's (best ${best ? best.match.toFixed(4) + ' ' + best.file + ' text rows ' + best.text.toFixed(4) : 'no screenshot'})`);
  for (const s of r.shots || []) log(`${name}: vs ${s.file}: ${s.match.toFixed(4)} (text ${s.text.toFixed(4)}) at ${s.x},${s.y}`);
  ok(r.held && !r.held.left, `${name}: the ending is never left (${r.held && r.held.left})`);
  ok(r.held && r.held.changes > 0, `${name}: the scene keeps animating after the click (${r.held && r.held.changes} changes)`);
  eq(r.held && r.held.flag, want, `${name}: WinLoseFlag stays`);
  return r;
}
const shown = (p, re, kinds) => p.transcript.some(t => (!kinds || kinds.includes(t.kind)) &&
  re.test([...(t.lines || []), ...(t.items || []), t.message || ''].join(' ')));

// ---- realistic saves: written by the port in a played new game ---------------------
// New game; sleep 24 hours at every menu; on June 14th morning and on June
// 15th morning go to the map and save there (the save sign, YES), then home
// again. Returns {june14, june15} (Buffers), also in OUT/saves/.
let SAVES = null;
async function playedSaves(){
  if (SAVES) return SAVES;
  const p = await play.boot({log});
  const saves = {};
  const r = await E.autoplay(p, async (s, pl) => {
    const day = 15 - pl.G.DDay;
    if (s.kind === 'menu' && (day === 14 || day === 15) && !saves['june' + day]){
      await E.toMap(pl);
      const buf = await pl.save();
      if (!buf) throw new Error('no save written on June ' + day);
      saves['june' + day] = buf;
      log(`saved at ${at(pl)}; post-save trips ${JSON.stringify(pl.postSaveTrips)}`);
      await E.home(pl);
      return day === 15 ? 'stop' : undefined;
    }
    return E.sleepPolicy()(s, pl);
  });
  if (!r.stopped) throw new Error('playedSaves: ' + JSON.stringify(r));
  fs.mkdirSync(path.join(OUT, 'saves'), {recursive: true});
  for (const [k, v] of Object.entries(saves)) fs.writeFileSync(path.join(OUT, 'saves', k + '.ICFTD'), v);
  SAVES = saves;
  return saves;
}
// boot on a save; the map it resumes on, its messages clicked away
// (the ending's spies go in at the load requester: PlayEnding may start
// inside the step that decides the game)
async function boot(opt = {}){
  const p = await play.boot(Object.assign({log, answer: null}, opt));
  E.watchEnding(p);
  await p.answer(!!opt.save);
  return p;
}
const fromSave = buf => boot({save: buf});
// Port findings (the port differs from the original; not failures of this
// suite, which is about the endings): printed and kept in summary.json.
const FINDINGS = [];
const finding = m => { if (!FINDINGS.includes(m)){ FINDINGS.push(m); console.log('FINDING', m); } };
// After loading a save written at the map's save sign (the port's or the
// original's end.ICFTD: FireDown $26896 is saved as 1, the click on the
// sign) the port's first MapTick runs in the very frame LoadGame decoded
// it - the disk reads before it (CheckRead, CreateLocTable, LoadMovE !MAP)
// take no time - so it reads the restored FireDown before PollJoystick has
// cleared it, and takes a trip to the place under the arrow (CurrMapLoc):
// the map ends by itself, before TownBulletin. The original spends those
// disk reads with the vertical blank running, and its first map waits.
// This helper goes on from where the port is: to the map again.
async function resume(p, name){
  await p.step(30);                       // the map that ends by itself does so within a few frames
  const s = await p.advance(['menu', 'map', 'mapmessage']);
  if (s.kind === 'menu'){
    finding(`load-trip: after loading a save written at the map's save sign the map ends by itself at once ` +
      `(a visit to CurrMapLoc, before TownBulletin): the first MapTick reads the FireDown the save restored`);
    log(`${name}: load-trip to ${p.G.CurrMapLoc}`);
    await p.choose(s.items.findIndex(t => /map/i.test(t)));
  }
  return p.mapReady();
}

// ---- sections ------------------------------------------------------------------------------
const SECTIONS = {};
const section = (name, fn) => { SECTIONS[name] = fn; };

// newgame: the clock frozen as tests/emu did (play.js THE CLOCK, the
// emulator harness's patch); newgame-live: the same play with the game's
// own clock running from the vertical blank, unpatched - a player's game
for (const [name, freeze] of [['newgame', true], ['newgame-live', false]]){
section(name, async () => {
  const p = await boot({freeze});
  eq(p.transcript.filter(t => t.kind === 'requester').pop().selected, 'NO', `${name}: answered NO at the load requester`);
  const days = [];
  let dreams = 0;
  const r = await E.autoplay(p, async (s, pl) => {
    if (s.kind === 'menu' && days[days.length - 1] !== pl.G.DDay) days.push(pl.G.DDay);
    if (pl.G.DreamState && !dreams) dreams = pl.frame;
    return E.sleepPolicy()(s, pl);
  });
  eq(r.ended, 3, `${name}: the game ends with WinLoseFlag 3`);
  eq(days.join(','), '14,13,12,11,10,9,8,7,6,5,4,3,2,1,0', `${name}: a menu at home on every day from June 1st to June 15th`);
  // clock.c: past midnight of the last day DDay stays 0, WinLoseFlag 3, the hour runs on
  ok(p.G.DDay === 0 && p.G.DayOver === 1 && p.G.DHour < 12,
    `${name}: ended by the clock past midnight of June 15th (DDay ${p.G.DDay}, DayOver ${p.G.DayOver}, ${p.G.DHour}:${p.G.game_minutes})`);
  ok(!p.transcript.some(t => t.kind === 'map' || t.kind === 'map_message'), `${name}: never on the map (no bulletin)`);
  eq(p.G.BulletinShown, 0, `${name}: BulletinShown 0`);
  ok(shown(p, /This can't be\. I must be dreaming/), `${name}: the nightmare was dreamt on the way`);
  ok(shown(p, /beginning of the end/), `${name}: June 15th's scene at home was shown`);
  ok(!p.forced.length, `${name}: no forced outcome`);
  await checkEnding(p, 3, name);
  log(`${name}: ${p.frame} frames`);
});
}

section('too-late', async () => {
  const {june14} = await playedSaves();
  const d = story.decode(june14);
  eq(d.DDay, 1, 'too-late: the June 14th save (written by the port) has DDay 1');
  const p = await fromSave(june14);
  await resume(p, 'too-late');
  await E.home(p);
  // sleep into June 15th, then past 18:00, never looking at the map
  const r = await E.autoplay(p, E.sleepPolicy({
    hours: pl => pl.G.DDay > 0 ? 24 : 18 - pl.G.DHour + 1,
    stop: (pl, s) => s.kind === 'menu' && pl.G.DDay === 0 && pl.G.DHour >= 18,
  }));
  ok(r.stopped && p.G.DDay === 0 && p.G.DHour >= 18, `too-late: at home on June 15th after 18:00 (${at(p)})`);
  eq(p.G.BulletinShown, 0, 'too-late: no bulletin yet');
  eq(p.G.WinLoseFlag, 0, 'too-late: still playing');
  const n0 = p.transcript.length;
  const k = r.stopped.items.findIndex(t => /map/i.test(t));
  await p.choose(k);
  await checkEnding(p, 3, 'too-late');
  ok(!p.transcript.slice(n0).some(t => t.kind === 'map_message'), 'too-late: no bulletin on the way to the ending');
  eq(p.G.BulletinShown, 0, 'too-late: BulletinShown stays 0');
});

// wsave.c TownBulletin's edge: the first map at 17:xx on June 15th shows no
// bulletin and does not lose the town (DHour > 17 loses, 5 <= DHour < 17
// shows it); an hour later the same map loses it
section('bulletin-17h', async () => {
  const {june14} = await playedSaves();
  const p = await fromSave(june14);
  await resume(p, 'bulletin-17h');
  await E.home(p);
  let r = await E.autoplay(p, E.sleepPolicy({
    hours: pl => pl.G.DDay > 0 ? 24 : 17 - pl.G.DHour,
    stop: (pl, s) => s.kind === 'menu' && pl.G.DDay === 0 && pl.G.DHour === 17,
  }));
  ok(r.stopped && p.G.DDay === 0 && p.G.DHour === 17, `bulletin-17h: at home on June 15th at 17:xx (${at(p)})`);
  const n0 = p.transcript.length;
  await p.choose(r.stopped.items.findIndex(t => /map/i.test(t)));
  const m = await p.mapReady();
  eq(m.kind, 'map', 'bulletin-17h: the map waits for the player');
  ok(!p.transcript.slice(n0).some(t => t.kind === 'map_message'), 'bulletin-17h: no bulletin at 17:xx');
  eq(p.G.WinLoseFlag, 0, 'bulletin-17h: the town is not lost yet');
  eq(p.G.BulletinShown, 0, 'bulletin-17h: BulletinShown 0');
  await p.travel('Home Base');
  r = await E.autoplay(p, E.sleepPolicy({hours: () => 1, stop: (pl, s) => s.kind === 'menu' && pl.G.DHour >= 18}));
  ok(r.stopped && p.G.DHour === 18, `bulletin-17h: home at 18:xx (${at(p)})`);
  await p.choose(r.stopped.items.findIndex(t => /map/i.test(t)));
  await checkEnding(p, 3, 'bulletin-17h');
});

section('bulletin-lost', async () => {
  const {june15} = await playedSaves();
  eq(story.decode(june15).DDay, 0, 'bulletin-lost: the June 15th save has DDay 0');
  const p = await fromSave(june15);
  await resume(p, 'bulletin-lost');
  ok(shown(p, /Bulletin: Giant ants attack downtown/, ['map_message']), 'bulletin-lost: the bulletin on the first map');
  eq(p.G.BulletinShown, 1, 'bulletin-lost: BulletinShown');
  eq(p.G.NextBulletinHour, p.G.DHour + 5, 'bulletin-lost: the next one due in 5 hours');
  await p.travel('Home Base');
  const due = p.G.NextBulletinHour;
  const r = await E.autoplay(p, E.sleepPolicy({
    hours: pl => due - pl.G.DHour + 1,
    stop: (pl, s) => s.kind === 'menu' && pl.G.DHour >= due,
  }));
  ok(r.stopped && p.G.DHour >= due, `bulletin-lost: home after the due hour (${at(p)})`);
  const col = p.G.AntsAtLocs[0], alive = col.buf[col.off + 3];   // wsave.c: AntsAtLocs[LAST_DAY][DOWNTOWN_COLUMN]
  ok(alive > 0, `bulletin-lost: the downtown column is alive (${alive} ants)`);
  await p.choose(r.stopped.items.findIndex(t => /map/i.test(t)));
  await checkEnding(p, 3, 'bulletin-lost');
});

for (const [name, maze, want] of [['nest-collapsed', 'collapsed', 1], ['nest-escaped', 'escaped', 1], ['nest-death', 'collapse_then_ant', 2]]){
  section(name, async () => {
    const {june15} = await playedSaves();
    const p = await fromSave(june15);
    await resume(p, name);
    const tr = await p.travel('Main Street', {arrive: false});
    ok(tr.took, `${name}: the trip to Main Street`);
    // forced like tests/emu/games.py force_game (documented): the battle
    // into the nest, the maze's end
    await p.forceOutcome('war', 'nest', {then: [{game: 'maze', outcome: maze, next: null}]});
    eq(p.forced.map(f => `${f.game}/${f.outcome}`).join(','), `war/nest,maze/${maze}`, `${name}: both games forced`);
    ok(p.G.StreetBattle === 1 || p.G.CurrMapLoc === 34, `${name}: Main Street's battle (StreetBattle ${p.G.StreetBattle}, loc ${p.G.CurrMapLoc})`);
    ok(p.gameLines.some(l => /dropped through the nest opening/.test(l)), `${name}: the nest's text`);
    await checkEnding(p, want, name);
  });
}

section('street-idle', async () => {
  const {june15} = await playedSaves();
  const p = await fromSave(june15);
  await resume(p, 'street-idle');
  ok(shown(p, /Bulletin: Giant ants attack downtown/, ['map_message']), 'street-idle: the bulletin');
  await p.travel('Main Street', {arrive: false});
  // the stick untouched in the battle: as the original did
  const s = await p.waitFor('status', {max: 30000});
  ok(play.norm(s.lines[0]).startsWith(play.norm(ORIGINAL_STREET.lines[0])),
    `street-idle: the original's first line after the battle (${JSON.stringify(s.lines[0].slice(0, 60))})`);
  eq(p.G.CurrMapLoc, 29, 'street-idle: in hospital');
  const m = await p.advance(['menu']);
  ok(shown(p, /Nurse Judy had cracked\. I had to get out of here\./), "street-idle: the original's second line");
  eq(JSON.stringify(m.items), JSON.stringify(ORIGINAL_STREET.menu), "street-idle: the original's hospital menu");
  eq(p.G.WinLoseFlag, 0, 'street-idle: still playing');
  await p.choose('Accept Treatment');
  await checkEnding(p, 3, 'street-idle');
  log(`street-idle: after the treatment: DDay ${p.G.DDay}, DayOver ${p.G.DayOver}, ${p.G.DHour}:${p.G.game_minutes}`);
});

// a passing run of the ORIGINAL for id: coverage.json's run, or, where that
// one failed for the emulator harness's reasons, another run of the same id
// in build/emutest/runs/*/pathways (ORIGINAL_REF first) whose result.json
// says pass. Returns {dir, result} or null.
function originalRef(id){
  const cov = (story.coverage().pathways || {})[id];
  const tryDir = d => {
    const f = path.join(d, 'result.json');
    if (!fs.existsSync(f)) return null;
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    return o.status === 'pass' ? {dir: d, result: o} : null;
  };
  let r = cov && cov.status === 'pass' && cov.dir ? tryDir(cov.dir) : null;
  if (!r && ORIGINAL_REF[id]) r = tryDir(path.join(E.EMU, ORIGINAL_REF[id]));
  if (!r && fs.existsSync(E.EMU)){
    const name = pathways.dirName(id);
    for (const run of fs.readdirSync(E.EMU).sort()){
      for (const d of [name, name + '-retry1']){
        r = tryDir(path.join(E.EMU, run, 'pathways', d));
        if (r) return r;
      }
    }
    // no passing run: a run whose ONLY failure was the OCR of the ending's
    // text (pathways.py check_ending read the right WinLoseFlag first - a
    // wrong flag is reported before the text), so its transcript up to the
    // ending is the original's (game/war/1-35A/0/0/stranded: gfix1)
    for (const run of fs.readdirSync(E.EMU).sort()){
      for (const d of [name, name + '-retry1']){
        const f = path.join(E.EMU, run, 'pathways', d, 'result.json');
        if (!fs.existsSync(f)) continue;
        const o = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (o.status === 'fail' && /^ending text .* not seen/.test(o.reason || '') && !/WinLoseFlag/.test(o.reason) &&
            (o.transcript || []).length)
          return {dir: path.dirname(f), result: o, textOnly: true};
      }
    }
  }
  return r;
}
// one pathway through tests/play/pathways.js run(), then its transcript
// against a passing run of the original (see originalRef)
async function pathwayCheck(id, tag){
  const r = await pathways.run(id, {out: path.join(OUT, 'pathways', pathways.dirName(id))});
  log(`${id}: ${r.status} ${r.reason} ${r.original_note || ''}`);
  ok(r.status === 'pass', `${tag}: ${id} ${r.status} ${r.reason}`.trim());
  const ref = originalRef(id);
  // every id here must be compared with what the ORIGINAL showed: no run
  // of the original at all is a failure, not a silent pass
  if (!ok(!!ref, `${tag}: ${id}: a run of the original to compare with`)) return {r, ref: null};
  if (ref.textOnly) log(`${id}: compared with ${path.relative(E.EMU, ref.dir)} (its only failure: the OCR of the ending text)`);
  const missing = pathways.compareTranscripts(ref.result.transcript, r.transcript, r.kind === 'ending' || (story.byId(id).expected || {}).end === 'ending' ? false : true);
  ok(!missing.length, `${tag}: ${id}: every screen of the original's ${path.relative(E.EMU, ref.dir)} is in the port's transcript (${missing.slice(0, 2).join(' | ')})`);
  return {r, ref};
}

section('pathways', async () => {
  for (const id of PATHWAYS) await pathwayCheck(id, 'pathways');
});

// every other pathway whose oracle outcome sets WinLoseFlag (73 with the
// above: maze/war outcomes, hospital stays and escapes on June 15th, ...),
// in WINLOSE_PARTS sections; their action games are forced (drivers/game.js)
const WINLOSE_PARTS = 4;
function winloseIds(){
  return story.load().pathways.filter(p => {
    const e = p.expected || {};
    return e.end === 'ending' || ((e.effects || {}).unsaved || {}).WinLoseFlag;
  }).map(p => p.id);
}
for (let k = 0; k < WINLOSE_PARTS; k++){
  section(`winlose-${k + 1}`, async () => {
    const ids = winloseIds().filter(id => !PATHWAYS.includes(id)).filter((_, i) => i % WINLOSE_PARTS === k);
    for (const id of ids){
      const {r} = await pathwayCheck(id, `winlose-${k + 1}`);
      const flag = ((story.byId(id).expected.effects || {}).unsaved || {}).WinLoseFlag;
      if (flag && r.status === 'pass') log(`${id}: WinLoseFlag ${JSON.stringify(flag)}`);
    }
  });
}

// ---- the runner ------------------------------------------------------------------------
async function runSection(name){
  const t0 = Date.now();
  try { await SECTIONS[name](); }
  catch (e){ N++; FAILS.push(`${name}: ${e.name}: ${e.message}`); console.log('FAIL', name, e.stack); }
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, name + '.log'), LOG.join('\n') + '\n');
  return {name, checks: N, fails: FAILS, findings: FINDINGS, seconds: Math.round((Date.now() - t0) / 1000)};
}

async function main(){
  const argv = process.argv.slice(2);
  if (argv.includes('--list')){ for (const n of Object.keys(SECTIONS)) console.log(n); return; }
  if (argv.includes('--pathways')){ for (const id of PATHWAYS) console.log(id); return; }
  if (argv.includes('--winlose')){ for (const id of winloseIds()) console.log(id); return; }
  if (argv.includes('--worker')){
    const r = await runSection(argv[argv.indexOf('--worker') + 1]);
    process.send(r);
    process.exit(0);
  }
  const ji = argv.indexOf('--jobs');
  const jobs = Math.min(47, ji >= 0 ? +argv[ji + 1] : 8);
  const names = argv.filter((a, i) => !a.startsWith('--') && !(ji >= 0 && i === ji + 1));
  for (const n of names) if (!SECTIONS[n]) throw new Error('no section ' + n);
  const todo = names.length ? names : Object.keys(SECTIONS);
  if (todo.length === 1){
    const r = await runSection(todo[0]);
    console.log(`endings ${r.name}: ${r.checks - r.fails.length}/${r.checks} passed (${r.seconds}s)`);
    process.exit(r.fails.length ? 1 : 0);
  }
  const queue = todo.slice(), results = [];
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      const name = queue.shift(); live++;
      const w = fork(__filename, ['--worker', name], {stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
      let got = null;
      w.on('message', m => { got = m; });
      w.on('exit', code => {
        results.push(got || {name, checks: 1, fails: [`${name}: the worker died (exit ${code})`], seconds: 0});
        live--; spawn();
      });
    };
    for (let i = 0; i < Math.min(jobs, todo.length); i++) spawn();
  });
  let n = 0, f = 0;
  const findings = [...new Set(results.flatMap(r => r.findings || []))];
  results.sort((a, b) => todo.indexOf(a.name) - todo.indexOf(b.name));
  for (const r of results){
    n += r.checks; f += r.fails.length;
    console.log(`  ${r.name.padEnd(16)} ${String(r.checks - r.fails.length).padStart(3)}/${String(r.checks).padEnd(3)} ${r.seconds}s` +
      (r.fails.length ? '  ' + r.fails.slice(0, 3).join(' | ').slice(0, 300) : ''));
  }
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({checks: n, failed: f, findings, sections: results}, null, 1));
  for (const x of findings) console.log('finding: ' + x);
  console.log(`endings: ${n - f}/${n} passed`);
  process.exit(f ? 1 : 0);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
module.exports = {SECTIONS, PATHWAYS, ORIGINAL_REF, originalRef, winloseIds, playedSaves, checkEnding};
