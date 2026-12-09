#!/usr/bin/env node
'use strict';
require('../../esm.js');
// tests/play/suites/av.test.js - audio and display of the JS port, played
// through the play API (tests/play/play.js) with two rigs on the game:
//
//   the audio rig   the port's real sound path, headless: the game's vm
//                   context gets a stand-in AudioContext / AudioWorkletNode
//                   that hands E.audio's messages to the real GameAudio
//                   processor (runtime/engine/audio-worklet.js + sonix-core.js,
//                   as tools/build.py bundles them), rendered in step with
//                   E.clock (so tb_PlayMode comes back to the game as in a
//                   browser). Logs: the game's E.audio calls, the processor's
//                   voice operations (music or effect), errors, output level.
//   the sound log   the game's sfx / music entry points as its code calls
//                   them (PlaySample, StartSample, Quiet, StealTrack, ...,
//                   LoadSong, LocationMusic, ReadIFFSample) and every
//                   PlayScene's per-pass callback (pass start times).
//   the display rig per vblank: the shown palette against the VBI's (fades,
//                   cycling), every fade followed to its end, every colour
//                   range's count, the rendered border; torn frames: the
//                   buffer shown during a frame changed before the frame
//                   was rendered (latched at WaitBOVP, or at its end).
// Nothing writes game state: the game is driven by the stick and the
// button only (play.js), action outcomes are forced as tests/emu did
// (play.js forceOutcome, documented there).
//
// What is checked, and against what (the original's code - src/c, the
// byte-exact reconstruction - or the original's measurements):
//   songs (all 17)   the game's own LoadSong in the port: its data equal
//                    the golden image (build/webport/golden, made by
//                    tools/gen_sonix_golden.py from the ORIGINAL 68000
//                    driver); the script of the golden trace replayed by the
//                    port's driver over the game's heap gives the original
//                    driver's register writes tick by tick; PlaySong heard
//                    through the worklet. (MAINTITLE's o.rff: the original's
//                    LoadSong loses it - music.c - the image has it: noted.)
//   intro            opening.c's cue sheet: every sound call in its pass;
//                    each cue's vblank against the ORIGINAL's measured pass
//                    times (FS-UAE A500, ORIGINAL_INTRO_TICKS, tolerance
//                    AV_CUE_TOL = 5 vblanks); the pacing histogram; the
//                    title song heard, the voice on voice 3 at its cue,
//                    silence after StopAllSound.
//   music            start (PlayScore through the worklet), stop (StopSound:
//                    no note after it), steal / resume (a stolen voice is
//                    never written by the driver until ResumeTrack or a new
//                    PlayScore), volume (WindSong at $50, battle at 155).
//   location music   songsel.c's song at every place visited (39 places,
//                    3 days), the generic rotation, KBUG / Pub radio.
//   effects          the donkey; the battle played for real (explosions on
//                    ch1: period 300 + 100 * maxFrame, length ExpSize -
//                    (4 - maxFrame) * 1000, after StealTrack(1), given back
//                    by Quiet(1) + ResumeTrack(1)); the ant hum (ch3, 35);
//                    the plane boarded and flown with the stick (engine on
//                    ch2, period 630 - 8 * altitude); the jets / tank
//                    rules hold whenever a run has them, but no scenario
//                    and no --all run reaches the jets or a tank in the
//                    battle (outcomes forced at the third pass); the death scene's
//                    scream in pass 47 on ch0 + ch2, quiet in pass 49; the
//                    nest's bangs (ch3 1100, 5 vblanks, ch2 1000, 150
//                    vblanks, the ending); the giant ant's gunshot per shot
//                    (ch0 + ch1); the knife fight's blows on stolen ch2; the
//                    fire's crackle (ch0); sample periods / lengths against
//                    the original's table (sfx-spec).
//   display          palettes, fades (exact end, 1 + (steps - 1) * delay
//                    vblanks, monotonic), cycling (once per vblank), no tear
//                    on the double-buffered animation display inside a flip
//                    loop. Single-buffered screens drawn while shown (the
//                    requesters' YES/NO, text boxes - the original drew them
//                    on the visible page too) are counted, not failed.
//                    The palette each frame was RENDERED with must be the
//                    VBI's of that frame. The VBI-flipped playfields (the
//                    war game's G.WCL, the maze / hospital's
//                    G.hosp_copper) must not be drawn into while shown
//                    inside their game loop (the teardown frame excepted).
//                    In --all, a pathway that stopped part way fails
//                    (its rules would hold vacuously), and so does a lost id.
//
//   node tests/play/suites/av.test.js            the test (~90 s): intro + new
//        game, the 17 songs, location music, 10 action-game / ending
//        pathways; exit 1 when a check fails
//   node tests/play/suites/av.test.js --one intro,songs,game0   some of them
//   node tests/play/suites/av.test.js --list
//   node tests/play/suites/av.test.js --all [--jobs J] [--kind K,..]
//        [--ids ID,..|@FILE|PREFIX*] [--sample N] [--out RUN] [--timeout SEC]
//        [--with-skips]   every runnable pathway (pathways.js run, unchanged)
//        with the rigs on and the sound / display rules applied, in up to 47
//        worker processes (+1 = 48 node processes)
// Output (only under build/webport/play/av/): test/report.json (and the
// scenarios' pathway dirs); RUN/pathways/<id>/{result.json, av.json, ...},
// RUN/results.json, RUN/summary.json, RUN/summary.txt (failed checks with
// their pathways; the songs, samples and tears seen).
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const {fork} = require('child_process');

const PLAY = path.join(__dirname, '..');
const WEB = story.PORT;
const play = require(path.join(PLAY, 'play.js'));
const story = require(path.join(PLAY, 'story.js'));
const {makeSonixCore} = require(path.join(WEB, 'runtime', 'engine', 'sonix-core.js'));

const ROOT = story.ROOT;
const OUT = path.join(story.OUT, 'play', 'av');
const GOLDEN = path.join(ROOT, 'build', 'webport', 'golden');
const MAX_WORKERS = 47;
const SONGS = ['ElmerSong', 'EndSong', 'FarmersSong', 'FightSong', 'Generic0Song', 'Generic1Song', 'Generic2Song',
  'Generic3Song', 'Generic4Song', 'HospSong', 'IceSong', 'IdaSong', 'MapSong', 'MilitarySong', 'OverSong',
  'TitleSong', 'WindSong'];
const FPS = 3546895 / (313 * 227);

// ============================================================================
// 1. The audio rig: the port's real sound path, headless.
//
// In a browser E.audio.boot() opens an AudioContext, loads the worklet
// (runtime/engine/audio-worklet.js with runtime/engine/sonix-core.js in it,
// as tools/build.py bundles them) and posts every voice / music command to
// it. Headless (tests/game_harness.js) there is no AudioContext and the
// commands are dropped. The rig gives the game's vm context a stand-in
// AudioContext / AudioWorkletNode whose port delivers the messages to the
// real GameAudio processor (the worklet source, run in its own vm context),
// and renders the processor's output in step with E.clock: after every game
// frame, up to that frame's time plus E.audio's lead. So the music driver,
// the voices, the Paula latch rules and the tb reports the game polls
// (tb_PlayMode) are exactly the browser's. Nothing of the game is changed.
//
// It records:
//   calls     the game's E.audio calls {f (frame), pos, op, v, ...,
//             ctx (the C entry on top of the play stack)}
//   ops       the processor's voice operations, in audio time, with their
//             source: 'music' (the Sonix driver: inside a music call or a
//             tick) or 'sfx' (a start/queue/set/stop command)
//   errors    exceptions thrown in the processor
//   level     per voice: sum of |sample * vol| per game frame (energy)
// and checks the voice ownership rules as the processor applies commands
// (see checkOwnership).
// ============================================================================
let WORKLET_SRC = null;
function workletSource(){
  if (!WORKLET_SRC){
    const wk = fs.readFileSync(path.join(WEB, 'runtime', 'engine', 'audio-worklet.js'), 'utf8');
    const core = fs.readFileSync(path.join(WEB, 'runtime', 'engine', 'sonix-core.js'), 'utf8');
    WORKLET_SRC = wk.replace('/*SONIX_CORE*/', core);
  }
  return WORKLET_SRC;
}

function audioRig(p, opt = {}){
  const rate = opt.rate || 8000, BLOCK = 128;
  const E = p.E;
  const rig = {rate, calls: [], ops: [], errors: [], frames: [], time: 0, proc: null, node: null,
    inMusic: 0, keepOps: opt.keepOps !== false, stolen: [false, false, false, false], violations: [],
    musicSilenced: false, level: [], musicFns: [], onOp: null, onCall: null};
  // the processor, in its own context (an AudioWorkletGlobalScope stand-in)
  const wctx = vm.createContext({console, Math, Infinity, Array, Int8Array, Uint8Array, Float32Array, Object, JSON});
  wctx.sampleRate = rate;
  wctx.currentTime = 0;
  wctx.AudioWorkletProcessor = class { constructor(){ this.port = {onmessage: null, postMessage: m => rig._report(m)}; } };
  wctx.registerProcessor = (name, cls) => { wctx.__cls = cls; };
  vm.runInContext(workletSource(), wctx, {filename: 'audio-worklet.js'});
  rig._report = m => { if (rig.node && rig.node.port.onmessage) rig.node.port.onmessage({data: m}); };
  // the game's side: AudioContext / AudioWorkletNode / Blob / URL
  const gctx = p.g.ctx;
  class FakeAudioContext {
    constructor(){ this.state = 'running'; this.destination = {}; this.audioWorklet = {addModule: async () => {}}; }
    get currentTime(){ return rig.time; }
    createGain(){ return {gain: {value: 1}, connect(){}}; }
    async resume(){ this.state = 'running'; }
    async suspend(){ this.state = 'suspended'; }
  }
  class FakeNode {
    constructor(){
      rig.node = this;
      rig.proc = new wctx.__cls();
      instrument(rig.proc);
      this.port = {onmessage: null, postMessage: m => rig.proc.port.onmessage({data: m})};
    }
    connect(){}
  }
  gctx.window = {AudioContext: FakeAudioContext};
  gctx.AudioWorkletNode = FakeNode;
  gctx.Blob = class { constructor(){} };
  gctx.URL = {createObjectURL: () => 'blob:icftd-audio'};

  // which C entry the game is in (the play stack), for the call log
  const where = () => { const t = p.stack[p.stack.length - 1]; return t ? t.name : null; };
  // the game's E.audio calls
  const A = E.audio;
  for (const op of ['start', 'queue', 'set', 'stop', 'music']){
    const f = A[op].bind(A);
    A[op] = (...a) => {
      const c = {f: E.clock.frame, pos: E.clock.pos, op, ctx: where()};
      if (op === 'music'){ c.fn = a[0]; c.args = a.slice(1).map(x => (typeof x === 'number' ? x : 0) | 0); }
      else if (op === 'set'){ c.v = a[0]; c.per = a[1] && a[1].period; c.vol = a[1] && a[1].vol; }
      else { c.v = a[0]; c.addr = a[1]; c.bytes = a[2]; if (op === 'start'){ c.per = a[3]; c.vol = a[4]; } }
      rig.calls.push(c);
      if (rig.onCall) rig.onCall(c);
      return f(...a);
    };
  }

  // the processor's voice operations, with their source
  function instrument(P){
    const vop = (name, op) => {
      const f = P[name].bind(P);
      P[name] = (...a) => {
        const src = rig.inMusic ? 'music' : 'sfx';
        const o = {t: P.clock, op, v: a[0], src};
        if (op === 'start' || op === 'queue'){ o.addr = a[1]; o.words = a[2]; }
        if (op === 'start' || op === 'set'){ o.per = a[op === 'start' ? 3 : 1]; o.vol = a[op === 'start' ? 4 : 2]; }
        checkOwnership(o);
        if (rig.keepOps) rig.ops.push(o);
        if (rig.onOp) rig.onOp(o);
        return f(...a);
      };
    };
    vop('start', 'start'); vop('queueNext', 'queue'); vop('set', 'set'); vop('stop', 'stop');
    const music = P.music.bind(P), tick = P.tick.bind(P);
    P.music = (fn, a, t) => {
      rig.musicFns.push({t: P.clock, fn, args: a});
      if (fn === 'StealTrack') rig.stolen[a[0] & 3] = true;
      if (fn === 'ResumeTrack') rig.stolen[a[0] & 3] = false;
      if (fn === 'StopSound' || fn === 'StopScore') rig.musicSilenced = true;
      if (fn === 'PlayScore' || fn === 'StartNote') rig.musicSilenced = false;
      if (fn === 'PlayScore') rig.stolen = [false, false, false, false];   // tb.TrackOn = the score's: nothing stolen
      rig.inMusic++;
      try { return music(fn, a, t); } finally { rig.inMusic--; }
    };
    P.tick = () => { rig.inMusic++; try { return tick(); } finally { rig.inMusic--; } };
  }
  // A track stolen by the game (StealTrack) belongs to the effects until
  // ResumeTrack: the driver must not start, queue or re-pitch that voice.
  // After StopSound / StopScore the driver starts nothing until the next
  // PlayScore / StartNote.
  function checkOwnership(o){
    if (o.src !== 'music') return;
    if (rig.stolen[o.v] && o.op !== 'stop')
      rig.violations.push({rule: 'music wrote a stolen voice', t: o.t, v: o.v, op: o.op});
    if (rig.musicSilenced && o.op === 'start')
      rig.violations.push({rule: 'music started a note after StopSound', t: o.t, v: o.v, op: o.op});
  }

  // render the processor up to `t` seconds
  const L = new Float32Array(BLOCK), R = new Float32Array(BLOCK);
  let rendered = 0, acc = [0, 0], accN = 0;
  function renderTo(t){
    if (!rig.proc) return;
    while (rendered + BLOCK / rate <= t){
      wctx.currentTime = rendered;
      try { rig.proc.process([], [[L, R]]); }
      catch (e){ if (rig.errors.length < 20) rig.errors.push(String(e && e.stack || e)); }
      for (let i = 0; i < BLOCK; i++){ acc[0] += Math.abs(L[i]); acc[1] += Math.abs(R[i]); }
      accN += BLOCK;
      rendered += BLOCK / rate;
    }
  }
  rig.render = opt.render !== false;
  // every frame (the browser's requestAnimationFrame: flush, then the audio
  // thread catches up); the output level per frame, left and right
  E.clock.onFrame(k => {
    rig.time = k / FPS;
    A.flush();
    if (rig.render) renderTo(k / FPS);
    rig.level.push(accN ? [acc[0] / accN, acc[1] / accN] : [0, 0]);
    acc = [0, 0]; accN = 0;
  });
  rig.boot = () => A.boot();
  rig.voices = () => rig.proc ? rig.proc.v.map(v => ({on: v.on, per: v.per, vol: v.vol, cur: v.cur.slice(), next: v.next.slice()})) : null;
  return rig;
}

// a Player with the rig, booted as play.boot does (same steps), the rig
// attached before the program starts
async function bootAV(opt = {}){
  const p = new play.Player(opt);
  p.av = audioRig(p, opt.audio || {});
  await p.av.boot();
  p.disp = displayRig(p);
  p.snd = soundLog(p);
  await p._start();
  await p.waitFor('requester', {max: 10000});
  p.template0 = p.template();
  if (opt.beforeAnswer) await opt.beforeAnswer(p);
  p.setUnsaved(opt.unsaved);
  const ans = opt.answer === undefined ? (opt.save || p.store.has(play.SAVE_KEYS[0]) ? 'yes' : 'no') : opt.answer;
  if (ans) await p.answer(ans === 'yes');
  return p;
}

// ============================================================================
// 2. The display rig: palettes, fades, cycling and page flips.
// ============================================================================
// Per frame (an E.clock.every task at the lowest priority, after the VBI
// servers, before the program resumes; and an onFrame hook after
// E.screen's, i.e. right after the frame has been rendered):
//   palette   while the animation display is open (G.AniUsers) and one of
//             its two Views is shown, the shown palette is the one the VBI
//             server poked this frame (G.CycleCMap while cycling, else
//             G.colours), and the rendered frame's border (pixel 0,0 =
//             colour 0 of the top line) is that colour
//   fades     each fade (G.fading 0 -> 1 with G.FadeCount = steps) is
//             followed to its end: it must end exactly on the destination
//             (G.FadeEndCMap), after 1 + (steps - 1) * delay vblanks, every
//             gun moving monotonically towards it; a fade replaced or
//             stopped (ResetColors) before its end is 'interrupted'
//   cycling   every colour range of G.CRanges while G.Cycling: one count
//             step (count += rate) per vblank, one rotation per 16384
//   flips     a frame is torn (half drawn) when the buffer shown during it
//             changed between the frame's start and its rendering (the
//             latch at WaitBOVP's line 272, or the frame's end): the
//             picture the monitor got had drawing in it that the beam
//             could not have seen whole. Counted per context (the play
//             stack's top entry) and per kind of display: 'ani' (one of
//             the two pages of the animation display, which is double
//             buffered: a tear there is a pacing bug) and 'other'
//             (single-buffered screens, which the original drew into
//             while shown as well: reported, not a failure)
function displayRig(p){
  const {E, G} = p;
  const D = {frames: 0, palBad: [], borderBad: 0, fades: [], fade: null, cycles: {}, cycleBad: [], tears: {},
    tearFrames: [], latches: 0, shown: null, sums: null, latched: -1, cycleFrames: 0, aniFrames: 0, hist: []};
  const where = () => { const t = p.stack[p.stack.length - 1]; return t ? t.name : '-'; };
  const sum = bm => bm && bm.pix ? crypto.createHash('md5').update(bm.pix).digest('hex') : null;
  const buffersOf = d => {
    if (!d) return [];
    const b = [];
    if (d.buffer) b.push(d.buffer);
    if (d.under && d.under.buffer) b.push(d.under.buffer);
    for (const s of d.splits || []){ if (s.buffer) b.push(s.buffer); if (s.under && s.under.buffer) b.push(s.under.buffer); }
    return [...new Set(b)];
  };
  const FLIP_LOOP = 10;
  const DBL_LOOPS = new Set(['WGame', 'UnderGame', 'HospGame']);
  // the frame a VBI-flipped display is torn down (its last pass, often the
  // one right after an outcome forced as tests/emu did): not a flip loop
  D.cleanFrame = -1;
  for (const n of ['WCleanCopList', 'HospCleanCopList']){
    const f0 = p.C[n];
    if (typeof f0 === 'function') p.C[n] = function(...a){ D.cleanFrame = E.clock.frame; return f0.apply(this, a); };
  }
  D.lastFlip = -1e9;
  const flip = p.C.FlipAniDisplay;
  p.C.FlipAniDisplay = function(...a){ D.lastFlip = E.clock.frame; D.lastFlipCtx = where(); return flip.apply(this, a); };
  const isAni = d => !!d && G.AniUsers > 0 && (d === G.OnView || d === G.OffView);
  // the VBI-flipped displays (review fix): the war game's G.WCL and the
  // maze / hospital's G.hosp_copper are double buffered as well (the
  // VBI swaps CPlanes / CPlanes1); a change of their playfield (d.buffer,
  // not the single-buffered bar split) while shown is a tear: kind 'dbl'
  const isDbl = d => !!d && ((G.WCL && d === G.WCL) || (G.hosp_copper && d === G.hosp_copper));
  // latch: the frame is rendered now (WaitBOVP); the tear check is made here
  const latch = E.screen.latch.bind(E.screen);
  E.screen.latch = () => {
    const f = E.clock.frame;
    const before = D.latched;
    latch();
    if (Math.floor(E.clock.pos) === f && before !== f){
      D.latched = f; D.latches++;
      const d = E.screen.current;
      D.latchPal0 = d && d.palette ? d.palette[0] : null;    // what the latched render used
      D.latchPal = d && d.palette ? Array.from(d.palette.slice(0, 32), x => x & 0xFFF) : null;
      checkTear(f, 'latch');
    }
  };
  function checkTear(f, at){
    if (!D.sums || D.sums.frame !== f) return;
    const now = D.sums.bufs.map(sum);
    if (now.some((s, i) => s !== D.sums.sums[i])){
      // a page drawn into while shown inside a loop that flips (a flip
      // within the last FLIP_LOOP vblanks): the wrong page; a static
      // screen drawn while shown (AskYesNo's YES/NO, as the original drew
      // them on the visible page): 'static'
      // (a VBI-flipped playfield: torn only while its game loop runs; a
      // text box drawn over it after the loop, as the original did, is
      // 'static'; the teardown's free_planes - WCleanCopList /
      // HospCleanCopList, then the planes freed in the same frame - is no
      // drawing: the original's FreeMem left the bytes, the port empties
      // them; not a tear)
      const mainChanged = D.sums.dbl && D.sums.bufs[0] === D.sums.main && now[0] !== D.sums.sums[0] &&
        !!(D.sums.main.pix && D.sums.main.pix.length);
      const kind = D.sums.ani ? (f - D.lastFlip <= FLIP_LOOP && D.lastFlipCtx === D.sums.ctx ? 'ani' : 'static') :
        mainChanged ? (DBL_LOOPS.has(D.sums.ctx) && D.cleanFrame !== f ? 'dbl' : 'static') : 'other';
      const key = kind + ':' + D.sums.ctx;
      D.tears[key] = (D.tears[key] || 0) + 1;
      if (D.tearFrames.length < 200) D.tearFrames.push({f, kind, ctx: D.sums.ctx, at, age: D.sums.age, dark: D.sums.dark,
        changed: now.map((x, i) => x !== D.sums.sums[i] ? i + ':' + (D.sums.bufs[i].pix ? D.sums.bufs[i].pix.length : '-') : null).filter(Boolean)});
    }
    D.sums = null;
  }
  let exp = null;          // what the VBI left this frame
  E.clock.every(k => {
    D.frames++;
    const d = E.screen.current;
    // ---- tear bookkeeping: the shown buffers at the frame's start
    D.sums = {frame: k, bufs: buffersOf(d), ani: isAni(d), dbl: isDbl(d), main: d && d.buffer, disp: d, ctx: where()};
    if (D.sums.dbl) D.dblFrames = (D.dblFrames || 0) + 1;
    if (d !== D.shownDisp){ D.shownDisp = d; D.shownSince = k; }
    D.sums.age = k - D.shownSince;
    D.sums.dark = !!(d && d.palette) && Array.from(d.palette.slice(0, 32)).every(x => (x & 0xFFF) === (d.palette[0] & 0xFFF));
    D.sums.sums = D.sums.bufs.map(sum);
    // ---- palette as the VBI left it
    exp = null;
    if (isAni(d)){
      D.aniFrames++;
      const src = G.Cycling ? G.CycleCMap : G.colours;
      exp = {f: k, pal: Array.from({length: 32}, (_, i) => src[i] & 0xFFF), d};
      const shown = Array.from(d.palette.slice(0, 32), x => x & 0xFFF);
      if (shown.join() !== exp.pal.join() && D.palBad.length < 50)
        D.palBad.push({f: k, ctx: where(), shown: shown.slice(0, 8), want: exp.pal.slice(0, 8)});
    }
    // ---- fades
    trackFade(k);
    // ---- cycling
    if (G.Cycling && G.AniUsers){
      D.cycleFrames++;
      for (let i = 0; i < 4; i++){
        const r = G.CRanges[i];
        if (r.low === r.high || r.rate === 36) continue;
        const key = `${where()}:${r.low}-${r.high}@${r.rate}${r.flags & 2 ? 'r' : ''}`;
        const c = D.cycles[key] || (D.cycles[key] = {frames: 0, rotations: 0, bad: 0});
        c.frames++;
        if (c.prevCount !== undefined){
          let want = c.prevCount + r.rate, rot = 0;
          want = (want << 16) >> 16;
          if (want >= 16384){ want -= 16384; rot = 1; }
          if (want !== r.count){ c.bad++; if (D.cycleBad.length < 20) D.cycleBad.push({f: k, key, prev: c.prevCount, count: r.count}); }
          c.rotations += rot;
        }
        c.prevCount = r.count;
      }
    } else for (const c of Object.values(D.cycles)) c.prevCount = undefined;
  }, -1000);
  // a fade: SetupFade runs inside UpdateColors (G.fade_on && G.fading,
  // FlipAniDisplay's first call); the VBI then steps it: the first step in
  // the next frame, then every FadeReload frames, FadeCount steps in all,
  // the last one exactly the destination
  const upd = p.C.UpdateColors;
  p.C.UpdateColors = function(...a){
    const armed = G.fade_on && G.fade_mode;
    const r = upd.apply(this, a);
    if (armed && !G.fade_on){
      if (D.fade && D.fade.state === 'on'){ D.fade.state = 'interrupted'; D.fade.end = E.clock.frame; }
      D.fade = {setup: E.clock.frame, ctx: where(), steps: G.FadeCount, reload: G.FadeReload, state: 'on',
        to: Array.from(G.FadeEndCMap, x => x & 0xFFF), last: Array.from(G.colours, x => x & 0xFFF), monotonic: true};
      D.fade.want = 1 + (D.fade.steps - 1) * D.fade.reload;
      D.fades.push(D.fade);
    }
    return r;
  };
  function trackFade(k){
    const fd = D.fade;
    if (!fd || fd.state !== 'on' || k <= fd.setup) return;
    if (!G.AniUsers){ fd.state = 'interrupted'; fd.end = k; return; }
    // the game turned the fade off (fade_mode 0, a new colour map) before
    // its last step: stopped by the program, not by the fade
    if (!G.fading && G.FadeCount !== 0){ fd.state = 'stopped'; fd.end = k; fd.left = G.FadeCount; return; }
    const cur = Array.from(G.colours, x => x & 0xFFF);
    // every gun moves towards the destination, never away
    for (let i = 0; i < 32 && fd.monotonic; i++) for (const sh of [0, 4, 8]){
      const a = (fd.last[i] >> sh) & 15, b = (cur[i] >> sh) & 15, t = (fd.to[i] >> sh) & 15;
      if (Math.abs(t - b) > Math.abs(t - a)){ fd.monotonic = false; fd.away = {f: k, colour: i, shift: sh, from: a, to: b, dest: t}; }
    }
    fd.last = cur;
    if (G.FadeCount === 0){
      fd.end = k;
      fd.frames = k - fd.setup;
      fd.exact = cur.join() === fd.to.join();
      fd.state = 'done';
    }
  }
  // right after the frame's rendering: the tear check (unless latched),
  // and the border colour against the VBI's palette
  E.clock.onFrame(k => {
    if (D.latched !== k - 1) checkTear(k - 1, 'frame end');
    if (exp && exp.f === k - 1 && E.screen.current){
      const d = exp.d, top = (d.y === undefined ? 44 : d.y) > 0 && !(d.splits || []).some(s => s.line <= -(d.y || 44));
      const pal0 = D.latched === k - 1 ? D.latchPal0 : d.palette[0];
      // (review fix) the palette the frame was RENDERED with is the VBI's
      // of that frame: a write to the shown palette after the VBI (by the
      // program, mid-frame) is on screen but the frame-start check above
      // cannot see it (the VBI rewrites it before the next check), and the
      // border check alone compares the render with that same palette
      const rp = D.latched === k - 1 ? D.latchPal : (d.palette ? Array.from(d.palette.slice(0, 32), x => x & 0xFFF) : null);
      if (rp && E.screen.current === d && rp.join() !== exp.pal.join()){
        D.renderPalBad = (D.renderPalBad || 0) + 1;
        if (D.palBad.length < 50) D.palBad.push({f: k - 1, ctx: where(), rendered: true, shown: rp.slice(0, 8), want: exp.pal.slice(0, 8)});
      }
      if (top && pal0 !== null && E.screen.frame[0] !== E.screen.rgb(pal0)){
        D.borderBad++;
        if (!D.borderAt) D.borderAt = [];
        if (D.borderAt.length < 5) D.borderAt.push({f: k - 1, ctx: where(), shown: E.screen.frame[0].toString(16), pal0: d.palette[0].toString(16), latched: D.latched === k - 1});
      }
    }
  });
  return D;
}

// The game's sound calls (the sfx / music units' entry points, as the
// game's code calls them through C), with the frame, the program's time
// position and the C entry on top of the play stack:
//   samples  every ReadIFFSample: handle -> {file, period, length}
//   ev       [{f, pos, fn, args, ctx, sample}] for PlaySample, Quiet,
//            RealQuiet, SetSampVals, StopAllSound, StealTrack, ResumeTrack,
//            RampVolume, PlaySong, LoadSong (args[0] = the song's name),
//            UnloadSong, LocationMusic (args: CurrMapLoc, CurrBackGround,
//            GenericSong at the call; then the song it chose and the volume)
function soundLog(p){
  const {C, G, E} = p;
  const L = {samples: {}, ev: [], scenes: {}, pass: null};   // pass: the running scene's pass index
  const where = () => { const t = p.stack[p.stack.length - 1]; return t ? t.name : null; };
  const songName = s => { for (const n of SONGS) if (G[n] === s) return n; return s && s.buf ? 'COMJINGLE(string)' : String(s); };
  const fname = n => typeof n === 'string' ? n : p.jstr(n);
  const wrap = (name, before, after) => {
    const f = C[name];
    if (typeof f !== 'function') return;
    C[name] = function(...a){
      const e = before ? before(a) : null;
      const r = f.apply(this, a);
      if (after){
        if (r && typeof r.then === 'function') return r.then(v => { after(a, v, e); return v; });
        after(a, r, e);
      }
      return r;
    };
  };
  const rec = (fn, args, extra) => {
    const e = Object.assign({f: E.clock.frame, pos: E.clock.pos, fn, args, ctx: where(), pass: L.pass}, extra || {});
    L.ev.push(e);
    return e;
  };
  wrap('ReadIFFSample', null, (a, h) => {
    if (h) L.samples[h] = {file: fname(a[0]), period: a[1] && a[1].v, length: a[2] && a[2].v, f: E.clock.frame, ctx: where()};
  });
  const sampleOf = h => h === G.Silence ? 'silence' : (L.samples[h] ? L.samples[h].file : (h ? '?' + h : 'NULL'));
  // (the sample as it is now: a handle is reused once its sample is freed)
  const smpNow = h => ({sample: sampleOf(h), slen: L.samples[h] ? L.samples[h].length : null});
  wrap('PlaySample', a => rec('PlaySample', [a[0], a[1], a[2], a[3], a[4]], smpNow(a[0])));
  // StartSample = ChannelBusy + PlaySample (sfx.c), whose inner call is direct
  wrap('StartSample', a => rec('PlaySample', [a[0], a[1], a[2], a[3], a[4]], Object.assign(smpNow(a[0]), {via: 'StartSample'})));
  for (const n of ['ReleaseChannels', 'Quiet', 'RealQuiet', 'SetSampVals', 'StopAllSound', 'StealTrack', 'ResumeTrack', 'RampVolume', 'PlaySong', 'UnloadSong'])
    wrap(n, a => rec(n, a.map(x => typeof x === 'number' ? x : 0)));
  wrap('LoadSong', a => rec('LoadSong', [songName(a[0])]));
  wrap('LocationMusic', () => rec('LocationMusic', [G.CurrMapLoc, G.CurrBackGround, G.GenericSong]),
    (a, r, e) => {
      const after = L.ev.slice(L.ev.indexOf(e) + 1);
      const ld = after.find(x => x.fn === 'LoadSong');
      e.song = ld ? ld.args[0] : null;
      e.volume = G.MusicVolume;
      e.radio = after.filter(x => x.fn === 'PlaySample').map(x => [x.sample, x.args[3], x.args[4]]);
    });
  // every scene's per-pass callback (PlayScene): the pass start positions
  const ps = C.PlayScene;
  C.PlayScene = function(dir, ev, name, draw){
    const n = p.jstr(name);
    const sc = (L.scenes[n] = L.scenes[n] || []);
    const run = {f: E.clock.frame, ticks: [], ev0: L.ev.length};
    sc.push(run);
    const tick = draw || C.UpdateDrawList;
    const w = async function(...a){ run.ticks.push(E.clock.pos); L.pass = run.ticks.length - 1; return tick.apply(this, a); };
    const r = ps.call(this, dir, ev, name, w);
    return r && typeof r.then === 'function' ? r.then(v => { L.pass = null; return v; }) : r;
  };
  return L;
}

// ============================================================================
// 3. Songs: the game's own LoadSong against the original driver's traces.
//
// build/webport/golden/song_<Song>.json (tools/gen_sonix_golden.py) holds,
// per song, the image a LoadSong builds (score, instruments, expanded
// samples, at the rig's addresses), a script (init, play, volume 155,
// ticks, StealTrack(1) / ResumeTrack(1) a third of the way, StopSound)
// and every register write the ORIGINAL 68000 driver made running it.
// tests/sonix.test.js runs the port's sequencer on that image. Here the
// image is the one the game builds in the port: C.LoadSong(G.<Song>) in a
// booted game (at the load requester, where nothing else plays), into
// E.audio's heap. Checked per song:
//   data     the score, every instrument and sample the game loaded equal
//            the image's bytes (the score's instrument pointers compared as
//            the instruments they point to)
//   replay   the script run by the port's driver (sonix-core.js) over a copy
//            of the game's heap gives, tick by tick and voice by voice,
//            what the original's register writes gave (a sound began and
//            from where - as region + offset, the heaps' addresses differ -,
//            what follows, period, volume, on/off, the tick rate), and the
//            same chip buffer (synth waves)
//   live     PlayScore through the game's path (the rig's worklet) starts
//            the song: tb_PlayMode 1 reported back, sound on the voices
//            (output level), no processor error
// ============================================================================
function voiceModel(norm){
  const ch = [0, 1, 2, 3].map(() => ({on: false, latch: [0, 0], per: 0, vol: 0, began: null}));
  return {
    ch, timer: [],
    start(v, a, l, p, vol){ const c = ch[v]; c.latch = [a, l]; c.per = p; c.vol = vol; if (!c.on){ c.on = true; c.began = [a, l]; } },
    queue(v, a, l){ ch[v].latch = [a, l]; },
    set(v, p, vol){ ch[v].per = p; ch[v].vol = vol; },
    stop(v){ ch[v].on = false; },
    snap(){
      const n = x => x ? [norm(x[0]), x[1]] : null;
      const s = ch.map(c => [c.on, n(c.began), n(c.latch), c.on ? c.per : null, c.on ? c.vol : null]);
      for (const c of ch) c.began = null;
      const t = this.timer; this.timer = [];
      return JSON.stringify([s, t]);
    },
  };
}
function registerModel(norm){
  const m = voiceModel(norm), lc = [0, 0, 0, 0];
  let talo = 0, tahi = 0;
  m.write = (addr, size, v) => {
    if (addr === 0xDFF096){
      for (let c = 0; c < 4; c++) if (v & (1 << c)){
        const C = m.ch[c];
        if (v & 0x8000){ if (!C.on){ C.on = true; C.began = C.latch.slice(); } }
        else C.on = false;
      }
    } else if (addr >= 0xDFF0A0 && addr < 0xDFF0E0){
      const c = (addr - 0xDFF0A0) >> 4, r = (addr - 0xDFF0A0) & 15, C = m.ch[c];
      if (r === 0) lc[c] = ((v << 16) | (lc[c] & 0xFFFF)) >>> 0;
      else if (r === 2){ lc[c] = ((lc[c] & 0xFFFF0000) | v) >>> 0; C.latch[0] = lc[c]; }
      else if (r === 4) C.latch[1] = v;
      else if (r === 6) C.per = v;
      else if (r === 8) C.vol = v;
    } else if (addr === 0xBFE401) talo = v;
    else if (addr === 0xBFE501) tahi = v;
    else if (addr === 0xBFEE01 && (v & 0x11) === 0x11) m.timer.push((tahi << 8) | talo);
  };
  return m;
}
// an address as region + offset
function normaliser(regions){
  return a => {
    for (const r of regions) if (r.a && a >= r.a && a < r.a + Math.max(r.n, 1)) return r.name + '+' + (a - r.a);
    return 'abs:' + a;
  };
}
// run p's game function f (a promise) while the clock runs
async function during(p, f, max = 3000){
  let done = false, err = null, val;
  f().then(v => { done = true; val = v; }, e => { err = e; });
  for (let i = 0; i < max && !done && !err; i++){ await new Promise(r => setImmediate(r)); if (!done && !err) await p.step(1); }
  if (err) throw err;
  if (!done) throw new Error('did not finish in ' + max + ' frames');
  return val;
}
const KNOWN_IMAGE_DIFFS = {
  TitleSong: {data: ['score: 1 bytes differ (first at +88)', 'inst4: not loaded by the game (the image has 32 bytes)'],
    replay: '"ss4+', note: 'o.rff (instrument 4, slot 24) is not loaded, as in the original (src/c/music.c LoadSong: ' +
      'arc_length zeroed by arc_open); the golden image has it, so the replay differs from the first note it plays'},
};
async function checkSong(p, name){
  const {C, G, E} = p;
  const r = {song: name, data: [], replay: null, live: null, notes: []};
  const file = path.join(GOLDEN, `song_${name}.json`);
  if (!fs.existsSync(file)){ r.replay = 'n/a (no golden trace: tools/gen_sonix_golden.py)'; return r; }
  const Gd = JSON.parse(fs.readFileSync(file, 'utf8'));
  await during(p, async () => { await C.UnloadSong(); await C.LoadSong(G[name]); });
  if (!G.score_data){ r.data.push('LoadSong loaded nothing'); return r; }
  const heap = E.audio.heap;
  // the golden image
  const gmem = new Uint8Array(0x100000), gsize = {};
  for (const [a, b64] of Gd.blocks){ const b = Buffer.from(b64, 'base64'); gmem.set(b, a); if (!(a in gsize) || b.length > gsize[a]) gsize[a] = b.length; }
  const gReg = [{name: 'score', a: Gd.score, n: gsize[Gd.score]}, {name: 'chip', a: Gd.chipbuf, n: 1032}];
  const pReg = [{name: 'score', a: G.score_data, n: G.score_size}, {name: 'chip', a: G.SonixBuffer, n: 1032}];
  Gd.insts.forEach(([ia, sa], i) => {
    gReg.push({name: 'inst' + i, a: ia, n: gsize[ia] || 0}, {name: 'ss' + i, a: sa, n: gsize[sa] || 0});
    pReg.push({name: 'inst' + i, a: G.inst_data[i], n: G.inst_size[i]}, {name: 'ss' + i, a: G.ss_data[i], n: G.ss_size[i]});
  });
  if (G.num_insts !== Gd.insts.length) r.data.push(`instruments: ${G.num_insts}, the image ${Gd.insts.length}`);
  const gn = normaliser(gReg), pn = normaliser(pReg);
  // data, region by region (the score's pointer slots by what they point to)
  const ptrSlots = new Set();
  for (let k = 0; k < 16; k++) ptrSlots.add(0x40 + 4 * k);
  for (const reg of pReg){
    const g = gReg.find(x => x.name === reg.name);
    if (reg.name === 'chip') continue;
    if (!reg.a){ r.data.push(`${reg.name}: not loaded by the game (the image has ${g.n} bytes)`); continue; }
    if (reg.n !== g.n && !(reg.name.startsWith('ss') && G.ss_size[+reg.name.slice(2)] === 0x2000))
      r.data.push(`${reg.name}: ${reg.n} bytes, the image ${g.n}`);
    let diff = 0, first = -1;
    for (let i = 0; i < Math.min(reg.n, g.n); i += 1){
      if (reg.name === 'score' && i >= 0x40 && i < 0x80){
        const slot = 0x40 + ((i - 0x40) & ~3);
        if (i !== slot) continue;
        const pv = (heap[reg.a + i] << 24 | heap[reg.a + i + 1] << 16 | heap[reg.a + i + 2] << 8 | heap[reg.a + i + 3]) >>> 0;
        const gv = (gmem[g.a + i] << 24 | gmem[g.a + i + 1] << 16 | gmem[g.a + i + 2] << 8 | gmem[g.a + i + 3]) >>> 0;
        if ((pv ? pn(pv) : 0) !== (gv ? gn(gv) : 0)){ diff++; if (first < 0) first = i; }
        continue;
      }
      // a synth instrument's filter table is built by InitInstrument
      if (reg.name.startsWith('ss') && G.ss_size[+reg.name.slice(2)] === 0x2000) break;
      if (heap[reg.a + i] !== gmem[g.a + i]){ diff++; if (first < 0) first = i; }
    }
    if (diff) r.data.push(`${reg.name}: ${diff} bytes differ (first at +${first})`);
  }
  // replay the script over a copy of the game's heap
  const mem = new Uint8Array(heap);
  const mine = voiceModel(pn), gold = registerModel(gn);
  const S = makeSonixCore(mem, {start: mine.start.bind(mine), queue: mine.queue.bind(mine), set: mine.set.bind(mine),
    stop: mine.stop.bind(mine), timer: c => mine.timer.push(c)}, {chip: G.SonixBuffer});
  let gi = 0, bad = 0, chipBad = 0, ticks = 0, first = '';
  const check = () => {
    const g = Gd.trace[gi++];
    for (const [a, sz, v] of (g[0] === 'tick' ? g[1] : g[2])) gold.write(a, sz, v);
    const want = gold.snap(), got = mine.snap();
    if (want !== got && !bad++) first = `item ${gi - 1} (${g[0]}${g[0] === 'call' ? ' ' + g[1] : ''}, tick ${ticks}): want ${want.slice(0, 200)} got ${got.slice(0, 200)}`;
    if (g[0] === 'tick'){
      const cb = Buffer.from(g[2], 'base64');
      if (Buffer.compare(cb, Buffer.from(mem.subarray(G.SonixBuffer, G.SonixBuffer + cb.length))) !== 0 && !chipBad++ && !first) first = `chip buffer differs at tick ${ticks}`;
    }
  };
  try {
    for (const e of Gd.events){
      switch (e[0]){
      case 'init': S.startSonix(); check(); for (let i = 0; i < G.num_insts; i++){ S.initInstrument(G.inst_data[i], G.ss_data[i]); check(); } break;
      case 'play': S.playScore(G.score_data, 0, -1, -1, 0); check(); break;
      case 'vol': S.setVolume(e[1]); break;
      case 'steal': S.stealTrack(e[1]); check(); break;
      case 'resume': S.resumeTrack(e[1]); check(); break;
      case 'stopsound': S.stopSound(); check(); break;
      case 'tick': S.tick(); ticks++; check(); break;
      }
    }
    r.replay = !bad && !chipBad ? `identical (${ticks} ticks)` : `DIFF ticks:${bad} chip:${chipBad} first: ${first}`;
  } catch (e){ r.replay = 'ERROR ' + (e && e.message); }
  // live: the game's PlaySong through the worklet
  const av = p.av, f0 = p.frame, ops0 = av.ops.length, err0 = av.errors.length;
  C.PlaySong(-1);
  await p.step(150);
  const lv = av.level.slice(-120), level = lv.reduce((s, x) => s + x[0] + x[1], 0) / lv.length;
  const voices = new Set(av.ops.slice(ops0).filter(o => o.src === 'music' && o.op === 'start').map(o => o.v));
  r.live = {playMode: E.audio.tb.PlayMode, level: +level.toFixed(5), voices: [...voices].sort(), errors: av.errors.length - err0};
  // MAINTITLE's fifth instrument (o.rff from Desert1:sfx): the original's
  // LoadSong loses it (src/c/music.c: arc_open zeroes arc_length for a name
  // the archive lacks, so the instrument gets AllocMem(0) = 0); the golden
  // image (tools/story's sonixrig) has it. The port does what the game did:
  // the data differ there only, and the replay until the score first plays it.
  const known = KNOWN_IMAGE_DIFFS[name];
  if (known && JSON.stringify(r.data) === JSON.stringify(known.data) && (/^identical/.test(r.replay) || r.replay.includes(known.replay))){
    r.notes.push(known.note);
    r.data = []; r.replay = 'as the game (see notes): ' + r.replay.slice(0, 60);
  }
  r.ok = !r.data.length && /^(identical|as the game)/.test(r.replay) && r.live.playMode !== 0 && r.live.level > 1e-4 && !r.live.errors;
  await during(p, async () => { await C.UnloadSong(); });
  await p.step(5);
  return r;
}

// ============================================================================
// 4. Rules over a run (the rigs' logs), each an independent expectation:
//    the original's code (src/c, the byte-exact reconstruction) or the
//    original's measurements (the scratch specs' tables, numbers only).
// ============================================================================
// the war-game samples as the original loaded them (sfx-spec: VHDR rate ->
// ReadIFFSample's period 3579545 / rate, BODY bytes)
const SAMPLE_SPEC = {ants: [441, 12660], exp: [447, 8330], jet: [325, 16110], biplane: [596, 12234], tank: [715, 12130],
  tankidle: [483, 1204], screeeems: [428, 11490]};
// songsel.c LocationMusic: the song per place (null: none; 'generic': the
// rotating Generic0-3; 'radio': the 'rs' sample on voices 0 and 1 at $30)
function expectedLocationSong(loc, back, generic){
  switch (loc){
  case 5: case 6: case 7: return ['FarmersSong', 255];
  case 21: return ['MilitarySong', 255];
  case 22: return ['IdaSong', 255];
  case 23: return back === 17 ? ['WindSong', 0x50] : [null, 255];
  case 26: return ['Generic4Song', 255];
  case 27: case 28: return ['radio', 255];
  case 30: return ['ElmerSong', 255];
  case 38: return ['IceSong', 255];
  default: return ['Generic' + (generic & 3) + 'Song', 255];
  }
}
// the opening's cue sheet (opening.c OpenTick): tick -> the calls in it
const INTRO_CUES = [[0, 'PlaySong'], [160, 'RampVolume(110,60)'], [200, 'StealTrack(3)'], [202, 'PlaySample(voice1,3,63)'],
  [204, 'Quiet(3)'], [310, 'RampVolume(400,220)'], [379, 'StealTrack(2)'], [379, 'PlaySample(met,3,63)'],
  [381, 'PlaySample(met,2,63)'], [389, 'PlaySample(exp,3,63)'], [391, 'PlaySample(exp,2,63)'], [394, 'Quiet(2)'],
  [394, 'Quiet(3)'], [400, 'ResumeTrack(2)'], [400, 'ResumeTrack(3)'], [477, 'StopAllSound']];
// The ORIGINAL's intro, measured (FS-UAE A500 cycle-exact, a breakpoint on
// OpenTick logging MovE_VB's vblank counter; pacing-spec.md "Intro !OPN"):
// the vblank at which each of the first 400 passes started, from the first.
const ORIGINAL_INTRO_TICKS = [0,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,6,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,
  27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,
  68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91,92,93,94,95,96,97,98,99,100,101,102,103,104,105,
  106,107,108,109,110,111,112,113,114,115,116,117,118,119,120,121,122,124,125,126,127,128,129,130,131,132,133,134,135,136,
  137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,165,171,177,183,189,195,201,207,
  213,219,225,230,235,241,246,251,256,261,266,271,276,281,286,291,296,301,306,311,316,321,326,331,336,341,346,351,356,361,
  366,371,376,381,386,391,396,401,406,411,416,421,426,431,436,441,446,451,456,461,466,471,476,481,486,491,496,501,506,511,
  516,521,526,531,536,541,546,551,556,561,566,571,576,581,586,591,596,601,606,611,616,621,626,631,636,641,646,651,656,661,
  666,671,676,681,686,691,696,701,706,711,716,721,726,731,736,741,746,751,756,761,766,771,776,781,787,792,797,802,807,813,
  818,824,829,835,841,847,853,859,865,871,877,883,889,895,900,906,912,918,924,930,936,942,948,954,960,966,972,978,984,990,
  996,1002,1007,1013,1019,1025,1031,1037,1042,1048,1053,1059,1065,1071,1077,1083,1088,1094,1100,1105,1110,1116,1121,1127,
  1132,1138,1143,1149,1154,1159,1165,1170,1176,1181,1187,1192,1198,1203,1208,1214,1219,1225,1230,1235,1240,1246,1251,1256,
  1262,1267,1273,1278,1284,1290,1296,1302,1308,1314,1320,1326,1331,1337,1342,1348,1353,1358,1363,1368,1375,1380];
const CUE_TOLERANCE = +(process.env.AV_CUE_TOL || 5);     // vblanks (100 ms): a cue this far off is heard off the music
const hist = a => a.reduce((h, g) => (h[g] = (h[g] || 0) + 1, h), {});
const base = f => String(f || '').split(/[:/]/).pop().toLowerCase();

class Report {
  constructor(name){ this.name = name; this.checks = []; this.info = {}; }
  check(name, ok, detail){ this.checks.push({name, ok: !!ok, detail: detail === undefined ? '' : detail}); return ok; }
  get ok(){ return this.checks.every(c => c.ok); }
}

// the intro: cue sheet, cue timing against the measured original, pacing
function introRules(p, R){
  const run = (p.snd.scenes['!OPN'] || [])[0];
  if (!R.check('intro: !OPN played', run && run.ticks.length, run ? run.ticks.length + ' passes' : 'not played')) return;
  const t = run.ticks;
  R.check('intro: 478 passes (T_END)', t.length === 478, t.length);
  // which pass each sound call was made in
  const ev = p.snd.ev.slice(run.ev0).filter(e => e.ctx === 'PlayOpening' || e.ctx === null);
  const inPass = pos => { let i = 0; while (i + 1 < t.length && t[i + 1] <= pos) i++; return i; };
  const label = e => {
    if (e.fn === 'PlaySample') return `PlaySample(${base(e.sample)},${e.args[3]},${e.args[4]})`;
    if (e.fn === 'RampVolume') return `RampVolume(${e.args[0]},${e.args[1]})`;
    if (['StealTrack', 'ResumeTrack', 'Quiet'].includes(e.fn)) return `${e.fn}(${e.args[0]})`;
    return e.fn;
  };
  const got = ev.filter(e => !['LoadSong', 'UnloadSong'].includes(e.fn) && e.pos >= t[0]).map(e => [e.pass == null ? inPass(e.pos) : e.pass, label(e)]);
  const want = INTRO_CUES.map(([k, l]) => [k, l === 'PlaySample(voice1,3,63)' ? l : l]);
  R.check('intro: the cue sheet (every sound call in its pass)', JSON.stringify(got) === JSON.stringify(want),
    JSON.stringify(got));
  // EXP_PERIOD 900, not the file's
  const exps = ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'exp');
  R.check('intro: the explosions at period 900', exps.length === 2 && exps.every(e => e.args[1] === 900), exps.map(e => e.args[1]).join());
  // cue timing: the vblank each cue's pass started, from the first pass
  const fr = t.map(x => Math.floor(x) - Math.floor(t[0]));
  const cues = [160, 200, 202, 204, 310, 379, 381, 389, 391, 394];
  const d = cues.map(k => [k, fr[k], ORIGINAL_INTRO_TICKS[k], fr[k] - ORIGINAL_INTRO_TICKS[k]]);
  R.info.introCues = d.map(([k, a, b, x]) => `${k}: port ${a} original ${b} (${x >= 0 ? '+' : ''}${x})`);
  const worst = d.reduce((m, x) => Math.abs(x[3]) > Math.abs(m[3]) ? x : m, d[0]);
  R.check(`intro: every cue within ${CUE_TOLERANCE} vblanks of the original's`, d.every(x => Math.abs(x[3]) <= CUE_TOLERANCE),
    `worst pass ${worst[0]}: port ${worst[1]}, original ${worst[2]} (${worst[3]} vblanks); ` + R.info.introCues.join('; '));
  // pacing histogram (vblanks per pass), title cards (0-169) and the animation (170-398)
  const gaps = fr.slice(1).map((x, i) => x - fr[i]);
  const og = ORIGINAL_INTRO_TICKS.slice(1).map((x, i) => x - ORIGINAL_INTRO_TICKS[i]);
  const hp = [hist(gaps.slice(0, 170)), hist(gaps.slice(170, 399))], ho = [hist(og.slice(0, 170)), hist(og.slice(170, 399))];
  R.info.introPacing = {port: hp, original: ho, portAfter399: hist(gaps.slice(399))};
  const n = (h, k) => h[k] || 0;
  R.check('intro: title-card passes take 0-1 vblanks (original 155x1, 14x0, 1x2)',
    n(hp[0], 0) + n(hp[0], 1) >= 165, JSON.stringify(hp[0]));
  R.check('intro: animation passes 5-6 vblanks, within 10 passes of the original (148x5 78x6)',
    Math.abs(n(hp[1], 5) - n(ho[1], 5)) <= 10 && Math.abs(n(hp[1], 6) - n(ho[1], 6)) <= 10,
    `port ${JSON.stringify(hp[1])}, original ${JSON.stringify(ho[1])}`);
  R.check('intro: total length within 1% of the original (passes 0-399)',
    Math.abs(fr[399] - ORIGINAL_INTRO_TICKS[399]) <= ORIGINAL_INTRO_TICKS[399] * 0.01, `port ${fr[399]}, original ${ORIGINAL_INTRO_TICKS[399]}`);
  // the sound itself: the title song sounds, the voice sample starts on
  // voice 3 at its cue, everything stops at the end
  const lv = p.av.level, f0 = run.f;
  const avg = (a, b) => { const x = lv.slice(a, b); return x.reduce((s, y) => s + y[0] + y[1], 0) / Math.max(1, x.length); };
  R.check('intro: the title song is heard (output level, first 100 vblanks)', avg(f0 + 5, f0 + 105) > 1e-3, avg(f0 + 5, f0 + 105).toFixed(4));
  const vs = p.av.ops.find(o => o.src === 'sfx' && o.op === 'start' && o.v === 3 && o.t > (f0 + 300) / FPS);
  R.check('intro: the voice sample starts on voice 3 (left) at its cue', vs && Math.abs(vs.t * FPS - (f0 + t[202] - t[0])) < 12,
    vs ? `audio t ${(vs.t * FPS).toFixed(1)} vblanks, pass 202 at ${(f0 + t[202] - t[0]).toFixed(1)}` : 'none');
  const end = Math.floor(t[t.length - 1]) + 3;
  R.check('intro: silent after StopAllSound', avg(end + 2, end + 20) < 1e-6, avg(end + 2, end + 20));
}

// sound rules for any run
function soundRules(p, R, opt = {}){
  const av = p.av, L = p.snd;
  R.check('audio: no error in the sound processor', !av.errors.length, av.errors.slice(0, 2).join(' | '));
  const viol = av.violations;
  R.check('audio: the music never writes a voice the game has stolen, nor starts a note after StopSound', !viol.length,
    viol.slice(0, 3).map(v => `${v.rule} (voice ${v.v}, ${v.op}, t ${(v.t * FPS).toFixed(0)})`).join('; '));
  // every PlaySample: a loaded sample, a channel, a volume, a length within it
  const bad = [];
  for (const e of L.ev.filter(x => x.fn === 'PlaySample')){
    const [h, per, len, ch, vol] = e.args;
    const why = !h ? 'NULL sample' : e.slen == null ? 'unknown sample' : ch < 0 || ch > 3 ? 'channel ' + ch : vol < 0 || vol > 64 ? 'volume ' + vol :
      per < 124 ? 'period ' + per : len <= 0 || len > e.slen ? `length ${len} of ${e.slen}` : null;
    if (why) bad.push(`${e.ctx}@${e.f} ${base(e.sample)}: ${why}`);
  }
  R.check('audio: every PlaySample plays a loaded sample within its length (channel 0-3, volume 0-64)', !bad.length, bad.slice(0, 5).join('; '));
  // the war-game samples as the original loaded them
  const sb = [];
  for (const smp of Object.values(L.samples)){
    // the table is the war game's (Desert3:sfx; Desert2:sfx has another, shorter screeeems for people.c)
    const sp = ['WGame', 'Outcome'].includes(smp.ctx) && SAMPLE_SPEC[base(smp.file)];
    if (sp && (smp.period !== sp[0] || smp.length !== sp[1])) sb.push(`${smp.file}: period ${smp.period} length ${smp.length}, original ${sp[0]} ${sp[1]}`);
  }
  R.check('audio: war-game samples loaded with the original\'s period and length (sfx-spec table)', !sb.length, sb.join('; '));
  // LocationMusic: songsel.c's choice, and the song is then played
  const lm = L.ev.filter(e => e.fn === 'LocationMusic');
  const lb = [];
  for (const e of lm){
    const [want, vol] = expectedLocationSong(...e.args);
    const got = want === 'radio' ? (e.radio.length === 2 && e.radio.every(r => base(r[0]) === 'rs' && r[2] === 0x30) &&
      e.radio[0][1] === 0 && e.radio[1][1] === 1 ? 'radio' : 'radio? ' + JSON.stringify(e.radio)) : e.song;
    if (got !== want || (want && want !== 'radio' && e.volume !== vol)) lb.push(`place ${e.args[0]} (back ${e.args[1]}, generic ${e.args[2]}): ${got} vol ${e.volume}, want ${want} vol ${vol}`);
  }
  R.info.locationMusic = lm.map(e => `${e.args[0]}:${e.song || (e.radio.length ? 'radio' : '-')}`);
  if (lm.length) R.check(`audio: LocationMusic chose songsel.c's song (${lm.length} visits)`, !lb.length, lb.slice(0, 5).join('; '));
  // songs: each LoadSong's PlaySong is heard
  R.info.songs = [...new Set(L.ev.filter(e => e.fn === 'LoadSong').map(e => e.args[0]))];
  // war-game explosions (explode.c DoExplode / plane.c): ch1, after StealTrack(1)
  const war = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'exp' && e.args[3] === 1);
  const wb = [];
  for (const e of war){
    const [, per, len, , vol] = e.args, mf = (per - 300) / 100;
    const okBurst = [2, 3, 4].includes(mf) && len === e.slen - (4 - mf) * 1000;
    const okCrash = per === 700 && len === e.slen;
    const stole = L.ev.some(x => x.fn === 'StealTrack' && x.args[0] === 1 && x.f === e.f && x.pos <= e.pos);
    if (!(okBurst || okCrash) || vol !== 63 || !stole) wb.push(`exp@${e.f}: per ${per} len ${len} vol ${vol} stole ${stole}`);
  }
  if (war.length){
    R.check(`audio: war explosions on ch1 with period 300+100*maxFrame, length ExpSize-(4-maxFrame)*1000, after StealTrack(1) (${war.length})`,
      !wb.length, wb.slice(0, 4).join('; '));
    // ch1 is given back (Quiet(1) + ResumeTrack(1), DoExplode's first frame
    // with no burst alive) within a burst's life (at most 9 passes of 5
    // vblanks) unless the battle ends first (UnloadSong)
    const nb = war.filter(e => !L.ev.some(x => ((x.fn === 'ResumeTrack' && x.args[0] === 1) || x.fn === 'UnloadSong') &&
      x.pos > e.pos && x.pos < e.pos + 60));
    R.check('audio: ch1 given back to the music (Quiet(1) + ResumeTrack(1)) after every explosion', !nb.length,
      nb.map(e => '@' + e.f).join());
  }
  const hum = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'ants' && e.ctx !== 'BigAntGame');
  if (hum.length) R.check(`audio: ant hum on ch3 at volume 35 (${hum.length})`, hum.every(e => e.args[3] === 3 && e.args[4] === 35),
    hum.slice(0, 3).map(e => `${e.ctx}@${e.f} ch${e.args[3]} vol ${e.args[4]}`).join('; '));
  const jets = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'jet');
  if (jets.length) R.check('audio: jet roar on ch2, period 325, 16110 bytes, volume 63', jets.every(e => e.args[3] === 2 && e.args[1] === 325 && e.args[2] === 16110 && e.args[4] === 63), '');
  const planes = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'biplane');
  if (planes.length) R.check('audio: plane engine on ch2, period 630 - 8 * altitude (374..622)', planes.every(e => e.args[3] === 2 && e.args[1] >= 374 && e.args[1] <= 622 && (622 - e.args[1]) % 8 === 0), planes.map(e => e.args[1]).slice(0, 5).join());
  const tanks = L.ev.filter(e => e.fn === 'PlaySample' && /^tank/.test(base(e.sample)) && e.ctx === 'WGame');
  if (tanks.length) R.check('audio: tank engine / idle on ch2 (715 / 483)', tanks.every(e => e.args[3] === 2 && [715, 483].includes(e.args[1])), '');
  // the ant death scene (outcome.c DieTick): scream on ch0 + ch2 at pass 47, quiet at 49
  for (const run of (L.scenes['!DIE'] || [])){
    const t = run.ticks, evs = L.ev.slice(run.ev0);
    const pass = pos => { let i = 0; while (i + 1 < t.length && t[i + 1] <= pos) i++; return i; };
    const sc = evs.filter(e => e.fn === 'PlaySample' && /screeeems/.test(base(e.sample)));
    const q = evs.filter(e => e.fn === 'Quiet' && e.pos >= (sc[0] ? sc[0].pos : Infinity));
    R.check('audio: death scene: the scream on ch0 and ch2 in pass 47, Quiet(0), Quiet(2) in pass 49',
      sc.length === 2 && sc.every(e => pass(e.pos) === 47) && sc.map(e => e.args[3]).join() === '0,2' &&
      q.length >= 2 && pass(q[0].pos) === 49 && pass(q[1].pos) === 49 && [q[0].args[0], q[1].args[0]].sort().join() === '0,2', sc.map(e => `ch${e.args[3]} pass ${pass(e.pos)}`).join() + ' / ' + q.slice(0, 2).map(e => `Quiet(${e.args[0]}) pass ${pass(e.pos)}`).join());
    const humStart = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'ants' && e.ctx === 'Outcome' && e.pos <= t[0] + 1);
    R.check('audio: death scene: the ant hum starts with it (ch3, volume 35)', humStart.length >= 1, humStart.length);
  }
  // the nest's final explosion (wgamer.c): ch3 period 1100, 5 vblanks, ch2 1000, 150 vblanks, the ending
  const nb = L.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'exp' && [1100, 1000].includes(e.args[1]));
  if (nb.length){
    const [a, b] = nb;
    const cw = p.snd.ev.find(e => e.fn === 'StopAllSound' && e.ctx === 'CheckWinLose' && e.pos > (b ? b.pos : Infinity));
    R.check('audio: nest explosion: ch3 at 1100, 5 vblanks later ch2 at 1000, the ending 150 vblanks later',
      b && a.args[3] === 3 && b.args[3] === 2 && b.f - a.f === 5 && cw && cw.f - b.f >= 150 && cw.f - b.f <= 152,
      b ? `ch${a.args[3]}@${a.f} ch${b.args[3]}@${b.f} ending@${cw ? cw.f : '-'}` : 'one bang');
  }
  // the ending (ending.c PlayEnding): StopAllSound, UnloadSong, EndSong
  const pe = p.stack && L.ev.filter(e => e.fn === 'LoadSong' && e.args[0] === 'EndSong');
  if (pe.length) R.check('audio: the ending plays EndSong after StopAllSound + UnloadSong', pe.every(e => {
    const i = L.ev.indexOf(e), prev = L.ev.slice(Math.max(0, i - 4), i).map(x => x.fn);
    return prev.includes('StopAllSound') && prev.includes('UnloadSong');
  }), '');
}

// display rules for any run
function displayRules(p, R){
  const D = p.disp;
  R.check('display: the shown palette is the VBI\'s every frame (fades, cycling)', !D.palBad.length,
    D.palBad.slice(0, 2).map(x => JSON.stringify(x)).join('; '));
  R.check('display: the rendered border is the palette\'s colour 0', !D.borderBad, D.borderBad + ' ' + JSON.stringify(D.borderAt || []));
  const done = D.fades.filter(f => f.state === 'done');
  const fb = done.filter(f => !f.exact || f.frames !== f.want || !f.monotonic);
  R.info.fades = {done: done.length, stopped: D.fades.filter(f => f.state === 'stopped').length,
    interrupted: D.fades.filter(f => f.state === 'interrupted').length, on: D.fades.filter(f => f.state === 'on').length};
  R.check(`display: every finished fade ends on its colours after 1+(steps-1)*delay vblanks, monotonically (${done.length})`, !fb.length,
    fb.slice(0, 3).map(f => `${f.ctx}@${f.setup}: ${f.frames}/${f.want} vblanks exact ${f.exact} monotonic ${f.monotonic}`).join('; '));
  const st = D.fades.filter(f => f.state === 'stopped' && !f.monotonic);
  R.check('display: stopped fades moved monotonically until stopped', !st.length, st.length);
  const cb = Object.entries(D.cycles).filter(([, c]) => c.bad);
  R.info.cycling = Object.entries(D.cycles).map(([k, c]) => `${k}: ${c.rotations} rotations in ${c.frames} vblanks`);
  R.check('display: colour cycling steps once per vblank (count += rate, a rotation per 16384)', !cb.length, cb.map(([k]) => k).join());
  const ani = Object.entries(D.tears).filter(([k]) => k.startsWith('ani:'));
  R.info.tears = D.tears;
  R.check('display: no torn / half-drawn frame on the double-buffered animation display', !ani.length,
    ani.map(([k, n]) => `${k} x${n}`).join(', ') + ' ' + JSON.stringify(D.tearFrames.filter(x => x.kind === 'ani').slice(0, 3)));
  const dbl = Object.entries(D.tears).filter(([k]) => k.startsWith('dbl:'));
  R.info.dblFrames = D.dblFrames || 0;
  if (D.dblFrames) R.check(`display: no torn frame on the VBI-flipped war / maze / hospital playfield (${D.dblFrames} frames)`, !dbl.length,
    dbl.map(([k, n]) => `${k} x${n}`).join(', ') + ' ' + JSON.stringify(D.tearFrames.filter(x => x.kind === 'dbl').slice(0, 3)));
}

// ============================================================================
// 5. Scenarios: the game played through the play API with the rigs on.
// ============================================================================
const pathways = require(path.join(PLAY, 'pathways.js'));

// pathways.js run() with the rigs: play.boot is replaced, for the run, by
// bootAV (the same steps, the rigs attached before the program starts)
async function runPathwayAV(id, opt = {}){
  const orig = play.boot;
  let player = null;
  play.boot = async o => {
    player = await bootAV(Object.assign({}, o, {audio: opt.audio}));
    if (opt.prelude){
      const fo = player.forceOutcome.bind(player);
      player.forceOutcome = async (game, outcome, o2) => { await opt.prelude(player, game); return fo(game, outcome, o2); };
    }
    return player;
  };
  let result;
  try { result = await pathways.run(id, {out: opt.out, quiet: true}); }
  finally { play.boot = orig; }
  return {result, player};
}

// a few seconds of a battle played for real (the stick and the fire
// button only): walk, throw grenades (a fire tap: thrown on release),
// before the outcome is forced as tests/emu did
async function realWar(p, game){
  if (game !== 'war') return;
  // the lines before the battle are pressed (forceOutcome would press them too)
  for (let i = 0; i < 20000; i++){
    const s = p.screen();
    if (s.waiting && s.kind === 'game:war' && !s.prompt) break;
    if (s.waiting && (play.TEXT_KINDS.has(s.kind) || s.prompt)){ p.gameLines.push(...(s.lines || []).filter(Boolean)); await p.press(); continue; }
    await p.step(1);
  }
  if (!p._on('WGame')){ p.log('realWar: no battle'); return; }
  p.realWar = {start: p.frame, grenades: p.G.GrenadeCount, dynamite: p.G.DynaCount};
  const dirs = [8, 4, 1, 2, 8 | 1, 4 | 2, 8, 4];
  for (const d of dirs){
    if (!p._on('WGame') || p.G.GameOver) break;
    await p.hold(d, 20);
    await p.hold(d, 10, true);          // fire down with the stick held (a loop pass is 3-5 vblanks)
    await p.hold(0, 40);                // released: the throw, the burst
  }
  p.realWar.end = p.frame;
  p.realWar.thrown = p.realWar.grenades - p.G.GrenadeCount + p.realWar.dynamite - p.G.DynaCount;
  p.log(`realWar: ${JSON.stringify(p.realWar)}`);
}

// the other action games for a while before the outcome is forced: the
// giant ant shot at (fire presses: one shot per new press), the knife
// fight waited out (the opponent's blows), the fire until it burns (the
// crackle, the flame palette cycling)
// (review fix) the plane flight boarded and flown with the stick before
// the outcome is forced: walk onto the parked plane (plane.c
// WaitingPlane), then the stick up is the throttle (SpeedUpPlane) - the
// engine sample (plane.c: PLANE_CHAN 2, ENGINE_PERIOD - 8 * ShadOff)
// starts once the plane moves. Without it no flight pathway ever plays
// the engine (games.py forces the outcome at the loop's third pass).
async function realFlight(p, game){
  for (let i = 0; i < 20000; i++){
    const s = p.screen();
    if (s.waiting && s.kind === 'game:flight' && !s.prompt) break;
    if (s.waiting && (play.TEXT_KINDS.has(s.kind) || s.prompt)){ p.gameLines.push(...(s.lines || []).filter(Boolean)); await p.press(); continue; }
    await p.step(1);
  }
  if (!p._on('WGame')){ p.log('realFlight: no flight'); return; }
  const G = p.G, rp = p.realPlay = {game, start: p.frame};
  const s16 = x => (x << 16) >> 16;
  // steer him (as a player looking at the screen) onto the plane
  for (let i = 0; i < 400 && p._on('WGame') && !G.PlaneFlag && !G.GameOver; i++){
    const wx = s16(((G.WaitPX - G.SXPos) << 4) + G.WaitPXX), wy = s16((G.WaitPY - G.SYPos) * 10 + G.WaitPYY);
    const tx = wx + 11, ty = wy + 11;
    let d = 0;
    if (tx > G.DudeX + 2) d |= 8; else if (tx < G.DudeX - 2) d |= 4;
    if (ty > G.DudeY + 2) d |= 2; else if (ty < G.DudeY - 2) d |= 1;
    await p.hold(d, 4);
  }
  rp.boarded = !!G.PlaneFlag;
  for (let i = 0; i < 60 && rp.boarded && p._on('WGame') && !G.PlaneMove && !G.GameOver; i++) await p.hold(1, 5);
  rp.moved = !!G.PlaneMove;
  if (rp.boarded && p._on('WGame') && !G.GameOver) await p.hold(1, 150);
  rp.end = p.frame;
  p.log(`realFlight: ${JSON.stringify(rp)}`);
}

async function realPlay(p, game){
  if (game === 'war') return realWar(p, game);
  if (game === 'flight') return realFlight(p, game);
  if (!['bigant', 'knife', 'fire'].includes(game)) return;
  const entry = {bigant: 'BigAntGame', knife: 'KnifeFight', fire: 'FireGame'}[game];
  for (let i = 0; i < 20000; i++){
    const s = p.screen();
    if (s.waiting && s.kind === 'game:' + game && !s.prompt) break;
    if (s.waiting && (play.TEXT_KINDS.has(s.kind) || s.prompt)){ p.gameLines.push(...(s.lines || []).filter(Boolean)); await p.press(); continue; }
    await p.step(1);
  }
  if (!p._on(entry)){ p.log(`realPlay: no ${game}`); return; }
  const rp = p.realPlay = {game, start: p.frame, shots0: p.G.ShotsFired};
  if (game === 'bigant'){
    for (let k = 0; k < 5 && p._on(entry) && !p.G.ant_done; k++){ await p.hold(0, 8, true); await p.hold(0, 30); }
    rp.shots = p.G.ShotsFired - rp.shots0;
  } else if (game === 'knife'){
    for (let k = 0; k < 6 && p._on(entry) && !p.G.FightOver; k++){ await p.hold(k & 1 ? 4 : 8, 30); await p.hold(k & 1 ? 4 : 8, 10, true); await p.hold(0, 20); }
  } else if (game === 'fire'){
    for (let k = 0; k < 900 && p._on(entry) && !p.snd.ev.some(e => e.fn === 'PlaySample' && /fire/.test(e.sample)); k++) await p.step(1);
    await p.step(150);
  }
  rp.end = p.frame;
  p.log(`realPlay: ${JSON.stringify(rp)}`);
}

async function scenarioIntro(){
  const R = new Report('intro + new game');
  const p = await bootAV({answer: null});
  introRules(p, R);
  // a new game: the front door (WindSong), Geez's donkey, the phone, the map, the police
  await p.no();
  await p.choose('Answer the Door');
  await p.choose(0);                                   // Ask Geez About Donkey
  const bray = p.snd.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'donkey');
  const st = p.snd.ev.filter(e => e.fn === 'StealTrack' && e.args[0] === 2 && e.ctx !== 'PlayOpening');
  R.check('donkey: GLF brays on ch2 at $3F after StealTrack(2), then Quiet(2) + ResumeTrack(2)', bray.length >= 1 &&
    bray.every(e => e.args[3] === 2 && e.args[4] === 0x3F) && st.length >= 1 && st[0].pos <= bray[0].pos &&
    p.snd.ev.some(e => e.fn === 'ResumeTrack' && e.args[0] === 2 && e.pos >= bray[0].pos),
    bray.map(e => `ch${e.args[3]} vol ${e.args[4]} per ${e.args[1]}`).join());
  await p.choose('look at samples');
  await p.choose('Make a Call');
  await p.dial(5);
  await p.advance(['menu']);
  await p.choose('Go to the Map');
  await p.mapReady();
  const ms = p.snd.ev.filter(e => e.fn === 'LoadSong').pop();
  R.check('map: MapSong plays on the town map', ms && ms.args[0] === 'MapSong' && p.E.audio.tb.PlayMode !== 0, ms && ms.args[0]);
  await p.travel('Lizard Breath Police');
  await p.advance(['menu', 'map']);
  // (review fix) the front door's WindSong is a conditional LocationMusic
  // rule below; required here: songsel.c place 23, backdrop 17, at $50
  const wind = p.snd.ev.filter(e => e.fn === 'LocationMusic' && e.args[0] === 23 && e.args[1] === 17);
  R.check('front door: LocationMusic plays WindSong at volume $50 (songsel.c)', wind.length >= 1 &&
    wind.every(e => e.song === 'WindSong' && e.volume === 0x50) && p.av.calls.some(c => c.op === 'music' && c.fn === 'PlayScore' && c.pos >= wind[0].pos),
    wind.map(e => `${e.song} vol ${e.volume}`).join() || 'no LocationMusic at the front door');
  soundRules(p, R);
  displayRules(p, R);
  R.info.frames = p.frame;
  return R;
}

async function scenarioSongs(){
  const R = new Report('songs');
  const p = await bootAV({answer: null});
  R.info.songs = {};
  for (const s of SONGS){
    const r = await checkSong(p, s);
    R.info.songs[s] = r;
    R.check(`song ${s}: game's LoadSong data = the original's image; the driver replay = the original driver's register trace; heard through the worklet`,
      r.ok, `${r.data.join('; ')} replay: ${r.replay} live: ${JSON.stringify(r.live)} ${r.notes.join(' ')}`);
  }
  soundRules(p, R);
  return R;
}

// every place on the town map that can be visited, its music (songsel.c)
const OFF_LIMITS = new Set([0, 1, 2, 3, 4, 15, 29]);
async function backToMap(p){
  for (let i = 0; i < 12; i++){
    const s = await p.advance(['menu', 'map', 'look', 'wells', 'phone', 'sleep', 'sitmap'], {max: 20000});
    if (s.kind === 'map') return true;
    if (s.kind === 'look'){ await p.look('map'); continue; }
    const items = s.items || [];
    const k = items.findIndex(x => /map/i.test(x));
    if ((s.kind === 'menu' || s.kind === 'wells') && k >= 0){ await p.choose(k); continue; }
    return false;
  }
  return false;
}
async function scenarioLocations(){
  const R = new Report('location music');
  const all = [];
  let p = null;
  let day = 7;
  const fresh = async (hour) => {
    if (p) p.close();
    p = await bootAV({answer: null, audio: {rate: 4000}});
    // June 8th (DDay 7): no chicken run on any trip that day, no giant ant
    p.setSave(story.encode(p.template(), {DDay: day, DHour: hour, CurrMapLoc: 23, game_minutes: 0}, []));
    await p.yes();
    await p.mapReady();
  };
  const places = [];
  for (let i = 0; i < 39; i++) if (!OFF_LIMITS.has(i)) places.push(i);
  const visited = [];
  const fails = [];
  let need = true;
  // June 8th first (DDay 7: no chicken run on any trip, no giant ant); the
  // places whose backdrop did not change (no LocationMusic call) again on
  // other days
  const musicAt = () => new Set([].concat(...all.map(r => r.info.locationMusic || [])).map(x => +x.split(':')[0]));
  for (const d of [7, 3, 12]){
    day = d; need = true;
    const seenNow = musicAt();
    const todo = d === 7 ? places : places.filter(l => !seenNow.has(l) && ![8, 9, 10].includes(l));
    for (const loc of todo) await visit(loc);
    collect(); p = p && (p.close(), null);
  }
  async function visit(loc){
    const hour = loc === 38 ? 19 : 11;
    if (need || !p || (loc === 38) || p.G.DHour >= 16 || p.G.DHour < 9){ if (p) collect(); await fresh(hour); need = false; }
    try {
      // Main Street's other three views are reached from Main Street North
      // through the look menu (LookMenu), not from the map
      if (loc >= 35 && loc <= 37){
        if (!(await p.travel(34)).took){ fails.push(`${loc}: no trip to Main Street`); need = true; return; }
        await p.look(['south', 'west', 'east'][loc - 35]);
        visited.push(loc);
        if (!(await backToMap(p))) need = true;
        return;
      }
      const r = await p.travel(loc);
      if (!r.took){ fails.push(`${loc}: ${r.message || 'not taken'}`); need = true; return; }
      visited.push(loc);
      if (!(await backToMap(p))) need = true;
    } catch (e){ fails.push(`${loc}: ${e.message.slice(0, 100)}`); need = true; }
  }
  function collect(){
    if (!p || p.collected) return;
    p.collected = true;
    const r = new Report('part');
    soundRules(p, r);
    displayRules(p, r);
    all.push(r);
  }
  for (const r of all) for (const c of r.checks){
    const prev = R.checks.find(x => x.name === c.name);
    if (!prev) R.checks.push(Object.assign({}, c));
    else if (!c.ok){ prev.ok = false; prev.detail = (prev.detail ? prev.detail + ' | ' : '') + c.detail; }
  }
  R.info.locationMusic = [].concat(...all.map(r => r.info.locationMusic || []));
  R.info.visited = visited;
  R.info.notVisited = fails;
  const seen = new Set(R.info.locationMusic.map(x => +x.split(':')[0]));
  R.info.noMusicCall = places.filter(l => !seen.has(l));
  // every case of songsel.c's switch reached (the front door's WindSong:
  // the intro scenario)
  const kinds = new Set(R.info.locationMusic.map(x => x.split(':')[1]));
  const cases = ['FarmersSong', 'MilitarySong', 'IdaSong', 'Generic4Song', 'radio', 'ElmerSong', 'IceSong'];
  R.check('location music: every place song of songsel.c reached in play (farms, Armory, Fortune Teller, Neptune Hall, KBUG/Pub radio, Elmer\'s, Drive-In)',
    cases.every(c => kinds.has(c)), 'missing: ' + cases.filter(c => !kinds.has(c)).join());
  const gen = new Set(R.info.locationMusic.map(x => x.split(':')[1]).filter(x => /^Generic[0-3]/.test(x)));
  R.check('location music: the generic songs rotate through Generic0-3', gen.size === 4, [...gen].join());
  return R;
}

// the action games and the ending, through their pathways (the outcome
// forced as tests/emu did; a battle also played for real first)
// need: (review fix) the conditional rules each scenario exists for (a
// rule over sound calls that never happened is not checked at all): the
// scenario fails unless a check whose name contains each string was made
const DBL = 'VBI-flipped war / maze / hospital playfield';
const GAME_PATHWAYS = [
  ['choice/14-18A/0/0', 'battle (ants only), played for real, then won', {prelude: realWar, songs: ['OverSong'], volume155: true,
    need: ['war explosions on ch1', 'ch1 given back', 'ant hum on ch3', 'war-game samples', DBL]}],
  ['game/war/1-1A/0/0/killed', 'battle lost: the ant death scene', {songs: ['OverSong'],
    need: ['death scene: the scream', 'death scene: the ant hum', DBL]}],
  ['game/flight/*21/0/2/won', 'plane flight, boarded and flown, then won', {songs: ['OverSong'], prelude: realPlay,
    need: ['plane engine on ch2', DBL]}],
  ['ending/1/escaped', 'nest, maze, the final explosion, ending 1', {songs: ['OverSong', 'EndSong'],
    need: ['nest explosion', 'the ending plays EndSong', DBL]}],
  ['ending/3/time_out', 'ending 3', {songs: ['EndSong'], need: ['the ending plays EndSong']}],
  ['choice/*39/1/0', 'knife fight, waited out, then won', {songs: ['FightSong'], prelude: realPlay, need: ['knife fight: track 2 stolen']}],
  ['choice/*30/3/0', 'hospital escape', {songs: ['HospSong'], need: [DBL]}],
  ['chicken/3/swerved', 'chicken run', {}],
  ['choice/12-24A/2/1', 'fire, until it burns', {prelude: realPlay, need: ['fire: the crackle', 'fire: the flame palette']}],
  ['game/bigant/10-18A/0/0/walked_away', 'giant ant, shot at', {prelude: realPlay, need: ['giant ant: one gunshot']}],
];
// a pathway run that reached its end: pass / as-original, or a story
// difference from the original found at the end ('vs original: ...'), not
// a run that stopped part way (play: / harness: errors, skips, timeouts),
// whose sound and display rules would hold vacuously over a partial run
function ranToEnd(result){
  if (!result) return false;
  if (['pass', 'as-original'].includes(result.status)) return true;
  return result.status === 'fail' && /^vs original/.test(result.reason || '');
}
async function scenarioGame(id, what, o){
  const R = new Report(`${what} (${id})`);
  const out = path.join(OUT, 'test', 'pathways', id.replace(/\//g, '_'));
  const {result, player: p} = await runPathwayAV(id, {out, prelude: o.prelude, audio: {rate: 4000}});
  R.info.pathway = {status: result.status, reason: result.reason, original: result.original && result.original.status};
  if (!p){ R.check('pathway ran', false, result.reason); return R; }
  R.check('pathway ran to its end', ranToEnd(result), `${result.status}: ${result.reason}`);
  const songs = new Set(p.snd.ev.filter(e => e.fn === 'LoadSong').map(e => e.args[0]));
  for (const s of o.songs || []){
    const ld = p.snd.ev.find(x => x.fn === 'LoadSong' && x.args[0] === s);
    R.check(`${what}: ${s} loaded and played (PlayScore)`, ld && p.av.calls.some(c => c.op === 'music' && c.fn === 'PlayScore' && c.pos >= ld.pos),
      [...songs].join());
  }
  if (o.volume155){
    const v = p.av.calls.filter(c => c.op === 'music' && c.fn === 'tb_Volume' && c.ctx === 'WGame').map(c => c.args[0]);
    R.check('battle: the music at volume 155 (wgamer.c: PlaySong, then tb_Volume = 155)', v.length && v[v.length - 1] === 155, v.join());
    const ex = p.snd.ev.filter(e => e.fn === 'PlaySample' && base(e.sample) === 'exp' && e.ctx === 'WGame');
    R.info.explosions = ex.length;
    R.info.realWar = p.realWar;
    if (o.prelude) R.check('battle played for real: grenades thrown and their explosions heard', p.realWar && p.realWar.thrown > 0 && ex.length > 0,
      JSON.stringify(p.realWar) + ` explosions ${ex.length}`);
  }
  R.info.samples = [...new Set(p.snd.ev.filter(e => e.fn === 'PlaySample').map(e => `${e.ctx}:${base(e.sample)}@ch${e.args[3]}`))];
  R.info.realPlay = p.realPlay;
  const smp = (re, ctx) => p.snd.ev.filter(e => e.fn === 'PlaySample' && re.test(base(e.sample)) && (!ctx || e.ctx === ctx));
  if (o.prelude === realPlay && p.realPlay){
    const g = p.realPlay.game;
    if (g === 'bigant'){
      // bigant.c: one shot per new press, the gunshot on ch0 and ch1 at 64 (StartSample)
      const gs = smp(/gunshot/);
      R.check('giant ant: one gunshot (ch0 + ch1, volume 64) per shot fired', p.realPlay.shots > 0 && gs.length === 2 * p.realPlay.shots &&
        gs.every(e => e.via === 'StartSample' && [0, 1].includes(e.args[3]) && e.args[4] === 64), `shots ${p.realPlay.shots}, gunshot samples ${gs.length}`);
    } else if (g === 'knife'){
      // fight.c: the music's track 2 stolen, every blow's sample on ch2 at 64
      const ks = smp(/hurt|stab|woo/);
      const st = p.snd.ev.find(e => e.fn === 'StealTrack' && e.args[0] === 2 && e.ctx === 'KnifeFight');
      R.check('knife fight: track 2 stolen, the blows heard on ch2 at volume 64', st && ks.length > 0 && ks.every(e => e.args[3] === 2 && e.args[4] === 64 && e.pos >= st.pos),
        `blows ${ks.length}: ${[...new Set(ks.map(e => base(e.sample)))].join()}`);
    } else if (g === 'fire'){
      const fs1 = smp(/fire/);
      R.check('fire: the crackle loops on ch0 at 64 once the fire burns', fs1.length >= 1 && fs1.every(e => e.args[3] === 0 && e.args[4] === 64), fs1.length);
      R.check('fire: the flame palette cycles', Object.keys(p.disp.cycles).some(k => k.startsWith('FireGame')),
        Object.keys(p.disp.cycles).join());
    } else if (g === 'flight'){
      const es = smp(/biplane/, 'WGame');
      R.check('flight: boarded with the stick and flown, the engine heard (biplane on ch2 at 63)', p.realPlay.boarded && p.realPlay.moved &&
        es.length >= 1 && es.every(e => e.args[3] === 2 && e.args[4] === 63), `${JSON.stringify(p.realPlay)} engine samples ${es.length}`);
    }
  }
  soundRules(p, R);
  displayRules(p, R);
  if (o.need){
    const missing = o.need.filter(n => !R.checks.some(c => c.name.includes(n)));
    R.check(`${what}: the rules this scenario is for were reached (not vacuous)`, !missing.length, 'not reached: ' + missing.join('; '));
  }
  p.close();
  return R;
}

// ============================================================================
// 6. Every pathway with the rigs on (--all): the sound and display rules
//    on each run of tests/play/pathways.js, in worker processes.
// ============================================================================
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
function selectIds(a){
  let ps = story.load().pathways;
  if (a.kind){ const ks = new Set(String(a.kind).split(',')); ps = ps.filter(p => ks.has(p.kind)); }
  if (a.ids){
    let ids = String(a.ids);
    ids = ids.startsWith('@') ? fs.readFileSync(ids.slice(1), 'utf8').split('\n').map(x => x.trim()).filter(Boolean) : ids.split(',');
    const exact = new Set(ids.filter(i => !i.endsWith('*'))), pre = ids.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    ps = ps.filter(p => exact.has(p.id) || pre.some(x => p.id.startsWith(x)));
  }
  if (!a['with-skips']) ps = ps.filter(p => !pathways.skipReason(p));
  if (a.sample){
    const n = +a.sample;
    if (n < ps.length){ const st = ps.length / n; ps = Array.from({length: n}, (_, i) => ps[Math.floor(i * st)]); }
  }
  return ps.map(p => p.id);
}
async function avPathway(id, dir){
  const t0 = Date.now();
  const R = new Report(id);
  let result = null, p = null;
  try {
    ({result, player: p} = await runPathwayAV(id, {out: dir, audio: {rate: 4000}}));
    if (p){
      R.check('pathway ran to its end (not stopped part way)', ranToEnd(result), result ? `${result.status}: ${String(result.reason || '').slice(0, 200)}` : 'no result');
      soundRules(p, R);
      displayRules(p, R);
      R.info.samples = [...new Set(p.snd.ev.filter(e => e.fn === 'PlaySample').map(e => `${e.ctx}:${base(e.sample)}@ch${e.args[3]}`))];
      R.info.frames = p.frame;
      p.close();
    } else R.check('pathway ran', false, result && result.reason);
  } catch (e){ R.check('harness', false, String(e && e.stack || e).slice(0, 500)); }
  const out = {id, ok: R.ok, pathway: result ? {status: result.status, reason: (result.reason || '').slice(0, 200)} : null,
    failed: R.checks.filter(c => !c.ok).map(c => ({name: c.name, detail: String(c.detail).slice(0, 400)})),
    checks: R.checks.length, info: R.info, seconds: Math.round((Date.now() - t0) / 100) / 10};
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'av.json'), JSON.stringify(Object.assign({checks_all: R.checks}, out), null, 1));
  return out;
}
function worker(){
  process.on('message', async m => {
    let r;
    try { r = await avPathway(m.id, m.out); }
    catch (x){ r = {id: m.id, ok: false, failed: [{name: 'harness', detail: x.message}]}; }
    process.send(r);
  });
  process.send({ready: true});
}
async function sweepAll(a){
  const runName = a.out || ('all-' + new Date().toISOString().replace(/[:.]/g, '-'));
  const dir = path.join(OUT, runName);
  const ids = selectIds(a);
  const jobs = Math.max(1, Math.min(MAX_WORKERS, +(a.jobs || process.env.PLAY_JOBS || 32), ids.length));
  const timeout = (+(a.timeout || 300)) * 1000;
  fs.mkdirSync(path.join(dir, 'pathways'), {recursive: true});
  console.log(`${ids.length} pathways, ${jobs} workers -> ${dir}`);
  const queue = ids.slice(), results = [];
  const t0 = Date.now();
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const report = r => { results.push(r); if (!a.quiet) console.log(`[${results.length}/${ids.length}] ${r.ok ? 'ok  ' : 'FAIL'} ${r.id} ${(r.failed || []).map(x => x.name).join(' | ').slice(0, 150)}`); };
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => { report({id: cur, ok: false, failed: [{name: 'timeout', detail: `no result in ${timeout / 1000}s`}]}); cur = null; w.kill('SIGKILL'); }, timeout);
        w.send({id: cur, out: path.join(dir, 'pathways', pathways.dirName(cur))});
      };
      w.on('message', m => { if (m.ready) return give(); if (cur && m.id === cur){ report(m); give(); } });
      w.on('exit', () => { clearTimeout(timer); live--; if (cur){ report({id: cur, ok: false, failed: [{name: 'worker died', detail: ''}]}); cur = null; } spawn(); });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  // every selected id must have a result (none lost between the workers)
  const got = new Set(results.map(r => r.id));
  for (const id of ids) if (!got.has(id)) results.push({id, ok: false, failed: [{name: 'no result', detail: 'the sweep lost it'}]});
  // per check: the pathways that failed it; censuses
  const byCheck = {}, songs = {}, samples = {}, tears = {}, pstat = {};
  for (const r of results){
    for (const f of r.failed || []) (byCheck[f.name] = byCheck[f.name] || []).push({id: r.id, detail: f.detail});
    for (const s of (r.info && r.info.songs) || []) (songs[s] = songs[s] || []).push(r.id);
    for (const s of (r.info && r.info.samples) || []) (samples[s] = samples[s] || []).push(r.id);
    for (const [k, n] of Object.entries((r.info && r.info.tears) || {})) tears[k] = (tears[k] || 0) + n;
    const st = r.pathway ? r.pathway.status : 'none';
    pstat[st] = (pstat[st] || 0) + 1;
  }
  const summary = {run: runName, pathways: ids.length, seconds: Math.round((Date.now() - t0) / 1000),
    ok: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, pathway_status: pstat,
    checks: Object.entries(byCheck).sort((x, y) => y[1].length - x[1].length).map(([name, l]) => ({name, count: l.length, ids: l.map(x => x.id), first: l[0].detail})),
    songs: Object.fromEntries(SONGS.map(s => [s, (songs[s] || []).length])), songs_first: Object.fromEntries(Object.entries(songs).map(([k, v]) => [k, v[0]])),
    samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, v.length])), tears};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run: runName, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  const txt = [`run ${runName}: ${ids.length} pathways in ${summary.seconds}s; AV rules ok ${summary.ok}, failed ${summary.failed}`,
    'pathway status ' + JSON.stringify(pstat), '', 'failed checks:',
    ...summary.checks.map(c => `${String(c.count).padStart(5)}  ${c.name}\n         ${c.ids.slice(0, 8).join(' ')}${c.ids.length > 8 ? ' ...' : ''}\n         first: ${c.first.slice(0, 200)}`),
    '', 'songs heard (pathways): ' + JSON.stringify(summary.songs), 'samples: ' + JSON.stringify(summary.samples), 'tears (static/other: not failures): ' + JSON.stringify(tears)];
  fs.writeFileSync(path.join(dir, 'summary.txt'), txt.join('\n') + '\n');
  console.log(txt.join('\n'));
  return summary;
}

// ============================================================================
// 7. The test
// ============================================================================
const SCENARIOS = {
  intro: () => scenarioIntro(),
  songs: () => scenarioSongs(),
  locations: () => scenarioLocations(),
};
GAME_PATHWAYS.forEach(([id, what, o], i) => { SCENARIOS['game' + i] = () => scenarioGame(id, what, o); });

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker) return worker();
  if (a.all){ const s = await sweepAll(a); process.exit(s.failed ? 1 : 0); }
  if (a.list){
    for (const [k] of Object.entries(SCENARIOS)) console.log(k, k.startsWith('game') ? GAME_PATHWAYS[+k.slice(4)].slice(0, 2).join(' - ') : '');
    process.exit(0);
  }
  const names = a.one ? String(a.one).split(',') : Object.keys(SCENARIOS);
  const outDir = path.join(OUT, a.out || 'test');
  fs.mkdirSync(outDir, {recursive: true});
  const reports = [];
  let nOk = 0, nFail = 0;
  for (const n of names){
    const t0 = Date.now();
    let R;
    try { R = await SCENARIOS[n](); }
    catch (e){ R = new Report(n); R.check('scenario ran', false, String(e && e.stack || e).slice(0, 800)); }
    R.seconds = Math.round((Date.now() - t0) / 100) / 10;
    reports.push({scenario: n, name: R.name, ok: R.ok, seconds: R.seconds, checks: R.checks, info: R.info});
    console.log(`== ${n}: ${R.name} (${R.seconds}s)`);
    for (const c of R.checks){
      c.ok ? nOk++ : nFail++;
      console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : '\n         ' + String(c.detail).slice(0, 700)}`);
    }
  }
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(reports, null, 1));
  console.log(`\nav.test: ${nOk} checks ok, ${nFail} failed (report: ${path.join(outDir, 'report.json')})`);
  process.exit(nFail ? 1 : 0);
}

module.exports = {audioRig, displayRig, bootAV, checkSong, runPathwayAV, soundRules, displayRules, introRules, Report,
  scenarioIntro, scenarioSongs, scenarioLocations, scenarioGame, GAME_PATHWAYS, SONGS, FPS, SCENARIOS};

if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
