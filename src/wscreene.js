// src/wscreene.js - port of src/c/wscreene.c (CODE $10BEC-$10D18),
// Cinemaware's WSCREENE.C: InitWScreen / FreeWScreen. The war game borrows
// the game's two screen bitmaps (OffBitMap drawn, OnBitMap shown) as its
// double buffer: their plane pointers go to DPlanes / DPlanes1, both are
// re-read with 40-byte rows, five cleared chip planes become BackPlanes
// (the clean background) and BckBckPlanes; the scroll state shared with
// the VBI (wcopint.js) is reset.
//
// Owns BSS D_2A556 (OffBKup), D_2A55A (OnBKup).
//
// @sync: none.
//
// ENGINE.md v2: OnBitMap / OffBitMap are indexed bitmaps (view.c); the
// war game draws into them in a 320 x 200 frame. Their planes were re-read
// with 40-byte rows (BytesPerRow 42 -> 40); an indexed bitmap needs no such
// trick, so BytesPerRow is still set and restored (other code reads it) but
// changes nothing. DPlanes / DPlanes1 are the drawing / shown bitmaps
// themselves (no per-plane pointers), BackPlanes the clean background, a
// 320 x 200 E.gfx bitmap (BckBckPlanes keeps the same reference, as the C
// kept the pointers twice).
import { E, G, defineUnit } from "../runtime/core.js";

defineUnit('wscreene', () => {
  const SWIDTH = 320, SHEIGHT = 200;
  const FULL_BYTES_PER_ROW = 42;

  G.OffBKup = 0; G.OnBKup = 0;

  // $10BEC
  async function InitWScreen(){
    G.SetTMFlag = 0;
    G.SXCount = 15;
    G.SYCount = 0;
    G.SYOff = 0;
    G.SXSpeed = 3;
    G.SYSpeed = 2;
    G.FlipFlag = 0;
    G.OldJDir = 1;
    G.TileBitMap = 0;
    G.ScrWidth = SWIDTH / 8;
    G.ScrHeight = SHEIGHT;
    G.OffBKup = G.OffBitMap;
    G.OnBKup = G.OnBitMap;
    // for each of the 5 planes: DPlanes[i] = OffBitMap->Planes[i], DPlanes1[i]
    // = OnBitMap->Planes[i], BackPlanes[i] = BckBckPlanes[i] = AllocMem(8000, CHIP|CLEAR)
    G.DPlanes = G.OffBitMap;
    G.DPlanes1 = G.OnBitMap;
    G.BackPlanes = G.BckBckPlanes = E.gfx.bitmap(SWIDTH, SHEIGHT);
    G.OffBitMap.BytesPerRow = SWIDTH / 8;
    G.OnBitMap.BytesPerRow = SWIDTH / 8;
    return 1;
  }

  // $10CCA
  async function FreeWScreen(){
    G.OffBitMap.BytesPerRow = FULL_BYTES_PER_ROW;
    G.OnBitMap.BytesPerRow = FULL_BYTES_PER_ROW;
    G.BckBckPlanes = G.BackPlanes = 0;   // FreeMem of the 5 background planes
    G.OffBitMap = G.OffBKup;
    G.OnBitMap = G.OnBKup;
  }

  return { InitWScreen, FreeWScreen };
});
