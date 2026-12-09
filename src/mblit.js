// src/mblit.js - port of src/c/mblit.c (CODE $1E8C8-$1EBDC).
//
// BlitDraw: MovE's masked brush blitter (a C prologue around a hand-written
// #asm body): clips a source rectangle against the destination (rows only
// down to text_top), supports a row step (yskip, negative = mirrored), and
// blits plane by plane with the cookie-cut minterm, each destination plane
// taking a source plane, a solid fill or nothing as the srcdstmap nibble
// says. blit_hook is empty. PlayScene loads a MovE file and runs it in the
// animation display (view.c's ViewRunStrip), then frees it.
//
// @sync: none.
//
// Port notes:
// Engine (ENGINE.md):
// - The #asm's clipping and set-up arithmetic (steps 1-4) is kept register
//   for register (word arithmetic with s16/u16, mulu/divu unsigned 16-bit):
//   it decides which pixels change, including the quirks (rows only to
//   text_top, srcy moving by the cut rows whatever yskip is, an unmasked
//   brush drawing its whole last word). Its result, the per-plane blits of
//   step 5, is drawn with E.gfx.blit on the indexed bitmaps: one call for
//   all planes, the srcdstmap as a pixel lookup, the mask as the cookie
//   (see step 5). src/dst: E.gfx bitmaps with BytesPerRow/Rows (and
//   Depth); mask: the brush's Uint8Array mask or 0.
// - DMACON BLTPRI and the per-plane DMACONR busy waits have no equivalent
//   (the planes are one E.gfx.blit); Step 6's final wait is
//   E.clock.waitBlit(): BlitDraw returns when its blit has ended.
// - yskip other than 1 is one E.gfx.blit per row (the engine has no row
//   step); the time charged then includes one library call per row.
// - The minterm argument is ignored, as in the original.
import { C, E, G, defineUnit, s16, u16, u32 } from "../runtime/core.js";

defineUnit('mblit', () => {
  const RIGHT_CUT = 0;
  const SKIP_PLANE = 8;

  G.left_masks = [
    0xFFFF, 0x7FFF, 0x3FFF, 0x1FFF, 0x0FFF, 0x07FF, 0x03FF, 0x01FF,
    0x00FF, 0x007F, 0x003F, 0x001F, 0x000F, 0x0007, 0x0003, 0x0001];
  G.right_masks = [
    0xFFFF, 0xFFFE, 0xFFFC, 0xFFF8, 0xFFF0, 0xFFE0, 0xFFC0, 0xFF80,
    0xFF00, 0xFE00, 0xFC00, 0xF800, 0xF000, 0xE000, 0xC000, 0x8000];

  // $1E8C8 (JT_095)
  async function BlitDraw(src, srcx, srcy, dst, dstx, dsty, sizex, sizey, minterm,
      srcdstmap, mask, yskip){
    // if (!mask) DMACON = DMAF_SETCLR | DMAF_BLITHOG: blitter priority (none here)
    let d0, d1, d2, d3, d4, d5, d6, d7;
    let argSrcx = u16(srcx), argSrcy = u16(srcy), argYskip = u16(yskip);
    // Step 1: arguments into registers
    d1 = argYskip;
    if (!d1) {
      d1 = 1;
      argYskip = 1;
    }
    d7 = u32(sizex);
    if (!d7) return;
    d7 &= 0xFFFF;
    d6 = u32(sizey) & 0xFFFF;
    d5 = u16(dstx);
    d4 = u16(dsty);
    d2 = dst.BytesPerRow & 0xFFFF;
    d3 = dst.Rows & 0xFFFF;
    if (!(s16(d3) <= s16(G.text_top)))
      d3 = u16(G.text_top);
    // width: no wider than src
    d0 = d7 >>> 3;
    if (!(s16(d0) <= s16(src.BytesPerRow)))
      d7 = u16(src.BytesPerRow << 3);
    // height: no taller than src below srcy
    d0 = s16(src.Rows - argSrcy);
    if (d0 <= 0) return;
    if (!(s16(d6) <= d0))
      d6 = u16(d0);
    // Step 2: rows to draw = sizey / |yskip| (divu: quotient)
    if (s16(d1) < 0)
      d1 = u16(-s16(d1));
    d6 = Math.floor(d6 / d1) & 0xFFFF;
    if (!d6) return;
    G.blt_afwm = 0xFFFF;
    G.blt_alwm = 0xFFFF;
    // Step 3a: vertical clip
    d0 = d4;
    if (s16(d0) >= s16(d3)) return;
    d0 = s16(d0 + d6);
    if (d0 <= 0) return;
    if (!(d0 < s16(d3))) {
      d0 = s16(d0 - d3);
      d6 = u16(d6 - d0);
    }
    d0 = s16(d4);
    if (d0 < 0) {
      d0 = -d0;
      d6 = u16(d6 - d0);
      argSrcy = u16(argSrcy + d0);
      d4 = 0;
    }
    // Step 3b: horizontal clip
    d0 = s16(d5 + d7);
    if (d0 <= 0) return;
    d1 = s16((d2 << 3) - 1);
    if (s16(d5) > d1) return;
    G.blt_flags &= 0xFF;            // clr.b: the high byte
    if (!(d0 <= d1)) {
      G.blt_flags |= 0x100 << RIGHT_CUT;   // bset on the high byte
      d0 = s16(d0 - d1);
      d7 = u16(d7 - d0 + 1);
      G.blt_alwm = G.right_masks[d5 & 15];
    }
    d4 = u16(d4 + d6 - 1);
    if (s16(d5) < 0) {
      // cut at the left edge
      d0 = u16(-s16(d5));
      argSrcx = u16(argSrcx + d0);
      d4 = (d4 * d2) & 0xFFFF;       // (low word; ext.l below)
      d3 = 0;
      d0 &= 15;
      if (d0) {
        d3 = 16 - d0;
        d4 = u16(d4 - 2);
      }
      G.blt_afwm = G.left_masks[d0];
    } else {
      d4 = (d4 * d2) & 0xFFFF;
      d3 = d5 & 15;
      d5 = (d5 >>> 4) << 1;
      d4 = u16(d4 + d5);
    }
    // Step 4: source offset, blit size and modulos
    d1 = argSrcy;
    if (!(s16(argYskip) < 0))
      d1 = u16(d1 + d6 * argYskip - 1);
    d5 = (d1 * src.BytesPerRow) & 0xFFFF;
    d1 = (argSrcx >>> 4) << 1;
    d5 = u16(d5 + d1);
    d1 >>>= 1;
    d6 = u16(d6 << 6);
    d0 = d7;
    d7 = u16((d7 >>> 4) - d1);
    if (d0 & 15)
      d7 = u16(d7 + 1);
    if (!(s16(d7) > 0))
      d7 = 1;
    d6 |= d7;
    d1 = u16(-s16(argYskip));
    d0 = (src.BytesPerRow * d1) & 0xFFFF;
    d7 = u16(d7 << 1);
    d0 = u16(d0 - d7);
    if (d3 && !(G.blt_flags & (0x100 << RIGHT_CUT))) {
      G.blt_alwm = 0;
      d6 = u16(d6 + 1);
      d0 = u16(d0 - 2);
    }
    G.blt_amod = s16(d0);
    G.blt_bmod = s16(d0);
    d0 = (d6 & 0x3F) << 1;
    d2 = u16(-d2 - d0);
    G.blt_cmod = s16(d2);
    G.blt_dmod = s16(d2);
    d3 = u16(d3 << 12);
    // Step 5. The original now ran one blit per destination plane k (DBF
    // over dst->Depth) with BLTSIZE d6, A = mask (or $FFFF) masked by
    // BLTAFWM/BLTALWM and shifted with B by d3, C = D = dst plane + d4, B =
    // src plane + d5 or the constant 0/$FFFF of the srcdstmap nibble, minterm
    // $CA (D = A ? B : C). Expressed on indexed pixels, that blit is:
    //   for blit row j (0 = the last dst row, going up) and pixel q of the
    //   row's words, A's bit q comes from src linear pixel d5*8 + q - j*yskip
    //   rows, and lands on dst linear pixel d4*8 + q + shift - j rows; only
    //   q in [qLo, qHi) can be set (the first/last word masks; the shifter's
    //   carry into a row's first word is always 0 here, because BLTALWM
    //   clears the bits it would carry);
    //   each written plane k takes bit nibble of the src pixel, or 0/1, and
    //   SKIP_PLANE leaves it: dst = (dst & keep) | lut[src].
    // The dst rows are linear memory: pixels past a row's end land at the
    // start of the next row (an unmasked brush ending near the right edge
    // without being cut there), done here as a second blit.
    d0 = (((dst.Depth ?? dst.depth ?? 5) & 0xFF) - 1) & 0xFF;   // subq.b
    d4 = s16(d4);                    // ext.l
    d5 = s16(d5);
    d7 = u32(srcdstmap);
    const lut = new Uint8Array(256);
    let keep = 0xFF;
    for (let k = 0; k <= d0 && k < 8; k++) {
      d1 = d7 & 0xF;
      d7 >>>= 4;
      if (d1 === SKIP_PLANE)
        continue;
      keep &= ~(1 << k);
      for (let s = 0; s < 256; s++)
        if (d1 > SKIP_PLANE ? (d1 & 1) : (s >> d1) & 1)
          lut[s] |= 1 << k;
    }
    const sh = d3 >>> 12;
    const nw = (d6 & 0x3F) || 64, rows = ((d6 >> 6) & 0x3FF) || 1024;
    const qLo = Math.clz32(G.blt_afwm & 0xFFFF) - 16;
    const qHi = G.blt_alwm & 0xFFFF ? (nw - 1) * 16 + 16 - (31 - Math.clz32((G.blt_alwm & -G.blt_alwm) >>> 0))
      : (nw - 1) * 16;
    const n = qHi - qLo;
    if (n <= 0 || keep === 0xFF)
      return;
    const sW = src.w, dW = dst.w, ys = s16(argYskip);
    const srcStart = d5 * 8 + qLo, dstStart = d4 * 8 + sh + qLo;
    const srow0 = Math.floor(srcStart / sW), scol = srcStart - srow0 * sW;
    const drow0 = Math.floor(dstStart / dW), dcol = dstStart - drow0 * dW;
    const o = {op: mask ? (s, d, m) => (m ? lut[s] : d) : (s) => lut[s],
      mask: mask || null, planes: ~keep & 0xFF};
    const nMain = Math.min(n, dW - dcol);
    const drawRows = (dc, sc, w, drow) => {
      if (w <= 0) return;
      if (ys === 1)               // top row: blit row rows-1
        E.gfx.blit(src, sc, srow0 - (rows - 1), dst, dc, drow - (rows - 1), w, rows, o);
      else
        for (let j = rows - 1; j >= 0; j--)
          E.gfx.blit(src, sc, srow0 - j * ys, dst, dc, drow - j, w, 1, o);
    };
    drawRows(dcol, scol, nMain, drow0);
    drawRows(0, scol + nMain, n - nMain, drow0 + 1);     // the spill
    /* Step 6: wait until the last plane's blit is done */
    if (E.clock) E.clock.waitBlit();
  }

  // $1EB8C
  async function blit_hook(){}

  // $1EB94 (JT_096)
  async function PlayScene(dir, Events, name, draw){
    if (!G.AniUsers)
      return;
    const start = await C.LoadMovE(name);
    if (!draw)
      draw = C.UpdateDrawList;
    if (start)
      await C.ViewRunStrip(start, draw);
    await C.FreeAllStrips();
    await C.FreeAllBrushes();
  }

  return { BlitDraw, blit_hook, PlayScene };
});
