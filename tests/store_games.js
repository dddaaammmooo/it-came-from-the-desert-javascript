'use strict';
require('./esm.js');
// tests/store_games.js - the two games a kind's store test compares (*.store.test.js): the store alone
// (game_harness raw: false, the browser's situation: names but no disk bytes) and the oracle (store: false, the
// raw disk files). Both headless, the engine and units only, with the LZ tables main() allocates. The comparisons
// themselves are tools/verify/<kind>.js's, imported by each test. archive.js's OpenNewDos runs unchanged in both:
// in store mode E.assets gives a stored archive's header and directory.
const harness = require('./game_harness.js');

function games(){
  const store = harness({raw: false, main: false, mouse: false});
  const oracle = harness({store: false, main: false, mouse: false});
  if (!store.E.store) throw new Error('no store: run node tools/extract.js first');
  for (const g of [store, oracle]) if (!g.G.prefix_code) g.C.AllocLZWTables();
  return {store, oracle};
}

let passes = 0, fails = 0;
function check(cond, msg){ if (cond) passes++; else { fails++; if (fails <= 20) console.log('FAIL', msg); } }
function done(name){ console.log(`${name}: ${passes} passed, ${fails} failed`); process.exit(fails ? 1 : 0); }
/** True when fn throws (a raw read of a stored file must). */
function throws(fn){ try { fn(); return false; } catch (e) { return true; } }

module.exports = {games, check, done, throws};
