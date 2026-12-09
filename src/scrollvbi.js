// src/scrollvbi.js - port of src/asm/scrollvbi.asm, the scroll step of the
// hospital and maze screens (CODE $17CEC-$17F34), _HospCopint, run once per
// vertical blank by HospVBIServer (hospvbi.js).
//
// When the main loop has finished a frame (FlipFlag set): FlipBitMaps;
// BPLCON1 = SXCount in both playfields; both plane tables move by SYOff,
// the drawn planes (CPlanes) become the shown ones (CPlanes1) and the
// screen hosp_copper describes shows them; DPlanes and DPlanes1 are
// exchanged; then the ScrollDir bits step SXCount/SXPos/LOff/StartTile
// across and SYCount/SYPos/UOff/SYOff down, clamped at the map edges, and
// ROff/DOff are recomputed. Always clears FlipFlag and VBIWait.
//
// Register code ported statement for statement (d0-d4 are locals; the
// comments keep the asm's step names). Word arithmetic is 16-bit (s16),
// long arithmetic 32-bit.
//
// @sync: HospCopint (interrupt code; calls only C.FlipBitMaps, @sync).
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - The routine patched the hospital copper list: BPLCON1 (the 0-15 pixel
//   delay of both playfields) and the five BPLxPTH/L (where each plane's
//   display starts). It now sets the fields of the screen description
//   hosp_copper (hospvbi.js) that those values decided: scrollX = 15 -
//   SXCount (the delay moved the picture right inside a window that starts
//   15 pixels into the fetch), buffer and scrollY = the shown buffer and
//   its first shown line.
// - CPlanes/CPlanes1 were five plane pointers each, TOP_MARGIN lines (plus
//   the vertical scroll) into the buffers; each is now one {bm, line}. The
//   per-plane loop does the same once: both move by SYOff bytes, which is
//   always whole lines (SYOff / ScrWidth), then exchange.
// - DPlanes/DPlanes1 (the blitter's target planes) are the drawn and shown
//   bitmaps; the exchange is the same.
// All the scroll arithmetic (SXCount, SXPos, LOff/LOffA, StartTile, SYCount,
// SYPos, SYOff in bytes, UOff/UOffA, ROff/DOff) is unchanged.
//
// BSS D_2AE1E-D_2AE23 (ScrollShiftX, ScrollShiftY, SYLimit) are commons
// initialised by vars.js.
import { C, G, cdiv, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('scrollvbi', () => {
  const SCROLL_RIGHT = 0, SCROLL_LEFT = 1, SCROLL_DOWN = 2, SCROLL_UP = 3;
  const COLUMN_PIXELS = 16, COLUMN_BYTES = 2;
  const FETCH_LEAD = 15;            // DIWSTRT $90 - first fetched pixel $81

  /* $17CEC: one vertical blank of the hospital/maze scroll. @sync */
  function HospCopint(){
    let d0, d1, d2, d3, d4;

    done: {
      if (!G.FlipFlag)
        break done;
      C.FlipBitMaps();                          // @sync, no await in an interrupt
      d4 = s16(G.ScrollYStep);
      G.ScrollShiftX = 0;
      G.ScrollShiftY = 0;
      /* BPLCON1 = SXCount << 4 | SXCount: both playfields delayed SXCount
       * pixels. The window starts FETCH_LEAD pixels into each fetched line
       * (DIWSTRT $90 - the fetch's first pixel $81), so the buffer pixel at
       * the window's left edge is FETCH_LEAD - SXCount */
      G.hosp_copper.scrollX = FETCH_LEAD - (G.SXCount & 15);
      /* rotate the plane pointers and show the planes just drawn: both
       * move by SYOff, the drawn ones (CPlanes) become the shown ones */
      d1 = G.SYOff | 0;
      G.CPlanes = {bm: G.CPlanes.bm, line: G.CPlanes.line + cdiv(d1, G.ScrWidth)};
      G.CPlanes1 = {bm: G.CPlanes1.bm, line: G.CPlanes1.line + cdiv(d1, G.ScrWidth)};
      d2 = G.CPlanes1;                          // the planes shown until now
      G.CPlanes1 = G.CPlanes;
      /* BPLxPTH/L = CPlanes1: the shown buffer, from that line */
      G.hosp_copper.buffer = G.CPlanes1.bm;
      G.hosp_copper.scrollY = G.CPlanes1.line;
      G.CPlanes = d2;
      /* swap the drawing buffers DPlanes1 and DPlanes */
      d1 = G.DPlanes1;
      G.DPlanes1 = G.DPlanes;
      G.DPlanes = d1;
      G.SYOff = 0;
      if (!G.ScrollDir)
        break done;
      d0 = s16(G.SXSpeed);
      d1 = s16(G.SYSpeed);
      /* view right */
      right: if (G.ScrollDir & (1 << SCROLL_RIGHT)){
        G.SXCount = s16(G.SXCount - d0);
        if (G.SXCount >= 0)
          break right;
        G.SXPos = s16(G.SXPos + 1);
        d2 = G.SXPos;
        if (u16(d2) === u16(G.TMapW)){
          G.SXPos = s16(G.SXPos - 1);           // right edge
          G.SXCount = 0;
          break right;
        }
        /* .right_step */
        G.SXCount = s16(G.SXCount + COLUMN_PIXELS);
        G.ScrollShiftX = -COLUMN_PIXELS;
        G.LOff = s16(G.LOff + COLUMN_BYTES);
        G.LOffA = (G.LOffA + COLUMN_BYTES) | 0;
        d2 = G.LOff;
        if (u16(d2) !== u16(G.TileW))
          break right;
        G.LOff = 0;
        G.LOffA = 0;
        d2 = s16(G.TMapH << 1);
        G.StartTile = (G.StartTile + d2) | 0;
      }
      /* .left: view left */
      left: if (G.ScrollDir & (1 << SCROLL_LEFT)){
        G.SXCount = s16(G.SXCount + d0);
        if (G.SXCount < COLUMN_PIXELS)
          break left;
        G.SXPos = s16(G.SXPos - 1);
        if (G.SXPos < 0){
          G.SXPos = 0;                          // left edge
          G.SXCount = COLUMN_PIXELS - 1;
          break left;
        }
        /* .left_step */
        G.SXCount = s16(G.SXCount - COLUMN_PIXELS);
        G.ScrollShiftX = COLUMN_PIXELS;
        G.LOff = s16(G.LOff - COLUMN_BYTES);
        G.LOffA = (G.LOffA - COLUMN_BYTES) | 0;
        if (G.LOff >= 0)
          break left;
        d2 = s16(G.TileW);                      // ext.l
        d2 = s16(d2 - COLUMN_BYTES);            // subq.w: low word only
        G.LOff = d2;
        G.LOffA = d2;
        d2 = s16(G.TMapH << 1);
        G.StartTile = (G.StartTile - d2) | 0;
      }
      /* .vert: d0 = SYSpeed lines in bytes, d2 = (step - SYSpeed) lines */
      d0 = u16(d1) * u16(s16(G.ScrWidth));      // mulu.w
      d2 = u16(s16(G.ScrWidth)) * u16(d4);      // mulu.w (d2 was ext.l ScrWidth)
      d2 = ((d2 & 0xFFFF0000) | u16(d2 - d0)) | 0;   // sub.w d0,d2: low word only
      /* view down */
      up: {
        if (!(G.ScrollDir & (1 << SCROLL_DOWN)))
          break up;
        G.SYOff = d0 | 0;
        G.SYCount = s16(G.SYCount + d1);
        if (d4 > G.SYCount)
          break up;
        G.SYPos = s16(G.SYPos + 1);
        d3 = G.SYPos;
        if (s16(d3) === s16(G.SYLimit)){
          G.SYOff = 0;                          // bottom edge
          G.SYPos = s16(G.SYPos - 1);
          G.SYCount = d4;
          G.SYCount = s16(G.SYCount - 1);
          break up;
        }
        /* .down_step */
        G.SYCount = s16(G.SYCount - d4);
        G.ScrollShiftY = d4;
        G.ScrollShiftY = s16(-G.ScrollShiftY);
        d2 = (-d2) | 0;
        G.SYOff = d2;
        G.UOff = s16(G.UOff + d4);
        d2 = ((d2 & 0xFFFF0000) | u16(G.UOff)) | 0;
        if (u16(d2) === u16(G.TileH)){
          G.UOffA = 0;
          G.UOff = 0;
          G.StartTile = (G.StartTile + 2) | 0;
          break up;
        }
        /* .down_row */
        d2 = u16(d2) * u16(G.STMapW);
        G.UOffA = d2 | 0;
      }
      /* .up: view up */
      clips: {
        if (!(G.ScrollDir & (1 << SCROLL_UP)))
          break clips;
        d0 = (-d0) | 0;
        G.SYOff = d0;
        G.SYCount = s16(G.SYCount - d1);
        if (G.SYCount >= 0)
          break clips;
        G.SYPos = s16(G.SYPos - 1);
        if (G.SYPos < 0){
          G.SYCount = 0;                        // top edge
          G.SYPos = 0;
          G.SYOff = 0;
          break clips;
        }
        /* .up_step */
        G.SYCount = s16(G.SYCount + d4);
        G.ScrollShiftY = d4;
        G.SYOff = d2 | 0;
        d2 = ((d2 & 0xFFFF0000) | u16(G.UOff)) | 0;
        d2 = ((d2 & 0xFFFF0000) | u16(d2 - d4)) | 0;
        if (s16(d2) < 0){
          d2 = ((d2 & 0xFFFF0000) | u16(G.TileH)) | 0;
          d2 = ((d2 & 0xFFFF0000) | u16(d2 - d4)) | 0;
          G.StartTile = (G.StartTile - 2) | 0;
        }
        /* .up_row */
        G.UOff = s16(d2);
        d2 = u16(d2) * u16(G.STMapW);
        G.UOffA = d2 | 0;
      }
      /* .clips: the part tiles at the right and bottom edges */
      G.ROff = 0;
      if (G.LOff){
        d0 = s16(G.TileW - G.LOff);
        G.ROff = d0;
      }
      G.DOff = 0;
      if (G.UOff){
        d0 = s16(G.TileH - G.UOff);
        G.DOff = d0;
      }
    }
    /* .done: release the main loop */
    G.FlipFlag = 0;
    G.VBIWait = 0;
  }

  return { HospCopint };
});
