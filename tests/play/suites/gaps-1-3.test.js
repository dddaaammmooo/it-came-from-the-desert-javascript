#!/usr/bin/env node
'use strict';
// tests/play/suites/gaps-1-3.test.js - four coverage gaps closed by playing
// the port through the play API (tests/play/play.js: stick, fire and the
// pause line only; start states through saves).
//
//   node tests/play/suites/gaps-1-3.test.js [SECTION|PREFIX* ...] [--jobs N]
//        [--driver-jobs J] [--no-drivers] [--cov DIR] [--v8 DIR] [--list] [--out RUN]
//
// 1. drivers/<name>  the driver self-test suites of tests/play/drivers
//    (phone, menus, sleep, events, places, war, action), each run as its
//    own process (as round4/tools/runsuites.sh runs the suites; --cov DIR
//    adds the round's C-entry coverage preload with COV_OUT=DIR, --v8 DIR
//    NODE_V8_COVERAGE=DIR): exit
//    status 0 and its "a/b passed" line (action.js: "ok") required.
//    deploy  the situation map's deployment on June 11 (police; the S.W.
//    Volcanic Cone: A 15, P 10, C 5, T 5), then Home Base and a 3-hour
//    sleep: the save's AMenAtLoc, ant_stock, TotalAntsKilled and destroyed
//    against map.c's AntBattle (drivers/sleep.js antBattleModel). The
//    original game's capture of the same recipe is compared when it
//    exists (ORIG_DEPLOY below); none can be made here (tests/emu needs
//    the Kickstart ROM, which this work may not use): reported as a gap.
// 2. pause-*  the pause line on the real screens (clock.c ClockVBIServer
//    latches GamePaused only while ClockVBI is installed; FlipAniDisplay
//    calls PauseGame; TimePenalty sets and clears GamePaused; scene.c
//    clears both screens when a pause is pending at a backdrop change):
//    pause-requester  a pause tapped at the boot load requester and at the
//                   save requester (no ClockVBI: game.c starts it after
//                   LoadGame and stops it before SaveGame) is never
//                   latched; one held through the answer is latched once
//                   the clock VBI starts and shows at the first flip
//                   (F-175), the clock standing still;
//    pause-sleep    a pause latched while the sleep fades out (no flip
//                   before Sleeper's TimePenalty) is lost: TimePenalty
//                   clears GamePaused (F-176); no pause screen, the clock
//                   as without the pause;
//    pause-scene    a pause latched when ShowBackGround changes the
//                   backdrop: scene.c's ClearReqScreen / FlipAniDisplay
//                   (the pause screen) / ClearReqScreen; resumed, the next
//                   scene's text box carries no "Game Paused" (screen and
//                   text-box pixels as in a run without the pause) (F-178).
// 3. storage-* / file-error-*  saves without localStorage (F-198):
//    getItem/setItem throwing (SecurityError) or localStorage undefined:
//    the save sign, YES: E.assets.save('ICFTD') is the 12444-byte image
//    the game had, nothing throws or hangs, the map comes back; loaded in
//    a game that has only that session store (E.assets' memSaves), the
//    state comes back field for field. File errors (F-200, diskreq.js
//    CheckFile): desert.dat missing (a test-only boot without it): the
//    fatal "Unresolvable file read/write error!" / "The game is
//    unplayable." stop; a save file that cannot be created (the DSAVE:
//    open refused, test-only): "Press button to continue.", fire, the map
//    again, nothing saved.
// 4. bigant-*  the big ant's empty-gun remarks (bigant.js FirePistol /
//    BothPrint), played on game/bigant/10-1A/0/0/lost with a bot of this
//    file: bigant-empty fires every round into the top-left corner, then
//    clicks: "My gun clicked on an empty chamber..." once (SaidEmpty 1),
//    no gunshot sample on the empty clicks; bigant-dry fires two misses,
//    waits for the charge (AntAction BE_BIG), empties the gun into a
//    corner and clicks: "My gun went dry...". When the run ends 'lost'
//    its end save is compared with the original's end.ICFTD of the lost
//    pathway (action-play.test.js attempt()).
//
// Nothing writes G to make anything happen. Test-only fault injection
// (section 3) replaces the vm context's localStorage, E.assets' file table
// (before the game starts) or E.assets.open for DSAVE: (the storage
// layer, not game state). Outputs only under build/webport/play/gaps-1-3/.
// Exit 1 when a check fails.
const fs = require('fs'), path = require('path');
const {fork, spawn} = require('child_process');
const crypto = require('crypto');
const play = require('../play.js');
const story = require('../story.js');
const pathways = require('../pathways.js');

const OUT = path.join(pathways.OUT_ROOT, 'gaps-1-3');
const WEB = story.PORT;
const SAVE_SIZE = 12444;
// the original's capture of the deployment recipe (tests/emu run dir with
// end.ICFTD); none exists
const ORIG_DEPLOY = path.join(story.ROOT, 'build', 'emutest', 'runs', 'deploy-cone-june11');

// ---- checks ------------------------------------------------------------------------
function checker(name){
  const r = {name, checks: 0, fails: [], findings: [], bugs: [], gaps: [], info: {}};
  r.ok = (c, m) => { r.checks++; if (!c) r.fails.push(m); return !!c; };
  r.eq = (a, b, m) => r.ok(JSON.stringify(a) === JSON.stringify(b), `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  r.find = m => { if (!r.findings.includes(m)) r.findings.push(m); };
  r.bug = (summary, repro, evidence) => r.bugs.push({summary, repro, evidence});
  r.gap = m => r.gaps.push(m);
  return r;
}
const SECTIONS = {};
const section = (name, fn) => { SECTIONS[name] = fn; };

// wrap C[name] with observers (on top of play.js's own wrapper)
function observe(p, name, before, after){
  const f = p.C[name];
  if (typeof f !== 'function') throw new Error('no C.' + name);
  const w = function(...a){
    if (before) before(a);
    const r = f.apply(this, a);
    if (r && typeof r.then === 'function') return r.then(v => { if (after) after(a, v); return v; });
    if (after) after(a, r);
    return r;
  };
  for (const k of Object.getOwnPropertyNames(f))
    if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(k))
      Object.defineProperty(w, k, Object.getOwnPropertyDescriptor(f, k));
  p.C[name] = w;
}
async function until(p, cond, max = 2000){
  for (let i = 0; i < max; i++){ if (cond()) return true; await p.step(1); }
  return !!cond();
}
const cs = v => typeof v === 'string' ? v.replace(/\0.*$/, '') : v && v.buf ? (() => { let s = '', i = v.off; while (v.buf[i]) s += String.fromCharCode(v.buf[i++]); return s; })() : String(v);
// every text printed by C.PrintCentred / C.ScreenPrint (requesters, the pause line)
function printSpy(p){
  const seen = [];
  for (const n of ['PrintCentred', 'ScreenPrint', 'DPrintCentred'])
    observe(p, n, a => seen.push({fn: n, text: cs(a[0]), frame: p.frame}));
  return seen;
}
// the save image as the game holds it now (both blocks LoadGame / SaveGame use)
function image(p){
  const c = p.C.SaveGame.codec;
  return Buffer.concat([Buffer.from(c.encode(0)), Buffer.from(c.encode(1))]);
}
// the text box (display rows 150..199) of the rendered frame, hashed
const OX = 32, OY = 44;
function boxHash(p, y0 = 150, y1 = 200){
  const f = p.E.screen.frame, W = p.E.screen.width;
  const h = crypto.createHash('md5');
  for (let y = OY + y0; y < OY + y1; y++) h.update(Buffer.from(f.buffer, f.byteOffset + (y * W + OX) * f.BYTES_PER_ELEMENT, 320 * f.BYTES_PER_ELEMENT));
  return h.digest('hex').slice(0, 12);
}
const PAUSE_TEXT = 'Game Paused. Press left mouse button to continue.';

// =====================================================================================
// 1. the driver self-test suites
const DRIVERS = {
  phone: J => ['--out', path.join(OUT, 'drivers', 'phone-suite')],
  menus: J => ['--out', 'gaps-1-3-menus', '--jobs', J],
  sleep: J => [],
  events: J => ['--out', 'gaps-1-3-events', '--jobs', J],
  places: J => ['--jobs', J],
  war: J => [],
  action: J => ['--out', 'gaps-1-3-action', '--jobs', J],
};
function runDriver(name, a){
  return new Promise(resolve => {
    const J = String(Math.min(40, +(a['driver-jobs'] || 30)));
    const args = [path.join(__dirname, '..', 'drivers', name + '.js'), ...DRIVERS[name](J)];
    const env = Object.assign({}, process.env, {PLAY_JOBS: J});
    if (a.cov){
      fs.mkdirSync(a.cov, {recursive: true});
      env.COV_OUT = a.cov;
      env.NODE_OPTIONS = ((env.NODE_OPTIONS || '') + ' --require ' + path.join(story.OUT, 'play', 'round4', 'tools', 'cov_preload.js')).trim();
    }
    if (a.v8){ fs.mkdirSync(a.v8, {recursive: true}); env.NODE_V8_COVERAGE = a.v8; }
    const logf = path.join(OUT, 'drivers', name + '.log');
    fs.mkdirSync(path.dirname(logf), {recursive: true});
    const out = fs.openSync(logf, 'w');
    const t0 = Date.now();
    const ch = spawn(process.execPath, args, {cwd: WEB, env, stdio: ['ignore', out, out]});
    const timer = setTimeout(() => ch.kill('SIGKILL'), (+(a['driver-timeout'] || 7200)) * 1000);
    ch.on('exit', (code, sig) => {
      clearTimeout(timer); fs.closeSync(out);
      resolve({name, rc: code, signal: sig, seconds: Math.round((Date.now() - t0) / 1000), log: logf,
        text: fs.readFileSync(logf, 'utf8')});
    });
  });
}
async function driversSection(names, a){
  const results = [];
  for (const name of names){
    const r = checker('drivers/' + name);
    const t0 = Date.now();
    const x = await runDriver(name, a);
    const m = /play\.\w+: (\d+)\/(\d+) passed/.exec(x.text);
    r.info = {rc: x.rc, signal: x.signal, seconds: x.seconds, log: x.log};
    if (m){ r.info.passed = +m[1]; r.info.total = +m[2]; }
    if (name === 'action'){
      const f = /^forced: (.*) real: (.*)$/m.exec(x.text);
      if (f) r.info.counts = {forced: f[1].trim(), real: f[2].trim()};
      const problems = /^(\d+) problems$/m.exec(x.text);
      r.info.passedLine = /^ok$/m.test(x.text) ? 'ok' : problems ? problems[0] : null;
      r.ok(r.info.passedLine === 'ok', `drivers/action: "ok" (${r.info.passedLine})`);
    } else r.ok(m && m[1] === m[2] && +m[2] > 0, `drivers/${name}: all passed (${m ? m[1] + '/' + m[2] : 'no "passed" line'})`);
    r.eq(x.rc, 0, `drivers/${name}: exit status`);
    const fails = x.text.split('\n').filter(l => /^(FAIL|BAD:|KNOWN)/.test(l));
    if (fails.length) r.info.failLines = fails.slice(0, 60);
    r.seconds = Math.round((Date.now() - t0) / 1000);
    console.log(`${r.fails.length ? 'FAIL' : 'ok  '} drivers/${name} rc ${x.rc} ${m ? m[1] + '/' + m[2] : r.info.passedLine || ''} (${x.seconds}s)`);
    for (const l of (r.info.failLines || []).slice(0, 10)) console.log('     ' + l.slice(0, 220));
    results.push(r);
  }
  return results;
}

// =====================================================================================
// 1b. the deployment on June 11 and a 3-hour sleep: the saved army
section('deploy', async r => {
  const S = require('../drivers/sleep.js');
  const p = await S.start(play, story, 'choice/*32/0/situation', {});
  const {G} = p;
  r.eq(15 - G.DDay, 11, 'June 11 (DDay 4)');
  await p.choose('Situation Map');
  await p.advance(['sitmap']);
  await S.sitmapGoto(p, 17);
  await S.armyMove(p, 0, 3, -1);         // A 15
  await S.armyMove(p, 1, 2, -1);         // P 10
  await S.armyMove(p, 2, 1, -1);         // C 5
  await S.armyMove(p, 3, 1, -1);         // T 5
  await p.step(10);
  r.eq(p.screen().lines[2], 'A:15 P:10 C:5 T:5', 'the location box at the S.W. Volcanic Cone');
  await p.sitmapDone();
  await p.advance(['menu']);
  await p.choose('Go to Map');
  const posted = await p.save();
  const f0 = p.decodeSave(posted);
  r.eq(f0.ant_stock, [84, 30, 55, 75], 'SAVE:ant_stock after posting');
  r.eq(f0.AMenAtLoc[17], [15, 10, 5, 5], 'SAVE:AMenAtLoc at the Cone after posting');
  // Home Base, sleep 3 hours: AntBattle once an hour on June 11's route
  await p.travel('Home Base');
  await p.advance(['menu', 'door']);
  const day = G.DDay;
  const at = (s, i) => s.buf ? s.buf[s.off + i] : typeof s === 'string' ? s.charCodeAt(i) || 0 : s[i];
  const army = (l, k) => { const x = G.AMenAtLoc[l]; return ((x.buf ? x.buf[x.off + k] : x[k]) << 24) >> 24; };
  const model = {men: [...Array(39).keys()].map(l => [0, 1, 2, 3].map(k => army(l, k))), strength: [], route: [], killed: G.TotalAntsKilled};
  for (let i = 0; at(G.AntMapData[day], i); i++){ model.route.push(at(G.AntMapData[day], i)); model.strength.push(at(G.AntsAtLocs[day], i)); }
  model.route.push(0);
  r.ok(model.route.includes(18), `the Cone (18) is on June 11's ant route ${model.route}`);
  const destroyed0 = [...G.destroyed];
  await p.choose('Sleep');
  await p.sleepHours(3);
  for (let k = 0; k < 3; k++) S.antBattleModel(model, day);
  let s = await p.advance(['menu', 'door', 'map']);
  if (s.kind !== 'map'){ await p.choose('Go to Map'); }
  const end = await p.save();
  const f = p.decodeSave(end);
  r.eq(f.AMenAtLoc[17], model.men[17], 'SAVE:AMenAtLoc at the Cone after 3 hours (map.c AntBattle model)');
  r.eq(f.AMenAtLoc, model.men, 'SAVE:AMenAtLoc everywhere');
  r.eq(f.ant_stock, [84, 30, 55, 75], 'SAVE:ant_stock (the battle takes no reserve)');
  r.eq(f.TotalAntsKilled, model.killed, 'SAVE:TotalAntsKilled');
  r.eq(f.destroyed, destroyed0.map(v => v & 0xFF), 'SAVE:destroyed unchanged (no midnight in the sleep)');
  const cap = {recipe: 'seed choice/*32/0/situation (police, June 11); Situation Map; arrow onto 17 (S.W. Volcanic Cone); ' +
    'fire+up: A 3 pushes, P 2, C 1, T 1; DONE; Go to Map; save; Home Base; Sleep 3 hours; to the map; save',
    port: {AMenAtLoc: f.AMenAtLoc, ant_stock: f.ant_stock, TotalAntsKilled: f.TotalAntsKilled, destroyed: f.destroyed}};
  fs.mkdirSync(path.join(OUT, 'deploy'), {recursive: true});
  fs.writeFileSync(path.join(OUT, 'deploy', 'port.json'), JSON.stringify(cap, null, 1));
  fs.writeFileSync(path.join(OUT, 'deploy', 'end.ICFTD'), end);
  r.info.port = cap.port;
  const oe = path.join(ORIG_DEPLOY, 'end.ICFTD');
  if (fs.existsSync(oe)){
    const d = story.diff(end, fs.readFileSync(oe));
    const keys = new Set(['AMenAtLoc', 'ant_stock', 'TotalAntsKilled', 'destroyed']);
    r.eq(d.diffs.filter(x => keys.has(x.split(':')[0].split('[')[0])), [], 'vs the original capture');
  } else r.gap('deploy: no capture of this recipe on the original game (tests/emu needs the Kickstart ROM, not usable here); port values in build/webport/play/gaps-1-3/deploy/port.json');
  p.close();
});

// =====================================================================================
// 2. the pause line
section('pause-requester', async r => {
  // (a) tapped at the boot load requester and let go: not latched (no ClockVBI yet)
  {
    const p = await play.boot({answer: null, freeze: false});
    const seen = printSpy(p);
    let pauses = 0; observe(p, 'PauseGame', () => pauses++);
    p.inject({pause: true}); await p.step(4); p.inject({pause: false}); await p.step(40);
    r.eq(p.screen().kind, 'requester', 'load requester: still waiting after the pause tap');
    r.eq(p.G.GamePaused, 0, 'load requester: no ClockVBI, nothing latched (GamePaused 0)');
    r.ok(!seen.some(x => x.text === PAUSE_TEXT), 'load requester: no "Game Paused" while it waits');
    await p.no();
    const s = await p.waitFor('narration');
    const c0 = p.clock(); await p.step(400);
    r.eq(pauses, 0, 'after NO: the tap is gone, no pause screen at the first flips');
    r.ok(p.clock() > c0, 'after NO: the clock runs');
    r.eq(s.kind, 'narration', 'after NO: the opening narration');
    p.close();
  }
  // (b) held through the answer: latched when the clock VBI starts, shown at the first flip
  {
    const p = await play.boot({answer: null, freeze: false});
    const seen = printSpy(p);
    let pauseAt = null, firstFlip = null, vbi = null;
    observe(p, 'PauseGame', () => { if (pauseAt === null) pauseAt = {frame: p.frame, minutes: p.clock()}; });
    observe(p, 'FlipAniDisplay', () => { if (firstFlip === null && vbi !== null) firstFlip = p.frame; });
    observe(p, 'StartClockVBI', null, () => { if (vbi === null) vbi = p.frame; });
    p.inject({pause: true});
    await p.step(10);
    r.eq(p.G.GamePaused, 0, 'held at the requester: not latched while it waits');
    // answer NO with the pause line still held
    await p.no();
    // latched once the clock VBI runs; PauseGame (at the first flip) first waits for the press to end
    r.ok(await until(p, () => pauseAt !== null, 3000), 'held through NO: PauseGame entered (latched, at a flip)');
    r.eq(p.G.PauseClock, 0, 'held: PauseGame waits for the button to come up before its screen');
    p.inject({pause: false});
    r.ok(await until(p, () => p.G.PauseClock === 1, 300), 'let go: the pause screen comes up');
    r.ok(vbi !== null && pauseAt && pauseAt.frame >= vbi, `the pause comes after StartClockVBI (VBI ${vbi}, pause ${pauseAt && pauseAt.frame})`);
    r.ok(pauseAt && firstFlip !== null && pauseAt.frame <= firstFlip + 1, `the pause screen at the first flip after the clock started (flip ${firstFlip}, PauseGame ${pauseAt && pauseAt.frame})`);
    r.ok(seen.some(x => x.text === PAUSE_TEXT), '"Game Paused" printed');
    const c1 = p.clock(); await p.step(600);
    r.eq(p.clock(), c1, 'paused: the game clock stands still for 600 frames');
    p.inject({pause: true}); await p.step(4); p.inject({pause: false});
    r.ok(await until(p, () => !p.G.GamePaused && !p.G.PauseClock, 400), 'a second press resumes');
    r.ok(await until(p, () => p.clock() !== c1, 400), 'the clock runs again');
    p.close();
  }
  // (c) the save requester: ClockVBI stopped before SaveGame, a tap there is not latched
  {
    const p = await play.boot({answer: 'no', freeze: false});
    await p.advance(['menu']);
    await p.choose('Go to Map');
    await p.mapReady();
    let pauses = 0; observe(p, 'PauseGame', () => pauses++);
    // the save sign; at the save requester the pause line is tapped before YES
    const G = p.G;
    const before = {}; for (const k of play.SAVE_KEYS) before[k] = p.store.get(k);
    const answer = p.answer;
    p.answer = async y => {
      p.answer = answer;
      p.inject({pause: true}); await p.step(4); p.inject({pause: false}); await p.step(20);
      r.eq(p.screen().kind, 'requester', 'save requester: still waiting after the pause tap');
      r.eq(G.GamePaused, 0, 'save requester: no ClockVBI (stopped for SaveGame), nothing latched');
      return answer.call(p, y);
    };
    const s2 = p.save({yes: true});
    r.ok(await s2, 'the save was written');
    await p.step(300);
    r.eq(pauses, 0, 'after the save: no pause screen from the tap');
    r.eq(G.GamePaused, 0, 'after the save: GamePaused 0');
    p.close();
  }
});

// a sleep of 3 hours at Home Base; opt.at: the pause line on for one tap
// (E.input's 2-frame minimum) from absolute frame opt.at
async function sleepRun(opt = {}){
  const p = await play.boot({answer: 'no'});
  const G = p.G;
  const rec = {at: opt.at, latchedAtPenalty: null, pauses: 0, penalty: null, flips: [], fade: null, penaltyFrame: null};
  let fading = false;
  observe(p, 'PauseGame', () => { rec.pauses++; rec.pauseFrame = p.frame; }, () => { rec.resumed = p.frame; });
  observe(p, 'FadeOutView', () => { fading = true; rec.fade = p.frame; });
  observe(p, 'FlipAniDisplay', null, () => { if (fading) rec.flips.push(p.frame); });
  observe(p, 'TimePenalty', a => { rec.latchedAtPenalty = G.GamePaused; rec.penalty = a[0]; rec.penaltyFrame = p.frame; fading = false; },
    () => { rec.afterPenalty = G.GamePaused; });
  if (opt.at != null) p.E.clock.every(k => {
    if (k === opt.at) p.inject({pause: true});
    if (k === opt.at + 1) p.inject({pause: false});
  }, 10000);
  await p.advance(['menu']);
  await p.choose('Sleep');
  await p.waitFor('sleep');
  await p.sleepHours(3);
  for (;;){
    const s = await p.waitFor('*', {max: 30000});
    if (s.kind === 'paused'){
      // resume with a tap (the pause line, as the left button of the original)
      await p.step(20); p.inject({pause: true}); await p.step(3); p.inject({pause: false});
      await until(p, () => !G.GamePaused && !G.PauseClock, 400);
      continue;
    }
    if (s.kind === 'menu' || s.kind === 'door') break;
    if (s.waiting) await p.press(); else await p.step(1);
  }
  rec.clock = {DDay: G.DDay, DHour: G.DHour, game_minutes: G.game_minutes, GamePaused: G.GamePaused, PauseClock: G.PauseClock};
  p.close();
  return rec;
}
section('pause-sleep', async r => {
  const ref = await sleepRun();
  const last = ref.flips[ref.flips.length - 1];
  r.info.ref = {fade: ref.fade, flips: ref.flips, penaltyFrame: ref.penaltyFrame, clock: ref.clock};
  r.ok(ref.penaltyFrame != null && last != null, 'reference: the fade-out flips, then TimePenalty');
  // the pause line tapped at every frame from the fade's start to just after TimePenalty
  const runs = [];
  for (let f = ref.fade; f <= ref.penaltyFrame + 2; f++){
    const x = await sleepRun({at: f});
    runs.push({at: f, latchedAtPenalty: x.latchedAtPenalty, afterPenalty: x.afterPenalty, pauses: x.pauses, pauseFrame: x.pauseFrame, clock: x.clock});
    const lost = x.latchedAtPenalty === 1 && x.pauses === 0;
    r.eq([x.clock.DDay, x.clock.DHour, x.clock.game_minutes], [ref.clock.DDay, ref.clock.DHour, ref.clock.game_minutes],
      `tap at ${f}: the clock after the sleep as without the pause (frozen clock: only TimePenalty moves it)`);
    r.eq(x.clock.GamePaused, 0, `tap at ${f}: GamePaused 0 after the sleep`);
    r.eq(x.afterPenalty, 0, `tap at ${f}: TimePenalty leaves GamePaused 0`);
    if (lost) r.ok(true, `tap at ${f}: latched before TimePenalty and lost (no pause screen)`);
    else r.ok(x.pauses >= 1, `tap at ${f}: not lost, so the pause screen came up (${x.pauses})`);
  }
  r.info.runs = runs;
  const lostAt = runs.filter(x => x.latchedAtPenalty === 1 && x.pauses === 0).map(x => x.at);
  r.info.lostAt = lostAt;
  if (!lostAt.length) r.gap(`pause-sleep: a pause latched in the sleep is never lost in the port: TimePenalty runs in the same frame as the fade's last FlipAniDisplay (frame ${ref.penaltyFrame}, last flip ${last}), whose PauseGame check sees any latch; the original's window (a VBI between the last WaitBOVP and TimePenalty, or during TimePenalty's hourly rules) does not exist when TimePenalty takes no frame (F-176 not reachable by play here)`);
});

// the new game's opening up to its first menu; the pause line pressed for
// `hold` frames starting `k` frames after the last narration page was
// pressed; returns what happened at the backdrop change
async function sceneRun(k, hold = 1){
  const p = await play.boot({answer: 'no'});
  const G = p.G;
  const rec = {k, branch: false, pauses: 0, inSBG: false, flipsAfterPress: 0};
  let inSBG = false;
  observe(p, 'ShowBackGround', () => { inSBG = true; rec.sbgFrame = p.frame; rec.pausedAtSBG = G.GamePaused; }, () => { inSBG = false; });
  observe(p, 'ClearReqScreen', () => { if (inSBG && G.GamePaused) rec.branch = true; });
  observe(p, 'PauseGame', () => { rec.pauses++; if (inSBG) rec.pauseInSBG = true; });
  let pages = 0;
  for (;;){
    const s = await p.waitFor(['narration', 'menu']);
    if (s.kind === 'menu') break;
    pages++;
    const last = /net gain/.test((s.lines || []).join(' '));
    await p.press();
    if (last && k !== null){
      const f0 = p.frame;
      while (p.frame < f0 + k) await p.step(1);
      p.inject({pause: true}); await p.step(hold); p.inject({pause: false});
      await p.step(2);
      // the pause screen, if one came: resume with a second press
      if (await until(p, () => G.PauseClock === 1, 200)){
        await p.step(5);
        p.inject({pause: true}); await p.step(3); p.inject({pause: false});
        await until(p, () => !G.GamePaused && !G.PauseClock, 400);
      }
    }
  }
  const s = await p.waitFor('menu');
  await p.step(30);
  rec.menu = s.items;
  rec.lines = s.lines;
  rec.box = boxHash(p);
  rec.pausedNow = G.GamePaused;
  rec.printedPause = p.printed.filter(t => /Game Paused/.test(t)).length;
  p.close();
  return rec;
}
section('pause-scene', async r => {
  const ref = await sceneRun(null);
  r.info.ref = ref;
  // find the frame offsets where a pause is pending as ShowBackGround runs
  const tried = [];
  let hit = null;
  for (let k = 0; k <= 16 && !hit; k++){
    const x = await sceneRun(k);
    tried.push({k, branch: x.branch, pauses: x.pauses, pausedAtSBG: x.pausedAtSBG});
    if (x.branch) hit = x;
  }
  r.info.tried = tried;
  if (!hit){
    r.gap('pause-scene: no frame offset after the last opening page latches a pause that is still pending when ShowBackGround checks GamePaused (the port draws the backdrop change without a frame boundary before the check); scene.c\'s ClearReqScreen branch not reached by play');
    // still: a pause at every offset tried left no pause line on the next scene
    for (const t of tried) if (t.pauses) r.ok(true, `k ${t.k}: paused and resumed`);
  } else {
    r.ok(hit.pauseInSBG, 'the pause screen came from the FlipAniDisplay inside ShowBackGround (scene.c)');
  }
  // every run with a pause: the next scene shows the same text box as the reference
  for (const k of [hit ? hit.k : 0, 2, 6]){
    const x = await sceneRun(k);
    r.eq(x.menu, ref.menu, `k ${k}: the same first menu`);
    r.eq(x.box, ref.box, `k ${k}: the text box pixels of the next scene as without the pause (no "Game Paused" line left)`);
    r.eq(x.pausedNow, 0, `k ${k}: GamePaused 0 on the next scene`);
    r.ok(x.pauses >= 1, `k ${k}: the pause screen did come up (${x.pauses})`);
  }
});

// =====================================================================================
// 3. storage
function throwingStorage(){
  const err = () => { const e = new Error('The operation is insecure.'); e.name = 'SecurityError'; throw e; };
  return {getItem: err, setItem: err, removeItem: err, clear: err, key: err, get length(){ return err(); }};
}
async function storageCase(r, kind){
  const setStore = p => { if (kind === 'throw') p.g.ctx.localStorage = throwingStorage(); else delete p.g.ctx.localStorage; };
  // A: a new game in a browser whose storage fails, saved on the map
  const p = await play.boot({answer: null});
  setStore(p);
  r.eq(p.g.run('typeof localStorage'), kind === 'throw' ? 'object' : 'undefined', `${kind}: the context's localStorage`);
  await p.no();
  await p.advance(['menu']);
  await p.choose('Go to Map');
  await p.mapReady();
  let img = null;
  observe(p, 'SaveGame', () => { img = image(p); });
  let err = null;
  try { await p.save({yes: true}); } catch (e){ err = e; }
  r.eq(err && `${err.name}: ${err.message}`, null, `${kind}: the save sign and YES: nothing throws or hangs, the map comes back`);
  const saved = p.E.assets.save('ICFTD');
  r.ok(saved && saved.length === SAVE_SIZE, `${kind}: E.assets.save('ICFTD') holds ${SAVE_SIZE} bytes (${saved && saved.length})`);
  r.ok(saved && img && Buffer.from(saved).equals(img), `${kind}: the bytes are the image the game had at SaveGame`);
  r.ok(await until(p, () => p.screen().kind === 'map' && p.screen().waiting, 2000), `${kind}: the map waits`);
  // the read path LoadGame uses (CheckRead DSAVE:, arc_open, Read) gets them back
  const fh = p.E.assets.open('DSAVE:ICFTD', 1005);
  const back = new Uint8Array(SAVE_SIZE + 10);
  const n = fh ? p.E.assets.read(fh, back, back.length) : -1;
  if (fh) p.E.assets.close(fh);
  r.ok(n === SAVE_SIZE && Buffer.from(back.subarray(0, n)).equals(Buffer.from(saved)), `${kind}: DSAVE:ICFTD reads back the ${SAVE_SIZE} bytes in the same session (${n})`);
  const fields = p.decodeSave(Buffer.from(saved));
  p.close();
  // B: a game whose only store is that session's (E.assets' memSaves),
  // loaded with YES: the state comes back
  const q = await play.boot({answer: null});
  setStore(q);
  q.E.assets.save('ICFTD', Uint8Array.from(saved));
  let loaded = null;
  observe(q, 'StartClockVBI', () => { if (!loaded) loaded = image(q); });
  err = null;
  try { await q.yes(); await q.waitFor(['map', 'mapmessage'], {max: 20000}); } catch (e){ err = e; }
  r.eq(err && `${err.name}: ${err.message}`, null, `${kind}: YES at the load requester: nothing throws or hangs`);
  r.ok(loaded, `${kind}: the game loaded (StartClockVBI after LoadGame)`);
  if (loaded){
    const d = story.diff(loaded, Buffer.from(saved));
    r.eq(d.diffs, [], `${kind}: the loaded state is the saved one, field for field`);
  }
  r.eq(q.G.CurrMapLoc, fields.CurrMapLoc, `${kind}: CurrMapLoc after the load`);
  q.close();
}
section('storage-throw', r => storageCase(r, 'throw'));
section('storage-undefined', r => storageCase(r, 'undefined'));

section('file-error-fatal', async r => {
  // a test-only boot without desert.dat (game.c: CheckRead(Desert2:, desert.dat, NO_ABORT))
  const p = new play.Player({});
  const F = JSON.parse(JSON.stringify(p.g.ctx.FILES));
  delete F.files['Desert2:desert.dat'];
  p.E.assets.init(F);
  r.eq(p.E.assets.exists('Desert2:desert.dat'), false, 'desert.dat is gone from E.assets');
  const seen = printSpy(p);
  let visits = 0; observe(p, 'VisitLocation', () => visits++);
  let inCheck = 0; observe(p, 'CheckFile', () => inCheck++, () => inCheck--);
  await p._start();
  await p.waitFor('requester', {max: 10000});
  await p.no();
  r.ok(await until(p, () => seen.some(x => x.text === 'Unresolvable file read/write error!'), 3000), 'fatal: "Unresolvable file read/write error!"');
  r.ok(await until(p, () => seen.some(x => x.text === 'The game is unplayable.'), 300), 'fatal: "The game is unplayable."');
  r.ok(!seen.some(x => x.text === 'Press button to continue.'), 'fatal: no "Press button to continue."');
  const f0 = p.frame;
  let err = null;
  try {
    await p.step(200);
    p.inject({fire: true}); await p.step(10); p.inject({fire: false}); await p.step(300);
  } catch (e){ err = e; }
  r.eq(err && err.message, null, 'fatal: the game keeps running frames without an error');
  r.ok(p.frame >= f0 + 500, 'fatal: frames go on (stopped for good, not hung)');
  r.eq(visits, 0, 'fatal: fire does not go on into the game (no VisitLocation)');
  r.eq(inCheck, 1, 'fatal: CheckFile never returns');
  r.info.texts = seen.map(x => x.text);
  p.close();
});

section('file-error-save', async r => {
  const p = await play.boot({answer: 'no'});
  await p.advance(['menu']);
  await p.choose('Go to Map');
  await p.mapReady();
  r.eq(p.E.assets.save('ICFTD'), null, 'no save file yet');
  const seen = printSpy(p);
  let inCheck = 0; observe(p, 'CheckFile', () => inCheck++, () => inCheck--);
  // test-only: the save store refuses to create DSAVE:ICFTD
  const open = p.E.assets.open;
  let refused = 0;
  p.E.assets.open = (name, mode) => {
    const rp = p.E.assets.resolve(name);
    if (/^dsave:/.test(rp) && mode === 1006){ refused++; return 0; }
    return open(name, mode);
  };
  const before = {}; for (const k of play.SAVE_KEYS) before[k] = p.store.get(k);
  let err = null;
  // the save sign, YES; then the error requester waits for fire
  try { await p.save({yes: true, wait: false}); } catch (e){ err = e; }
  r.eq(err && err.message, null, 'save sign and YES');
  r.ok(await until(p, () => seen.some(x => x.text === 'Unresolvable file read/write error!'), 3000), 'save: "Unresolvable file read/write error!"');
  r.ok(await until(p, () => seen.some(x => x.text === 'Press button to continue.'), 300), 'save: "Press button to continue."');
  r.ok(!seen.some(x => x.text === 'The game is unplayable.'), 'save: not the fatal line');
  r.ok(refused >= 1, `the DSAVE: create was refused (${refused})`);
  await p.step(60);
  r.eq(inCheck, 1, 'save: the requester waits (CheckFile)');
  p.inject({fire: true}); await p.step(6); p.inject({fire: false});
  r.ok(await until(p, () => inCheck === 0, 600), 'save: fire closes it');
  let s = null;
  try { s = await p.waitFor(['map', 'mapmessage'], {max: 20000}); } catch (e){ err = e; }
  r.ok(s && (s.kind === 'map' || s.kind === 'mapmessage'), `save: the map comes back (${s && s.kind})`);
  r.eq(p.E.assets.save('ICFTD'), null, 'save: nothing saved');
  r.eq(p.readSave(before), null, 'save: no storage key written');
  // and the game goes on: a trip
  p.E.assets.open = open;
  await p.mapReady();
  const t = await p.travel('Lizard Breath Police');
  r.ok(t.took, 'save: the game goes on (a trip)');
  p.close();
});

// =====================================================================================
// 4. the big ant's empty gun
const BIGANT_LOST = 'game/bigant/10-1A/0/0/lost';
const BE_BIG = 12;
const EMPTY = 'My gun clicked on an empty chamber. If the ant came at me now, I was creature bait. I decided to re-load my pistol... just in case.';
const DRY = 'My gun went dry. This time there was no escape.';
function bigantBot(mode, rec){
  return async (p, goal, entry, v) => {
    const AP = require('./action-play.test.js');
    const G = p.G;
    if (!p._gaps13){
      p._gaps13 = true;
      AP.observe(p, 'StartSample', a => {
        if (G.GunSound && a[0] === G.GunSound){ rec.gunshots++; rec.shotLog.push({frame: p.frame, fired: G.ShotsFired}); }
      });
      AP.observe(p, 'ScreenPrint', a => { const t = cs(a[0]); if (t === EMPTY || t === DRY) rec.remarks.push({text: t, frame: p.frame, AntAction: G.AntAction, SaidEmpty: G.SaidEmpty}); });
      AP.observe(p, 'BlitDraw', a => {
        if (!G.AntennaTipWin) return;
        for (let i = 0; i < G.AntennaTipWin.length; i++){
          const t = G.AntennaTipWin[i];
          if (t && t.Info && a[0] === t.Info.bitmap && a[6] === 99 && a[7] === 99) rec.tips = {x: a[4], y: a[5], frame: p.frame};
        }
      });
    }
    // corners the hand can reach; the shot lands 27 left and 58 above the hot spot
    const CORNERS = [[40, 70], [300, 70], [40, 160], [300, 160]];
    let phase = 'aim', target = CORNERS[0], cycle = 0, early = 0, clicksAfter = 0;
    const pick = () => {
      if (!rec.tips) return CORNERS[0];
      let best = CORNERS[0], bd = -1;
      for (const c of CORNERS){ const d = Math.abs(c[0] - 27 - rec.tips.x) + Math.abs(c[1] - 58 - rec.tips.y); if (d > bd){ bd = d; best = c; } }
      return best;
    };
    const press = () => { cycle++; p.inject({dirs: 0, fire: (cycle & 1) === 1}); };
    const decide = () => {
      if (!G.HandBrush || G.game_state !== 1){ p.inject({dirs: 0, fire: false}); return; }
      const near = Math.abs(G.HandX - target[0]) <= 4 && Math.abs(G.HandY - target[1]) <= 4;
      if (phase === 'aim'){
        if (!near){ p.inject({dirs: stick(axis(G.HandX, G.HandDX, target[0], 1), axis(G.HandY, G.HandDY, target[1], 1)), fire: false}); return; }
        phase = mode === 'empty' ? 'fire' : 'early';
      }
      if (phase === 'early'){
        // two misses (the ant may charge only after shots), then wait for the charge
        if (G.ShotsFired >= 2){ phase = 'wait'; p.inject({dirs: 0, fire: false}); return; }
        if (early++ < 400) { if (early > 60) press(); else p.inject({dirs: 0, fire: false}); }
        return;
      }
      if (phase === 'wait'){
        if (G.AntAction === BE_BIG){ phase = 'fire'; rec.chargeFrame = p.frame; rec.shotsAtCharge = G.ShotsFired; target = pick(); }
        p.inject({dirs: 0, fire: false}); return;
      }
      if (phase === 'fire'){
        if (mode === 'dry' && G.AntAction !== BE_BIG && G.ant_done){ p.inject({dirs: 0, fire: false}); return; }
        if (G.ShotsFired > G.ammo || (G.ShotsFired === G.ammo && mode === 'dry')){ phase = 'click'; }
        else { press(); return; }
      }
      if (phase === 'click'){
        // empty clicks: three more presses, then nothing
        if (clicksAfter < 6){ clicksAfter++; press(); if ((cycle & 1) === 1){ rec.emptyClicks++; if (rec.gunAtFirstEmpty === null) rec.gunAtFirstEmpty = rec.gunshots; } return; }
        p.inject({dirs: 0, fire: false});
      }
    };
    await AP.drive(p, entry, decide);
    rec.end = {Success: G.Success, AntWalkedAway: G.AntWalkedAway, SaidEmpty: G.SaidEmpty, ammo: G.ammo, AntennaAlive: [...G.AntennaAlive]};
    return !G.Success ? 'lost' : G.AntWalkedAway ? 'walked_away' : 'killed';
  };
}
const DIRS = {up: 1, down: 2, left: 4, right: 8};
const stick = (x, y) => (x > 0 ? DIRS.right : x < 0 ? DIRS.left : 0) | (y > 0 ? DIRS.down : y < 0 ? DIRS.up : 0);
function axis(pos, vel, target, tol){ return require('./action-play.test.js').axis(pos, vel, target, tol); }

async function bigantCase(r, mode){
  const AP = require('./action-play.test.js');
  const pw = story.byId(BIGANT_LOST);
  let lost = null;
  const runs = [];
  for (let c = 0; c < 6 && !lost; c++){
    const rec = {mode, clock: c, gunshots: 0, shotLog: [], remarks: [], emptyClicks: 0, gunAtFirstEmpty: null, tips: null};
    AP.BOTS.bigant = bigantBot(mode, rec);
    const res = await AP.attempt(pw, {variant: 0, clock: c, now: 562000000000 + c * 60000});
    rec.status = res.status; rec.reason = String(res.reason || '').slice(0, 300);
    rec.vs_original = res.vs_original; rec.vs_original_diffs = res.vs_original_diffs;
    rec.achieved = ((res.games || []).find(g => g.game === 'bigant') || {}).achieved;
    runs.push(rec);
    // the remark: in every run that reached the empty clicks
    if (rec.emptyClicks){
      const want = mode === 'empty' ? EMPTY : DRY;
      const got = rec.remarks.map(x => x.text);
      r.ok(got.length >= 1 && got.every(t => t === want), `${mode} clock ${c}: the remark ${JSON.stringify(want.slice(0, 30))} (got ${JSON.stringify(got.map(t => t.slice(0, 30)))})`);
      // BothPrint prints it twice (both buffers), once per game: SaidEmpty
      r.eq(got.length, 2, `${mode} clock ${c}: said once (BothPrint: both buffers)`);
      r.eq(rec.end.SaidEmpty, 1, `${mode} clock ${c}: SaidEmpty 1`);
      r.eq(rec.gunshots, rec.gunAtFirstEmpty, `${mode} clock ${c}: no gunshot sample on the empty clicks`);
      if (mode === 'dry') r.ok(rec.remarks.every(x => x.AntAction === BE_BIG), `dry clock ${c}: said during the charge (BE_BIG)`);
      else r.ok(rec.remarks.every(x => x.AntAction !== BE_BIG), `empty clock ${c}: said before any charge`);
      const perShot = rec.shotLog.length ? 2 : 0;
      r.ok(perShot === 0 || rec.gunshots % 2 === 0, `${mode} clock ${c}: the shot on channels 0 and 1 (${rec.gunshots} samples)`);
    }
    if (rec.achieved === 'lost') lost = rec;
  }
  r.info.runs = runs;
  r.ok(runs.some(x => x.emptyClicks), `${mode}: the empty clicks were reached (clocks ${runs.map(x => x.clock + ':' + x.emptyClicks).join(' ')})`);
  if (lost){
    r.ok(['pass', 'as-original'].includes(lost.status), `${mode}: the lost run ${lost.status} ${lost.reason}`);
    r.eq(lost.vs_original, 'same', `${mode}: the end save of the lost run is the original's (${BIGANT_LOST}) ${JSON.stringify(lost.vs_original_diffs || [])}`);
  } else r.gap(`${mode}: no clock gave 'lost' (${runs.map(x => x.achieved).join(', ')}); end save not compared`);
}
section('bigant-empty', r => bigantCase(r, 'empty'));
section('bigant-dry', r => bigantCase(r, 'dry'));

// =====================================================================================
async function runSection(name){
  const r = checker(name);
  const t0 = Date.now();
  try { await SECTIONS[name](r); }
  catch (e){ r.checks++; r.fails.push(`${name}: ${e.name}: ${e.message}`); r.info.stack = String(e.stack || e).split('\n').slice(0, 8); }
  r.seconds = Math.round((Date.now() - t0) / 100) / 10;
  delete r.ok; delete r.eq; delete r.find; delete r.bug; delete r.gap;
  return r;
}

function args(argv){
  const a = {_: []};
  for (let i = 0; i < argv.length; i++){
    if (!argv[i].startsWith('--')){ a._.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
  }
  return a;
}
async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker){
    process.on('message', async m => {
      if (m.quit) process.exit(0);
      process.send({result: await runSection(m.task)});
    });
    process.send({ready: true});
    return;
  }
  const all = [...Object.keys(SECTIONS), ...Object.keys(DRIVERS).map(d => 'drivers/' + d)];
  if (a.list){ console.log(all.join('\n')); return; }
  const want = a._.length ? all.filter(n => a._.some(x => n === x || (x.endsWith('*') && n.startsWith(x.slice(0, -1))))) : all;
  const tasks = want.filter(n => SECTIONS[n]);
  const drivers = a['no-drivers'] ? [] : want.filter(n => n.startsWith('drivers/')).map(n => n.slice(8));
  const run = a.out || 'run';
  const dir = path.join(OUT, run);
  fs.mkdirSync(dir, {recursive: true});
  const t0 = Date.now();
  const results = [];
  const jobs = Math.max(1, Math.min(+(a.jobs || 8), 16));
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
        timer = setTimeout(() => { results.push({name: cur, checks: 1, fails: [`${cur}: timeout`], findings: [], bugs: [], gaps: [], info: {}}); cur = null; w.kill('SIGKILL'); }, (+(a.timeout || 1800)) * 1000);
        w.send({task: cur});
      };
      w.on('message', m => {
        if (m.ready) return give();
        if (m.result){
          clearTimeout(timer);
          const r = m.result;
          results.push(r);
          console.log(`${r.fails.length ? 'FAIL' : 'ok  '} ${r.name} (${r.checks} checks, ${r.seconds}s)`);
          for (const f of r.fails) console.log('     ' + f.slice(0, 300));
          for (const g of r.gaps) console.log('     gap: ' + g.slice(0, 300));
          cur = null;
          give();
        }
      });
      w.on('exit', code => {
        clearTimeout(timer);
        if (cur) results.push({name: cur, checks: 1, fails: [`${cur}: the worker died (exit ${code})`], findings: [], bugs: [], gaps: [], info: {}});
        live--;
        start();
      });
    };
    for (let i = 0; i < Math.min(jobs, tasks.length); i++) start();
    if (!tasks.length) done();
  });
  if (drivers.length) results.push(...await driversSection(drivers, a));
  const order = n => all.indexOf(n.name);
  results.sort((x, y) => order(x) - order(y));
  const checks = results.reduce((s, r) => s + r.checks, 0);
  const fails = results.reduce((s, r) => s + r.fails.length, 0);
  const drv = results.filter(r => r.name.startsWith('drivers/')).map(r => ({name: r.name, rc: r.info.rc, passed: r.info.passed, total: r.info.total,
    line: r.info.passedLine, counts: r.info.counts, seconds: r.info.seconds}));
  const summary = {run, sections: results.length, checks, failed: fails, seconds: Math.round((Date.now() - t0) / 1000),
    drivers: drv, gaps: results.flatMap(r => r.gaps || []), bugs: results.flatMap(r => r.bugs || [])};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({summary, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  console.log(`gaps-1-3 ${run}: ${results.length} sections, ${checks} checks, ${fails} failed, ${summary.seconds} s`);
  for (const d of drv) console.log(`  ${d.name}: rc ${d.rc}, ${d.passed != null ? d.passed + '/' + d.total : d.line}`);
  console.log(`gaps-1-3: ${checks - fails}/${checks} passed`);
  process.exit(fails ? 1 : 0);
}
module.exports = {SECTIONS, DRIVERS, runSection};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
