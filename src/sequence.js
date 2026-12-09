// src/sequence.js - port of src/c/sequence.c (CODE $1F03E-$1FAEC).
//
// The MovE strip player ("MovE v0.35 - (c) 1988 Cinemaware Corp."): the
// name-sorted strip list (NewStrip/FindStrip/ClearStrip/FreeStrip), the
// command interpreter Command() and its wrappers, SequenceRunStrip (one
// strip's turn) and UpdateDrawList (run and draw a DLE tree, integrate
// motion in 16.16 fixed point). Editor routines are the empty hooks.
// Nothing here runs under interrupt.
//
// @sync: stricmp (pure).
//
// Structures (JS objects, MovE.h field names):
//   Strip {Next, Name, Index, Flags, NumLines, FirstLine, DotLine, LeftEdge,
//          TopEdge, Width, Height, Window, Lines[], SizLines, MarkLine}
//   Line  {Object, Incarnation, Command, Arg: [3]}
//   DrawListEntry: see objects.js.
// Name is a C string pointer (a Mem). Pointer-to-pointer arguments (&list)
// are refs {v} (copy back), per CONTRACT.
//
// Port notes:
// - CM_SEND's float division uses IEEE single precision (Math.fround) and
//   truncates to long; Aztec's software float may round differently in the
//   last bit of the fraction.
// - CM_SRCDSTMAP / CM_YSKIP / CM_SRCXY / CM_SIZXY on an object the strip has
//   not drawn write through a null DLE in the C (into low memory); here they
//   are skipped. The game's files never do it.
// - Command() returns 0 where the C returns 0 and undefined where the C
//   leaves d0 unset.
import { C, G, cstr, defineUnit, ref, s16, s32, s8, u16, u32, u8 } from "../runtime/core.js";

defineUnit('sequence', () => {
  // a C string (JS string, {buf, off} pointer, typed array or 0) as a JS
  // string; core.js's jstr without the 0 / typed-array cases
  const sz = p => {
    if (!p) return '';
    if (typeof p === 'string') { const z = p.indexOf('\0'); return z < 0 ? p : p.slice(0, z); }
    const b = p.buf || p; let i = p.buf ? p.off : 0, s = '';
    while (i < b.length && b[i]) s += String.fromCharCode(b[i++] & 0xFF);
    return s;
  };
  const NUM_MOVECALL = 16, NUM_CREGS = 32;
  const OBF_BRUSH = 1, OBF_HIDE = 2;
  const CM_NOOP = 0, CM_DRAW = 1, CM_UNDRAW = 2, CM_CLEAR = 3, CM_MOVE = 4,
    CM_SEND = 5, CM_ACCEL = 6, CM_TICKS = 7, CM_WAIT = 8, CM_UNTIL = 9,
    CM_HIDE = 10, CM_SHOW = 11, CM_PALETTE = 12, CM_FADE = 13, CM_REPEAT = 14,
    CM_DEPTH = 15, CM_SRCDSTMAP = 16, CM_YSKIP = 17, CM_SRCXY = 18,
    CM_SIZXY = 19, CM_CYCLEON = 20, CM_CYCLEOFF = 21, CM_JUMP = 22,
    CM_PALETTE_VALUE = 23, CM_FADE_VALUE = 24, CM_CREG_SWAP = 25,
    CM_CREG_SET = 26, CM_CALL = 27;
  const STRIP_LEFT = 40, STRIP_TOP = 75, STRIP_WIDTH = 560, STRIP_HEIGHT = 100;

  // DATA D_2673C-D_2676B
  G.StripList = 0;
  G.FreezeMotion = 0;
  G.FreezeStrips = 0;
  G.move_copyright = cstr('MovE v0.35 - \xA9 1988 Cinemaware Corp.');
  G.move_version = 0x35;

  const toupper = c => (c >= 0x61 && c <= 0x7A) ? c - 0x20 : c;
  // byte i of a C string given as a pointer or a JS string
  const sbyte = (p, i) => typeof p === 'string' ? (i < p.length ? p.charCodeAt(i) & 0xFF : 0) : (p.buf ? (p.buf[p.off + i] || 0) : (p[i] || 0)) & 0xFF;

  // $1F03E
  /* @sync */
  function stricmp(s1, s2){
    let i = 0;
    while (sbyte(s1, i) && toupper(sbyte(s1, i)) === toupper(sbyte(s2, i)))
      i++;
    return toupper(sbyte(s1, i)) - toupper(sbyte(s2, i));
  }

  // $1F0A0 .. $1F0CE: the editor's hooks, empty in the player
  async function seq_hook_a(arg, n){}
  async function seq_hook_b(){}
  async function seq_hook_c(){}
  async function seq_hook_d(){}
  async function seq_hook_e(){}
  async function seq_hook_f(){}

  // $1F0D8
  async function NewStrip(name){
    // A zeroed Strip: no Lines, no window, Next 0.
    const strip = {Next: 0, Name: 0, Index: 0, Flags: 0, NumLines: 0,
      FirstLine: 0, DotLine: 0, LeftEdge: 0, TopEdge: 0, Width: 0, Height: 0,
      Window: 0, Lines: 0, SizLines: 0, MarkLine: 0};
    // The strip keeps its own copy of the name (FreeStrip frees it).
    strip.Name = cstr(sz(name));
    const list = ref(G.StripList);
    await C.InsertName(list, strip);
    G.StripList = list.v;
    strip.LeftEdge = STRIP_LEFT;
    strip.TopEdge = STRIP_TOP;
    strip.Width = STRIP_WIDTH;
    strip.Height = STRIP_HEIGHT;
    strip.MarkLine = -1;
    return strip;
  }

  // $1F186
  async function FindStrip(name){
    if (!sbyte(name, 0))
      name = 'main';
    const n = sz(name);
    let strip = G.StripList;
    while (strip) {
      if (n === sz(strip.Name))
        return strip;
      strip = strip.Next;
    }
    return await NewStrip(name);
  }

  // $1F1E0: closes a strip's editor window; empty in the player.
  async function CloseStrip(window){}

  // $1F1E8
  async function CloseAllStrips(){}

  // $1F1F0
  async function ClearStrip(strip){
    if (strip.Window)
      await CloseStrip(strip.Window);
    // (FreeMem of the Lines array)
    strip.Lines = 0;
    strip.Window = 0;
    return strip;
  }

  // $1F236: unlinks a strip from StripList and frees it.
  async function FreeStrip(strip){
    const list = ref(G.StripList);
    await C.RemoveName(list, strip);
    G.StripList = list.v;
    await ClearStrip(strip);
  }

  // $1F27E
  async function FreeAllStrips(){
    let strip = G.StripList, next;
    while (strip) {
      next = strip.Next;
      await FreeStrip(strip);
      strip = next;
    }
    G.StripList = 0;
  }

  // $1F2A6
  async function seq_hook_h(){}

  // $1F2AE
  async function Command(cmd, obj, inc, arg0, arg1, arg2){
    let dle, colors, i, h;
    cmd = s8(cmd); inc = u8(inc);
    arg0 = s32(arg0); arg1 = s32(arg1); arg2 = s32(arg2);
    const CmdDLE = G.CmdDLE;
    switch (cmd) {
    case CM_DRAW:
      if (!obj)
        return 0;
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (!dle) {
        h = ref(CmdDLE.HeadDLE);
        dle = await C.NewDLE(h, obj, inc, s16(arg2 >> 16));
        CmdDLE.HeadDLE = h.v;
        if (!(obj.Flags & OBF_BRUSH)) {
          dle.Timer = 0;
          dle.CurrLine = 0;
          await C.FreeDrawList(dle.HeadDLE);
          dle.HeadDLE = 0;
        }
      }
      dle.PosX = arg0;
      dle.PosY = arg1;
      dle.VelX = dle.VelY = dle.AccX = dle.AccY = 0;
      break;
    case CM_UNDRAW:
      if (!obj)
        return 0;
      h = ref(CmdDLE.HeadDLE);
      await C.RemoveDLE(h, obj, inc);
      CmdDLE.HeadDLE = h.v;
      break;
    case CM_CLEAR:
      await C.FreeDrawList(CmdDLE.HeadDLE);
      CmdDLE.HeadDLE = 0;
      break;
    case CM_MOVE:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) {
        dle.VelX = arg0;
        dle.VelY = arg1;
        dle.AccX = dle.AccY = 0;
      }
      break;
    case CM_SEND:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) {
        const f = Math.fround(arg2 >> 16);
        dle.VelX = s32(Math.trunc(Math.fround(Math.fround(s32(arg0 - dle.PosX)) / f)));
        dle.VelY = s32(Math.trunc(Math.fround(Math.fround(s32(arg1 - dle.PosY)) / f)));
        dle.AccX = dle.AccY = 0;
      }
      break;
    case CM_ACCEL:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) {
        dle.AccX = arg0;
        dle.AccY = arg1;
      }
      break;
    case CM_TICKS:
      G.FrameTicks = s16(arg0 >> 16);
      if (!G.FrameTicks)
        G.FrameTicks = 1;
      break;
    case CM_WAIT:
      CmdDLE.Timer = s16(arg0 >> 16);
      G.StripRunning = 0;
      break;
    case CM_UNTIL:
      // FrameCount is unsigned: the test is really "!= 0"
      if (u32((arg0 >> 16) - G.FrameCount) > 0) {
        CmdDLE.Timer = s16((arg0 >> 16) - G.FrameCount);
        G.StripRunning = 0;
      }
      break;
    case CM_HIDE:
      obj.Flags |= OBF_HIDE;
      break;
    case CM_SHOW:
      obj.Flags &= ~OBF_HIDE & 0xFFFF;
      break;
    case CM_PALETTE:
      if (obj.Flags & OBF_BRUSH) {
        if ((colors = C.BrushInfo(obj).colors))
          await C.IFFCMapToColorMap(colors, G.OffCMap);
        else
          await C.ClearColorMap(G.OffCMap);
        await C.LoadCRanges(C.BrushInfo(obj));   // NULL Info: see anims.js
        G.fade_mode = 0;
        G.palette_dirty = 1;
      }
      break;
    case CM_FADE:
      if (obj.Flags & OBF_BRUSH) {
        if ((colors = C.BrushInfo(obj).colors))
          await C.IFFCMapToColorMap(colors, G.DestCMap);
        else
          await C.ClearColorMap(G.DestCMap);
        G.fade_mode = 1;
        G.fade_on = 1;
        G.FadeSteps = s16(arg0 >> 16);
        G.FadeDelay = s16(arg1 >> 16);
      }
      break;
    case CM_REPEAT:
      CmdDLE.CurrLine = -1;          // SequenceRunStrip's ++ makes it 0
      break;
    case CM_DEPTH:
      G.DrawDepth = u16(arg0 >> 16);
      break;
    case CM_SRCDSTMAP:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) dle.SrcDstMap = u32(arg0);
      break;
    case CM_YSKIP:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle && (dle.YSkip = s16(arg0 >> 16)) === 0)
        dle.YSkip = 1;
      break;
    case CM_SRCXY:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) {
        dle.SrcX = u16(arg0 >> 16);
        dle.SrcY = u16(arg1 >> 16);
      }
      break;
    case CM_SIZXY:
      dle = await C.FindDLE(CmdDLE.HeadDLE, obj, inc);
      if (dle) {
        dle.SizeX = u16((arg0 >> 16) < C.BrushInfo(obj).header.w ? arg0 >> 16 : C.BrushInfo(obj).header.w);
        dle.SizeY = u16((arg1 >> 16) < C.BrushInfo(obj).header.h ? arg1 >> 16 : C.BrushInfo(obj).header.h);
      }
      break;
    case CM_CYCLEON:
      await C.ResetCycleMap();
      G.CycleOn = 1;
      break;
    case CM_CYCLEOFF:
      G.CycleOn = 0;
      break;
    case CM_JUMP:
      CmdDLE.CurrLine = s16((arg0 >> 16) - 1);
      break;
    case CM_PALETTE_VALUE:
      for (i = 0; i < NUM_CREGS; i++)
        G.OffCMap[i] = u16(arg0);
      await C.ClearCRanges();
      G.fade_mode = 0;
      G.palette_dirty = 1;
      break;
    case CM_FADE_VALUE:
      for (i = 0; i < NUM_CREGS; i++)
        G.DestCMap[i] = s16(arg0);
      G.fade_mode = 1;
      G.fade_on = 1;
      G.FadeSteps = s16(arg1 >> 16);
      G.FadeDelay = s16(arg2 >> 16);
      break;
    case CM_CREG_SWAP:
      i = G.OffCMap[arg0 >> 16];
      G.OffCMap[arg0 >> 16] = G.OffCMap[arg1 >> 16];
      G.OffCMap[arg1 >> 16] = i;
      G.palette_dirty = 1;
      break;
    case CM_CREG_SET:
      G.OffCMap[arg0 >> 16] = u16(arg1);
      G.palette_dirty = 1;
      break;
    case CM_CALL:
      if (G.MoveCalls[inc] && inc < NUM_MOVECALL)
        await G.MoveCalls[inc](obj, inc, arg0, arg1, arg2);
      break;
    }
  }

  // $1F8B2
  async function CommandOnly(cmd){
    await Command(cmd, 0, 0, 0, 0, 0);
  }

  // $1F8D4
  async function CommandXYZ(cmd, arg0, arg1, arg2){
    await Command(cmd, 0, 0, s16(arg0) << 16, s16(arg1) << 16, s16(arg2) << 16);
  }

  // $1F914
  async function CommandObj(cmd, obj, inc, arg0, arg1, arg2){
    await Command(cmd, obj, inc, s16(arg0) << 16, s16(arg1) << 16, s16(arg2) << 16);
  }

  // $1F95C
  async function SequenceRunStrip(dle){
    let line;
    if (dle.Timer > 0)
      dle.Timer--;
    if (dle.Timer > 0)
      G.StripRunning = 0;
    else
      G.StripRunning = 1;
    const strip = dle.Object;
    G.CmdDLE = dle;
    while (G.StripRunning && dle.CurrLine < strip.NumLines) {
      line = strip.Lines[dle.CurrLine];
      await Command(line.Command, line.Object, line.Incarnation,
        line.Arg[0], line.Arg[1], line.Arg[2]);
      dle.CurrLine = s16(dle.CurrLine + 1);
    }
    if (dle.CurrLine === strip.NumLines && dle.Timer === 0)
      return 1;
    return 0;
  }

  // $1FA02
  async function UpdateDrawList(dle, posX, posY, hide){
    let finished = 1;
    await C.LockBlitter();
    while (dle) {
      if (dle.Object.Flags & OBF_BRUSH) {
        await C.DrawBrush(dle, s32(dle.PosX + posX), s32(dle.PosY + posY),
          (hide || (dle.Object.Flags & OBF_HIDE)) ? 1 : 0);
      } else {
        if (!G.FreezeStrips && !(await SequenceRunStrip(dle)))
          finished = 0;
        await UpdateDrawList(dle.HeadDLE, s32(dle.PosX + posX),
          s32(dle.PosY + posY), (hide || (dle.Object.Flags & OBF_HIDE)) ? 1 : 0);
      }
      if (!G.FreezeMotion) {
        dle.VelX = s32(dle.VelX + dle.AccX);
        dle.VelY = s32(dle.VelY + dle.AccY);
        dle.PosX = s32(dle.PosX + dle.VelX);
        dle.PosY = s32(dle.PosY + dle.VelY);
      }
      dle = dle.Next;
    }
    await C.UnlockBlitter();
    return finished;
  }

  return { stricmp, seq_hook_a, seq_hook_b, seq_hook_c, seq_hook_d, seq_hook_e,
    seq_hook_f, NewStrip, FindStrip, CloseStrip, CloseAllStrips, ClearStrip,
    FreeStrip, FreeAllStrips, seq_hook_h, Command, CommandOnly, CommandXYZ,
    CommandObj, SequenceRunStrip, UpdateDrawList };
});
