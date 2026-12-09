#!/usr/bin/env node
'use strict';
// node tests/play/suites/controls.test.js [SECTION ...] [--list] [--jobs N]
//
// The controls of the JS port, exercised on the REAL game screens through
// the play API (tests/play/play.js): the keyboard (arrows / WASD, Space /
// Ctrl, P / Pause), the gamepad mapping (d-pad, left stick, buttons 0, 1,
// 9), every mouse mode of runtime/mouse/* (click, yesno, menu, map, phone,
// sleep, sitmap, war foot / bar / jets / tank / plane, hospital, maze, car
// with its pause freeze, fight, fire, bigant), the pause line (P, Pause,
// pad Start; resume by the same or by a left click) and keyboard-vs-mouse
// equivalence (the same choices made with either give the same game).
//
// Every check drives the game through E.input only (browser key events on
// a stand-in window, a stand-in navigator.getGamepads, E.input.inject for
// the pointer) and reads what the game did from G and the play API's
// screens. Starting states are the pathways' seeds (the original run's
// seed.ICFTD, read in place from build/emutest, or tools/story's encoding);
// an action game is reached by playing the pathway's own inputs up to it,
// forcing earlier games the way tests/emu/games.py did. Nothing writes G
// to make an outcome: the controls are what is tested.
//
// Sections (one node process each; all of them in parallel by default,
// at most --jobs, 8 by default, never more than 47; `--list` prints them
// for a sweep; one name runs that section in this process):
//   devices        key and pad mapping on the real requester / narration:
//                  every stick key, opposites, fire keys, raw codes, blur,
//                  pad d-pad / stick / buttons 0, 1, 9, touch, pause taps
//   equiv-devices  one story script (requester, door menu, phone, sleep,
//                  map trip, save sign) driven by inject, arrows+Space,
//                  WASD+Ctrl, RCtrl with the adapter on, pad d-pad, pad
//                  stick: the same frames, screens and save byte for byte
//   equiv-mouse    the same script by the mouse alone: the same place,
//                  game time and saved story fields
//   pause-story    P / Pause / pad Start / touch / inject on narration,
//                  menu, phone book, phone line, sleep chooser, map: the
//                  pause screen, the clock stands still, resume; no
//                  adapter: the left button pauses and resumes (the original)
//   pause-mouse    a left click resumes and is no choice / no trip; clicks
//                  never pause; a fullscreen exit pauses
//   mouse-story    opening click, yesno hover / click, narration clicks,
//                  menu hover / wheel / click / keys-vs-hover, dialogue,
//                  sleep scrub + wheel, map margin scroll, map message
//   mouse-places   Main Street look menu, Dr Wells' menu, situation map
//                  (slot, post, withdraw, Done)
//   war-keys, war-mouse, war-keys-win, war-pause, war-jets(-keys),
//   war-tank(-keys), war-plane   the war game on foot (walk, walk-to,
//                  throws, weapon bar), jets, tank, plane, pause
//   hospital, maze, car, car-keys, fight, fire, bigant   each action game
//                  by keys and by its mouse mode, and its pause (the car:
//                  the engine freeze with the adapter, the deferred pause
//                  without)
//   equiv-games    1500 frames of random keys in each action game: the
//                  same with and without runtime/mouse.js
// Outputs (a log per section, summary.json) go to build/webport/play/controls/.
//
// Findings (see the checks named in each): a pause tap shorter than a
// pass (~5 frames) is often lost in the tile games (war-pause, measured
// in the log; the original's left button behaved the same); getting out
// of a tank that has not moved puts the hero straight back in unless it is
// the battle's last tank (tanks.c DoTanks/SelectTank, as in the original).
const fs = require('fs'), path = require('path');
const {fork} = require('child_process');

// ---- a Player with the mouse adapter ----------------------------------------
// play.js boots tests/game_harness.js with {mouse: false}. For the mouse
// sections the harness is asked for the adapter instead (a wrapper put in
// the require cache before play.js loads), and E.input.onDeclare is made
// to call both the Player's reader and the adapter's (the Player replaces
// it; the adapter set it at load), and the adapter installs its wrappers
// before the Player's. No core file is changed.
const HPATH = require.resolve('../../game_harness.js');
const realH = require(HPATH);
let WANT_MOUSE = false;
function chainDeclare(E){
  const mouseDeclare = E.input.onDeclare;
  let other = null;
  Object.defineProperty(E.input, 'onDeclare', {configurable: true,
    get(){ return (m, d) => { if (other) other(m, d); if (mouseDeclare) mouseDeclare(m, d); }; },
    set(f){ other = f; }});
}
require.cache[HPATH].exports = (opt = {}) => {
  const g = realH(Object.assign({}, opt, {mouse: WANT_MOUSE}));
  if (WANT_MOUSE){
    // the adapter's wrappers first (it would install on the first frame,
    // over the Player's wrappers, which are plain functions returning
    // promises: its entry wrappers would then pop their mode at once)
    const C = g.C, before = {};
    for (const k of Object.keys(C)) before[k] = C[k];
    g.E.mouse.install();
    // ...keeping what the units hang on their functions (SaveGame.codec)
    for (const k of Object.keys(C)) if (C[k] !== before[k] && typeof before[k] === 'function')
      for (const q of Object.getOwnPropertyNames(before[k]))
        if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(q) && !(q in C[k]))
          Object.defineProperty(C[k], q, Object.getOwnPropertyDescriptor(before[k], q));
    chainDeclare(g.E);
  }
  return g;
};
const play = require('../play.js');
const story = require('../story.js');
const drivers = require('../drivers/index.js').load();
const {PlayError} = play;

const OUT = path.join(story.OUT, 'play', 'controls');
const OX = 32, OY = 44;                   // the animation display in the PAL area
const UP = 1, DOWN = 2, LEFT = 4, RIGHT = 8;
const KEYCODE = {up: ['ArrowUp', 'KeyW'], down: ['ArrowDown', 'KeyS'], left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD']};

// ---- checks -------------------------------------------------------------------
let N = 0, FAILS = [], LOG = [];
const log = m => { LOG.push(m); if (process.env.CONTROLS_VERBOSE) console.log(m); };
let STATE = null;          // a section may log some game state with every check
function ok(cond, msg){ if (STATE) msg += ' [' + STATE() + ']'; N++; if (!cond){ FAILS.push(msg); console.log('FAIL', msg); } else log('ok ' + msg); return !!cond; }
function eq(a, b, msg){ if (STATE) msg += ' [' + STATE() + ']'; N++; if (a !== b){ const m = `${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`; FAILS.push(m); console.log('FAIL', m); return false; } log('ok ' + msg); return true; }

// ---- boot -----------------------------------------------------------------------
async function boot(opt = {}){
  WANT_MOUSE = !!opt.mouse;
  try { return await play.boot(Object.assign({log}, opt)); } finally { WANT_MOUSE = false; }
}

// A keyboard on a stand-in window: E.input.attach registers its listeners
// (the browser path), key(code, down) sends one event.
function keyboard(p){
  const L = {};
  const win = {addEventListener(t, f){ (L[t] = L[t] || []).push(f); }, document: null};
  p.E.input.attach(null, win);
  const send = (t, code) => { for (const f of L[t] || []) f({code, repeat: false, preventDefault(){}}); };
  const held = new Set();
  return {
    down(code){ held.add(code); send('keydown', code); },
    up(code){ held.delete(code); send('keyup', code); },
    blur(){ for (const f of L.blur || []) f({}); held.clear(); },
    async tap(code, frames = 3){ this.down(code); await p.step(frames); this.up(code); await p.step(1); },
    release(){ for (const c of [...held]) this.up(c); },
    held,
  };
}
// A gamepad: navigator.getGamepads in the game's context (one per Player)
function gamepad(p){
  if (p._controlsPad) return p._controlsPad;
  const pad = {buttons: Array.from({length: 17}, () => ({pressed: false})), axes: [0, 0, 0, 0]};
  p.g.ctx.navigator = {getGamepads: () => [null, pad]};
  return p._controlsPad = {
    pad,
    set(o){
      for (const [b, v] of Object.entries(o.buttons || {})) pad.buttons[b].pressed = !!v;
      if (o.axes) o.axes.forEach((v, i) => { pad.axes[i] = v; });
    },
    clear(){ for (const b of pad.buttons) b.pressed = false; pad.axes.fill(0); },
  };
}
// The pointer: pixel (x, y) of the animation display (the story screens,
// map, phone), or of the canvas with abs
const pointer = (p, x, y) => p.inject({px: OX + x, py: OY + y});
async function click(p, x, y, b = 'left', frames = 3){
  if (x !== undefined) pointer(p, x, y);
  p.inject({[b]: true}); await p.step(frames);
  p.inject({[b]: false}); await p.step(1);
}

// ---- reaching a pathway's screen ----------------------------------------------------
// The pathway's start save (the original's seed, else tools/story's
// encoding), unsaved fields, YES, the entry, and its inputs through the
// drivers up to input `upto` (exclusive); returns {p, path, ctx}.
// opt.mouse, opt.freeze as boot(); opt.seed 'encode' to synthesise.
async function reach(id, upto, opt = {}){
  const pw = story.byId(id);
  const cov = (story.coverage().pathways || {})[id] || null;
  const origSeed = cov && cov.dir && fs.existsSync(path.join(cov.dir, 'seed.ICFTD')) && opt.seed !== 'encode'
    ? fs.readFileSync(path.join(cov.dir, 'seed.ICFTD')) : null;
  // the suite's claim: every start state is the original run's seed
  if (!origSeed && opt.seed !== 'encode') throw new PlayError(`${id}: no original seed.ICFTD (coverage dir ${cov && cov.dir})`);
  const p = await boot({mouse: opt.mouse, freeze: opt.freeze, answer: null, beforeAnswer: opt.onPlayer});
  const enc = story.seed(pw, p.template());
  p.setSave(origSeed || enc.save);
  p.setUnsaved(enc.unsaved);
  await p.yes();
  const inputs = pw.inputs || [], pre = pw.precondition, route = [...(pre.route || [])];
  if (upto === undefined) upto = inputs.length;
  const ctx = {player: p, pathway: pw, inputs, index: -1, route, gameNext: false, gameRun: null, log,
    Fail: PlayError, Skip: PlayError, notes: [], note(m){ log('note: ' + m); },
    async next(kinds){
      for (;;){
        const s = await p.advance([...kinds, 'map']);
        if (s.kind === 'map' && !kinds.includes('map')){
          if (route.length){ await ctx.trip(route.shift()); continue; }
          throw new PlayError(`on the map, expected ${kinds.join('/')}`);
        }
        return s;
      }
    },
    async trip(loc){
      await p.mapReady();
      if (loc === 'save'){ await p.save(); return; }
      await p.travel(loc, {arrive: !ctx.gameNext});
    },
  };
  if (pre.entry === 'map'){
    const first = route.length ? route.shift() : pre.CurrMapLoc;
    ctx.gameNext = !!(inputs[0] && inputs[0].decision === 'game');
    await ctx.trip(first);
  }
  for (let k = 0; k < upto; k++){
    const inp = inputs[k];
    ctx.index = k; ctx.gameRun = null;
    if (inp.decision === 'game'){
      const gr = play.gameRun(inputs, k);
      if (!gr.run.length) continue;
      // only the games before `upto`
      ctx.gameRun = gr.run.slice(0, Math.max(1, Math.min(gr.run.length, upto - k)));
      k = Math.min(gr.next, upto) - 1;
    }
    const nxt = inputs[k + 1];
    ctx.gameNext = !!(nxt && nxt.decision === 'game');
    await drivers.handler(inp)(ctx, inp);
  }
  return {p, pathway: pw, ctx};
}
// the action game `game` running its loop (its texts before pressed through)
async function inGame(p, game, max = 30000){
  const s = await p.advance(['game:' + game], {max, stuck: 3000});
  // a few passes of its loop
  const r0 = p.G.ButtonCount;
  await p.step(20);
  return s;
}

module.exports = {boot, reach, inGame, keyboard, gamepad, pointer, click, ok, eq, log, OX, OY, UP, DOWN, LEFT, RIGHT,
  get until(){ return until; }, get aim(){ return aim; }, get mouseClick(){ return mouseClick; }, get game(){ return game; }};

// ---- sections ------------------------------------------------------------------------
const SECTIONS = {};
function section(name, fn){ SECTIONS[name] = fn; }

// ---- small helpers ----------------------------------------------------------------------
async function until(p, cond, max = 2000){
  for (let i = 0; i < max; i++){ if (cond()) return true; await p.step(1); }
  return !!cond();
}
// a pointer move the adapter counts as the mouse being used (>= 3 px)
function aim(p, px, py){ p.inject({px: px + 4, py}); p.inject({px, py}); }
const aimD = (p, x, y) => aim(p, OX + x, OY + y);           // animation display pixels
// a pixel of the buffer the shown screen scrolls over (war game, car)
function canvasOf(p, bx, by){
  const c = p.E.screen.current;
  return {px: (c.x | 0) + bx - (c.scrollX | 0), py: (c.y | 0) + by - (c.scrollY | 0)};
}
function aimBuf(p, bx, by){ const q = canvasOf(p, bx, by); aim(p, q.px, q.py); return q; }
// a map pixel of the hospital / maze (window pixel = map - cam - scroll)
function aimMap(p, mx, my){ const G = p.G; return aimBuf(p, mx - G.cam_x, my - G.cam_y); }
async function mouseHold(p, b, frames, each){
  p.inject({[b]: true});
  for (let i = 0; i < frames; i++){ if (each) each(i); await p.step(1); }
  p.inject({[b]: false}); await p.step(1);
}
// a click: press, `frames` frames, release. The adapter holds a click's
// fire for at least 8 frames (runtime/mouse.js PULSE_MIN), so clicks
// closer than that merge into one press: wait for its fire to end.
// A frame passes first, so that the pointer's own move is not part of the
// click (a click that moves 4 px or more is no tap for the adapter).
async function mouseClick(p, b = 'left', frames = 3){
  await p.step(1);
  p.inject({[b]: true}); await p.step(frames); p.inject({[b]: false}); await p.step(1);
  for (let i = 0; i < 60 && p.E.input.stick.fire; i++) await p.step(1);
}

// The play API through another device: every stick / fire change the
// Player makes (p.inject) is sent as browser key events or gamepad state.
function useKeyboard(p, variant = 0){
  const kb = keyboard(p), raw = p.inject.bind(p);
  const FIRE = ['Space', 'ControlLeft', 'ControlRight'][variant % 3];
  const codes = {1: KEYCODE.up[variant % 2], 2: KEYCODE.down[variant % 2], 4: KEYCODE.left[variant % 2], 8: KEYCODE.right[variant % 2]};
  let dirs = 0, fire = false;
  p.inject = o => {
    const {dirs: d, fire: f, ...rest} = o;
    if (d !== undefined){
      for (const b of [1, 2, 4, 8]){
        if ((d & b) && !(dirs & b)) kb.down(codes[b]);
        if (!(d & b) && (dirs & b)) kb.up(codes[b]);
      }
      dirs = d;
    }
    if (f !== undefined && !!f !== fire){ fire = !!f; if (fire) kb.down(FIRE); else kb.up(FIRE); }
    if (Object.keys(rest).length) raw(rest);
  };
  return kb;
}
function usePad(p, axes = false){
  const pad = gamepad(p), raw = p.inject.bind(p);
  let dirs = 0, fire = false;
  const apply = () => {
    if (axes){ pad.set({axes: [dirs & 4 ? -0.9 : dirs & 8 ? 0.9 : 0, dirs & 1 ? -0.9 : dirs & 2 ? 0.9 : 0]}); }
    else pad.set({buttons: {12: dirs & 1, 13: dirs & 2, 14: dirs & 4, 15: dirs & 8}});
    pad.set({buttons: {0: fire}});
  };
  p.inject = o => {
    const {dirs: d, fire: f, ...rest} = o;
    if (d !== undefined) dirs = d;
    if (f !== undefined) fire = !!f;
    apply();
    if (Object.keys(rest).length) raw(rest);
  };
  return pad;
}
// a trace of the game: every 8th frame's picture and the input-facing globals
// (never G.FireDown: the Player counts a read of it as the press taken)
function tracer(p){
  const out = [];
  const step = p.step.bind(p);
  p.step = async n => {
    for (let i = 0; i < (n === undefined ? 1 : n); i++){
      await step(1);
      if (p.frame % 8 === 0){
        const G = p.G;
        out.push(p.g.hash() + " " + [G.JoyX, G.JoyY, p.E.input.stick.fire, G.menu_choice, G.CursorX, G.CursorY, G.SleepHours,
          G.CurrMapLoc, G.DHour, G.game_minutes, G.GamePaused].join(','));
      }
    }
  };
  return out;
}

// The story script: a new game, the door menu, the phone, sleep, the map,
// a trip, the save sign. Returns what it saw.
async function storyScript(p){
  const r = {};
  await p.no();
  r.door = (await p.choose('Make a Call')).items.join('|');
  r.dial = (await p.dial(2)).number;
  await p.advance(['menu']);
  r.clocks = [p.clock()];
  await p.choose('Sleep');
  r.sleep = (await p.sleepHours(3)).text;
  await p.advance(['menu']);
  r.clocks.push(p.clock());
  await p.choose('Go to Map');
  r.map = (await p.mapReady()).place;
  r.clocks.push(p.clock());
  r.trip = (await p.travel(31)).took;
  r.clocks.push(p.clock());
  await p.advance(['map']);
  r.clocks.push(p.clock());
  r.save = await p.save();
  r.loc = p.G.CurrMapLoc; r.clock = p.clock();
  return r;
}

// ---- devices: the keyboard and gamepad mapping, at the real load requester ------------
section('devices', async () => {
  const p = await boot({answer: null});
  const {E, G} = p, I = E.input;
  const kb = keyboard(p), pad = gamepad(p);
  const lit = () => p._find('LoadGame').yes === 4 ? 'YES' : 'NO';
  // the load requester by keys: down lights NO, up lights YES (WJY), arrows and WASD
  for (const [code, sel] of [['ArrowUp', 'YES'], ['ArrowDown', 'NO'], ['KeyW', 'YES'], ['KeyS', 'NO']]){
    kb.down(code); await p.step(12); kb.up(code); await p.step(12);
    eq(lit(), sel, `requester: ${code} lights ${sel}`);
  }
  // ... by the pad: d-pad and left stick
  for (const [o, sel, what] of [[{buttons: {12: true}}, 'YES', 'd-pad up'], [{buttons: {13: true}}, 'NO', 'd-pad down'],
    [{axes: [0, -0.9]}, 'YES', 'stick up'], [{axes: [0, 0.9]}, 'NO', 'stick down']]){
    pad.set(o); await p.step(12); pad.clear(); await p.step(12);
    eq(lit(), sel, `requester: pad ${what} lights ${sel}`);
  }
  // Ctrl answers (NO): a new game
  kb.down('ControlLeft'); await p.step(6); kb.up('ControlLeft');
  ok(await until(p, () => !p._find('LoadGame'), 300), 'requester: Ctrl answers it');
  await p.waitFor('narration');
  eq(G.MapActive, 1, 'NO by the keyboard: a new game');

  // every stick key, alone
  const want = {up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0]};
  for (const [d, codes] of Object.entries(KEYCODE)) for (const c of codes){
    kb.down(c); await p.step(1);
    eq(`${I.stick.x},${I.stick.y}`, want[d].join(','), `key ${c}: the stick ${d}`);
    eq(I.lastDevice, 'keys', `key ${c}: the keyboard is the last device`);
    kb.up(c); await p.step(1);
    eq(`${I.stick.x},${I.stick.y}`, '0,0', `key ${c} released: centred`);
  }
  // the game reads them (PollJoystick: JoyX, JoyY)
  kb.down('KeyA'); kb.down('KeyW'); await p.step(2);
  eq(`${G.JoyX},${G.JoyY}`, '-1,-1', 'A+W: the game reads left and up (JoyX, JoyY)');
  kb.release(); await p.step(2);
  // opposite directions: left and up win (the original's tests)
  kb.down('ArrowLeft'); kb.down('ArrowRight'); kb.down('ArrowUp'); kb.down('ArrowDown'); await p.step(1);
  eq(`${I.stick.x},${I.stick.y}`, '-1,-1', 'opposite keys: left and up win');
  kb.release(); await p.step(1);
  kb.down('KeyD'); kb.down('KeyS'); await p.step(1);
  eq(`${I.stick.x},${I.stick.y}`, '1,1', 'D+S: a diagonal');
  kb.down('ArrowLeft'); await p.step(1);
  eq(I.stick.x, -1, 'D + ArrowLeft: left wins');
  kb.release(); await p.step(1);
  // fire keys (each pages the narration: harmless)
  for (const c of ['Space', 'ControlLeft', 'ControlRight']){
    kb.down(c); await p.step(1);
    eq(I.stick.fire, true, `key ${c}: fire`);
    await p.step(1);
    eq(G.FireDown, 1, `key ${c}: the game reads fire (FireDown)`);
    kb.up(c); await p.step(2);
    eq(I.stick.fire, false, `key ${c} released: no fire`);
    await p.step(20);
  }
  // the raw codes (E.input.keys / events; bit 7 = release)
  kb.down('ArrowUp'); await p.step(1);
  ok(I.keys.has(0x4C), 'ArrowUp: raw 0x4C held');
  ok(I.events.includes(0x4C), 'ArrowUp: the press event');
  kb.up('ArrowUp'); await p.step(1);
  ok(!I.keys.has(0x4C) && I.events.includes(0xCC), 'ArrowUp released: the release event (0xCC)');
  // a lost focus lets every key go
  kb.down('ArrowRight'); kb.down('Space'); await p.step(1);
  kb.blur(); await p.step(1);
  ok(I.stick.x === 0 && !I.stick.fire, 'window blur: keys released');
  await p.step(30);

  // ---- the gamepad ----
  const B = {12: [0, -1], 13: [0, 1], 14: [-1, 0], 15: [1, 0]};
  for (const [b, v] of Object.entries(B)){
    pad.set({buttons: {[b]: true}}); await p.step(1);
    eq(`${I.stick.x},${I.stick.y}`, v.join(','), `pad button ${b}: the d-pad`);
    eq(I.lastDevice, 'pad', `pad button ${b}: the pad is the last device`);
    pad.clear(); await p.step(1);
  }
  for (const [ax, v, w] of [[[-0.9, 0], 'x', -1], [[0.9, 0], 'x', 1], [[0, -0.9], 'y', -1], [[0, 0.9], 'y', 1],
    [[0.4, 0], 'x', 0], [[0, -0.4], 'y', 0]]){
    pad.set({axes: ax}); await p.step(1);
    eq(I.stick[v], w, `pad left stick ${ax}: ${v} ${w}`);
    pad.clear(); await p.step(1);
  }
  pad.set({buttons: {0: true}}); await p.step(2);
  eq(I.stick.fire && G.FireDown === 1, true, 'pad button 0: fire (the game reads FireDown)');
  pad.clear(); await p.step(20);
  pad.set({buttons: {1: true}}); await p.step(1);
  ok(I.mouse.right && !I.stick.fire, 'pad button 1: the right mouse button, not fire');
  pad.clear(); await p.step(1);
  // the touch d-pad (E.input.setTouch): bits 0 up, 1 down, 2 left, 3 right
  I.setTouch(2 | 8, true, false); await p.step(1);
  eq(`${I.stick.x},${I.stick.y},${I.stick.fire}`, '1,1,true', 'touch d-pad: down+right and fire');
  I.setTouch(0, false, false); await p.step(20);

  // ---- the pause line: P, Pause, pad Start, touch; a tap shorter than a frame lasts 2 frames ----
  for (const [what, on, off] of [['P', () => kb.down('KeyP'), () => kb.up('KeyP')], ['Pause', () => kb.down('Pause'), () => kb.up('Pause')],
    ['pad Start', () => pad.set({buttons: {9: true}}), () => pad.clear()], ['touch', () => I.setTouch(0, false, true), () => I.setTouch(0, false, false)]]){
    on(); off(); await p.step(1);
    const tap = !what.startsWith('pad') && what !== 'touch';
    if (tap){
      eq(I.pause, true, `${what} tap: the pause line (frame 1)`);
      await p.step(1);
      eq(I.pause, true, `${what} tap: the pause line (frame 2)`);
      await p.step(1);
      eq(I.pause, false, `${what} tap: then let go`);
    } else {
      on(); await p.step(1);
      eq(I.pause, true, `${what}: the pause line while held`);
      off(); await p.step(1);
      eq(I.pause, false, `${what}: let go`);
    }
  }
});

// ---- the same story played with each device gives the same game, frame for frame ----------
section('equiv-devices', async () => {
  const runs = [];
  const variants = [
    ['inject', p => {}],
    ['arrows+Space', p => useKeyboard(p, 0)],
    ['WASD+Ctrl', p => useKeyboard(p, 1)],
    ['arrows+RCtrl, mouse adapter on', p => useKeyboard(p, 2), true],
    ['pad d-pad', p => usePad(p, false)],
    ['pad stick', p => usePad(p, true)],
  ];
  for (const [name, dev, mouse] of variants){
    const p = await boot({answer: null, mouse});
    dev(p);
    const trace = tracer(p);
    let r;
    try { r = await storyScript(p); } catch (e){ throw new Error(`${name}: ${e.message}`); }
    runs.push({name, r, trace, transcript: JSON.stringify(p.transcript), save: r.save && r.save.toString('base64'), frame: p.frame});
    log(`${name}: ${p.frame} frames, ${p.transcript.length} screens`);
  }
  const a = runs[0];
  ok(a.r.save && a.r.loc === 31 && a.r.dial === 2 && /3 hours/.test(a.r.sleep), `the script ran: ${JSON.stringify(Object.assign({}, a.r, {save: !!a.r.save}))}`);
  for (const b of runs.slice(1)){
    let diff = -1;
    for (let i = 0; i < Math.max(a.trace.length, b.trace.length) && diff < 0; i++) if (a.trace[i] !== b.trace[i]) diff = i;
    eq(diff, -1, `${b.name} = ${a.name}: first different trace point${diff >= 0 ? ` (frame ~${diff * 8}): ${a.trace[diff]} vs ${b.trace[diff]}` : ''}`);
    eq(b.frame, a.frame, `${b.name}: the same number of frames`);
    eq(b.transcript, a.transcript, `${b.name}: the same screens`);
    eq(b.save, a.save, `${b.name}: the same save, byte for byte`);
  }
});

// ---- the same story with the mouse alone: the same game state -----------------------------------
section('equiv-mouse', async () => {
  const pk = await boot({answer: null});
  const rk = await storyScript(pk);
  const p = await boot({answer: null, mouse: true});
  const {E, G} = p, M = E.mouse;
  const r = {};
  // the requester: a click on NO (lit first: deferred click)
  aimD(p, 160, 151);
  await mouseClick(p);
  ok(await until(p, () => M.current !== 'yesno', 600), 'mouse: a click on NO answers the load requester');
  // narration pages by clicks up to the door menu
  for (let k = 0; k < 60 && !(p.screen().kind === 'menu'); k++){
    const s = p.screen();
    if (s.waiting && s.kind !== 'menu'){ aimD(p, 8, 8); await mouseClick(p); }
    await p.step(10);
  }
  let s = await p.waitFor('menu');
  r.door = s.items.join('|');
  // a click on a menu line (deferred until it is lit)
  async function clickItem(label){
    const s = await p.waitFor(['menu', 'look', 'wells']);
    const pos = s.items.findIndex(t => play.same(t, label));
    const raw = p.rawIndex(s, pos);
    await until(p, () => M.current === 'menu' && M.state.items && M.state.items[raw], 300);
    const it = M.state.items[raw];
    aimD(p, (it.x0 + it.x1) >> 1, (it.y0 + it.y1) >> 1);
    await mouseClick(p);
    ok(await until(p, () => p.screen().kind !== s.kind || G.menu_choice === raw && p.screen().kind === 'busy', 400), `mouse: clicked "${label}"`);
    return raw;
  }
  const raw = await clickItem('Make a Call');
  await until(p, () => G.menu_choice === raw, 200);
  eq(G.menu_choice, raw, 'mouse: menu_choice of the clicked line');
  // the phone book: point at row 2, click (fires once the arrow is there)
  await p.waitFor('phone');
  const row = 0x97 + 8 * 2 + 3;
  aimD(p, p.last.data.x, row);
  // the arrow's row when the click is taken (the last phone pass seen)
  let arrowY = null;
  const seePhone = () => { const s = p.screen(); if (s.kind === 'phone' && s.data) arrowY = s.data.y; };
  seePhone();
  await mouseClick(p);
  ok(await until(p, () => { seePhone(); return p.screen().kind !== 'phone'; }, 400), 'mouse: a click on the phone book dials');
  r.dial = arrowY === null ? null : Math.trunc((arrowY - 0x97) / 8);
  eq(r.dial, rk.dial, 'mouse vs keys: the same number dialled');
  // the call's lines: clicks
  for (let k = 0; k < 60 && p.screen().kind !== 'menu'; k++){
    if (p.screen().waiting){ aimD(p, 8, 8); await mouseClick(p); }
    await p.step(10);
  }
  r.clocks = [p.clock()];
  await p.waitFor('menu');
  await clickItem('Sleep');
  await p.waitFor('sleep');
  aimD(p, 150, 100);                        // no scrub: wheel only
  p.inject({wheel: 1}); await p.step(30); p.inject({wheel: 1}); await p.step(30); p.inject({wheel: 1}); await p.step(30);
  eq(G.SleepHours, 3, 'mouse: three wheel notches = 3 hours');
  r.sleep = p.last.lines && p.last.lines[0];
  await mouseClick(p);
  for (let k = 0; k < 80 && p.screen().kind !== 'menu'; k++){
    if (p.screen().waiting){ aimD(p, 8, 8); await mouseClick(p); }
    await p.step(10);
  }
  r.clocks.push(p.clock());
  await clickItem('Go to Map');
  s = await p.waitFor('map');
  r.clocks.push(p.clock());
  r.map = s.place;
  // the map: point at the police, click
  const L = G.MapLocs[31];
  const wx = L.x + G.MapX + ((L.x1 - L.x) >> 1), wy = L.y + G.MapY + ((L.y1 - L.y) >> 1);
  aimD(p, wx, wy);
  ok(await until(p, () => G.CursorX - 17 === wx && G.CursorY - 18 === wy, 600), 'mouse: the arrow lands on the pointer');
  eq(G.MapTarget, 31, 'mouse: over the police');
  await mouseClick(p);
  ok(await until(p, () => G.CurrMapLoc === 31, 600), 'mouse: a click travels');
  r.clocks.push(p.clock());
  for (let k = 0; k < 80 && !(p.screen().kind === 'map' && p.screen().waiting); k++){
    if (p.screen().waiting && p.screen().kind !== 'map'){ aimD(p, 8, 8); await mouseClick(p); }
    await p.step(10);
  }
  await p.waitFor('map');
  r.clocks.push(p.clock());
  log('clocks mouse ' + r.clocks + ' keys ' + rk.clocks);
  // the save sign: the pointer into the corner until the map has scrolled there, click; YES by a click
  aimD(p, 0, 0);
  ok(await until(p, () => G.MapX === 0 && G.MapY === 0 && G.CursorX === 25 && G.CursorY === 25, 1500), 'mouse: the arrow into the save-sign corner');
  const before = {}; for (const k of play.SAVE_KEYS) before[k] = p.store.get(k);
  await mouseClick(p);
  s = await p.waitFor('requester', {pred: x => x.what === 'save', max: 2000});
  aimD(p, 160, 141);
  await mouseClick(p);
  ok(await until(p, () => p.readSave(before), 3000), 'mouse: a click on YES saves');
  const c1 = p.clock();
  await p.waitFor(['map', 'mapmessage'], {max: 20000});
  const map = p._find('TownMap');
  await p.step(8);
  r.postSave = map && map.gone ? 'the map ended by itself after the save' : 'the map stays';
  eq(r.postSave, pk.postSaveTrips.length ? 'the map ended by itself after the save' : 'the map stays', 'mouse vs keys: after the save the map behaves the same');
  log(`clock at the save ${c1}, with the map back ${p.clock()}; keys post-save trips ${JSON.stringify(pk.postSaveTrips)}`);
  r.loc = G.CurrMapLoc; r.clock = p.clock();
  const save = p.readSave(before);
  // the story's texts (narration, dialogue, map messages) in the same order
  const texts = pl => JSON.stringify(pl.transcript.filter(t => ['narration', 'status', 'map_message'].includes(t.kind)).map(t => [t.kind, t.lines, t.message]));
  log('texts keys ' + texts(pk).length + ' chars, mouse ' + texts(p).length);
  ok(pk.transcript.length > 5, `keys run: a transcript (${pk.transcript.length} screens)`);
  eq(texts(p), texts(pk), 'mouse vs keys: the same story texts in the same order');
  eq(r.door, rk.door, 'mouse vs keys: the same door menu');
  eq(r.map, rk.map, 'mouse vs keys: the map at the same place');
  eq(r.loc, rk.loc, 'mouse vs keys: the same place');
  eq(r.clock, rk.clock, 'mouse vs keys: the same game time');
  if (save && rk.save){
    const d = story.diff(save, rk.save);
    eq(d.diffs.join('; '), '', 'mouse vs keys: the same saved story fields');
  } else ok(false, 'mouse vs keys: both saved');
});

// ---- the pause line on the story screens -------------------------------------------------
// Each pause device on a different screen: the game latches GamePaused,
// shows its pause screen at the next flip (PauseGame: "Game Paused..."),
// the clock stands still until the pause ends, and the same device (or a
// left click, with the mouse adapter) resumes. The clock runs (freeze off).
function pauseDevices(p){
  const kb = keyboard(p), pad = gamepad(p), I = p.E.input;
  return {
    P: {on: () => kb.down('KeyP'), off: () => kb.up('KeyP')},
    Pause: {on: () => kb.down('Pause'), off: () => kb.up('Pause')},
    'pad Start': {on: () => pad.set({buttons: {9: true}}), off: () => pad.clear()},
    touch: {on: () => I.setTouch(0, false, true), off: () => I.setTouch(0, false, false)},
    inject: {on: () => p.inject({pause: true}), off: () => p.inject({pause: false})},
  };
}
async function tap(p, d, frames = 3){ d.on(); await p.step(frames); d.off(); await p.step(2); }
// pause with device d on the current screen; checks; resume with r (a
// device, or 'click'); returns true if all went as the game should
async function pauseCycle(p, what, d, r, opt = {}){
  const G = p.G;
  const c0 = p.clock();
  await tap(p, d);
  const shown = await until(p, () => G.PauseClock === 1, opt.max || 400);
  ok(shown, `${what}: the pause screen comes up (PauseClock)`);
  eq(G.GamePaused, 1, `${what}: GamePaused latched`);
  if (opt.story !== false){
    eq(p.screen().kind, 'paused', `${what}: the play API sees the pause screen`);
    ok(/Paused/i.test(p.lastPrint || '') || p.printed.some(t => /Game Paused/i.test(t)), `${what}: "Game Paused" printed`);
  }
  const c1 = p.clock(), f1 = p.frame;
  await p.step(opt.hold || 1000);
  eq(p.clock(), c1, `${what}: the game clock stands still for ${opt.hold || 1000} frames`);
  if (opt.during) await opt.during();
  if (r === 'click'){ await mouseClick(p, 'left', 4); }
  else await tap(p, r);
  ok(await until(p, () => !G.GamePaused && !G.PauseClock, 300), `${what}: resumed`);
  if (opt.clockRuns !== false){
    ok(await until(p, () => p.clock() !== c1, 400), `${what}: the clock runs again`);
  }
  return c0;
}

section('pause-story', async () => {
  // keyboard, pad and touch; no mouse adapter
  const p = await boot({answer: 'no', freeze: false});
  const G = p.G, dev = pauseDevices(p);
  await p.waitFor('narration');
  // the clock runs while nothing is paused (1 minute = 80 frames)
  const c0 = p.clock(); await p.step(400);
  ok(p.clock() > c0, 'unfrozen: the game clock runs on the narration');
  await pauseCycle(p, 'narration, P', dev.P, dev.P);
  const n0 = p.screen();
  eq(n0.kind, 'narration', 'narration: the same page after the pause');
  // without the mouse adapter (E.input.scheme 'original') the left mouse
  // button is the original's pause line (clock.c ClockVBIServer samples
  // CIA-A PRA bit 6; PauseGame waits for a press and its release): a left
  // click resumes a pause, and a left click alone pauses
  eq(p.E.input.scheme, 'original', 'no mouse adapter: the original control scheme');
  await tap(p, dev.Pause);
  ok(await until(p, () => G.PauseClock === 1, 400), 'narration, Pause: the pause screen');
  await mouseClick(p, 'left', 4);
  ok(await until(p, () => !G.GamePaused && !G.PauseClock, 300), 'no mouse adapter: a left click resumes (the original\'s button)');
  await pauseCycle(p, 'narration, left click (the original\'s pause button)', {on: () => p.inject({left: true}), off: () => p.inject({left: false})}, 'click');
  eq(p.screen().kind, 'narration', 'narration: still the same page after the click pause');
  const m = await p.advance(['menu']);
  await pauseCycle(p, 'door menu, Pause', dev.Pause, dev.Pause);
  eq(p.screen().kind, 'menu', 'menu: still the menu after the pause');
  await p.choose('Make a Call');
  await p.waitFor('phone');
  await pauseCycle(p, 'phone book, pad Start', dev['pad Start'], dev['pad Start']);
  eq((await p.waitFor('phone')).kind, 'phone', 'phone: still dialling after the pause');
  await p.dial(1);
  const st = await p.waitFor(['status', 'narration', 'menu']);
  if (eq(st.kind, 'status', 'phone conversation: the call shows a line (status)')){
    // the conversation's lines wait in WaitButton, which never flips: as
    // in the original, the pause only latches (the clock stops) and the
    // pause screen comes at the next flip, after the line is clicked on
    await tap(p, dev.touch);
    await p.step(10);
    eq(G.GamePaused, 1, 'phone conversation, touch: GamePaused latched');
    const c1 = p.clock(); await p.step(1000);
    eq(p.clock(), c1, 'phone conversation, touch: the clock stands still while latched');
    eq(G.PauseClock, 0, 'phone conversation: no pause screen on a line that waits without flipping');
    await p.press();
    ok(await until(p, () => G.PauseClock === 1, 3000), 'phone conversation: the pause screen at the next flip');
    await tap(p, dev.touch);
    ok(await until(p, () => !G.GamePaused, 300), 'phone conversation: touch resumes');
  }
  await p.advance(['menu']);
  await p.choose('Sleep');
  await p.waitFor('sleep');
  await pauseCycle(p, 'sleep chooser, inject', dev.inject, dev.P, {clockRuns: false});
  eq(p.screen().kind, 'sleep', 'sleep: still choosing after the pause');
  await p.sleepHours(0);
  await p.advance(['menu']);
  await p.choose('Go to Map');
  await p.mapReady();
  await pauseCycle(p, 'town map, P', dev.P, dev.P, {clockRuns: false});
  eq(p.screen().kind, 'map', 'map: still the map after the pause');
});

section('pause-mouse', async () => {
  // with the mouse adapter: a left click resumes (and is not fire), clicks never pause
  const p = await boot({answer: 'no', freeze: false, mouse: true});
  const G = p.G, dev = pauseDevices(p);
  let paused = 0;
  p.E.clock.every(() => { if (G.GamePaused) paused++; }, -100);
  await p.waitFor('narration');
  // clicks page the narration; none pauses
  const before = p.transcript.length;
  for (let k = 0; k < 40 && p.screen().kind !== 'menu'; k++){
    if (p.screen().waiting){ aimD(p, 20, 20); await mouseClick(p); }
    await p.step(8);
  }
  ok(p.transcript.length > before, 'mouse: clicks paged the narration');
  eq(paused, 0, 'mouse: no click paused the game (GamePaused never set)');
  const s = await p.waitFor('menu');
  const sel0 = p.lastMenu.data.sel;
  aimD(p, 20, 20);
  await pauseCycle(p, 'menu, P then a left click', dev.P, 'click');
  await p.step(30);
  eq(p.screen().kind, 'menu', 'the resuming click is not a choice: still the menu');
  eq(p.lastMenu.data.sel, sel0, '...the selection unchanged');
  // P resumes too with the adapter
  await pauseCycle(p, 'menu, pad Start then P', dev['pad Start'], dev.P);
  // the map: P, then a click over a place resumes without travelling
  await p.choose('Go to Map');
  await p.mapReady();
  const loc = G.CurrMapLoc;
  const L = G.MapLocs[31];
  const wx = L.x + G.MapX + ((L.x1 - L.x) >> 1), wy = L.y + G.MapY + ((L.y1 - L.y) >> 1);
  aimD(p, wx, wy);
  await until(p, () => G.MapTarget === 31 && G.CursorX - 17 === wx && G.CursorY - 18 === wy, 600);
  await pauseCycle(p, 'map, P then a click on a place', dev.P, 'click', {clockRuns: false});
  await p.step(60);
  eq(G.CurrMapLoc, loc, 'the resuming click does not travel');
  // a fullscreen exit pulses the pause line (not while paused)
  p.inject({fsExit: true}); await p.step(4);
  ok(await until(p, () => G.PauseClock === 1, 300), 'leaving fullscreen pauses');
  await mouseClick(p, 'left', 4);
  ok(await until(p, () => !G.GamePaused, 300), '...and a click resumes');
});

// ---- the story screens' mouse modes, one by one -----------------------------------------
// the rectangle of drawn menu item `label` (runtime/mouse/menu.js's
// extents of the current pass) -> its centre in display pixels
async function itemAt(p, label){
  const M = p.E.mouse;
  const s = await p.waitFor(['menu', 'look', 'wells']);
  const pos = typeof label === 'number' ? label : s.items.findIndex(t => play.same(t, label));
  if (pos < 0) throw new PlayError(`no item ${label} in ${JSON.stringify(s.items)}`);
  const raw = p.rawIndex(s, pos);
  await until(p, () => M.current === 'menu' && M.state.items && M.state.items[raw], 300);
  const it = M.state.items && M.state.items[raw];
  if (!it) throw new PlayError(`the adapter knows no extent for ${label}`);
  return {x: (it.x0 + it.x1) >> 1, y: (it.y0 + it.y1) >> 1, raw, pos, s};
}
async function clickThrough(p, kinds, max = 80, pred = null){
  for (let k = 0; k < max; k++){
    const s = p.screen();
    if (s.waiting && kinds.includes(s.kind) && (!pred || pred(s))) return s;
    if (s.waiting){ aimD(p, 20, 20); await mouseClick(p); }
    await p.step(8);
  }
  return p.waitFor(kinds, {pred});
}

section('mouse-story', async () => {
  // the opening: a click skips it (mode 'click', JoyTrig through ReadJoystick)
  const ref = await boot({answer: null});
  const refFrame = ref.frame;
  WANT_MOUSE = true;
  const p = new play.Player({log});
  WANT_MOUSE = false;
  await p._start();
  const {E, G} = p, M = E.mouse;
  await p.step(300);
  ok(p._on('PlayOpening'), 'the opening plays');
  eq(M.current, 'click', 'the opening: mode click');
  aimD(p, 160, 100); await mouseClick(p);
  await p.waitFor('requester', {max: 10000});
  ok(p.frame < refFrame - 100, `a click skips the opening (requester at ${p.frame} vs ${refFrame} untouched)`);
  // the load requester: hover lights, a click outside does nothing, a click answers
  eq(M.current, 'yesno', 'the requester: mode yesno');
  aimD(p, 160, 151); await p.step(30);
  eq(p.screen().selected, 'NO', 'hovering NO lights it');
  aimD(p, 160, 141); await p.step(30);
  eq(p.screen().selected, 'YES', 'hovering YES lights it');
  aimD(p, 160, 60); await p.step(30);
  eq(p.screen().selected, 'YES', 'leaving both keeps the choice');
  await mouseClick(p); await p.step(30);
  ok(p._find('LoadGame') && p.screen().kind === 'requester', 'a click away from YES and NO does nothing');
  aimD(p, 160, 151); await mouseClick(p);
  ok(await until(p, () => !p._find('LoadGame'), 300), 'a click on NO answers');
  eq(G.MapActive, 1, 'NO: a new game');
  // narration: each click a page
  let pages = 0;
  await p.waitFor('narration');
  for (let k = 0; k < 40 && p.screen().kind !== 'menu'; k++){
    const s = p.screen();
    if (s.waiting && s.kind === 'narration'){ aimD(p, 100, 100); await mouseClick(p); pages++; }
    await p.step(4);
  }
  ok(pages >= 2, `clicks page the narration (${pages} pages)`);
  // the door menu (home menu): 'Answer the Door' preselected and blinking
  let s = await p.waitFor('menu');
  eq(s.items.join('|'), 'Go to Map|Make a Call|Answer the Door|Sleep', 'the door menu');
  eq(p.lastMenu.data.sel, 2, 'the door is preselected');
  // hover walks the highlight one item a pass
  let it = await itemAt(p, 'Sleep');
  aimD(p, it.x, it.y);
  ok(await until(p, () => p.lastMenu.data.sel === it.raw, 200), 'hovering Sleep highlights it');
  it = await itemAt(p, 'Go to Map');
  aimD(p, it.x, it.y);
  ok(await until(p, () => p.lastMenu.data.sel === it.raw, 300), 'hovering Go to Map walks the highlight up');
  // the wheel: one item a notch (pointer off the lines)
  aimD(p, it.x, 5); await p.step(20);
  p.inject({wheel: 1}); await p.step(40);
  eq(p.lastMenu.data.sel, 1, 'wheel down: one item');
  p.inject({wheel: 2}); await p.step(60);
  eq(p.lastMenu.data.sel, 3, 'wheel down twice: two items');
  p.inject({wheel: -1}); await p.step(40);
  eq(p.lastMenu.data.sel, 2, 'wheel up: one item');
  // a click off the lines does nothing
  await mouseClick(p); await p.step(30);
  eq(p.screen().kind, 'menu', 'a click off the lines does nothing');
  // keys after hovering: the highlight stays the keys' until the pointer moves
  {
    const kb = keyboard(p);
    it = await itemAt(p, 'Go to Map');
    aimD(p, it.x, it.y);
    await until(p, () => p.lastMenu.data.sel === it.raw, 300);
    kb.down('ArrowDown'); await until(p, () => p.lastMenu.data.sel !== it.raw, 60); kb.up('ArrowDown');
    const sel = p.lastMenu.data.sel;
    ok(sel !== it.raw, `a key moves the highlight off the hovered line (sel ${sel})`);
    await p.step(60);
    eq(p.lastMenu.data.sel, sel, '...and the resting pointer does not pull it back');
    aimD(p, it.x + 5, it.y);
    ok(await until(p, () => p.lastMenu.data.sel === it.raw, 300), 'the pointer moves: the highlight follows it again');
  }
  // a click on a line that is not lit: the highlight goes there first, then it is chosen
  it = await itemAt(p, 'Answer the Door');
  aimD(p, it.x, it.y); await mouseClick(p);
  ok(await until(p, () => p.screen().kind !== 'menu', 300), 'a click on Answer the Door picks it');
  eq(G.menu_choice, it.raw, '...menu_choice');
  // dialogue (AnimateUntilClick) and narration: clicks
  let statuses = 0;
  for (let k = 0; k < 400 && p.screen().kind !== 'menu'; k++){
    const x = p.screen();
    if (x.waiting && x.kind !== 'menu'){ if (x.kind === 'status') statuses++; log('click through ' + play.describe(x) ); aimD(p, 50, 50); await mouseClick(p); }
    await p.step(4);
  }
  ok(statuses >= 1, `clicks page the dialogue (${statuses} lines)`);
  s = await p.waitFor('menu');
  log('after the door: ' + s.items.join('|'));
  // the sleep chooser: scrub and wheel
  const home = await p.advance(['menu']);
  if (!home.items.some(t => play.same(t, 'Sleep'))) throw new PlayError('no Sleep in ' + home.items);
  it = await itemAt(p, 'Sleep');
  aimD(p, it.x, it.y); await mouseClick(p);
  await p.waitFor('sleep');
  eq(M.current, 'sleep', 'the sleep chooser: mode sleep');
  for (const [x, h] of [[319, 24], [0, 0], [160, 12]]){
    aimD(p, x, 100);                                  // window x 0..319 = 0..24 hours
    ok(await until(p, () => G.SleepHours === h, 1500), `scrub to window x ${x}: ${h} hours (${G.SleepHours})`);
  }
  p.inject({wheel: -2}); await p.step(120);
  eq(G.SleepHours, 10, 'then the wheel up twice: 10 hours');
  p.inject({wheel: 1}); await p.step(60);
  eq(G.SleepHours, 11, 'wheel down: 11 hours');
  // the pointer stays put now: a click confirms
  await mouseClick(p);
  ok(await until(p, () => !p._on('Sleeper'), 600), 'a click confirms the sleep');
  eq(G.SleepHours, 11, '...for 11 hours');
  // the town map: the margin scrolls, a refused place gives a map message, a click clears it
  s = await p.advance(['menu']);
  it = await itemAt(p, 'Go to Map');
  aimD(p, it.x, it.y); await mouseClick(p);
  await p.waitFor('map');
  eq(M.current, 'map', 'the town map: mode map');
  const mx0 = G.MapX, my0 = G.MapY;
  aimD(p, 319, 199);
  ok(await until(p, () => G.MapX < mx0 || G.MapY < my0, 800), `the pointer past the bottom-right margin scrolls the map (${mx0},${my0} -> ${G.MapX},${G.MapY})`);
  aimD(p, 0, 0);
  ok(await until(p, () => G.MapX === 0 && G.MapY === 0, 1500), 'the pointer past the top-left margin scrolls back');
  // a mine: "only through the Ore Plant" - a map message
  let target = -1;
  for (let i = 0; i < 5 && target < 0; i++){
    const L = G.MapLocs[i], x = L.x + G.MapX + ((L.x1 - L.x) >> 1), y = L.y + G.MapY + ((L.y1 - L.y) >> 1);
    if (x > 30 && x < 300 && y > 30 && y < 180 && p.locAt(x - G.MapX, y - G.MapY) === i) target = i;
  }
  if (target < 0) for (let i = 0; i < 5 && target < 0; i++) target = i;
  const L = G.MapLocs[target];
  let wx = L.x + G.MapX + ((L.x1 - L.x) >> 1), wy = L.y + G.MapY + ((L.y1 - L.y) >> 1);
  aimD(p, wx, wy);
  await until(p, () => G.MapTarget === target, 1500);
  await p.step(20);
  wx = L.x + G.MapX + ((L.x1 - L.x) >> 1); wy = L.y + G.MapY + ((L.y1 - L.y) >> 1);
  aimD(p, wx, wy);
  await until(p, () => G.MapTarget === target && G.CursorX - 17 === wx && G.CursorY - 18 === wy, 600);
  eq(G.MapTarget, target, `over mine ${target}`);
  await mouseClick(p);
  s = await p.waitFor(['mapmessage', 'map'], {pred: x => x.kind === 'mapmessage', max: 600});
  ok(/Ore Plant/.test(s.message || ''), `a click on a mine: the map message (${s.message})`);
  const loc = G.CurrMapLoc;
  await mouseClick(p);
  ok(await until(p, () => p.screen().kind === 'map', 300), 'a click clears the map message');
  eq(G.CurrMapLoc, loc, '...and nobody travelled');
});

// Main Street's look menu, Dr Wells' menu, the situation map: from their pathways' seeds
section('mouse-places', async () => {
  {
    const {p} = await reach('look/34/1', 0, {mouse: true});
    const G = p.G;
    let s = await p.advance(['look']);
    eq(p.E.mouse.current, 'menu', 'look menu: mode menu');
    const it = await itemAt(p, 'Look South');
    aimD(p, it.x, it.y);
    ok(await until(p, () => p.lastMenu.data.sel === it.raw, 300), 'look menu: hovering Look South highlights it');
    await mouseClick(p);
    ok(await until(p, () => G.CurrMapLoc === 35, 600), `look menu: a click looks south (CurrMapLoc ${G.CurrMapLoc})`);
    s = await clickThrough(p, ['look'], 200, x => x.data.skip === 1);
    const it2 = await itemAt(p, 'Go to Map');
    log('look again: ' + play.describe(s) + ' item ' + JSON.stringify(it2) + ' mode ' + p.E.mouse.current);
    aimD(p, it2.x, it2.y); await mouseClick(p);
    await p.step(100);
    log('after click: ' + play.describe(p.screen()) + ' sel ' + p.lastMenu.data.sel);
    ok(await until(p, () => p.screen().kind === 'map' || p._on('TownMap'), 900), 'look menu: a click on Go to Map');
  }
  {
    const {p} = await reach('wells/show-new-evidence', 0, {mouse: true});
    const G = p.G;
    const s = await clickThrough(p, ['wells']);
    eq(s.kind, 'wells', "Dr Wells' menu");
    const it = await itemAt(p, 'Show new evidence');
    aimD(p, it.x, it.y); await mouseClick(p);
    ok(await until(p, () => p.screen().kind !== 'wells', 400), "Wells' menu: a click on Show new evidence");
    eq(G.menu_choice, it.raw, "Wells' menu: menu_choice");
  }
  {
    // the situation map: slot by click, post (left), withdraw (right), Done
    const {p} = await reach('choice/*32/0/situation', 1, {mouse: true});
    const G = p.G, M = p.E.mouse;
    await p.advance(['sitmap']);
    eq(M.current, 'map', 'situation map: mode map');
    const at = (a, i) => a.buf ? a.buf[a.off + i] : a[i];
    const stock0 = Array.from({length: 4}, (_, k) => G.ant_stock[k]);
    log('situation map stock ' + stock0 + ' sel ' + G.ant_sel);
    // a unit slot
    const kind = stock0.findIndex(n => n > 0);
    ok(kind >= 0, 'situation map: some units in stock');
    aimD(p, G.ArmyMenuX[kind] + 6, 190); await mouseClick(p);
    ok(await until(p, () => G.ant_sel === kind && !M.state.busy, 600), `a click on slot ${kind} selects it (ant_sel ${G.ant_sel})`);
    await p.step(20);
    // a location on screen
    let target = -1;
    for (let i = 5; i < 39 && target < 0; i++){
      const L = G.MapLocs[i], x = L.x + G.MapX + ((L.x1 - L.x) >> 1), y = L.y + G.MapY + ((L.y1 - L.y) >> 1);
      if (L.okForPeople && x > 40 && x < 280 && y > 40 && y < 170 && p.locAt(x - G.MapX, y - G.MapY) === i) target = i;
    }
    ok(target >= 0, 'situation map: a place on screen');
    const L = G.MapLocs[target];
    const wx = L.x + G.MapX + ((L.x1 - L.x) >> 1), wy = L.y + G.MapY + ((L.y1 - L.y) >> 1);
    aimD(p, wx, wy);
    ok(await until(p, () => G.CursorX - 17 === wx && G.CursorY - 18 === wy, 800), 'situation map: the arrow follows the pointer');
    const here0 = at(G.AMenAtLoc[target], kind);
    await mouseClick(p, 'left', 3);
    await p.step(60);
    const here1 = at(G.AMenAtLoc[target], kind);
    ok(here1 > here0 && G.ant_stock[kind] < stock0[kind], `a left click posts units (${here0} -> ${here1}, stock ${stock0[kind]} -> ${G.ant_stock[kind]})`);
    await mouseClick(p, 'right', 3);
    await p.step(60);
    ok(at(G.AMenAtLoc[target], kind) < here1, `a right click withdraws them (${here1} -> ${at(G.AMenAtLoc[target], kind)})`);
    eq(G.ant_stock[kind], stock0[kind], 'stock back');
    // Done
    aimD(p, G.ArmyMenuX[4] + 6, 190); await mouseClick(p);
    ok(await until(p, () => !p._on('SitMap'), 900), 'a click on Done ends the situation map');
  }
});

// ---- the action games ---------------------------------------------------------------------
// reach a game's loop from a pathway's seed (its inputs up to the game)
async function game(id, upto, name, opt = {}){
  const {p} = await reach(id, upto, opt);
  await inGame(p, name);
  return p;
}
const JR = 1, JL = 2, JD = 4, JU = 8;            // joystick.c JDir bits
const RBAR_LINE = 0xCA - 0x2C;                    // the weapon bar's first window line (rbar.c)
// the dude's centre on the battle buffer
const dudeBuf = G => ({x: (G.DudeX | 0) + 8, y: (G.DudeY | 0) + 10});
// every check of a battle section reports how the battle stands (an ant
// that reaches the hero ends it: GameOver, DudeDead)
function warWatch(p){
  const G = p.G, E = p.E;
  let over = null;
  E.clock.every(() => {
    if (G.GameOver && !over) over = `game over at frame ${E.clock.frame}: ` +
      ['Success', 'DriveEmOff', 'AllAntsDead', 'DudeDead', 'DudeFried', 'DudeStranded', 'NestFlag', 'DeadInTank', 'CrashPlane'].filter(k => G[k]).join(' ');
  }, 1000);
  STATE = () => `${over || 'battle on'}, frame ${p.frame}`;
}
async function holdKeys(p, kb, codes, frames){ for (const c of codes) kb.down(c); await p.step(frames); for (const c of codes) kb.up(c); await p.step(2); }
// a tile game's pause: the pause line, CheckTilePause (PauseClock), the
// loop stands still while the stick is held, resume
// (the tile games read the pause line once a pass, ~4-5 frames: a tap
// is held for 8 frames so that a read sees it; see the note in the report)
async function tilePause(p, what, d, r, probe){
  const G = p.G;
  await tap(p, d, 8);
  ok(await until(p, () => G.PauseClock === 1, 300), `${what}: the game pauses (PauseClock)`);
  const v0 = probe();
  p.E.input.inject({dirs: RIGHT | DOWN});
  await p.step(200);
  p.E.input.inject({dirs: 0});
  eq(probe(), v0, `${what}: nothing moves while paused`);
  if (r === 'click') await mouseClick(p, 'left', 4); else await tap(p, r);
  ok(await until(p, () => !G.PauseClock && !G.GamePaused, 300), `${what}: resumed`);
}

// a battle whose ants take ~1700 frames to reach a hero standing still
const CALM_BATTLE = ['game/war/3-23A/1/0/won', 0];
section('war-keys', async () => {
  const p = await game(...CALM_BATTLE, 'war', {mouse: true});
  const {G, E} = p, M = E.mouse;
  warWatch(p);
  eq(M.current, 'war', 'battle: mode war');
  eq(G.DudeFlag, 1, 'battle: on foot');
  const kb = keyboard(p), pad = gamepad(p), dev = pauseDevices(p);
  // ---- keyboard: walking (arrows and WASD; WJX/WJY read by the loop)
  for (const [codes, dx, dy, jd] of [[['ArrowRight'], 1, 0, JR], [['KeyS'], 0, 1, JD], [['ArrowLeft'], -1, 0, JL], [['KeyW'], 0, -1, JU],
    [['KeyD', 'KeyS'], 1, 1, JR | JD]]){
    const x0 = G.RealDudeX, y0 = G.RealDudeY;
    for (const c of codes) kb.down(c);
    await p.step(30);
    eq(`${G.WJX},${G.WJY}`, `${dx},${dy}`, `keys ${codes}: the loop reads WJX, WJY`);
    for (const c of codes) kb.up(c);
    await p.step(4);
    eq(G.OldJDir, jd, `keys ${codes}: the dude faces that way (OldJDir)`);
    ok(Math.sign(G.RealDudeX - x0) === dx && Math.sign(G.RealDudeY - y0) === dy,
      `keys ${codes}: he walks (${x0},${y0} -> ${G.RealDudeX},${G.RealDudeY})`);
  }
  // ---- keyboard: a tap of fire throws along OldJDir (TrigRelease)
  let g0 = G.GrenadeCount;
  await holdKeys(p, kb, ['KeyA'], 12);
  await holdKeys(p, kb, ['Space'], 6);
  await until(p, () => G.GrenadeCount !== g0, 60);
  eq(G.GrenadeCount, g0 - 1, 'Space tap: a grenade thrown');
  eq(`${G.GXOff},${G.GYOff}`, '-4,0', '...to the left (the way he faced)');
  await until(p, () => !G.ArmCount, 200);
  // ---- keyboard: fire held opens the weapon bar; right steps it; release picks
  kb.down('ControlLeft');
  ok(await until(p, () => G.RBarOn === 1, 120), 'Ctrl held: the weapon bar opens');
  const n0 = G.RBarXNum;
  await holdKeys(p, kb, ['ArrowRight'], 6);
  await p.step(10);
  eq(G.RBarXNum, (n0 + 1) % G.MaxRBarItems, 'Ctrl + right: the next item');
  if (G.RBarXNum !== 1){ await holdKeys(p, kb, ['ArrowLeft'], 6); await p.step(10); }
  kb.up('ControlLeft');
  ok(await until(p, () => !G.RBarOn, 60), 'Ctrl released: the bar closes');
  eq(G.ArmType, 2, '...dynamite picked');
  let d0 = G.DynaCount;
  await holdKeys(p, kb, ['ArrowUp'], 10);
  await holdKeys(p, kb, ['ControlRight'], 6);
  await until(p, () => G.DynaCount !== d0, 60);
  eq(G.DynaCount, d0 - 1, 'RCtrl tap: dynamite thrown');
  eq(`${G.GXOff},${G.GYOff}`, '0,-3', '...upwards');
  await until(p, () => !G.ArmCount, 200);
  // ---- the pad: d-pad walks, button 0 throws
  {
    const x0 = G.RealDudeX;
    pad.set({buttons: {15: true}}); await p.step(30);
    pad.clear(); await p.step(4);
    ok(G.RealDudeX > x0 && G.OldJDir === JR, `pad d-pad right walks right (${x0} -> ${G.RealDudeX})`);
    d0 = G.DynaCount;
    pad.set({buttons: {0: true}}); await p.step(6); pad.clear();
    await until(p, () => G.DynaCount !== d0, 60);
    eq(G.DynaCount, d0 - 1, 'pad button 0 tap: a throw');
    await until(p, () => !G.ArmCount, 200);
  }
});

section('war-mouse', async () => {
  const p = await game(...CALM_BATTLE, 'war', {mouse: true});
  const {G, E} = p, M = E.mouse;
  warWatch(p);
  eq(M.current, 'war', 'battle: mode war');
  eq(G.DudeFlag, 1, 'battle: on foot');
  const kb = keyboard(p), pad = gamepad(p), dev = pauseDevices(p);
  // ---- the mouse: left held walks toward the pointer (8 ways)
  for (const [ox, oy, jd, what] of [[70, 0, JR, 'right'], [0, 50, JD, 'down'], [-50, -40, JL | JU, 'up-left']]){
    const c = dudeBuf(G);
    aimBuf(p, c.x + ox, c.y + oy);
    const x0 = G.RealDudeX, y0 = G.RealDudeY;
    await mouseHold(p, 'left', 24, () => { const d = dudeBuf(G); aimBuf(p, d.x + ox, d.y + oy); });
    await p.step(4);
    eq(G.OldJDir, jd, `left held, pointer ${what}: he faces it`);
    ok(Math.sign(G.RealDudeX - x0) === Math.sign(ox) && Math.sign(G.RealDudeY - y0) === Math.sign(oy),
      `left held, pointer ${what}: he walks there (${x0},${y0} -> ${G.RealDudeX},${G.RealDudeY})`);
  }
  // ---- left click: walk to the point (kept in map pixels); the adapter
  // stops at it, or gives up when the terrain blocks him (no progress for
  // 10 passes). Tried toward a few points until one is reached.
  {
    let arrived = null;
    const M = E.mouse;
    for (const [ox, oy] of [[-40, -24], [40, 0], [0, -40], [-40, 30], [30, 30]]){
      const c = dudeBuf(G);
      const tx = G.RealSXPos + c.x + ox, ty = G.RealSYPos + c.y + oy;
      aimBuf(p, c.x + ox, c.y + oy);
      await mouseClick(p, 'left', 2);
      ok(!!(M.state.s && M.state.s.walkTo), `left click (${ox},${oy}): a walk to the point starts`);
      await until(p, () => !(M.state.s && M.state.s.walkTo), 900);
      await p.step(10);
      const dx = G.RealDudeX + 8 - tx, dy = G.RealDudeY + 10 - ty;
      ok(!(M.state.s && M.state.s.walkTo), `left click (${ox},${oy}): the walk ends (off by ${dx},${dy})`);
      if (Math.abs(dx) <= 5 && Math.abs(dy) <= 5){ arrived = [ox, oy]; break; }
      log(`walk to (${ox},${oy}) blocked ${dx},${dy}`);
    }
    ok(arrived, `left click: he walks to the point and stops there (${arrived})`);
  }
  // ---- right click: a throw aimed at the pointer
  for (const [ox, oy, gx, gy, what] of [[0, -60, 0, -3, 'up'], [60, 40, 4, 3, 'down-right']]){
    const c = dudeBuf(G);
    const a0 = G.ArmType === 2 ? G.DynaCount : G.GrenadeCount;
    aimBuf(p, c.x + ox, c.y + oy);
    await mouseClick(p, 'right', 3);
    await until(p, () => (G.ArmType === 2 ? G.DynaCount : G.GrenadeCount) !== a0, 80);
    eq((G.ArmType === 2 ? G.DynaCount : G.GrenadeCount), a0 - 1, `right click ${what}: a throw`);
    eq(`${G.GXOff},${G.GYOff}`, `${gx},${gy}`, `right click ${what}: thrown toward the pointer`);
    await until(p, () => !G.ArmCount, 200);
    await p.step(10);
  }
  // ---- right held: the weapon bar; hover an item; the wheel; release picks
  {
    const cur = E.screen.current;
    aim(p, (cur.x | 0) + 100, (cur.y | 0) + 60);
    p.inject({right: true});
    ok(await until(p, () => G.RBarOn === 1, 120), 'right held: the weapon bar opens');
    const c2 = E.screen.current;
    aim(p, (c2.x | 0) + G.RBarXPos[0] + 7, (c2.y | 0) + RBAR_LINE + 12);
    ok(await until(p, () => G.RBarXNum === 0, 200), `hover the grenade: selected (RBarXNum ${G.RBarXNum})`);
    aim(p, (c2.x | 0) + 100, (c2.y | 0) + 60);
    p.inject({wheel: 1});
    ok(await until(p, () => G.RBarXNum === 1, 200), `wheel: the next item (RBarXNum ${G.RBarXNum})`);
    p.inject({right: false});
    ok(await until(p, () => !G.RBarOn, 100), 'right released: the bar closes');
    eq(G.ArmType, 2, '...the item picked (dynamite)');
  }
});

section('war-keys-win', async () => {
  // keys and pad win over the pointer: with the left button held and the
  // pointer to the left, a held arrow key is what the game reads
  const p = await game(...CALM_BATTLE, 'war', {mouse: true});
  const {G, E} = p;
  warWatch(p);
  const kb = keyboard(p), pad = gamepad(p);
  const c = dudeBuf(G);
  aimBuf(p, c.x - 80, c.y);
  p.inject({left: true}); await p.step(12);
  eq(G.WJX, -1, 'left held, pointer left: the mouse walks him left');
  kb.down('ArrowRight'); await p.step(12);
  eq(G.WJX, 1, 'ArrowRight held meanwhile: the key wins (WJX 1)');
  eq(E.input.lastDevice, 'keys', '...the keyboard is the last device');
  kb.up('ArrowRight'); await p.step(12);
  eq(G.WJX, 0, 'key let go, pointer not moved: the mouse does not steer again until it moves');
  aimBuf(p, c.x - 80, c.y + 1); await p.step(12);
  eq(G.WJX, -1, 'the pointer moves: the mouse steers again');
  pad.set({buttons: {15: true}}); await p.step(12);
  eq(G.WJX, 1, 'pad right held: the pad wins');
  pad.clear(); p.inject({left: false}); await p.step(4);
});

section('war-pause', async () => {
  const p = await game(...CALM_BATTLE, 'war', {mouse: true});
  const {G, E} = p, M = E.mouse;
  warWatch(p);
  eq(M.current, 'war', 'battle: mode war');
  eq(G.DudeFlag, 1, 'battle: on foot');
  const kb = keyboard(p), pad = gamepad(p), dev = pauseDevices(p);
  // ---- pause: P, a left click resumes; pad Start, pad Start
  await tilePause(p, 'battle, P / click', dev.P, 'click', () => `${G.RealDudeX},${G.RealDudeY}`);
  await tilePause(p, 'battle, pad Start / pad Start', dev['pad Start'], dev['pad Start'], () => `${G.RealDudeX},${G.RealDudeY}`);
  await tilePause(p, 'battle, Pause / P', dev.Pause, dev.P, () => `${G.RealDudeX},${G.RealDudeY}`);
  // A short P tap: the pause line lasts at least 2 frames (input.js
  // PAUSE_MIN), but the tile games read it once a pass (ReadJoystick,
  // ~4-5 frames), and CheckTilePause clears the GamePaused that
  // ClockVBIServer latched: a tap between two reads is lost (as a short
  // left click was on the Amiga). Measured, not failed: how many of 10
  // taps of each length pause the battle.
  const caught = {};
  for (const len of [1, 2, 3, 5]){
    caught[len] = 0;
    for (let k = 0; k < 10; k++){
      await p.step(1 + (k % 5));
      p.inject({pause: true}); await p.step(len); p.inject({pause: false});
      if (await until(p, () => G.PauseClock === 1, 12)){
        caught[len]++;
        await p.step(4); await tap(p, dev.P, 8);
        await until(p, () => !G.PauseClock, 300);
      }
    }
  }
  log('short pause taps caught by the battle (of 10): ' + JSON.stringify(caught));
  ok(caught[5] >= 8, `a 5-frame P tap pauses the battle (${caught[5]}/10)`);
});

// jets: chosen from the bar by keys in one battle, by the mouse in another
section('war-jets', () => jets('mouse'));
section('war-jets-keys', () => jets('keys'));
async function jets(how){
  {
    // jets (event 233); the ants take ~1200 frames to reach him
    const p = await game('game/war/6-22A/0/0/nest', 1, 'war', {mouse: true});
    const {G, E} = p;
    warWatch(p);
    ok(G.WGameFlag & 1, `${how}: jets in this battle`);
    const kb = keyboard(p);
    if (how === 'keys'){
      kb.down('Space');
      await until(p, () => G.RBarOn === 1, 120);
      for (let k = 0; k < 6 && G.RBarXNum !== 2; k++){ await holdKeys(p, kb, ['ArrowRight'], 6); await p.step(8); }
      eq(G.RBarXNum, 2, 'keys: the jets item');
      kb.up('Space');
    } else {
      const c = E.screen.current;
      aim(p, (c.x | 0) + 100, (c.y | 0) + 60);
      p.inject({right: true});
      await until(p, () => G.RBarOn === 1, 120);
      const c2 = E.screen.current;
      aim(p, (c2.x | 0) + G.RBarXPos[2] + 7, (c2.y | 0) + RBAR_LINE + 12);
      ok(await until(p, () => G.RBarXNum === 2, 200), 'mouse: hovering the jets item selects it');
      p.inject({right: false});
    }
    ok(await until(p, () => G.JetsOn && G.AltJFlag, 120), `${how}: the jets' cursor`);
    log(`${how}: jets from frame ${p.frame}`);
    // the cursor along the border, to the bottom edge
    if (how === 'keys'){
      const x0 = G.WCursX;
      await holdKeys(p, kb, ['ArrowRight'], 30);
      ok(G.WCursX > x0, `keys: right moves the cursor along the top (${x0} -> ${G.WCursX})`);
      kb.down('ArrowRight');
      await until(p, () => G.WCursX === 294, 400);
      kb.up('ArrowRight'); await p.step(2);
      eq(G.WCursX, 294, 'keys: to the right corner');
      await holdKeys(p, kb, ['ArrowDown'], 40);
      ok(G.WCursY > 10, `keys: down moves it along the right edge (${G.WCursY})`);
      await holdKeys(p, kb, ['Space'], 6);
    } else {
      // the cursor starts in the top-left corner. A pointer under the
      // battle: the cursor should go round the border (counter-clockwise,
      // the shorter way) to the bottom edge below it
      const at = (cx, cy) => aimBuf(p, cx - (G.SXCount | 0), cy + (G.SYCount | 0));
      eq(`${G.WCursX},${G.WCursY}`, '15,10', 'mouse: the jets cursor starts in the top-left corner');
      at(150, 178);
      const ccw = await until(p, () => G.WCursY === 181 && Math.abs(G.WCursX - 150) <= 3, 400);
      ok(ccw, `mouse: pointer at the bottom edge: the cursor goes round to it (${G.WCursX},${G.WCursY}; stick ${E.input.stick.x},${E.input.stick.y})`);
      // the pointer on the right edge: clockwise
      at(291, 120);
      ok(await until(p, () => G.WCursX === 294 && Math.abs(G.WCursY - 120) <= 3, 600), `mouse: pointer at the right edge: the cursor goes round to it (${G.WCursX},${G.WCursY})`);
      await mouseClick(p, 'left', 3);
    }
    ok(await until(p, () => G.JetDir !== 1000, 200), `${how}: fire picks the edge (JetDir ${G.JetDir})`);
    ok(await until(p, () => G.JetDirChosen === 1, 200), `${how}: the strike comes in`);
    let bombs = 0;
    const watch = () => { if (G.JetButton) bombs++; };
    if (how === 'keys'){ kb.down('Space'); for (let i = 0; i < 12; i++){ await p.step(1); watch(); } kb.up('Space'); }
    else { p.inject({left: true}); for (let i = 0; i < 12; i++){ await p.step(1); watch(); } p.inject({left: false}); }
    for (let i = 0; i < 20; i++){ await p.step(1); watch(); }
    ok(bombs > 0, `${how}: fire drops bombs (JetButton)`);
  }
}

// Into the battle's last tank by left clicks (walk to a point), around
// the others: DoTanks puts a hero who gets out of tank i straight back
// into it from the SelectTank calls for the tanks after i while the tank
// has not moved off his last position on foot (MoveTank does not update
// RealDudeX; tanks.c, the same code in the original). The last tank has
// no tanks after it, so its exit works at once.
async function intoLastTank(p){
  const G = p.G, M = p.E.mouse;
  const t = G.ActiveTanks - 1;
  const walkTo = async (x, y) => {
    aimBuf(p, x + 8 - G.RealSXPos, y + 10 - G.RealSYPos);
    await mouseClick(p, 'left', 2);
    await until(p, () => G.TankFlag || !(M.state.s && M.state.s.walkTo), 600);
  };
  const right = Math.max(...Array.from({length: t}, (_, i) => G.TankX[i] + G.ChkXOffs[G.TankDir[i]]));
  let x = Math.min(right, G.TankX[0] + 40) + 14;
  await walkTo(x, G.RealDudeY);
  await walkTo(x, G.TankY[t] + 12);
  await walkTo(G.TankX[t] + 11, G.TankY[t] + 12);
  return t;
}

section('war-tank', async () => {
  const p = await game('game/war/1-35A/0/0/tank', 0, 'war', {mouse: true});
  const {G, E} = p;
  warWatch(p);
  eq(G.ActiveTanks > 0 && !!(G.WGameFlag & 8), true, 'tanks in this battle');
  // the mouse: left clicks walk him to the last tank; on it he gets in (SelectTank)
  const t = await intoLastTank(p);
  ok(G.TankFlag === 1, `left clicks: he walks into tank ${t} (TankFlag)`);
  eq(G.CurrTank, t, '...that tank');
  const tankC = () => ({x: G.TankX[t] - G.RealSXPos + 11, y: G.TankY[t] - G.RealSYPos + 12});
  // left held: drive toward the pointer (the hull turns, then drives): the first way that is open
  {
    let moved = null;
    for (const [ox, oy] of [[0, 80], [80, 0], [-80, 0], [0, -80]]){
      const x0 = G.TankX[t], y0 = G.TankY[t];
      p.inject({left: true});
      for (let i = 0; i < 200 && Math.abs(G.TankX[t] - x0) + Math.abs(G.TankY[t] - y0) < 16; i++){ const c = tankC(); aimBuf(p, c.x + ox, c.y + oy); await p.step(1); }
      p.inject({left: false}); await p.step(10);
      const dx = G.TankX[t] - x0, dy = G.TankY[t] - y0;
      if (Math.abs(dx) + Math.abs(dy) >= 16){
        ok(Math.sign(dx) === Math.sign(ox) && Math.sign(dy) === Math.sign(oy), `left held, pointer (${ox},${oy}): the tank drives that way (${dx},${dy})`);
        moved = [ox, oy];
        break;
      }
      log(`tank toward (${ox},${oy}) blocked`);
    }
    ok(moved, 'left held: the tank drives toward the pointer');
    await p.step(10);
  }
  // right held: the turret turns toward the pointer; release shoots and never gets out
  {
    const c = tankC();
    // one step round from where it points (the turret turns only so far from the hull: MAXTURRET)
    const GUN = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];   // TankGunDir 0 = up, clockwise
    const want = (G.TankGunDir[t] + 1) % 8;
    aimBuf(p, c.x + 60 * GUN[want][0], c.y + 60 * GUN[want][1]);
    p.inject({right: true});
    ok(await until(p, () => G.TankGunDir[t] === want, 300), `right held, pointer at gun direction ${want}: the turret turns there (TankGunDir ${G.TankGunDir[t]})`);
    const shot = () => `${G.TankShotX[t]},${G.TankShotY[t]}`, s0 = shot();
    p.inject({right: false});
    ok(await until(p, () => shot() !== s0, 60), 'right released: the tank shoots (a shell starts)');
    await p.step(20);
    eq(G.TankFlag, 1, '...and the hero stays in');
  }
  // the mouse: a right click on the stopped tank gets out
  {
    await p.step(10);
    const c2 = tankC();
    aimBuf(p, c2.x, c2.y);
    await mouseClick(p, 'right', 3);
    ok(await until(p, () => G.TankFlag === 0 && G.DudeFlag === 1, 120), 'mouse: a right click on the stopped tank gets out');
  }
});

section('war-tank-keys', async () => {
  const p = await game('game/war/1-35A/0/0/tank', 0, 'war', {mouse: true});
  const {G, E} = p;
  warWatch(p);
  const kb = keyboard(p);
  const t = await intoLastTank(p);
  ok(G.TankFlag === 1, 'in the tank');
  // keyboard: arrows drive (the first way that is open), fire + left turns the turret, release shoots
  {
    let moved = null;
    for (const [code, ox, oy] of [['ArrowDown', 0, 1], ['KeyD', 1, 0], ['ArrowLeft', -1, 0], ['KeyW', 0, -1]]){
      const x0 = G.TankX[t], y0 = G.TankY[t];
      kb.down(code);
      await until(p, () => Math.abs(G.TankX[t] - x0) + Math.abs(G.TankY[t] - y0) >= 16, 200);
      kb.up(code); await p.step(10);
      const dx = G.TankX[t] - x0, dy = G.TankY[t] - y0;
      if (Math.abs(dx) + Math.abs(dy) >= 16){
        ok(Math.sign(dx) === ox && Math.sign(dy) === oy, `keys ${code}: the tank drives that way (${dx},${dy})`);
        moved = code; break;
      }
    }
    ok(moved, 'keys: the tank drives');
    const g0 = G.TankGunDir[t];
    kb.down('Space'); await p.step(4); kb.down('ArrowLeft'); await p.step(40); kb.up('ArrowLeft'); await p.step(4);
    ok(G.TankGunDir[t] !== g0, `keys: fire + left turns the turret (${g0} -> ${G.TankGunDir[t]})`);
    await until(p, () => G.TankFireCnt[t] <= 0, 200);
    const s0 = `${G.TankShotX[t]},${G.TankShotY[t]}`;
    kb.up('Space');
    ok(await until(p, () => `${G.TankShotX[t]},${G.TankShotY[t]}` !== s0, 60), 'keys: fire released shoots (a shell starts)');
    eq(G.TankFlag, 1, 'keys: ...and he stays in (no up/down at the release)');
    await p.step(20);
  }
  // keyboard: fire released with up while stopped gets out
  {
    kb.down('Space'); await p.step(8); kb.down('ArrowUp'); await p.step(1); kb.up('Space'); await p.step(8); kb.up('ArrowUp');
    ok(await until(p, () => G.TankFlag === 0 && G.DudeFlag === 1, 60), 'keys: fire released with up, stopped: he gets out');
  }
});

section('war-plane', async () => {
  const p = await game('game/flight/*21/0/2/landed', 1, 'flight', {mouse: true});
  const {G, E} = p;
  warWatch(p);
  const kb = keyboard(p);
  eq(G.DudeFlag, 1, 'flight: on foot by the plane');
  // a left click on the plane walks there: he gets in
  const wx = ((G.WaitPX - G.SXPos) << 4) + G.WaitPXX, wy = (G.WaitPY - G.SYPos) * 10 + G.WaitPYY;
  aimBuf(p, wx + 11 + 8, wy + 11 + 10);
  await mouseClick(p, 'left', 2);
  ok(await until(p, () => G.PlaneFlag === 1, 900), 'a left click on the plane: he gets in (PlaneFlag)');
  // left held = throttle, the pointer ahead (DirTab order: 0 right, clockwise):
  // the plane speeds up and climbs over the treetops
  const plane = () => ({x: (G.DudeX | 0) + 16, y: (G.DudeY | 0) + 12});
  const DIR = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const ahead = (k, d = 70) => { const c = plane(); aimBuf(p, c.x + d * DIR[k & 7][0], c.y + d * DIR[k & 7][1]); };
  // (parked heading down; the open way to take off here is heading 3, down-left)
  const TAKEOFF = 3;
  {
    const s0 = G.SXSpeed + G.SYSpeed;
    p.inject({left: true});
    for (let i = 0; i < 400 && !G.PlaneMove; i++){ ahead(G.PDirCnt); await p.step(1); }
    ok(G.PlaneMove > 0, 'left held, pointer ahead: the plane rolls (throttle)');
    for (let i = 0; i < 300 && G.PDirCnt !== TAKEOFF; i++){ ahead(TAKEOFF); await p.step(1); }
    eq(G.PDirCnt, TAKEOFF, 'rolling, the pointer down-left: the plane turns to it');
    for (let i = 0; i < 900 && G.ShadOff <= 6; i++){ ahead(G.PDirCnt); await p.step(1); }
    ok(G.SXSpeed + G.SYSpeed > s0 + 4 && G.PlaneMoved, `left held: throttle (speed ${s0} -> ${G.SXSpeed + G.SYSpeed})`);
    ok(G.ShadOff > 5, `left held: the plane climbs over the treetops (ShadOff ${G.ShadOff})`);
  }
  // the pointer is the heading: relative turns until DirTab[PDirCnt] points at it (throttle kept)
  {
    const d0 = G.PDirCnt;
    for (const want of [(d0 + 2) % 8, d0]){
      for (let i = 0; i < 400 && G.PDirCnt !== want; i++){ ahead(want); await p.step(1); }
      eq(G.PDirCnt, want, `the pointer at heading ${want}: the plane turns there`);
      for (let i = 0; i < 40; i++){ ahead(want); await p.step(1); }
    }
    p.inject({left: false}); await p.step(2);
  }
  // right clicks while flying: the release arms the smoke (SmokeOK), fire then sprays it (SmokeFlag)
  {
    ahead(G.PDirCnt);
    let smoke = 0;
    for (let k = 0; k < 3 && !smoke; k++){
      p.inject({right: true});
      for (let i = 0; i < 6; i++){ await p.step(1); if (G.SmokeFlag) smoke++; }
      p.inject({right: false});
      for (let i = 0; i < 20; i++){ await p.step(1); if (G.SmokeFlag) smoke++; }
    }
    ok(smoke > 0, `right clicks while flying: smoke (SmokeFlag; ShadOff ${G.ShadOff}, PuffCount ${G.PuffCount})`);
  }
  // keyboard: right turns 45 degrees per new press (relative steering)
  {
    const d0 = G.PDirCnt;
    await holdKeys(p, kb, ['ArrowRight'], 8);
    await p.step(10);
    eq(G.PDirCnt, (d0 + 1) % 8, `keys: a right press turns one step (${d0} -> ${G.PDirCnt})`);
    await holdKeys(p, kb, ['KeyA'], 8);
    await p.step(10);
    eq(G.PDirCnt, d0, 'keys: A turns back');
  }
});

// ---- the hospital escape (hosp.c HospGame; mode hospital) ----------------------------------
const H_WALK = 0, H_INBED = 2, H_HIDEBED = 3, H_LEAVEBED = 4, H_HIDEUNDER = 5, H_HIDDENUNDER = 6;
section('hospital', async () => {
  const p = await game('game/escape/*30/0/0/escaped', 2, 'escape', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `hero_state ${G.hero_state} at ${G.hero_x},${G.hero_y} floor ${G.CurrFloor} maze_over ${G.maze_over}, frame ${p.frame}`;
  eq(M.current, 'hospital', 'hospital: mode hospital');
  eq(G.hero_state, H_INBED, 'he starts in bed');
  const kb = keyboard(p), dev = pauseDevices(p);
  // the mouse: a right click is the fire button: out of bed
  aimMap(p, G.hero_x + 30, G.hero_y);
  await mouseClick(p, 'right', 4);
  ok(await until(p, () => G.hero_state === H_LEAVEBED || G.hero_state === H_WALK, 100), 'a right click: he gets out of bed');
  ok(await until(p, () => G.hero_state === H_WALK, 600), '...and stands (WALK)');
  // left held: walk toward the pointer
  // (the stick the game reads is the pointer's octant; the walls may deflect the step)
  for (const [ox, oy] of [[50, 0], [0, 40], [-50, 0], [0, -40]]){
    const x0 = G.hero_x, y0 = G.hero_y;
    let wj = null;
    await mouseHold(p, 'left', 24, i => { aimMap(p, G.hero_x + ox, G.hero_y + oy); if (i === 12) wj = `${G.WJX},${G.WJY}`; });
    eq(wj, `${Math.sign(ox)},${Math.sign(oy)}`, `left held, pointer (${ox},${oy}): the stick points there (WJX, WJY)`);
    const dx = G.hero_x - x0, dy = G.hero_y - y0;
    ok(ox ? Math.sign(dx) === Math.sign(ox) && Math.abs(dx) > Math.abs(dy) : Math.sign(dy) === Math.sign(oy) && Math.abs(dy) > Math.abs(dx),
      `left held, pointer (${ox},${oy}): he walks there (${x0},${y0} -> ${G.hero_x},${G.hero_y})`);
  }
  // keys: arrows / WASD walk
  // (as for the pointer, the step may be deflected: by the walls, and by a
  // member of the staff within TOUCH, who pushes him a step away on both
  // axes; HospMoveHero. The start bed is random (InitHosp, Range), so the
  // staff may be close)
  for (const [code, ox, oy] of [['ArrowRight', 1, 0], ['KeyS', 0, 1], ['KeyA', -1, 0], ['ArrowUp', 0, -1]]){
    const x0 = G.hero_x, y0 = G.hero_y;
    await holdKeys(p, kb, [code], 20);
    const dx = G.hero_x - x0, dy = G.hero_y - y0;
    ok(ox ? Math.sign(dx) === ox && Math.abs(dx) > Math.abs(dy) : Math.sign(dy) === oy && Math.abs(dy) > Math.abs(dx),
      `keys ${code}: he walks (${x0},${y0} -> ${G.hero_x},${G.hero_y})`);
  }
  // pause: P, a click resumes (the hospital's CheckTilePause)
  await tilePause(p, 'hospital, P / click', dev.P, 'click', () => `${G.hero_x},${G.hero_y}`);
  // a left click on furniture: he walks there and hides (fire on arrival); right click: out again
  const n = G.FurnCount[G.CurrFloor];
  const order = Array.from({length: n}, (_, i) => i)
    .filter(i => G.FurnKind[i] >= 2)                            // not the patients' beds (they scream)
    .sort((a, b) => Math.hypot(G.FurnX[a] - G.hero_x, G.FurnY[a] - G.hero_y) - Math.hypot(G.FurnX[b] - G.hero_x, G.FurnY[b] - G.hero_y));
  let hid = -1;
  for (const i of order.slice(0, 4)){
    const k = G.FurnKind[i];
    aimMap(p, G.FurnX[i] + (G.FurnW[k] >> 1), G.FurnY[i] + (G.FurnH[k] >> 1));
    await mouseClick(p, 'left', 2);
    if (await until(p, () => [H_HIDEBED, H_HIDEUNDER, H_HIDDENUNDER].includes(G.hero_state), 900)){ hid = i; break; }
    log(`furniture ${i} (kind ${k}): not hidden, hero_state ${G.hero_state}`);
    if (G.maze_over) break;
  }
  ok(hid >= 0, `a left click on furniture: he walks there and hides (furniture ${hid}, hero_state ${G.hero_state})`);
  if (hid >= 0){
    await until(p, () => G.hero_state === H_HIDDENUNDER || G.hero_state === H_HIDEBED && G.HeroStep >= 3, 600);
    await p.step(20);
    await mouseClick(p, 'right', 4);
    // out: LEAVEBED / LEAVEUNDER, then WALK. If the staff were near when he
    // hid, CaughtTime ran on in hiding (MedsNear is only recounted while he
    // walks; hosp.c CheckCaught) and the game may end as he gets out
    // (maze_over CAUGHT): getting out is then as far as he goes.
    ok(await until(p, () => G.hero_state === H_WALK || G.maze_over && (G.hero_state === H_LEAVEBED || G.hero_state === 7), 900),
      'a right click: out of the hiding place');
    if (G.maze_over) log(`caught by the staff as he got out (maze_over ${G.maze_over}, CaughtTime ${G.CaughtTime})`);
  }
  // keys: fire (Space) on furniture hides too
  if (hid >= 0 && !G.maze_over){
    const i = hid, k = G.FurnKind[i];
    // stand where he was when he hid, then fire
    kb.down('Space'); await p.step(8); kb.up('Space');
    ok(await until(p, () => G.hero_state !== H_WALK, 120), `Space next to the furniture: he hides again (hero_state ${G.hero_state})`);
  }
});

// ---- the maze under the nest (maze.c UnderGame; mode maze) -------------------------------------
section('maze', async () => {
  const p = await game('game/maze/2-12A/0/0/escaped', 1, 'maze', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `hero ${G.hero_x},${G.hero_y} state ${G.hero_state} level ${G.MazeLevel} air ${G.air} maze_over ${G.maze_over}, frame ${p.frame}`;
  eq(M.current, 'maze', 'maze: mode maze');
  const kb = keyboard(p), dev = pauseDevices(p);
  // keys: walking (the first ways that are open), facing
  let walked = 0;
  for (const [code, ox, oy] of [['ArrowRight', 1, 0], ['ArrowDown', 0, 1], ['KeyA', -1, 0], ['KeyW', 0, -1]]){
    const x0 = G.hero_x, y0 = G.hero_y;
    await holdKeys(p, kb, [code], 24);
    const dx = G.hero_x - x0, dy = G.hero_y - y0;
    if (dx || dy){ walked++; ok(Math.sign(dx) === ox && Math.sign(dy) === oy, `keys ${code}: he walks that way (${dx},${dy})`); }
    else log(`keys ${code}: blocked`);
  }
  ok(walked >= 2, `keys: he walks (${walked} of 4 ways open)`);
  // keys: fire held = the flame thrower (air used, FlamePower)
  {
    const a0 = G.air;
    kb.down('Space'); await p.step(30);
    ok(G.FlamePower > 0 && G.air < a0, `Space held: the flame thrower (air ${a0} -> ${G.air}, FlamePower ${G.FlamePower})`);
    kb.up('Space'); await p.step(30);
  }
  // the mouse: left held walks toward the pointer
  walked = 0;
  for (const [ox, oy] of [[50, 0], [0, 40], [-50, 0], [0, -40]]){
    const x0 = G.hero_x, y0 = G.hero_y;
    await mouseHold(p, 'left', 24, () => aimMap(p, G.hero_x + ox, G.hero_y + oy));
    const dx = G.hero_x - x0, dy = G.hero_y - y0;
    if (dx || dy){ walked++; ok(Math.sign(dx) === Math.sign(ox) && Math.sign(dy) === Math.sign(oy), `left held, pointer (${ox},${oy}): he walks there (${dx},${dy})`); }
  }
  ok(walked >= 2, `left held: he walks toward the pointer (${walked} of 4 ways open)`);
  // left click: walk to the point (one he has just left)
  {
    const x0 = G.hero_x, y0 = G.hero_y;
    await mouseHold(p, 'left', 20, () => aimMap(p, G.hero_x + (walked ? 40 : 0), G.hero_y));
    const back = {x: x0, y: y0};
    if (ok(G.hero_x !== x0 || G.hero_y !== y0, 'left click: he has walked off a point to go back to')){
      aimMap(p, back.x, back.y);
      await mouseClick(p, 'left', 2);
      await until(p, () => !(M.state.goal), 600);
      ok(Math.abs(G.hero_x - back.x) <= 4 && Math.abs(G.hero_y - back.y) <= 4, `left click: he walks back to the point (${G.hero_x - back.x},${G.hero_y - back.y})`);
    }
  }
  // right held: the flame thrower
  {
    const a0 = G.air;
    aimMap(p, G.hero_x + 40, G.hero_y);
    p.inject({right: true}); await p.step(30);
    ok(G.FlamePower > 0 && G.air < a0, `right held: the flame thrower (air ${a0} -> ${G.air})`);
    p.inject({right: false}); await p.step(10);
  }
  await tilePause(p, 'maze, P / click', dev.P, 'click', () => `${G.hero_x},${G.hero_y},${G.air}`);
  await tilePause(p, 'maze, touch / pad Start', dev.touch, dev['pad Start'], () => `${G.hero_x},${G.hero_y},${G.air}`);
});

// ---- the car chase (car.c ChickenRun; mode car) --------------------------------------------------
section('car', async () => {
  // with the adapter: P freezes the engine (runUntil), P again or a click resumes
  const p = await game('chicken/0/swerved', 0, 'chicken', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `speed ${G.speed} cx ${G.road_cx} steer ${G.last_steer} swerve ${G.swerve} rod ${G.rod_frame} run_done ${G.run_done}, frame ${E.clock.frame}`;
  eq(M.current, 'car', 'the chase: mode car');
  const kb = keyboard(p);
  const FPS = E.clock.FPS;
  const run = async n => { for (let i = 0; i < n; i++) await E.clock.runUntil(E.clock.seconds() + 1 / FPS + 1e-9); };
  await run(10);
  const f0 = E.clock.frame;
  await run(10);
  eq(E.clock.frame - f0, 10, 'runUntil (the browser loop) runs the chase frame by frame');
  kb.down('KeyP'); await run(3); kb.up('KeyP');
  const f1 = E.clock.frame, snap = `${G.speed},${G.road_cx},${G.rod_frame},${G.rod_delay}`;
  await run(200);
  eq(E.clock.frame, f1, 'P: the engine freezes (no frame for 200 browser frames)');
  eq(`${G.speed},${G.road_cx},${G.rod_frame},${G.rod_delay}`, snap, '...the chase stands still');
  eq(G.GamePaused, 0, '...and the game itself is not paused (nothing deferred)');
  kb.down('KeyP'); await run(2); kb.up('KeyP'); await run(2);
  ok(E.clock.frame > f1, 'P again: the engine runs');
  // a click resumes too
  kb.down('Pause'); await run(3); kb.up('Pause');
  const f2 = E.clock.frame; await run(50);
  eq(E.clock.frame, f2, 'Pause: frozen');
  p.inject({left: true}); await run(2); p.inject({left: false}); await run(5);
  ok(E.clock.frame > f2, 'a click resumes');
  // pad Start freezes too
  const pad = gamepad(p);
  pad.set({buttons: {9: true}}); await run(3); pad.clear();
  const f3 = E.clock.frame; await run(50);
  eq(E.clock.frame, f3, 'pad Start: frozen');
  pad.set({buttons: {9: true}}); await run(3); pad.clear(); await run(3);
  ok(E.clock.frame > f3, 'pad Start again: runs');
  // the controls (headless steps from here)
  // keys: up = gas, and the pedal sticks once pushed (speed keeps rising after release)
  const v0 = G.speed;
  await holdKeys(p, kb, ['ArrowUp'], 6);
  const v1 = G.speed;
  await p.step(30);
  ok(G.speed > v1 || G.speed === 9, `keys: up is the gas, and the pedal sticks (speed ${v0} -> ${v1} -> ${G.speed})`);
  // keys: steering
  await holdKeys(p, kb, ['ArrowLeft'], 12);
  eq(G.last_steer, -1, 'keys: left steers left (last_steer)');
  await holdKeys(p, kb, ['KeyD'], 12);
  eq(G.last_steer, 1, 'keys: D steers right');
  // the mouse: left held, the pointer left of the anchor = steer left; right of it = right
  const AX = 184, AY = 175;          // the anchor, window pixels (the car window at canvas (0, 1))
  aim(p, AX - 60, 1 + AY);
  await mouseHold(p, 'left', 12);
  eq(G.last_steer, -1, 'left held, pointer left of the anchor: steers left');
  aim(p, AX + 60, 1 + AY);
  await mouseHold(p, 'left', 12);
  eq(G.last_steer, 1, 'left held, pointer right of the anchor: steers right');
  // pointer above the anchor: WJY -1 (the gas)
  aim(p, AX, 1 + AY - 60);
  p.inject({left: true}); await p.step(6);
  eq(G.WJY, -1, 'left held, pointer above the anchor: the gas (WJY -1)');
  p.inject({left: false}); await p.step(2);
  // a right click swerves toward the pointer's side
  aim(p, AX - 60, 1 + AY);
  await mouseClick(p, 'right', 3);
  ok(await until(p, () => G.swerve !== 0, 30), `a right click: the swerve (swerve ${G.swerve})`);
  ok(G.swerve < 0, '...to the pointer\'s side (left)');
  // the story after the run: clicks
  const s = await p.waitFor(['game:chicken', 'map', 'mapmessage', 'menu', 'narration', 'status'], {pred: x => x.prompt || !x.kind.startsWith('game'), max: 6000});
  log('after the run: ' + play.describe(s));
  if (ok(s.prompt, `the story after the run waits for a click (${play.describe(s)})`)){ aimD(p, 50, 50); await mouseClick(p); ok(await until(p, () => !p._on('show_story') || p.screen().kind !== s.kind, 300), 'a left click pages the story after the run'); }
});

section('car-keys', async () => {
  // no adapter: P latches the game's pause (GamePaused; the clock stops), the chase
  // runs on, the pause screen comes after it (the original's behaviour)
  const p = await game('chicken/0/swerved', 0, 'chicken', {mouse: false, freeze: false});
  const {G, E} = p;
  const kb = keyboard(p);
  await p.step(10);
  const f0 = E.clock.frame;
  await tap(p, pauseDevices(p).P);
  await p.step(30);
  eq(G.GamePaused, 1, 'no adapter, P in the chase: GamePaused latched');
  ok(E.clock.frame > f0 + 30 && !G.PauseClock, 'the chase runs on (no pause screen in the chase)');
  // Space: the swerve, right with a centred stick
  await holdKeys(p, kb, ['Space'], 4);
  ok(await until(p, () => G.swerve !== 0, 30), `Space: the swerve (swerve ${G.swerve})`);
  ok(G.swerve > 0, '...to the right with the stick centred');
  let shown = false;
  for (let i = 0; i < 6000 && !shown; i++){
    const x = p.screen();
    if (G.PauseClock === 1){ shown = true; break; }
    if (x.waiting && (x.prompt || play.TEXT_KINDS.has(x.kind))){ log('press ' + play.describe(x)); await p.press(); }
    else await p.step(1);
  }
  ok(shown, 'the pause screen comes after the run (its texts pressed)');
  await tap(p, pauseDevices(p).P);
  ok(await until(p, () => !G.GamePaused, 300), 'P resumes');
});

// ---- the knife fight (fight.c KnifeFight; mode fight) ------------------------------------------------
const K = {BOBBING: 0, DUCK_RIGHT: 1, BLOCK: 2, DUCK_LEFT: 3, STAB: 4, SWIPE: 5, FAKE: 6, HIT: 7};
async function seeMove(p, want, frames, during){
  const G = p.G;
  for (let i = 0; i < frames; i++){ if (during) during(); await p.step(1); if (G.HeroState === want) return true; }
  return false;
}
section('fight', async () => {
  const p = await game('game/knife/10-27A/1/0/won', 1, 'knife', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `HeroState ${G.HeroState} Standoff ${G.StandoffTimer} FightOver ${G.FightOver}, frame ${p.frame}`;
  eq(M.current, 'fight', 'the knife fight: mode fight');
  const kb = keyboard(p), dev = pauseDevices(p);
  // a left click in the dead zone around the hero: fire alone (ends the standoff)
  if (ok(G.StandoffTimer > 1, `the standoff is on when the fight starts (StandoffTimer ${G.StandoffTimer})`)){
    aimD(p, 158, 121);
    await mouseClick(p, 'left', 3);
    ok(await until(p, () => G.StandoffTimer <= 1, 30), `a left click on the hero: the standoff ends (StandoffTimer ${G.StandoffTimer})`);
  }
  const back = async () => { kb.release(); p.inject({left: false, right: false}); await until(p, () => G.HeroState === K.BOBBING || G.HeroState >= K.HIT, 200); };
  // keys: without fire R duck right, L duck left, D block, U stab; with fire R swipe, L fake
  for (const [codes, want, name] of [[['ArrowRight'], K.DUCK_RIGHT, 'duck right'], [['KeyA'], K.DUCK_LEFT, 'duck left'],
    [['ArrowDown'], K.BLOCK, 'block'], [['KeyW'], K.STAB, 'stab'], [['Space', 'ArrowRight'], K.SWIPE, 'swipe'], [['ControlLeft', 'ArrowLeft'], K.FAKE, 'fake']]){
    await back();
    for (const c of codes) kb.down(c);
    ok(await seeMove(p, want, 40), `keys ${codes.join('+')}: ${name}`);
    kb.release(); await p.step(2);
  }
  // the mouse: left held (= fire) right swipe / left fake / up stab / down block; right held right duck right ...
  const hero = {x: 158, y: 121};
  for (const [b, ox, oy, want, name] of [['left', 50, 0, K.SWIPE, 'swipe'], ['left', -50, 0, K.FAKE, 'fake'], ['left', 0, -50, K.STAB, 'stab'],
    ['right', 50, 0, K.DUCK_RIGHT, 'duck right'], ['right', -50, 0, K.DUCK_LEFT, 'duck left'], ['right', 0, 50, K.BLOCK, 'block']]){
    await back();
    aimD(p, hero.x + ox, hero.y + oy); await p.step(1);
    p.inject({[b]: true});
    ok(await seeMove(p, want, 40), `${b} held, pointer (${ox},${oy}): ${name}`);
    p.inject({[b]: false}); await p.step(2);
  }
  // a resting pointer with no button does nothing
  await back();
  aimD(p, hero.x + 50, hero.y); await p.step(20);
  ok(G.HeroState === K.BOBBING || G.HeroState >= K.HIT, 'no button: the pointer alone does nothing');
  // pause (the fight flips: the story's pause screen)
  if (ok(!G.FightOver, 'the fight is still on for the pause')) await pauseCycle(p, 'knife fight, P / click', dev.P, 'click', {hold: 300, clockRuns: false});
});

// ---- the fire (fire.c FireGame; mode fire) ---------------------------------------------------------
section('fire', async () => {
  const p = await game('game/fire/12-24A/3/0/won', 2, 'fire', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `hand ${G.HandX},${G.HandY} v ${G.HandDX},${G.HandDY} ant_done ${G.ant_done}, frame ${p.frame}`;
  eq(M.current, 'fire', 'the fire: mode fire');
  const kb = keyboard(p), dev = pauseDevices(p);
  ok(await until(p, () => G.HandBrush, 2000), 'the hand comes after the prelude');
  // keys: the hand has momentum
  {
    const x0 = G.HandX;
    await holdKeys(p, kb, ['ArrowLeft'], 12);
    ok(G.HandX < x0, `keys: left moves the hand (${x0} -> ${G.HandX})`);
    const x1 = G.HandX; await p.step(6);
    ok(G.HandX < x1, `...and it glides on (momentum: ${x1} -> ${G.HandX})`);
    const y0 = G.HandY;
    await holdKeys(p, kb, ['KeyW'], 12);
    ok(G.HandY < y0, `keys: W moves it up (${y0} -> ${G.HandY})`);
    await p.step(30);
  }
  // keys: fire held throws water (a splash every tick)
  const splashes = () => Array.from({length: 8}, (_, i) => G.ShotLive[i] ? 1 : 0).reduce((a, b) => a + b, 0);
  {
    let n = 0;
    kb.down('Space'); for (let i = 0; i < 20; i++){ await p.step(1); n = Math.max(n, splashes()); } kb.up('Space');
    ok(n > 0, `Space held: water thrown (${n} splashes in flight)`);
    await p.step(30);
  }
  // the mouse: the hand chases the pointer (aim = pointer + (0, 64)) and settles
  const cur = () => E.screen.current;
  for (const [tx, ty] of [[100, 200], [220, 230]]){          // (the hand stays in x 40..300, y 165..240)
    const c = cur();
    aim(p, (c.x | 0) + tx - (c.scrollX | 0), (c.y | 0) + ty - 64 - (c.scrollY | 0));
    await p.step(2);
    ok(await until(p, () => Math.abs(G.HandX - tx) <= 3 && Math.abs(G.HandY - ty) <= 3 && !G.HandDX && !G.HandDY, 400),
      `the hand settles under the pointer at (${tx},${ty}) (now ${G.HandX},${G.HandY})`);
  }
  {
    let n = 0;
    p.inject({left: true}); for (let i = 0; i < 20; i++){ await p.step(1); n = Math.max(n, splashes()); } p.inject({left: false});
    ok(n > 0, `left held: water (${n} splashes)`);
  }
  if (ok(!G.ant_done, 'the fire is still on for the pause')) await pauseCycle(p, 'fire, P / click', dev.P, 'click', {hold: 300, clockRuns: false});
});

// ---- the big ant (bigant.c BigAntGame; mode bigant) --------------------------------------------------
section('bigant', async () => {
  const p = await game('game/bigant/10-1A/0/0/killed', 1, 'bigant', {mouse: true});
  const {G, E} = p, M = E.mouse;
  STATE = () => `hand ${G.HandX},${G.HandY} shots ${G.ShotsFired}/${G.ammo} ant_done ${G.ant_done}, frame ${p.frame}`;
  eq(M.current, 'bigant', 'the big ant: mode bigant');
  const kb = keyboard(p), dev = pauseDevices(p);
  {
    const x0 = G.HandX;
    await holdKeys(p, kb, ['KeyD'], 12);
    ok(G.HandX > x0, `keys: D moves the gun hand (${x0} -> ${G.HandX})`);
    await p.step(30);
  }
  // keys: one shot per press
  {
    const s0 = G.ShotsFired;
    kb.down('Space'); await p.step(30); kb.up('Space'); await p.step(10);
    eq(G.ShotsFired, s0 + 1, 'Space held: one shot (FirePressed latch)');
    await holdKeys(p, kb, ['ControlRight'], 3); await p.step(6);
    eq(G.ShotsFired, s0 + 2, 'RCtrl tap: another shot');
  }
  // the mouse: the hand chases the pointer (aim = pointer + (27, 58)); a click is one shot
  const cur = () => E.screen.current;
  for (const [tx, ty] of [[120, 130], [200, 150]]){
    const c = cur();
    aim(p, (c.x | 0) + tx - 27 - (c.scrollX | 0), (c.y | 0) + ty - 58 - (c.scrollY | 0));
    await p.step(2);
    ok(await until(p, () => Math.abs(G.HandX - tx) <= 3 && Math.abs(G.HandY - ty) <= 3 && !G.HandDX && !G.HandDY, 400),
      `the gun hand settles on the pointer's aim (${tx},${ty}) (now ${G.HandX},${G.HandY})`);
  }
  {
    const s0 = G.ShotsFired;
    await mouseClick(p, 'left', 2); await p.step(4);
    eq(G.ShotsFired, s0 + 1, 'a left click: one shot');
    await mouseClick(p, 'left', 2); await p.step(4);
    eq(G.ShotsFired, s0 + 2, 'another click: another shot');
  }
  if (ok(!G.ant_done, 'the big ant is still on for the pause')) await pauseCycle(p, 'big ant, P / click', dev.P, 'click', {hold: 300, clockRuns: false});
});

// ---- keyboard play is the same with the mouse adapter as without it, in every action game --------
// (tests/mouse.equiv.test.js does this for random play from a new game;
// here each action game is reached from its pathway and played by random
// keys - arrows, WASD, Space, Ctrl - for 1500 frames, with the pointer
// resting over the canvas; every 4th frame's picture and input globals
// must be the same with and without runtime/mouse.js)
const EQUIV_GAMES = [
  ['war', ...CALM_BATTLE], ['flight', 'game/flight/*21/0/2/landed', 1], ['escape', 'game/escape/*30/0/0/escaped', 2],
  ['maze', 'game/maze/2-12A/0/0/escaped', 1], ['chicken', 'chicken/0/swerved', 0], ['knife', 'game/knife/10-27A/1/0/won', 1],
  ['fire', 'game/fire/12-24A/3/0/won', 2], ['bigant', 'game/bigant/10-1A/0/0/killed', 1]];
function rng(seed){ return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }; }
async function keyRun(name, id, upto, mouse){
  const p = await game(id, upto, name, {mouse});
  const {G, E} = p;
  // the pointer over the canvas, not moved (a move would make the mouse the last device)
  if (mouse) p.inject({inside: true});
  const kb = keyboard(p);
  const r = rng(name.length * 7919 + 13);
  const DIRKEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyS', 'KeyA', 'KeyD'];
  const out = [];
  const f0 = p.frame;
  for (let f = 0; f < 1500; f++){
    if (r() < 1 / 20){ for (const c of DIRKEYS) if (kb.held.has(c)) kb.up(c); const n = Math.floor(r() * 3); for (let i = 0; i < n; i++) kb.down(DIRKEYS[Math.floor(r() * 8)]); }
    if (r() < 1 / 25){ const c = r() < 0.5 ? 'Space' : 'ControlLeft'; if (kb.held.has('Space') || kb.held.has('ControlLeft')){ kb.up('Space'); kb.up('ControlLeft'); } else kb.down(c); }
    try { await p.step(1); } catch (e){ out.push('error ' + e.message); break; }
    if (f % 4 === 0) out.push(p.g.hash() + ' ' + [G.WJX, G.WJY, G.JoyTrig, G.JoyX, G.JoyY, G.GameOver, G.GamePaused, G.PauseClock,
      G.RealDudeX, G.RealDudeY, G.hero_x, G.hero_y, G.HandX, G.HandY, G.HeroState, G.speed, G.swerve].join(','));
  }
  return {out, start: f0, mode: E.mouse ? E.mouse.current : null};
}
section('equiv-games', async () => {
  for (const [name, id, upto] of EQUIV_GAMES){
    const a = await keyRun(name, id, upto, false), b = await keyRun(name, id, upto, true);
    eq(b.start, a.start, `${name}: the game starts at the same frame with the adapter`);
    // two runs that fail the same way would compare equal: neither may fail
    const errs = [...a.out, ...b.out].filter(x => x.startsWith('error '));
    eq(errs.join(' | '), '', `${name}: both runs play 1500 frames without an error`);
    ok(a.mode === null && !!b.mode && b.mode !== 'none', `${name}: the adapter is off in one run, on in the other (modes ${a.mode} / ${b.mode})`);
    let diff = -1;
    for (let i = 0; i < Math.max(a.out.length, b.out.length) && diff < 0; i++) if (a.out[i] !== b.out[i]) diff = i;
    eq(diff, -1, `${name}: keyboard play is the same with the mouse adapter${diff >= 0 ? ` (first difference at game frame ${diff * 4}: ${a.out[diff]} | ${b.out[diff]})` : ''}`);
    ok(new Set(a.out.map(x => x.slice(0, 12))).size > 20, `${name}: the run went somewhere (${new Set(a.out.map(x => x.slice(0, 12))).size} pictures)`);
  }
});

// ---- the runner ----------------------------------------------------------------------
async function runSection(name){
  const t0 = Date.now();
  try { await SECTIONS[name](); }
  catch (e){ N++; FAILS.push(`${name}: ${e.name}: ${e.message}`); console.log('FAIL', name, e.stack); }
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, name + '.log'), LOG.join('\n') + '\n');
  return {name, checks: N, fails: FAILS, seconds: Math.round((Date.now() - t0) / 1000)};
}

async function main(){
  const argv = process.argv.slice(2);
  if (argv.includes('--list')){ for (const n of Object.keys(SECTIONS)) if (n !== 'probe') console.log(n); return; }
  if (argv.includes('--worker')){
    const name = argv[argv.indexOf('--worker') + 1];
    const r = await runSection(name);
    process.send(r);
    process.exit(0);
  }
  const ji = argv.indexOf('--jobs');
  const jobs = Math.min(47, ji >= 0 ? +argv[ji + 1] : 8);
  // a bad --jobs (missing, 0, not a number) would spawn nothing and exit 0
  if (!(jobs >= 1) || !Number.isInteger(jobs)){ console.error(`controls: bad --jobs ${argv[ji + 1]}`); process.exit(2); }
  const names = argv.filter((a, i) => !a.startsWith('--') && !(ji >= 0 && i === ji + 1));
  const todo = names.length ? names : Object.keys(SECTIONS).filter(n => n !== 'probe');
  if (todo.length === 1){
    const r = await runSection(todo[0]);
    console.log(`controls ${r.name}: ${r.checks - r.fails.length}/${r.checks} passed (${r.seconds}s)`);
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
  results.sort((a, b) => todo.indexOf(a.name) - todo.indexOf(b.name));
  for (const r of results){
    n += r.checks; f += r.fails.length;
    console.log(`  ${r.name.padEnd(16)} ${String(r.checks - r.fails.length).padStart(3)}/${String(r.checks).padEnd(3)} ${r.seconds}s` +
      (r.fails.length ? '  ' + r.fails.slice(0, 3).join(' | ').slice(0, 300) : ''));
  }
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({checks: n, failed: f, sections: results}, null, 1));
  console.log(`controls: ${n - f}/${n} passed`);
  process.exit(f ? 1 : 0);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
