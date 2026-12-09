'use strict';
require('./esm.js');
// tests/war_engine.js - load runtime/core.js, the real engine
// (runtime/engine: clock, gfx, screen, input, assets; E.audio stubbed) and
// the given units into a fresh vm context, for the war-game tests.
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');
const ENGINE = ['runtime/engine/clock.js', 'runtime/engine/gfx.js', 'runtime/engine/screen.js',
  'runtime/engine/input.js', 'runtime/engine/assets.js'];
module.exports = function load(units, files){
  const ctx = vm.createContext({ console, setTimeout, atob, btoa, MessageChannel: undefined, FILES: files });
  let code = fs.readFileSync(path.join(root, 'runtime/core.js'), 'utf8') + '\n';
  for (const f of ENGINE) code += fs.readFileSync(path.join(root, f), 'utf8') + '\n;\n';
  code += 'E.audio = { play(){}, queue(){}, set(){}, stop(){}, steal(){}, resume(){} };\n';
  for (const u of units) code += fs.readFileSync(path.join(root, u), 'utf8') + '\n;\n';
  code += 'this.G = G; this.C = C; this.E = E; this.startUnits = startUnits;';
  vm.runInContext(code, ctx, { filename: 'war-bundle.js' });
  ctx.startUnits();
  return ctx;
};
