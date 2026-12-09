'use strict';
require('./esm.js');
// tests/game_harness.js - the whole game headless, as the build bundles it:
// every file of runtime/ORDER.txt (but boot.js) in one vm context, with the
// original disk files (.cache/files.json, made by
// tools/rawfiles.js from the ADFs if missing), then C.main as boot.js starts it. No
// audio device (E.audio queues and drops) and no canvas; E.screen.frame
// holds each rendered frame. Date.now() is fixed (opt.now), so runs repeat.
//
//   const g = require('./game_harness.js')({mouse: true});
//   await g.step(100); g.E.input.inject({...}); g.hash();
//
// opt.mouse: false leaves out runtime/mouse.js and runtime/mouse/*;
// opt.main: false does not start the game (the engine and units only);
// opt.FILES: the raw disk files to use; opt.raw: false gives none (the
// store alone, as in the browser); opt.store: false leaves E.store empty.
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const {execFileSync} = require('child_process');
const WEB = path.join(__dirname, '..');
const {filesJson} = require('./paths.js');
const {store} = require('./store.js');
let FILES_CACHE = null;

module.exports = (opt = {}) => {
  class MC { constructor(){ const c = new MessageChannel(); c.port1.unref(); c.port2.unref(); this.port1 = c.port1; this.port2 = c.port2; } }
  const ctx = vm.createContext({console, Buffer, MessageChannel: MC, setTimeout, clearTimeout,
                                atob, btoa, TextDecoder, TextEncoder, performance});
  if (opt.FILES) ctx.FILES = opt.FILES;
  else if (opt.raw !== false) {
    if (!FILES_CACHE) FILES_CACHE = JSON.parse(fs.readFileSync(filesJson(), 'utf8'));
    ctx.FILES = FILES_CACHE;
  }
  ctx.AUDIO_WORKLET_SRC = '';
  // wrandom.c's CIA time-of-day counters come from Date.now(): fixed, so a run repeats
  vm.runInContext(`Date.now = () => ${opt.now !== undefined ? opt.now : 562000000000};`, ctx);
  const order = fs.readFileSync(path.join(WEB, 'runtime', 'ORDER.txt'), 'utf8').split('\n')
    .map(s => s.trim()).filter(s => s && !s.startsWith('#') && s !== 'runtime/boot.js')
    .filter(s => opt.mouse !== false || !s.startsWith('runtime/mouse'));
  for (const f of order) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, {filename: f});
  const run = c => vm.runInContext(c, ctx);
  // E.store: the extracted data (lib/store/node.js), unless opt.store is false or nothing is extracted yet
  ctx.__store = opt.store === false ? null : store();
  if (ctx.__store) run('E.store = __store');
  run('startUnits()');
  // with the mouse adapter loaded, play its scheme (the page's #mouse); the
  // original scheme (left button pauses) otherwise
  if (opt.mouse !== false) run("E.input.scheme = 'mouse'");
  const E = run('E'), G = run('G'), C = run('C');
  let error = null;
  if (opt.main !== false) C.main(1, ['dshell']).catch(e => { if (!(e && e.constructor && e.constructor.name === 'GameExit')) error = e; });
  const g = {
    ctx, run, E, G, C,
    get error(){ return error; },
    async step(n = 1){
      for (let i = 0; i < n; i++){
        await E.clock.step(1);
        if (error) throw error;
      }
    },
    // the frame just rendered
    hash(){ return crypto.createHash('md5').update(Buffer.from(E.screen.frame.buffer)).digest('hex').slice(0, 12); },
    // run until cond() (checked every frame), at most max frames; true if met
    async until(cond, max = 20000){
      for (let i = 0; i < max; i++){ if (cond()) return true; await g.step(1); }
      return !!cond();
    },
  };
  return g;
};
