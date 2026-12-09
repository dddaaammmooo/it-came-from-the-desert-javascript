// src/wtext.js - port of src/c/wtext.c (CODE $16EF6-$17210), Cinemaware's
// WTEXT.C: text on the war game's bar panel (InitWRP, WText, WTextInBox),
// the page-flip helpers (FlipBitMaps, FlipWScreen, ScrollToEnd) and the
// narrative box over the play field (WTextBox).
//
// Owns BSS D_2ADBA-D_2ADE1 (WBitMap). WRP is rbar.c's (D_2AD36).
//
// @sync: FlipBitMaps (the VBI server WCopint calls it).
//
// ENGINE.md v2: WBitMap "borrowed the bar's planes" (Planes[i] =
// RBarPlanes[i]); natively it is the bar bitmap itself, with the BitMap
// fields InitWRP sets (BytesPerRow 40, Rows, Depth). WRP is a RastPort for
// E.gl (graphics.library's InitRastPort / SetFont / SetDrMd / SetAPen /
// Move / Text / RectFill over E.gfx). OnBitMap / OffBitMap / DPlanes are
// bitmaps, compared by reference.
//
// Not ported literally:
//  - FlipWScreen's busy wait `while (FlipFlag);` waits a frame per pass.
//  - WTextInBox cuts the string by writing NUL over each '\n'; JS strings
//    are immutable, so the lines are cut with slice (same output).
import { C, E, G, cstr, defineUnit, jstr } from "../runtime/core.js";

defineUnit('wtext', () => {
  const JAM1 = 0, WBYTESPERROW = 40, NARROWSHIFT = 3;
  const BOXRIGHTGAP = 34, BOXBOTGAP = 4, BOXTEXTX = 13, BOXTEXTY = 10, BOXLINEH = 8;
  const SCROLL_RIGHT = 1, SCROLL_UP = 8;
  const MINTERM = 0xCA, PLANES0TO4 = 0xCCC43210, MSGRAISE = 10;

  // BSS: the bar panel's BitMap (InitWRP points it at the bar)
  G.WBitMap = 0;

  const { SetAPen, Move, RectFill, Text } = {
    SetAPen: (rp, p) => E.gl.SetAPen(rp, p), Move: (rp, x, y) => E.gl.Move(rp, x, y),
    RectFill: (rp, a, b, c, d) => E.gl.RectFill(rp, a, b, c, d), Text: (rp, s, n) => E.gl.Text(rp, s, n),
  };

  // $16EF6
  async function InitWRP(){
    if (!G.WRP) G.WRP = {};
    E.gl.InitRastPort(G.WRP);
    // WBitMap.Planes[i] = RBarPlanes[i]: the bar bitmap itself
    G.WBitMap = G.RBarPlanes;
    G.WBitMap.BytesPerRow = WBYTESPERROW;
    G.WBitMap.Rows = G.RBar.Rows;
    G.WBitMap.Depth = G.RBar.Depth;
    G.WRP.BitMap = G.WBitMap;
    E.gl.SetFont(G.WRP, G.MyFont);
    E.gl.SetDrMd(G.WRP, JAM1);
  }

  // $16F72
  async function WText(str, x, y, color){
    let len;
    len = jstr(typeof str === 'string' ? cstr(str) : str).length;   // strlen
    if (len < 2)
      x += NARROWSHIFT;
    SetAPen(G.WRP, color);
    Move(G.WRP, x, y);
    Text(G.WRP, str, len);
  }

  // $16FDA
  async function WTextInBox(str, color){
    let tmp, w, h, y, p;
    w = G.WBitMap.BytesPerRow << 3;
    h = G.WBitMap.Rows;
    SetAPen(G.WRP, color);
    RectFill(G.WRP, 0, 0, w, h);
    SetAPen(G.WRP, 0);
    RectFill(G.WRP, 1, 1, w - BOXRIGHTGAP, h - BOXBOTGAP);
    y = BOXTEXTY;
    tmp = 0; p = 0;
    while (p < str.length){          // while (*str++)
      p++;
      if (str[p] === '\n'){
        await WText(str.slice(tmp, p), BOXTEXTX, y, color);
        tmp = p + 1;
        y += BOXLINEH;
      }
    }
    await WText(str.slice(tmp), BOXTEXTX, y, color);
  }

  // $170C4 /* @sync */
  function FlipBitMaps(){
    const tmpBMap = G.OffBitMap;
    G.OffBitMap = G.OnBitMap;
    G.OnBitMap = tmpBMap;
  }

  // $170DE
  async function FlipWScreen(){
    G.FlipFlag = 1;
    while (G.FlipFlag)
      await E.clock.nextFrame();
  }

  // $170F4
  async function ScrollToEnd(){
    while (G.SXCount || G.SYCount){
      G.ScrollDir = 0;
      if (G.SXCount){ G.ScrollDir |= SCROLL_RIGHT; G.SXSpeed = 1; }
      else G.SXSpeed = 0;
      if (G.SYCount){ G.ScrollDir |= SCROLL_UP; G.SYSpeed = 1; }
      else G.SYSpeed = 0;
      await FlipWScreen();
    }
    G.SYSpeed = 0;
    G.SXSpeed = 0;
  }

  // $17148
  async function WTextBox(str, color, flag){
    let oldOff, oldOn, src, dst;
    oldOff = G.OffBitMap;
    oldOn = G.OnBitMap;
    if (G.OnBitMap === G.DPlanes){                  // OnBitMap->Planes[0] == DPlanes[0]
      src = G.OffBitMap;
      dst = G.OnBitMap;
    } else {
      dst = G.OffBitMap;
      src = G.OnBitMap;
    }
    await C.BlitDraw(src, 0, 0, dst, 0, 0, src.BytesPerRow << 3, src.Rows,
      MINTERM, PLANES0TO4, 0, 0);
    await ScrollToEnd();
    G.AniHeight -= MSGRAISE;
    G.SmallBox = flag;
    await C.ScreenPrint(str, color);
    await FlipWScreen();
    await C.ScreenPrint(str, color);
    await FlipWScreen();
    await C.WaitButton();
    G.SmallBox = 0;
    G.AniHeight += MSGRAISE;
    G.OffBitMap = oldOff;
    G.OnBitMap = oldOn;
  }

  return { InitWRP, WText, WTextInBox, FlipBitMaps, FlipWScreen, ScrollToEnd, WTextBox };
});
