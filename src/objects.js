// src/objects.js - port of src/c/objects.c (CODE $1DB9E-$1DE7A).
//
// Blitter lock count (LockBlitter/UnlockBlitter around OwnBlitter/
// DisownBlitter; the engine has no blitter to own, the count is kept),
// DrawBrush (one brush DLE blitted into OffBitMap through
// mblit.c's BlitDraw), and the draw lists: NewDLE (insert by priority),
// FindDLE (#asm), RemoveDLE, FreeDrawList.
//
// @sync: FindDLE (pure list walk).
//
// DrawListEntry (MovE.h) is a JS object:
//   {Next, Object, Incarnation, Priority, DrwX, DrwY, PosX, PosY, VelX, VelY,
//    AccX, AccY, Timer, CurrLine, HeadDLE, SrcX, SrcY, SizeX, SizeY,
//    SrcDstMap, YSkip}
// `list` arguments (struct DrawListEntry **) are refs {v}; callers copy
// back (CONTRACT, out-parameters). FreeMem of a DLE is dropping it.
import { C, G, defineUnit, s16, u32, u8 } from "../runtime/core.js";

defineUnit('objects', () => {
  const MINTERM_COOKIE = 0xCA;
  const OBF_BRUSH = 1;
  const PRI_BOTTOM = -32768;

  G.BlitLockCount = 0;      // D_26578

  // $1DB9E
  async function LockBlitter(){
    if (!G.BlitLockCount)
      ;                       // OwnBlitter(): no shared blitter in the engine
    G.BlitLockCount++;
  }

  // $1DBB4
  async function UnlockBlitter(){
    if (!--G.BlitLockCount)
      ;                       // DisownBlitter()
    if (G.BlitLockCount < 0)
      G.BlitLockCount = 0;
  }

  // $1DBD0
  async function DrawBrush(dle, x, y, hide){
    const brush = dle.Object;
    const info = C.BrushInfo(brush);                  // Info may be NULL: see anims.js
    dle.DrwX = s16((u32(x + 0x8000) >>> 16) - info.grabx);
    dle.DrwY = s16((u32(y + 0x8000) >>> 16) - info.graby);
    if (!hide && brush.Info)
      await C.BlitDraw(info.bitmap, dle.SrcX, dle.SrcY, G.OffBitMap,
        dle.DrwX, dle.DrwY, dle.SizeX, dle.SizeY, MINTERM_COOKIE,
        u32((G.KeepPlanes[G.DrawDepth] & dle.SrcDstMap) | G.SkipPlanes[G.DrawDepth]),
        info.bitmap.mask, dle.YSkip);          // (the mask was Planes[7])
  }

  // $1DCB0
  async function NewDLE(list, object, incarnation, priority){
    let prev;
    const dle = {Next: 0, Object: 0, Incarnation: 0, Priority: 0, DrwX: 0, DrwY: 0,
      PosX: 0, PosY: 0, VelX: 0, VelY: 0, AccX: 0, AccY: 0, Timer: 0, CurrLine: 0,
      HeadDLE: 0, SrcX: 0, SrcY: 0, SizeX: 0, SizeY: 0, SrcDstMap: 0, YSkip: 0};
    dle.Object = object;
    dle.Incarnation = u8(incarnation);
    dle.Priority = s16(priority);
    if (object.Flags & OBF_BRUSH) {
      const info = C.BrushInfo(object);               // NULL Info reads low memory, as on the Amiga
      dle.SizeX = info.header.w;
      dle.SizeY = info.header.h;
      dle.SrcDstMap = info.SrcDstMap;
    }
    if ((prev = list.v)) {
      if (prev.Priority <= dle.Priority && dle.Priority > PRI_BOTTOM) {
        while (prev.Next && prev.Next.Priority <= dle.Priority)
          prev = prev.Next;
        dle.Next = prev.Next;
        prev.Next = dle;
      } else {
        dle.Next = prev;
        list.v = dle;
      }
    } else
      list.v = dle;
    return dle;
  }

  // $1DD6E (#asm): first entry with this Object and the low byte of the
  // incarnation, or 0.
  /* @sync */
  function FindDLE(list, object, incarnation){
    let a0 = list;
    while (a0) {
      if (a0.Object === object && (a0.Incarnation & 0xFF) === (incarnation & 0xFF))
        return a0;
      a0 = a0.Next;
    }
    return 0;
  }

  // $1DD96
  async function RemoveDLE(list, object, incarnation){
    let prev, dle;
    incarnation = u8(incarnation);
    if (!list.v)
      return;
    if (list.v.Object === object && incarnation === list.v.Incarnation) {
      await FreeDrawList(list.v.HeadDLE);
      prev = list.v.Next;
      list.v = prev;
    } else {
      prev = list.v;
      while ((dle = prev.Next)) {
        if (dle.Object === object && incarnation === dle.Incarnation) {
          await FreeDrawList(dle.HeadDLE);
          prev.Next = dle.Next;
          return;
        }
        prev = dle;
      }
    }
  }

  // $1DE42
  async function FreeDrawList(dle){
    let next;
    while (dle) {
      next = dle.Next;
      if (dle.HeadDLE)
        await FreeDrawList(dle.HeadDLE);
      dle = next;
    }
  }

  return { LockBlitter, UnlockBlitter, DrawBrush, NewDLE, FindDLE, RemoveDLE,
    FreeDrawList };
});
