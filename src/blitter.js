// src/blitter.js - port of src/c/blitter.c (CODE $11094-$11BF0), Cinemaware's
// BLITTER.C: the scrolling scenes' drawing routines (war game, hospital,
// maze, car, weapon bar). ENGINE.md v2: native drawing on indexed bitmaps.
//
// WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW
// Every function but InitBlitTile and FreeBlitter was a LINK frame around
// an #asm body that programmed the blitter, plane by plane:
//  - shapes (BlitBMap, BlitClip): a cookie cut, D = mask ? shape : screen,
//    for each of the shape's Depth planes; a plane whose SrcDstMap nibble
//    is 8 or more is solid (ONES: set under the mask, ZERO: clear). Now: one
//    pass on colour indices, d = (s & pm) | (d & ~pm) under the mask with
//    pm = (1 << Depth) - 1 (planes above Depth keep the screen's bits); the
//    solid planes are already in the shape's pixels (decoded at load).
//  - silhouettes (BlitClipShad, BlitShadow): every mask pixel set to color
//    in all 5 planes.
//  - tiles (BlitTileMap, BlitOneTile, BlitNewMap, BlitBackTiles): plain
//    copies of 16 x 10 (war) or TileW x TileH (hospital, maze) cells of the
//    tile sheet; BlitNewMap's shifted copy of the whole background (one
//    word / one tile row) is a rectangle copy.
// The loops, their order and every decision (clipping tests, which edge to
// draw, the bookkeeping of OldSX/OldSY, NTOff, TOff...) are kept. Offsets
// that the asm kept as bytes in a plane (TileOffs, StartTile, LOffA, UOffA,
// the destination pointer of BlitBackTiles) keep their C values and are
// turned into pixel positions where a copy is made: byte offset o in a
// plane of b bytes a row = pixel (8 * (o % b), o / b), bit 0 ignored as the
// blitter did.
//
// Drawing charges no E.clock time here: the scene loops (wgamer.c's WGame,
// hosp.c, maze.c, car.c) charge their measured cost models, which include
// the blits.
//
// Clipping differences (invisible): BlitClip's left part-word blit on the
// Amiga also wrote the clipped-off columns into x 304-319 of the row above,
// and a right-clipped blit lost its last on-screen word to the last-word
// mask; both are outside the war window (x 15-302) and the hospital/maze
// windows, so here pixels outside the 320 x 200 screen are simply not drawn.
//
// Owns BSS D_2A83E-D_2A847: BlitSize, TPerCol, TCols, TOff.
//
// @sync: all but InitBlitTile and FreeBlitter (pure drawing).
import { G, cdiv, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('blitter', () => {
  const WBPR = 40, TROW = 400, TCOL = 40;

  G.BlitSize = 0; G.TPerCol = 0; G.TCols = 0; G.TOff = 0;

  // ---- indexed-bitmap helpers ----
  const bw = bm => bm.w;
  // copy a w x h rectangle of colour indices, clipped to both bitmaps
  function copyRect(src, sx, sy, dst, dx, dy, w, h){
    for (let r = 0; r < h; r++){
      const ys = sy + r, yd = dy + r;
      if (ys < 0 || ys >= src.h || yd < 0 || yd >= dst.h) continue;
      const so = ys * bw(src), dof = yd * bw(dst);
      for (let c = 0; c < w; c++){
        const xs = sx + c, xd = dx + c;
        if (xs < 0 || xs >= src.w || xd < 0 || xd >= dst.w) continue;
        dst.pix[dof + xd] = src.pix[so + xs];
      }
    }
  }
  // a shape (cookie cut through its mask) or its silhouette (color >= 0),
  // rows r0..r1-1 of the shape at (x, y), clipped to x < xmax, y < ymax
  function drawShape(src, x, y, dst, r0, r1, xmax, ymax, color){
    const pm = ((1 << (src.Depth & 0xFF)) - 1) & 0xFF;
    const sw = Math.min(src.w, (u16(src.BytesPerRow) << 3));
    for (let r = r0; r < r1; r++){
      const yd = y + r - r0;
      if (yd < 0 || yd >= ymax || yd >= dst.h) continue;
      const so = r * src.w, dof = yd * dst.w;
      for (let c = 0; c < sw; c++){
        const xd = x + c;
        if (xd < 0 || xd >= xmax || xd >= dst.w) continue;
        if (!src.mask[so + c]) continue;
        if (color >= 0) dst.pix[dof + xd] = color & 31;
        else dst.pix[dof + xd] = (src.pix[so + c] & pm) | (dst.pix[dof + xd] & ~pm);
      }
    }
  }
  // a byte offset in a plane of bpr bytes a row -> pixel position
  const offXY = (o, bpr) => { o &= ~1; return [(o % bpr) * 8, Math.floor(o / bpr)]; };

  // $11094
  async function InitBlitTile(w, h, tmw){
    w = u16(w); h = u16(h);
    G.OldSX = G.SXPos;
    G.OldSY = G.SYPos;
    G.LOff = G.LOffA = G.ROff = 0;
    G.StartTile = G.DOff = G.UOffA = G.UOff = 0;
    G.NTOff = w;
    // DMACON = DMAF_SETCLR | DMAF_BLITHOG: blitter priority; nothing to do natively
    G.BlitSize = u16((h << 6) | (w >> 1));
    let d0 = u16(cdiv(u16(G.ScrHeight), h) - 1);
    G.TPerCol = d0;
    G.TOff = s16((u16(G.TMapH) - d0 - 1) << 1);
    d0 = u16(cdiv(u16(G.ScrWidth), w) - 1);
    G.TCols = d0;
    G.TMapW = u16(G.TMapW - G.TCols * (w >> 1));
  }

  // $11130 /* @sync */  unclipped, into the bitmap dst (ScrWidth-byte rows)
  function BlitBMap(x, y, srcbmap, dst){
    drawShape(srcbmap, x, y, dst, 0, srcbmap.Rows, dst.w, dst.h, -1);
  }

  // BlitClip's clipping (the asm's tests, in order): null when wholly off,
  // else the rows to draw and the position
  function clip(x, y, a0){
    x = s16(x); y = s16(y);
    const bpr = u16(a0.BytesPerRow), rows = u16(a0.Rows);
    if (y > 199) return null;
    const bottom = s16(y + rows);
    if (bottom <= 0) return null;
    let r0 = 0, r1 = rows;
    if (!(bottom < s16(G.ScrHeight))) r1 = rows - (bottom - s16(G.ScrHeight));   // bottom cut only
    else if (y < 0){ r0 = -y; y = 0; }
    if (x < 0){
      if ((((-x) & 0xFFFF) >> 4) << 1 >= bpr) return null;
    } else if (x > 319) return null;
    return { x, y, r0, r1 };
  }

  // $11208 /* @sync */  clipped, into DPlanes
  function BlitClip(x, y, srcbmap){
    const c = clip(x, y, srcbmap);
    if (!c) return;
    drawShape(srcbmap, c.x, c.y, G.DPlanes, c.r0, c.r1, u16(G.ScrWidth) << 3, u16(G.ScrHeight), -1);
  }

  // $113A0 /* @sync */
  function BlitClipShad(x, y, srcbmap, color){
    const c = clip(x, y, srcbmap);
    if (!c) return;
    drawShape(srcbmap, c.x, c.y, G.DPlanes, c.r0, c.r1, u16(G.ScrWidth) << 3, u16(G.ScrHeight), color & 31);
  }

  // $11512 /* @sync */  hospital / maze: the map with part tiles at the edges
  function BlitBackTiles(){
    const sheet = G.STPlanes[0], scr = u16(G.ScrWidth), stw = u16(G.STMapW);
    const tmap = G.TMap, toffs = G.TileOffs;
    // (the asm repeats all of this for planes 4..0 with BPCount; one pass here)
    G.BPCount = 0;
    let d5 = ((G.NTOff & 0xFFFF0000) | u16(G.NTOff - G.LOff)) | 0;
    let a2 = 0;                                     // destination byte offset
    let a0 = (G.StartTile | 0) >> 1;                // TMap index
    let d7 = s16(G.TCols);
    if (G.LOff) d7 = s16(d7 + 1);
    let d4 = 2;                                     // left column flag
    do {
      let d2 = G.TOff | 0;
      let d6 = s16(G.TPerCol);
      if (G.UOff){ d6 = s16(d6 + 1); d2 = (d2 - 2) | 0; }
      let dpt = a2;                                 // BLTDPT, set once per column
      d4 |= 4;                                      // top tile flag
      do {
        const d0e = u16(tmap[a0++]);
        let src = u16(toffs[s16(d0e) >> 1]);
        let d1 = u16(G.TileW), d3 = u16(G.TileH);
        if (d4 & 2){ d1 = u16(d1 - G.LOff); src += G.LOffA | 0; }
        if (d4 & 4){ d4 &= ~4; d3 = u16(d3 - G.UOff); src += G.UOffA | 0; }
        if (d6 === 0) d3 = u16(d3 - G.DOff);
        if (d7 === 0) d1 = u16(d1 - G.ROff);
        const words = (d1 >> 1) || 64, rows = d3 || 1024;
        const [sx, sy] = offXY(src, stw), [dx, dy] = offXY(dpt, scr);
        copyRect(sheet, sx, sy, G.DPlanes, dx, dy, words * 16, rows);
        dpt += rows * scr;                          // D left below the tile
        d6 = s16(d6 - 1);
      } while (d6 !== -1);
      d4 &= ~2;
      a2 += d5;
      d5 = G.NTOff | 0;
      a0 += d2 >> 1;
      d7 = s16(d7 - 1);
    } while (d7 !== -1);
    G.BPCount = -1;
  }

  // $11626 /* @sync */  unclipped silhouette (the plane's shadow), 40-byte rows
  function BlitShadow(x, y, srcbmap, color){
    drawShape(srcbmap, s16(x), s16(y), G.DPlanes, 0, srcbmap.Rows, WBPR << 3, G.DPlanes.h, color & 31);
  }

  // $116E6 /* @sync */  BackPlanes -> DPlanes, 320 x 200
  function BlitScreen(){
    copyRect(G.BackPlanes, 0, 0, G.DPlanes, 0, 0, 320, 200);
  }

  // war-game tile: TMap entry (tile * 2) -> its cell of the sheet, to (x, y)
  function warTile(entry, dst, x, y){
    const [sx, sy] = offXY(u16(G.TileOffs[s16(u16(entry)) >> 1]), u16(G.STMapW));
    copyRect(G.STPlanes[0], sx, sy, dst, x, y, u16(G.TileW) * 16, u16(G.TileH));
  }

  // $11748 /* @sync */  the whole screen of tiles into BackPlanes
  function BlitTileMap(){
    let a0 = 0;
    for (let col = 0; col <= s16(G.TCols); col++)
      for (let row = 0; row <= s16(G.TPerCol); row++)
        warTile(G.TMap[a0++], G.BackPlanes, col * u16(G.TileW) * 16, row * u16(G.TileH));
  }

  // $117F8 /* @sync */  tile number tile into BackPlanes at screen (x, y)
  function BlitOneTile(x, y, tile){
    x = s16(x); y = s16(y);
    if (x < 0 || x > 304 || y < 0 || y > 190) return;
    // dest = (y / 10) * TROW + x / 8 bytes: tile row, and the word holding x
    const d1 = s16(u16(u16(cdiv(u16(y), 10)) * TROW + (u16(x) >> 3)));
    const [dx, dy] = offXY(d1, WBPR);
    warTile(u16(tile) << 1, G.BackPlanes, dx, dy);
  }

  // $118D4 /* @sync */  scroll by one tile into DPlanes, draw the new edge,
  // copy back to BackPlanes
  function BlitNewMap(){
    let words = 20, rows = 200, d2 = 0, d3 = 0;
    if (u16(G.OldSX) !== u16(G.SXPos)){
      if (s16(G.OldSX) < s16(G.SXPos)) d2 = 2;      // moved right: read one word on
      else d3 = 2;                                  // moved left: write one word on
      words = 19;
    }
    if (u16(G.OldSY) !== u16(G.SYPos)){
      if (s16(G.OldSY) < s16(G.SYPos)) d2 += TROW;  // moved down
      else d3 += TROW;                              // moved up
      rows = 190;
    }
    const [sx, sy] = offXY(d2, WBPR), [dx, dy] = offXY(d3, WBPR);
    copyRect(G.BackPlanes, sx, sy, G.DPlanes, dx, dy, words * 16, rows);
    if (d2 & 2) blitr();
    if (d3 & 2) blitl();
    if (d2 >= TROW) blitb();
    if (d3 >= TROW) blitt();
    G.OldSX = G.SXPos;
    G.OldSY = G.SYPos;
    copyRect(G.DPlanes, 0, 0, G.BackPlanes, 0, 0, 320, 200);
  }
  // the four edges (into DPlanes)
  function blitl(){                                  // TMap column 0, left edge
    for (let r = 0, a0 = 0; r <= s16(G.TPerCol); r++)
      warTile(G.TMap[a0++], G.DPlanes, 0, r * u16(G.TileH));
  }
  function blitr(){                                  // TMap column 19, x 304
    for (let r = 0, a0 = 19 * TCOL >> 1; r <= s16(G.TPerCol); r++)
      warTile(G.TMap[a0++], G.DPlanes, (WBPR - 2) * 8, r * u16(G.TileH));
  }
  function blitt(){                                  // first tile of each column
    for (let c = 0, a0 = 0; c <= s16(G.TCols); c++, a0 += TCOL >> 1)
      warTile(G.TMap[a0], G.DPlanes, c * u16(G.TileW) * 16, 0);
  }
  function blitb(){                                  // tile 19 of each column, y 190
    for (let c = 0, a0 = 19; c <= s16(G.TCols); c++, a0 += TCOL >> 1)
      warTile(G.TMap[a0], G.DPlanes, c * u16(G.TileW) * 16, 19 * TROW / WBPR);
  }

  // $11B90 /* @sync */  clear a bitmap (car.c's road)
  function ClearBMap(bitmap){
    const w = Math.min(bitmap.w, u16(bitmap.BytesPerRow) << 3), h = Math.min(bitmap.h, u16(bitmap.Rows));
    for (let y = 0; y < h; y++) bitmap.pix.fill(0, y * bitmap.w, y * bitmap.w + w);
  }

  // $11BE0  (DMACON = DMAF_BLITHOG: blitter priority off; nothing to do natively)
  async function FreeBlitter(){}

  return { InitBlitTile, BlitBMap, BlitClip, BlitClipShad, BlitBackTiles, BlitShadow,
    BlitScreen, BlitTileMap, BlitOneTile, BlitNewMap, ClearBMap, FreeBlitter };
});
