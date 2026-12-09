// src/anims.js - port of src/c/anims.c (CODE $1D476-$1D7A0).
//
// The brush list: MovE's picture cache. BrushList holds one node per
// picture name, sorted by name (InsertName, stricmp); pictures are read on
// demand (AnimsLoadBrush -> read_iff -> ReadSmash) and get a cookie-cut
// mask (Masker) unless the brush is OBF_NOMASK; the original kept it in
// the bitmap's Planes[7], here it is bitmap.mask (a Uint8Array, 1 = opaque).
//
// @sync: BrushInfo.
//
// Structures: Brush {Next, Name (C string), Index, Flags, Info};
// ILBM_info as in picload.js (bitmap: an E.gfx indexed bitmap). Struct
// allocations are JS objects; FreeMem of a picture is dropping it.
//
// Order: NewBrush, FindBrush, FreeBrushMask, MakeBrushMask (static),
// AnimsLoadBrush, FreeBrushInfo (static), UnloadBrush, FreeBrush,
// FreeAllBrushes.
import { C, G, cstr, defineUnit, ref } from "../runtime/core.js";

defineUnit('anims', () => {
  // a C string (JS string, {buf, off} pointer, typed array or 0) as a JS
  // string; core.js's jstr without the 0 / typed-array cases
  const sz = p => {
    if (!p) return '';
    if (typeof p === 'string') { const z = p.indexOf('\0'); return z < 0 ? p : p.slice(0, z); }
    const b = p.buf || p; let i = p.buf ? p.off : 0, s = '';
    while (i < b.length && b[i]) s += String.fromCharCode(b[i++] & 0xFF);
    return s;
  };
  const OBF_BRUSH = 1, OBF_NOMASK = 4;

  G.BrushList = 0;          // D_2656E
  G.BrushFromDisk = 0;      // D_26572

  // A zero-filled struct ILBM_info (AllocMem(ILBM_INFO_SIZE, MEMF_CLEAR));
  // ReadSmash gives it its bitmap.
  const newILBMInfo = () => ({
    header: {w: 0, h: 0, masking: 0, transparentColor: 0},
    grabx: 0, graby: 0, bitmap: 0, SrcDstMap: 0, colors: 0, palette: null, cycles: [],
  });

  // $1D476
  async function NewBrush(name){
    const brush = {Next: 0, Name: 0, Index: 0, Flags: 0, Info: 0};
    if (!brush)
      return 0;
    brush.Name = cstr(sz(name));
    brush.Flags = OBF_BRUSH;
    const list = ref(G.BrushList);
    await C.InsertName(list, brush);
    G.BrushList = list.v;
    return brush;
  }

  // $1D4FA
  async function FindBrush(name){
    G.BrushFromDisk = 0;
    // "" is MovE's way of naming the scene's backdrop picture
    if (!sz(name))
      name = 'background';
    const n = sz(name);
    let brush = G.BrushList;
    while (brush) {
      if (n === sz(brush.Name))
        return brush;
      brush = brush.Next;
    }
    G.BrushFromDisk = 1;
    return await NewBrush(name);
  }


  // Port helper (not an original function): the C dereferences a brush's Info without a
  // check in NewDLE, DrawBrush, CM_SIZXY and the palette commands. When a picture does not
  // exist (FIAN's "GlowRockSml.win" is on no disk) Info is NULL and the 68000 reads the
  // struct ILBM_info fields from low memory: header.w/h at $0/$2 (0, 0: the long at
  // address 0), masking $4 and transparentColor $6 (ExecBase, $00000676 here), grabx/graby
  // $8/$A and the BitMap from $C (exception vectors into the ROM, $00FCxxxx), SrcDstMap
  // $34, colors $38 (a ROM address). BrushInfo returns the real Info or this constant
  // view of those bytes. Width and height 0 make every blit of it empty, as on the
  // Amiga. Deviation: colors is 0 here (the Amiga would take ROM bytes as a palette);
  // grabx/graby and the vector values follow the vector table os/exec.js used to fill.
  const NULL_INFO = Object.freeze({
    header: Object.freeze({w: 0, h: 0, masking: 0, transparentColor: 0x0676}),
    grabx: 0x00FC, graby: 0x0008,
    bitmap: Object.freeze({w: 0, h: 0, pix: new Uint8Array(0), BytesPerRow: 0x00FC, Rows: 0x000C,
      Flags: 0, Depth: 0xFC, pad: 0x0010, mask: 0}),
    SrcDstMap: 0x00FC0034, colors: 0, palette: null, cycles: Object.freeze([]),
  });
  /* @sync */
  function BrushInfo(b){
    return b && b.Info ? b.Info : NULL_INFO;
  }

  // $1D564
  async function FreeBrushMask(brush){
    let size, plane;
    brush.Flags |= OBF_NOMASK;
    if (!brush.Info)
      return;
    if (!(plane = brush.Info.bitmap.mask))
      return;
    size = brush.Info.bitmap.BytesPerRow * brush.Info.bitmap.Rows;   // (FreeMem size)
    brush.Info.bitmap.mask = 0;
  }

  // $1D5CE
  async function MakeBrushMask(brush){
    brush.Flags &= ~OBF_NOMASK & 0xFFFF;
    if (!brush.Info)
      return;
    if (brush.Info.bitmap.mask)
      return;
    await C.LockBlitter();
    brush.Info.bitmap.mask =
      await C.Masker(brush.Info.bitmap, brush.Info.header.transparentColor,
        brush.Info.header.w);
    await C.UnlockBlitter();
  }

  // $1D642
  async function AnimsLoadBrush(brush){
    G.BrushFromDisk = 0;
    if (!brush)
      return 0;
    if (brush.Info)
      return 1;
    const info = newILBMInfo();
    const ok = await C.read_iff(brush.Name, info);
    if (ok === 0) {
      await FreeBrushInfo(info);
      return 0;
    }
    brush.Info = info;
    if (!(brush.Flags & OBF_NOMASK))
      await MakeBrushMask(brush);
    G.BrushFromDisk = 1;
    return 1;
  }

  // $1D6CC
  async function FreeBrushInfo(info){
    if (info) {
      await C.free_planes(info.bitmap);
      info.colors = 0;                 // FreeMem(info->colors, COLORS_SIZE)
    }
  }

  // $1D70A
  async function UnloadBrush(brush){
    if (brush.Info) {
      await FreeBrushInfo(brush.Info);
      brush.Info = 0;
    }
    return brush;
  }

  // $1D72E
  async function FreeBrush(brush){
    const list = ref(G.BrushList);
    await C.RemoveName(list, brush);
    G.BrushList = list.v;
    await UnloadBrush(brush);
  }

  // $1D778
  async function FreeAllBrushes(){
    let brush = G.BrushList, next;
    while (brush) {
      next = brush.Next;
      await FreeBrush(brush);
      brush = next;
    }
    G.BrushList = 0;
  }

  return { NewBrush, FindBrush, FreeBrushMask, AnimsLoadBrush, UnloadBrush,
    FreeBrush, FreeAllBrushes, BrushInfo};
});
