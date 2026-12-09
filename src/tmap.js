// src/tmap.js - port of src/c/tmap.c (CODE $12988-$12A84), Cinemaware's
// TMAP.C: SetTMap, an #asm body that fills TMap with the 20x20 tiles of
// the view at (SXPos, SYPos) out of the (up to) four screens it straddles
// (ScreenMap -> TileScreens), column by column.
//
// @sync: SetTMap.
//
// TMap and TileScreens[] are Uint16Array (wio.js); the copy keeps the asm's
// register walk (a0..a3 sources, a5 destination), as word indexes.
import { G, cdiv, defineUnit, u16 } from "../runtime/core.js";

defineUnit('tmap', () => {
  const FULLMAPW = 60, SCREENW = 20, SCREENH = 20;
  // a pointer: a word array and an index; a NULL screen (never named by
  // ScreenMap; the Amiga would read low memory) reads zeros
  const NULLSCR = new Uint16Array(800);
  const pa = (p, nBytes) => ({ a: p || NULLSCR, i: nBytes >> 1 });
  function mvw(src, dst){                     // move.w (src)+,(dst)+
    dst.a[dst.i++] = src.a[src.i++] || 0;
  }

  // $12988 /* @sync */
  function SetTMap(){
    const sx = u16(G.SXPos), sy = u16(G.SYPos);
    const bx = cdiv(sx, SCREENW), rx = sx % SCREENW;
    const by = cdiv(sy, SCREENH), ry = sy % SCREENH;
    const d1 = u16(by * FULLMAPW + bx);              // index into ScreenMap
    const d2 = rx, d3 = ry;
    let d4 = u16(d2 * SCREENW);
    const d6 = u16(d4 << 1);                          // column rx, row 0
    d4 = u16((d4 + d3) << 1);                         // column rx, row ry
    const d5 = u16(d3 << 1);                          // column 0, row ry
    const ts = t => G.TileScreens[t];
    const a0 = pa(ts(G.ScreenMap[d1]), d4);           // upper left
    const a1 = pa(ts(G.ScreenMap[d1 + 1]), d5);       // upper right
    const a2 = pa(ts(G.ScreenMap[d1 + FULLMAPW]), d6);// lower left
    const a3 = pa(ts(G.ScreenMap[d1 + FULLMAPW + 1]), 0); // lower right
    const a5 = pa(G.TMap, 0);
    let c0 = SCREENW - d2 - 1, c1 = SCREENH - d3 - 1, c2 = d2 - 1, c3 = d3 - 1;
    let a6;
    // the 20-rx columns of the left-hand screens
    do {
      a6 = a0.i;
      for (let d4 = c1; d4 >= 0; d4--) mvw(a0, a5);
      a0.i = a6 + SCREENH;
      if (c3 >= 0){
        a6 = a2.i;
        for (let d4 = c3; d4 >= 0; d4--) mvw(a2, a5);
        a2.i = a6 + SCREENH;
      }
    } while (--c0 !== -1);
    // the rx columns of the right-hand screens
    if (c2 < 0) return;
    do {
      a6 = a1.i;
      for (let d4 = c1; d4 >= 0; d4--) mvw(a1, a5);
      a1.i = a6 + SCREENH;
      if (c3 >= 0){
        a6 = a3.i;
        for (let d4 = c3; d4 >= 0; d4--) mvw(a3, a5);
        a3.i = a6 + SCREENH;
      }
    } while (--c2 !== -1);
  }

  return { SetTMap };
});
