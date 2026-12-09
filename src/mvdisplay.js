// src/mvdisplay.js - port of src/c/mvdisplay.c (CODE $1FAEC-$20204).
//
// - ViewX (make_view, free_view, find_colours, set_colour_ptrs): a View
//   with one ViewPort and a user copper list turning sprite DMA off, plus
//   CRegL/CRegS (the colour MOVEs palette.c's PokeCRegs writes); now an
//   E.screen description.
// - MovE collision tests (rect_overlap, hits_list, collide, point_hit);
//   never called by the game.
// - JIFF glue: read_iff (ReadSmash), free_planes, and the #asm byte-run
//   unpacker unpack_planes for Smash bodies (docs/formats/smash.md).
// - debug_msg (empty), change_dir (unused).
//
// @sync: rect_overlap, hits_list, collide, point_hit, find_colours,
//        unpack_planes (pure computation).
//
// Engine (ENGINE.md):
// - A ViewX is one JS object that is its View (OffView.View === OffView),
//   used by view.c as a struct View * (OffView.ViewPort ...), by palette.c
//   as a ViewX (v.View.Modes, v.CRegL, v.NumCRegs), and given as it is to
//   E.screen.show: {buffer, palette, x, y, width, height, sprites}. The
//   copper lists are gone; CRegL/CRegS (pointers to the colour MOVEs'
//   value words) are the palette array, which the screen reads each frame.
// - Brush bitmaps are E.gfx indexed bitmaps (picload.js); the mask is
//   bitmap.mask (was Planes[7]). unpack_planes still unpacks a Smash body
//   into planes, once, at load (picload.js folds them into pixels); like
//   the asm it reads on past a too-short body (0 past the buffer's end).
// - `pview` (struct ViewX **) is a ref {v}.
import { C, G, cdiv, cmod, defineUnit, ref, s16, s32, u16 } from "../runtime/core.js";

defineUnit('mvdisplay', () => {
  const HAM = 0x800, HIRES = 0x8000, LACE = 4;
  const HAM_COLOURS = 16, MAX_DEPTH = 5;
  const PIC_FAILED = 12345;
  const OBF_BRUSH = 1;
  // GfxBase->NormalDisplayColumns/Rows (PAL, Kickstart 1.3) and the
  // IntuitionBase->ViewLord offsets ($81, $2C: the standard window)
  const NormalDisplayColumns = 640, NormalDisplayRows = 256;
  const VIEWLORD_DX = 0x81, VIEWLORD_DY = 0x2C;

  G.hit_a = 0;
  G.hit_b = 0;
  G.unused_26774 = 0;
  G.unused_26778 = 0;

  // $1FAEC
  // The original allocated a ViewX, InitView/InitVPort, a ColorMap of
  // NumCRegs colours, a RasInfo on `bitmap`, centred the View on the
  // standard display ((NormalDisplayColumns - width) / 4 + ViewLord.DxOffset,
  // (NormalDisplayRows - height) / 2 + ViewLord.DyOffset), gave the ViewPort
  // a user copper list turning sprite DMA off (no pointer), ran MakeVPort and
  // MrgCop, and found the colour MOVEs (set_colour_ptrs). Now the ViewX is
  // also the E.screen description view.c shows: buffer, palette, x, y,
  // width, height, sprites: false. Canvas x/y come from the same DxOffset/
  // DyOffset (the canvas starts at $61, line $1C).
  async function make_view(bitmap, width, height, modes){
    let vp, ri, OffView;
    width = s16(width); height = s16(height); modes = s16(modes);
    InitFailed: {
      OffView = {ViewPort: 0, LOFCprList: 0, SHFCprList: 0, DyOffset: 0x2C, DxOffset: 0x81,
        Modes: 0, NumCRegs: 0, CRegL: 0, CRegS: 0,
        buffer: bitmap, palette: new Uint16Array(32), x: 32, y: 44, width: 0, height: 0,
        sprites: false};
      OffView.View = OffView;             // InitView(OffView)
      if (modes & HAM)
        OffView.NumCRegs = HAM_COLOURS;
      else
        OffView.NumCRegs = 1 << ((bitmap.Depth ?? bitmap.depth) < MAX_DEPTH ? (bitmap.Depth ?? bitmap.depth) : MAX_DEPTH);
      vp = OffView.View.ViewPort = {Next: 0, ColorMap: 0, UCopIns: 0, DWidth: 0, DHeight: 0,
        DxOffset: 0, DyOffset: 0, Modes: 0, RasInfo: 0};   // InitVPort(vp)
      vp.DWidth = width;
      vp.DHeight = height;
      vp.Modes = u16(modes);
      OffView.View.Modes = u16(modes);
      ri = vp.RasInfo = {Next: 0, BitMap: 0, RxOffset: 0, RyOffset: 0};
      vp.ColorMap = OffView.palette;      // GetColorMap(NumCRegs)
      ri.BitMap = bitmap;
      if (!(modes & HIRES))
        width = s16(width * 2);
      if (modes & LACE)
        height = cdiv(height, 2);
      OffView.View.DxOffset = s16(cdiv(NormalDisplayColumns - width, 4) + VIEWLORD_DX);
      OffView.View.DyOffset = s16(cdiv(NormalDisplayRows - height, 2) + VIEWLORD_DY);
      OffView.x = OffView.View.DxOffset - 0x61;
      OffView.y = OffView.View.DyOffset - 0x1C;
      OffView.width = vp.DWidth;
      OffView.height = vp.DHeight;
      vp.UCopIns = {sprites: false};      // CMOVE(dmacon, DMAF_SPRITE); CEND
      OffView.LOFCprList = OffView;       // MakeVPort + MrgCop: the description
      if (modes & LACE)
        OffView.SHFCprList = OffView;
      if ((await set_colour_ptrs(OffView)) === 0)
        break InitFailed;
      return OffView;
    }
    const p = ref(OffView);
    await free_view(p);
    return 0;
  }

  // $1FCCE: FreeVPortCopLists, FreeColorMap, FreeMem of the RasInfo and
  // ViewPort, FreeCprList of both lists, FreeMem of the ViewX: dropping it.
  async function free_view(pview){
    const OffView = pview.v;
    if (OffView) {
      pview.v = 0;
      OffView.View.ViewPort = 0;
      OffView.LOFCprList = OffView.SHFCprList = 0;
    }
  }

  // $1FD7A: the original searched the merged copper list for the MOVE to
  // COLOR00 + 2i of each of the ncregs colours and stored a pointer to its
  // value word in cregs[i] (0 if one was missing). The engine's list is the
  // description's palette, which has every colour: palette.c's PokeCRegs
  // writes regs[i] = rgb, so the table is the palette itself.
  /* @sync */
  function find_colours(cl, cregs, ncregs){
    return cl && cl.palette && ncregs <= cl.palette.length ? 1 : 0;
  }

  // $1FDE8
  async function set_colour_ptrs(OffView){
    let ok = find_colours(OffView.View.LOFCprList, OffView.CRegL, OffView.NumCRegs);
    OffView.CRegL = OffView.palette;
    if (ok && (OffView.View.Modes & LACE)) {
      ok = find_colours(OffView.View.SHFCprList, OffView.CRegS, OffView.NumCRegs);
      OffView.CRegS = OffView.palette;
    }
    return ok;
  }

  // $1FE4E
  /* @sync */
  function rect_overlap(a, b){
    if (a.DrwX + s16(a.SizeX) - 1 < b.DrwX)
      return 0;
    if (a.DrwX > b.DrwX + s16(b.SizeX) - 1)
      return 0;
    if (a.DrwY + s16(a.SizeY) - 1 < b.DrwY)
      return 0;
    if (a.DrwY > b.DrwY + s16(b.SizeY) - 1)
      return 0;
    G.hit_a = a;
    G.hit_b = b;
    return 1;
  }

  // $1FEC4
  /* @sync */
  function hits_list(a, list){
    while (list) {
      if (list.Object.Flags & OBF_BRUSH) {
        if (rect_overlap(a, list))
          return 1;
      } else if (hits_list(a, list.HeadDLE))
        return 1;
      list = list.Next;
    }
    return 0;
  }

  // $1FF18
  /* @sync */
  function collide(a, b){
    if (!a || !b)
      return 0;
    if (a.Object.Flags & OBF_BRUSH) {
      if (b.Object.Flags & OBF_BRUSH) {
        if (rect_overlap(a, b))
          return 1;
      } else if (hits_list(a, b.HeadDLE))
        return 1;
    } else if (b.Object.Flags & OBF_BRUSH) {
      if (hits_list(b, a.HeadDLE)) {
        G.hit_a = G.hit_b;
        G.hit_b = b;
        return 1;
      }
    } else {
      a = a.HeadDLE;
      while (a) {
        if (collide(a, b))
          return 1;
        a = a.Next;
      }
    }
    return 0;
  }

  // $1FFCE
  /* @sync */
  function point_hit(x, y, dle){
    if (!dle)
      return 0;
    const bm = C.BrushInfo(dle.Object).bitmap;     // NULL Info reads low memory
    x = s32(x - dle.DrwX);
    y = s32(y - dle.DrwY);
    // bm->Planes[MASK_PLANE][BytesPerRow * y + x / 8] & (0x80 >> (x % 8)):
    // the mask is bm.mask, one byte per pixel. For x < 0 the C reads byte
    // x / 8 (toward 0) and shifts by a negative count, which the 68000 takes
    // mod 64: 0 unless x % 8 == 0.
    const m = bm.mask;
    if (x < 0 && cmod(x, 8) !== 0)
      return 0;
    if (m && m[bm.w * y + x])
      return 1;
    return 0;
  }

  // $20064
  async function read_iff(name, info){
    let err;
    if ((err = s16(await C.ReadSmash(name, info, 0)))) {
      if (err === PIC_FAILED)
        return 0;
      return 1;
    }
    return 0;
  }

  // $20096: FreeMem of each of the 8 plane pointers that is not 0 or -1
  // (the brush mask in Planes[7] too), then all set to 0. Here: the pixels
  // and the mask are dropped.
  async function free_planes(bm){
    if (!bm)
      return;
    bm.pix = new Uint8Array(0);
    bm.mask = 0;
  }

  // $2011A (#asm). src: Mem pointer to the packed body; bm.Planes[0..depth-1]
  // the stored planes (Mems). DBF counters are kept as in the asm: each
  // runs from n-1 down and expires at -1.
  /* @sync */
  function unpack_planes(src, bm, bytes_per_row, last_row, whole_planes, depth){
    const sb = src.buf;
    let si = src.off;
    const next = () => sb[si++] | 0;            // past the end: 0
    const P = bm.Planes;
    let d0 = u16(bytes_per_row), d1 = u16(last_row), d7 = u16(depth);
    let d2, d3, d4, d5, d6;
    let a4 = 0;                                 // index into Planes
    let pl = P[a4++], a1 = 0, a2;               // output: plane pl, offset a1
    const put = () => { if (pl && pl.buf) pl.buf[pl.off + a1] = d2; };
    if (whole_planes & 0xFFFF) {
      // one plane after the other, each column by column
      d7 = u16(d7 - 1);
      a2 = a1;
      d4 = d1;
      const a5 = d0;
      d0 = u16(d0 - 1);
      d3 = d0;
      for (;;) {
        // .pcode
        d5 = 0;
        d2 = next();
        if (d2 === 0xAE) {
          d2 = next();
          d5 = next();
        }
        for (;;) {
          // .pput
          put();
          a1 += a5;
          if ((d4 = u16(d4 - 1)) === 0xFFFF) {
            d4 = d1;
            a2 += 1;
            a1 = a2;
            if ((d3 = u16(d3 - 1)) === 0xFFFF) {
              d3 = d0;
              pl = P[a4++];
              a1 = a2 = 0;
              if ((d7 = u16(d7 - 1)) === 0xFFFF)
                return;
            }
          }
          // .prun
          if ((d5 = u16(d5 - 1)) === 0xFFFF)
            break;
        }
      }
    } else {
      // column by column, each column through every plane
      d6 = 0;
      d7 = u16(d7 - 1);
      a2 = a1;
      d3 = d7;
      d4 = d1;
      const a5 = d0;
      d0 = u16(d0 - 1);
      for (;;) {
        // .ccode
        d5 = 0;
        d2 = next();
        if (d2 === 0xAE) {
          d2 = next();
          d5 = next();
        }
        for (;;) {
          // .cput
          put();
          a1 += a5;
          if ((d4 = u16(d4 - 1)) === 0xFFFF) {
            d4 = d1;
            pl = P[a4++];               // same column, next plane
            a2 = d6;
            a1 = a2;
            if ((d3 = u16(d3 - 1)) === 0xFFFF) {
              d3 = d7;
              a4 = 0;                   // back to plane 0
              d6++;                     // next column
              pl = P[a4++];
              a1 = d6;
              a2 = a1;
              if ((d0 = u16(d0 - 1)) === 0xFFFF)
                return;
            }
          }
          // .crun
          if ((d5 = u16(d5 - 1)) === 0xFFFF)
            break;
        }
      }
    }
  }

  // $201D4
  async function debug_msg(msg){}

  // $201DC
  async function change_dir(name){
    // Lock(name); UnLock(CurrentDir(lock)): no directories in the engine
    // (E.assets names files directly); never called.
  }

  return { make_view, free_view, find_colours, set_colour_ptrs, rect_overlap,
    hits_list, collide, point_hit, read_iff, free_planes, unpack_planes,
    debug_msg, change_dir };
});
