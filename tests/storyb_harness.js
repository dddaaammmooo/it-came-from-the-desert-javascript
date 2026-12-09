'use strict';
require('./esm.js');
// tests/storyb_harness.js - loads core, c.lib (os/clib.js: sprintf, strcpy),
// the engine's clock and gfx (runtime/engine), and the given units into a vm
// context for the storyB unit tests. E.input and E.screen are stand-ins
// (E.screen.show calls are recorded in E.log); E.clock.every/stopEvery are
// wrapped so tests can see the tasks (E.clock.tasks).
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');

module.exports = function load(files){
  const ctx = vm.createContext({ console, Math, Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array,
    Uint32Array, Float32Array, Array, Object, String, Promise, MessageChannel, setTimeout, setImmediate, DataView,
    ArrayBuffer, Error, Map, Set, Number, JSON, process, btoa, atob, TypeError, RangeError });
  const run = f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  for (const f of ['runtime/core.js', 'os/clib.js', 'runtime/engine/clock.js',
    'runtime/engine/gfx.js', 'runtime/engine/topaz8.js'])
    run(f);
  vm.runInContext(`
    E.log = [];
    E.input = { stick: {x: 0, y: 0, fire: false}, mouse: {x: 0, y: 0, dx: 0, dy: 0, left: false, right: false}, keys: {} };
    E.screen = { show: d => E.log.push(['show', d]) };
    (() => {
      const every = E.clock.every, stop = E.clock.stopEvery;
      E.clock.tasks = [];
      E.clock.every = (fn, pri) => { const h = every(fn, pri); h.pri = pri; E.clock.tasks.push(h); return h; };
      E.clock.stopEvery = h => { stop(h); E.clock.tasks.splice(E.clock.tasks.indexOf(h), 1); };
    })();`, ctx);
  for (const f of files) run(f);
  vm.runInContext('startUnits(); this.G = G; this.C = C; this.os = os; this.jstr = jstr; this.s8 = s8; this.E = E;', ctx);
  return ctx;
};
