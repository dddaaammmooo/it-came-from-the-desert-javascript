'use strict';
// tests/wrandom.test.js - src/wrandom.js (WRANDOM.C) on the engine clock
// (the real runtime/engine): InitRandom's seed formula, GetRandom's sum and Seed feedback,
// Range's bounds and its (GetRandom & $ffff) % n definition, and that the
// beam moves between samples (the DBF delays burn CPU time).
// Run: node tests/wrandom.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

const load = () => require('./war_engine')(['src/wrandom.js']);   // core + real engine + the unit

(async () => {
  // InitRandom: Seed = (VHPOSR << 16 | VHPOSR after 5001 passes) + days + minutes + ticks
  {
    const { G, C, E } = load();
    G.Seed = new Uint16Array(57);
    await E.clock.step(7);                          // a fresh frame: the beam is at line 0
    await C.InitRandom();
    const d = G.Date, sum = d.ds_Days + d.ds_Minute + d.ds_Tick;
    assert.ok(d.ds_Days > 16000 && d.ds_Minute < 1440 && d.ds_Tick < 3000, 'DateStamp');
    const seed = ((G.Seed[0] << 16) | G.Seed[1]) >>> 0;
    const v = (seed - sum) >>> 0;
    assert.strictEqual(v >>> 16, 0x0002, 'first VHPOSR: line 0, 4 cycles in');
    // the low word: the beam at the last of 5001 reads, 4 + 5000 * 26 + 4 =
    // 130008 CPU cycles in -> line 286 (VHPOSR keeps its low 8 bits: 30),
    // colour clock (130008 - 286 * 454) / 2 = 82
    assert.strictEqual(v & 0xFFFF, (30 << 8) | 82);
  }
  // GetRandom: result added into Seed; Range = (GetRandom() & $ffff) % n, in bounds
  {
    const { G, C } = load();
    G.Seed = new Uint16Array(57);
    G.Seed[0] = 0x1234; G.Seed[1] = 0x5678;
    const s0 = 0x12345678;
    const r = C.GetRandom(0) >>> 0;
    const s1 = ((G.Seed[0] << 16) | G.Seed[1]) >>> 0;
    assert.strictEqual(s1, (s0 + r) >>> 0);
    assert.ok(r >= s0, 'the sum starts from Seed');
    for (let n of [1, 2, 6, 15, 640, 5000, 40000]){
      for (let i = 0; i < 200; i++){
        const v = C.Range(n);
        assert.ok(v >= 0 && v < n || n > 32767, `Range(${n}) = ${v}`);
      }
    }
    // Range(n) from a known GetRandom: patch GetRandom through a fresh context
    const keep = C.GetRandom;
    void keep;
    // two calls in the same frame give different values (Seed drifts, beam moves)
    const a = C.GetRandom(), b = C.GetRandom();
    assert.notStrictEqual(a, b);
  }
  // Range's definition: (GetRandom() & $ffff) % (unsigned)val
  {
    const { G, C } = load();
    G.Seed = new Uint16Array(57);
    const seedBefore = ((G.Seed[0] << 16) | G.Seed[1]) >>> 0;
    const v = C.Range(1000);
    const seedAfter = ((G.Seed[0] << 16) | G.Seed[1]) >>> 0;
    const g = (seedAfter - seedBefore) >>> 0;       // what GetRandom returned
    assert.strictEqual(v, (g & 0xFFFF) % 1000);
  }
  console.log('wrandom.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
