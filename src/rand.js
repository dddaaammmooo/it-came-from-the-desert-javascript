// src/rand.js - port of src/asm/rand.asm, CODE $1EBDC-$1EC42, DATA
// $2665A-$266CD: the shell's additive lagged-Fibonacci generator
// x[n] = x[n-57] + x[n-50] (mod 2^16) over the 57-word ring Seed.
//
//   SeedRng(n)  $1EBDC  stir n through the ring (never called by dshell)
//   rng(n)      $1EC06  0..n-1 (JT_097): bigant, fight, fire, wio
//   NextRng()   $1EC16  the raw 16-bit word: hosp, hospmap (bit 0)
//
// G.Seed is the ring, a Uint16Array(57) (DATA $2665C, public: wrandom.c's
// InitRandom/GetRandom write its first long, i.e. G.Seed[0] = high word,
// G.Seed[1] = low word). ring_index (DATA $2665A, a byte offset in the
// asm) is private here and kept as a byte offset, as in the original.
// All three functions are @sync (pure computation; may be called from
// interrupt code). rng(0) would raise the 68000's divide-by-zero trap;
// here it throws.
import { G, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('rand', () => {
  const RING_WORDS = 57;
  const RING_LAST = (RING_WORDS - 1) * 2;   // byte offset of the last word
  const RING_BYTES = RING_WORDS * 2;
  const LONG_LAG = 50 * 2;                  // x[n-50] sits 50 words behind

  // $2665A byte offset of the current word in Seed; starts at 0, so the
  // first NextRng wraps straight to word 56.
  let ring_index = 0;

  // $2665C the 57-word ring
  G.Seed = Uint16Array.from([
    0x62a0, 0xd5a2, 0x25da, 0x297c, 0x71b2, 0x0fbd, 0x8198, 0x3812,
    0x2082, 0xb39d, 0xc507, 0x2096, 0x8e84, 0x32e7, 0x2b3a, 0x81ce,
    0xef6c, 0xc27e, 0xa584, 0xd7bd, 0xdf2f, 0x5e86, 0xcf7c, 0x9fa8,
    0xf600, 0x0e64, 0x22f3, 0xbc11, 0x9c53, 0x68bb, 0x6bff, 0x18be,
    0x1edc, 0x576f, 0x7cf3, 0x8eb2, 0x0290, 0x1ba4, 0x2263, 0x0832,
    0x98a1, 0x91be, 0x5723, 0xe4c0, 0xd286, 0xb562, 0xb848, 0x9d22,
    0x55f0, 0x6573, 0x3925, 0xa75b, 0xd0d4, 0x6815, 0x174e, 0x9ab0,
    0x8d67,
  ]);

  // $1EBDC SeedRng(n): rotating sum through the ring from the top down,
  // then force word 0 odd and pick the start index from the sum. @sync
  function SeedRng(n){
    const Seed = G.Seed;
    let d0 = u16(n);
    for (let d1 = RING_LAST; d1 >= 0; d1 -= 2) {
      d0 = u16(d0 + Seed[d1 >> 1]);           // add.w 0(a0,d1.w),d0
      d0 = ((d0 >>> 1) | (d0 << 15)) & 0xFFFF; // ror.w #1,d0
      Seed[d1 >> 1] = d0;
    }
    Seed[0] |= 1;                             // keep one odd word in the ring
    ring_index = d0 & 0x3e;                   // even offset, words 0..31
    return d0;
  }

  // $1EC06 rng(n): the next ring word, unsigned, modulo n (DIVU remainder). @sync
  function rng(n){
    const d0 = NextRng() & 0xFFFF;
    n = u16(n);
    if (n === 0) throw new Error('rng(0): divide by zero');
    return s16(d0 % n);                       // the low word, as an int
  }

  // $1EC16 NextRng(): step one word down (wrapping 0 -> 56), add the word
  // there (x[n-50]) into the word 50 further down mod 57 (x[n-57]), store
  // and return the sum. @sync
  function NextRng(){
    const Seed = G.Seed;
    let d1 = ring_index - 2;                  // one word down,
    if (d1 < 0) d1 = RING_LAST;               // wrapping to the top
    ring_index = d1;
    let d0 = Seed[d1 >> 1];                   // x[n-50]
    d1 -= LONG_LAG;                           // 50 words further down,
    if (d1 < 0) d1 += RING_BYTES;             // modulo the ring
    d0 = (d0 + Seed[d1 >> 1]) & 0xFFFF;       // + x[n-57], mod 2^16
    Seed[d1 >> 1] = d0;                       // stored back as x[n]
    return s16(d0);                           // callers take an int
  }

  return { SeedRng, rng, NextRng };
});
