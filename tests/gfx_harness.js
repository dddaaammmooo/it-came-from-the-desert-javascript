'use strict';
// tests/gfx_harness.js - the engine (clock, assets, gfx, topaz8, screen,
// input) plus the given units in a vm context, for the gfx tests
// (tests/os.harness.js does the loading).
const {load, tester, py} = require('./os.harness.js');
const GFX = ['runtime/engine/gfx.js', 'runtime/engine/topaz8.js', 'runtime/engine/screen.js', 'runtime/engine/input.js'];
module.exports = (units = [], opt = {}) => {
  const r = load(GFX.concat(units), opt);
  r.tester = tester; r.py = py;
  return r;
};
