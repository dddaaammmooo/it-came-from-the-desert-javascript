// src/wrandom.js - port of src/c/wrandom.c (CODE $16E56-$16EF6), Cinemaware's
// WRANDOM.C: random numbers from hardware noise.
//   InitRandom  Seed = (beam << 16 | beam after a wait) + DateStamp fields
//   GetRandom   VHPOSR + Seed + caller's D1, a 1..64-pass wait, VHPOSR again
//               and the four CIA TOD bytes; the sum is added to Seed
//   Range(n)    (GetRandom() & $ffff) % n  (DIVU: unsigned)
//
// Owns BSS D_2ADAE (Date). Seed is rand.asm's (rand.js): the first long of
// its 57-word ring, i.e. ring words 0 (high) and 1 (low).
//
// @sync: GetRandom, Range (pure computation on the clock; ants.c and
// wterrain call them from #asm-derived code).
//
// WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW (ENGINE.md v2)
// The original summed hardware noise: the beam position (VHPOSR) before and
// after busy loops, and the CIA time-of-day bytes (CIA-A counts frames,
// CIA-B scan lines). There are no chips here, so this unit models the same
// sources from the engine's clock: a beam position = E.clock.frame plus the
// CPU time this unit has spent in its own delay loops since that frame
// began (~26 CPU cycles a pass of InitRandom's settle loop, ~10 a pass of
// GetRandom's DBF, 454 CPU cycles a line, 313 lines a frame), and the TODs =
// frames / lines since start. The arithmetic of the three functions is the
// original's; the sequence is seeded by DateStamp (browser time) and the
// frame count, so it differs from run to run like the original's, and is
// reproducible in tests (fixed date, fixed frame).
//
// "The caller's D1" (register garbage the original adds in) is an optional
// argument d1, 0 when the caller does not pass it.
import { E, G, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('wrandom', () => {
  const SEED_DELAY = 5000, NOISE_DELAY = 0x3f;

  G.Date = { ds_Days: 0, ds_Minute: 0, ds_Tick: 0 };   // BSS D_2ADAE

  // dos.library DateStamp: days since 1 Jan 1978, minutes, 1/50 s ticks; the
  // date is the browser's at the first call, then advanced by E.clock frames
  let date0 = null, frame0 = 0;
  function DateStamp(ds){
    if (date0 === null){ date0 = Date.now(); frame0 = E.clock.frame; }
    const ms = date0 - Date.UTC(1978, 0, 1) + (E.clock.frame - frame0) * 20;
    const ticks = Math.floor(ms / 20);
    ds.ds_Days = Math.floor(ticks / (50 * 60 * 1440));
    ds.ds_Minute = Math.floor(ticks / (50 * 60)) % 1440;
    ds.ds_Tick = ticks % (50 * 60);
  }

  // ---- the noise sources, from E.clock ----
  const LINE_CPU = 454, LINES = 313;
  let curFrame = -1, cpu = 0;                  // CPU cycles spent since the frame began
  function burn(n){
    if (E.clock.frame !== curFrame){ curFrame = E.clock.frame; cpu = 0; }
    cpu += n;
  }
  function beam(){                             // [line, colour clock] of the "beam"
    burn(4);                                   // a register read
    const t = cpu % (LINE_CPU * LINES);
    return [Math.floor(t / LINE_CPU), (t % LINE_CPU) >> 1];
  }
  function VHPOSR(){ const [v, h] = beam(); return ((v & 0xFF) << 8) | (h & 0xFF); }
  function TOD(cia){                           // 'A': frames, 'B': lines (hsyncs)
    const [v] = beam();
    return cia === 'A' ? E.clock.frame & 0xFFFFFF : (E.clock.frame * LINES + v) & 0xFFFFFF;
  }

  // ---- Seed: the first long of rand.asm's ring ----
  function seedGet(){
    const s = G.Seed;
    if (typeof s === 'number') return s >>> 0;
    return ((s[0] << 16) | s[1]) >>> 0;
  }
  function seedSet(v){
    v = v >>> 0;
    if (typeof G.Seed === 'number' || G.Seed === undefined) G.Seed = v;
    else { G.Seed[0] = v >>> 16; G.Seed[1] = v & 0xFFFF; }
  }

  // $16E56
  async function InitRandom(){
    DateStamp(G.Date);                                // dos.library DateStamp
    let d0 = (VHPOSR() << 16) >>> 0;
    for (let d1 = SEED_DELAY; d1 >= 0; d1--){         // move.w VHPOSR,d0 / dbf
      d0 = ((d0 & 0xFFFF0000) | VHPOSR()) >>> 0;
      burn(22);
    }
    const sum = (G.Date.ds_Days + G.Date.ds_Minute + G.Date.ds_Tick) >>> 0;
    seedSet(d0 + sum);
  }

  // $16E8E /* @sync */
  function GetRandom(d1 = 0){
    burn(20);
    let d0 = VHPOSR();
    d1 = (d1 + seedGet()) >>> 0;
    d0 = (d0 + d1) >>> 0;
    let n = d0 & NOISE_DELAY;
    burn(10 * (n + 1));                               // dbf d1,.jitter
    d0 = (d0 + VHPOSR()) >>> 0;
    d0 = (d0 + (TOD('A') & 0xFF)) >>> 0;              // CIAA TODLOW
    d0 = (d0 + ((TOD('A') >> 8) & 0xFF)) >>> 0;       // CIAA TODMID
    d0 = (d0 + (TOD('B') & 0xFF)) >>> 0;              // CIAB TODLOW
    d0 = (d0 + ((TOD('B') >> 8) & 0xFF)) >>> 0;       // CIAB TODMID
    seedSet(seedGet() + d0);
    burn(30);
    return d0 | 0;
  }

  // $16EE0 /* @sync */
  function Range(val){
    const d0 = GetRandom() & 0xFFFF;
    return s16(d0 % u16(val));
  }

  return { InitRandom, GetRandom, Range };
});
