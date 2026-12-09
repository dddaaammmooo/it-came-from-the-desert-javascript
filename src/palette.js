// src/palette.js - port of src/c/palette.c (CODE $1D7A0-$1DB9E): the 32
// colours of the animation display - which colour map is shown, timed
// fades and ILBM colour-range cycling.
//
//   ResetColors         $1D7A0  stop fades and cycling, forget requests
//   UpdateColors        $1D7C4  JT_091, per displayed frame: requests -> VBI state
//   IFFCMapToColorMap   $1D87C  CMAP bytes -> 32 RGB4 words
//   ClearColorMap       $1D8D0  32 words of black
//   SetupFade           $1D8F4  #asm: fade tables (4.12 levels, signed steps)
//   FadeTick            $1D96E  #asm: one frame of a fade (in the VBI)
//   SetViewColors       $1D9C8  poke a colour map into a ViewX's copper lists
//   PokeCRegs           $1DA08  #asm: the poking loop
//   CycleColors         $1DA20  one frame of cycling (in the VBI), #asm tail
//   ResetCycleMap       $1DB1E  identity cycle map
//   LoadCRanges         $1DB40  a picture's CRNG ranges
//   ClearCRanges        $1DB86  no ranges
//
// Owns DATA NewCMap, OKToSetColors (set below); the BSS (FadeEndCMap,
// FadeLevel, FadeDelta, CycleCMap, Cycling, CycleOn, FadeCount,
// FadeReload, FadeTimer, CycleMap, CRanges) is in vars.js.
//
// @sync: every function (none waits). FadeTick, CycleColors,
// SetViewColors and PokeCRegs run inside vblank.c's VBI server.
//
// Port notes:
//  - The #asm routines are ported instruction by instruction on 16-bit
//    words: ROL.W #4 is rol4(), the borrow test of SUB.W, DIVS.W with its
//    overflow case (the dividend is left unchanged and its low word
//    stored), SUBQ.W/BNE on the timers, DBF counts.
//  - FadeLevel/FadeDelta are vars.js [32][3] arrays (rows of one buffer);
//    the asm walks them as 96 words, so they are viewed flat here.
//  - Engine: the ViewX's CRegL/CRegS were pointers to the value words of
//    the colour MOVEs in its copper lists; now they are the palette array
//    of the View's E.screen description (mvdisplay.c's make_view), so
//    PokeCRegs stores the colours into it and the screen shows them at the
//    next frame, as the copper did.
//  - CycleMap holds byte offsets into colours (i * 2); the #asm tail reads
//    colours[offset / 2].
import { G, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('palette', () => {
  const MAXCOL = 32, MAXNCYCS = 4;
  const RNG_REVERSE = 2, RNG_NORATE = 36, ONEPERTICK = 16384;
  const GUN_MASK = 0xF0;
  const LACE = 0x0004;

  G.NewCMap = 0;		/* D_26574: OnCMap changed */
  G.OKToSetColors = 0;		/* D_26576: show OnCMap, not OffCMap */

  const rol4 = w => ((w << 4) | (w >>> 12)) & 0xFFFF;
  // a [32][3] vars.js array as 96 words
  const flat = a => ArrayBuffer.isView(a) ? a : new a[0].constructor(a[0].buffer, a[0].byteOffset, MAXCOL * 3);

  // $1D7A0
  /* @sync */
  function ResetColors(){
    G.fading = 0;
    G.fade_mode = 0;
    G.CycleOn = 0;
    G.Cycling = 0;
    G.fade_on = 0;
    G.palette_dirty = 0;
    ResetCycleMap();
  }

  // $1D7C4 (JT_091)
  /* @sync */
  function UpdateColors(){
    let i;

    /* requests become interrupt state */
    G.Cycling = G.CycleOn;
    G.fading = G.fade_mode;
    if (G.palette_dirty || G.NewCMap) {
      G.NewCMap = 0;
      G.palette_dirty = 0;
      if (G.OKToSetColors) {
        for (i = 0; i < MAXCOL; i++)
          G.colours[i] = G.OnCMap[i];
      } else {
        for (i = 0; i < MAXCOL; i++)
          G.colours[i] = G.OffCMap[i];
      }
      /* into the hidden View now */
      SetViewColors(G.OffView, G.colours);
    }
    if (G.fade_on && G.fading) {
      /* build the tables with the interrupt held off */
      G.fade_on = 0;
      G.fading = 0;
      SetupFade();
      G.fading = 1;
    }
  }

    function setw(rgb, i, v){ rgb[i] = v; }
  const getw = (rgb, i) => rgb[i] & 0xFFFF;
  // byte i of a C byte array or pointer {buf, off}
  const byte = (p, i) => p.buf ? p.buf[p.off + i] : p[i];

  // $1D87C
  /* @sync */
  function IFFCMapToColorMap(cmap, rgb){
    let i, c = 0, v;

    for (i = 0; i < MAXCOL; i++) {
      v = (byte(cmap, c++) & GUN_MASK) << 4;
      v |= byte(cmap, c++) & GUN_MASK;
      v |= (byte(cmap, c++) & GUN_MASK) >> 4;
      setw(rgb, i, v);
    }
  }

  // $1D8D0
  /* @sync */
  function ClearColorMap(rgb){
    let i;

    for (i = 0; i < MAXCOL; i++)
      setw(rgb, i, 0);
  }

  // $1D8F4 (#asm)
  /* @sync */
  function SetupFade(){
    const level = flat(G.FadeLevel), delta = flat(G.FadeDelta);
    let a = 0, k = 0;
    G.FadeTimer = 1;				// first step on the next frame
    let d4 = u16(G.FadeDelay);
    if (!d4) d4 = 1;				// delay 0 means every frame
    G.FadeReload = s16(d4);
    d4 = u16(G.FadeSteps);
    if (!d4) d4 = 1;				// 0 steps means one
    G.FadeCount = s16(d4);
    for (let d6 = 0x1F; d6 >= 0; d6--, a++) {
      let d0 = getw(G.colours, a);		// from, $0RGB
      let d2 = getw(G.DestCMap, a);		// to
      G.FadeEndCMap[a] = d2;
      for (let d5 = 2; d5 >= 0; d5--, k++) {
        d0 = rol4(d0);
        let d1 = d0 & 0xF000;
        level[k] = d1;				// level = from gun << 12
        d2 = rol4(d2);
        const d3 = d2 & 0xF000;
        // sub.w d3,d1: a borrow sign-extends by hand
        if (d3 > d1) d1 = (0xFFFF0000 | ((d1 - d3) & 0xFFFF)) | 0;
        else d1 = d1 - d3;
        // divs.w d4,d1: on overflow the dividend stays, its low word is stored
        const q = Math.trunc(d1 / s16(d4));
        delta[k] = (q < -32768 || q > 32767) ? s16(d1) : s16(q);
      }
    }
  }

  // $1D96E (#asm)
  /* @sync */
  function FadeTick(){
    G.FadeTimer = s16(G.FadeTimer - 1);
    if (G.FadeTimer !== 0)
      return;					// not this frame
    G.FadeTimer = G.FadeReload;
    if (u16(G.FadeCount) === 0)
      return;
    G.FadeCount = s16(G.FadeCount - 1);
    if (G.FadeCount === 0) {
      // the final step: exactly the destination
      for (let i = 0; i < MAXCOL; i++)
        G.colours[i] = G.FadeEndCMap[i];
      G.fading = 0;
      return;
    }
    const level = flat(G.FadeLevel), delta = flat(G.FadeDelta);
    let k = 0;
    for (let c = 0; c < MAXCOL; c++) {
      let d1 = 0;
      for (let g = 0; g < 3; g++, k++) {
        const d0 = (level[k] - delta[k]) & 0xFFFF;	// level -= delta
        level[k] = d0;
        d1 |= d0 & 0xF000;
        d1 = rol4(d1);				// R000 -> 000R -> 00RG -> 0RGB
      }
      G.colours[c] = d1;
    }
  }

  // $1D9C8
  /* @sync */
  function SetViewColors(v, rgb){
    if (v) {
      PokeCRegs(v.CRegL, rgb, v.NumCRegs);
      if (v.View.Modes & LACE)
        PokeCRegs(v.CRegS, rgb, v.NumCRegs);
    }
  }

  // $1DA08 (#asm)
  /* @sync */
  function PokeCRegs(regs, rgb, count){
    // dbf: count - 1 down to -1 (count 0 would run 65536 times)
    let d0 = u16(count - 1);
    let i = 0;
    for (;;) {
      regs[i] = getw(rgb, i);			// *regs[i] = rgb[i]
      i++;
      if (d0-- === 0) break;
    }
  }

  // $1DA20
  /* @sync */
  function CycleColors(){
    let range, j, i, save;
    const map = G.CycleMap;

    for (i = 0; i < MAXNCYCS; i++) {
      range = G.CRanges[i];
      if (range.low !== range.high && range.rate !== RNG_NORATE) {
        range.count = s16(range.count + range.rate);
        if (range.count >= ONEPERTICK) {
          range.count = s16(range.count - ONEPERTICK);
          if (range.flags & RNG_REVERSE) {
            save = map[range.low];
            for (j = range.low; j < range.high; j++)
              map[j] = map[j + 1];
            map[range.high] = save;
          } else {
            save = map[range.high];
            for (j = range.high; j > range.low; j--)
              map[j] = map[j - 1];
            map[range.low] = save;
          }
        }
      }
    }
    // #asm: CycleCMap[i] = the colours word at byte offset CycleMap[i]
    for (let d3 = 0; d3 < MAXCOL; d3++)
      G.CycleCMap[d3] = G.colours[(map[d3] & 0xFF) >> 1];
  }

  // $1DB1E
  /* @sync */
  function ResetCycleMap(){
    let i;

    for (i = 0; i < MAXCOL; i++)
      G.CycleMap[i] = i << 1;
  }

  // $1DB40
  /* @sync */
  function LoadCRanges(pic){
    let i;

    // pic->colors: either decoded ({cycles: [{count, rate, flags, low, high}]})
    // or the raw 128-byte block of ReadSmash: cmap[96], then struct CRange
    // cycles[4] at +96, 8 bytes each: short count, rate, flags; UBYTE low, high.
    const c = pic.colors;
    const w = o => s16((byte(c, o) << 8) | byte(c, o + 1));
    for (i = 0; i < MAXNCYCS; i++) {
      const d = G.CRanges[i], o = 96 + 8 * i;
      if (!c) {
        // colors 0: NULL_INFO's (anims.js), an unloaded or freed brush; the
        // Amiga reads the ranges from wherever its colors pointer goes.
        // Deviation as for its palette (ClearColorMap): no ranges.
        d.count = 0; d.rate = 0; d.flags = 0; d.low = 0; d.high = 0;
      } else if (c.cycles) {
        const r = c.cycles[i];
        d.count = r.count; d.rate = r.rate; d.flags = r.flags; d.low = r.low; d.high = r.high;
      } else {
        d.count = w(o); d.rate = w(o + 2); d.flags = w(o + 4);
        d.low = byte(c, o + 6); d.high = byte(c, o + 7);
      }
    }
    ResetCycleMap();
  }

  // $1DB86
  /* @sync */
  function ClearCRanges(){
    for (const r of G.CRanges) { r.count = 0; r.rate = 0; r.flags = 0; r.low = 0; r.high = 0; }
  }

  return {ResetColors, UpdateColors, IFFCMapToColorMap, ClearColorMap, SetupFade, FadeTick,
    SetViewColors, PokeCRegs, CycleColors, ResetCycleMap, LoadCRanges, ClearCRanges};
});
