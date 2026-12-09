'use strict';
// tests/rand.test.js - rand.js against an independent model of rand.asm
// (the C given in its header comment), including SeedRng.
const {load, tester} = require('./os.harness.js');
const t = tester('rand');
const {C, G} = load(['src/rand.js']);

// model: word index, as the asm header's C
const ring = Array.from(G.Seed);
let idx = 0;
function next(){ if (--idx < 0) idx = 56; const j = (idx + 7) % 57; ring[j] = (ring[j] + ring[idx]) & 0xFFFF; return ring[j]; }

t.eq(ring.length, 57, 'ring size');
for (let k = 0; k < 2000; k++) {
  const want = next(), n = 1 + (k % 97);
  if (k % 2) t.eq(C.NextRng() & 0xFFFF, want, 'NextRng #' + k);
  else t.eq(C.rng(n), want % n, 'rng #' + k);
}
t.eq(C.rng(1), (next(), 0), 'rng(1) == 0 and steps');
t.eq(Array.from(G.Seed).join(), ring.join(), 'ring state');

// SeedRng: sum = ror1(sum + Seed[k]) from the top; Seed[0] |= 1; index = sum & 0x3e
let sum = 0x1234;
for (let k = 56; k >= 0; k--) { sum = (sum + ring[k]) & 0xFFFF; sum = ((sum >>> 1) | (sum << 15)) & 0xFFFF; ring[k] = sum; }
ring[0] |= 1; idx = (sum & 0x3e) / 2;
C.SeedRng(0x1234);
t.eq(Array.from(G.Seed).join(), ring.join(), 'SeedRng ring');
for (let k = 0; k < 200; k++) t.eq(C.NextRng() & 0xFFFF, next(), 'after SeedRng #' + k);
let threw = false; try { C.rng(0); } catch (e) { threw = true; }
t.ok(threw, 'rng(0) traps');
t.done();
