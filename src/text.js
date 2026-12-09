// src/text.js - port of src/c/text.c (CODE $04CB6-$051B6): the disk font,
// plain and centred strings, word-wrapped paragraphs and the boxed
// message at the bottom of the screen.
//
//   open_font      $04CB6  newnem.font into AniRastPort, JAM1
//   close_font     $04D46
//   DPrintLen      $04D76  len characters at (x, y) in pen, into OffBitMap
//   DPrint         $04DCA  the same for a whole string
//   DPrintCentred  $04E2E
//   FitLine        $04E84  how much fits between the margins
//   PrintPara      $04F0A  word-wrapped paragraph
//   ParaHeight     $04F5C
//   OutlineBox     $04F9E  JT_017 framed box
//   ScreenPrint    $05012  JT_018 the message box
//   MessageWait    $050CA  box in both buffers, wait for a click
//   SplitPages     $0510E  cut a speech into pages (writes NULs)
//   NextPage       $0518E  join the page back
//
// Owns DATA DiskfontBase and MyFont (set below). text_y, LineLen,
// LastMessage, text_width, SmallBox, text_attr, box_left, box_right,
// LeftMargin, RightMargin are commons in vars.js.
//
// @sync: FitLine, ParaHeight, SplitPages, NextPage (pure; they still use
// graphics' TextLength, which is synchronous).
//
// Port notes:
//  - A `char *` text is a C string pointer {buf, off} (core.js) or a JS
//    string literal; reading and stepping work on both. SplitPages and
//    NextPage write into the text, so they need a pointer.
//  - Engine: drawing went through graphics.library on AniRastPort (SetAPen,
//    Move, Text, RectFill, TextLength, SetFont, SetDrMd); those are E.gl's
//    same-named calls on the E.gfx bitmap. OpenLibrary("diskfont.library")
//    and OpenDiskFont: there is no library to open, DiskfontBase is just set
//    nonzero (it only guards close_font), and E.gl.OpenDiskFont loads
//    newnem from the original font files (E.gfx.font). CloseLibrary and
//    CloseFont have nothing to release.
//  - Aztec int is 16 bits; ScreenPrint's box arithmetic mixes int and
//    unsigned, so the (long) box coordinates are the unsigned 16-bit
//    results, as compiled.
import { C, E, G, defineUnit, padd, s16, u16, u32 } from "../runtime/core.js";

defineUnit('text', () => {
  const JAM1 = 0, FS_NORMAL = 0, FPF_NONE = 0, BACK_PEN = 0;
  const SCREEN_RIGHT = 319, LEFT_MARGIN = 19, RIGHT_MARGIN = 300;
  const SMALL_BOX_LEFT = 15, SMALL_BOX_RIGHT = 302, SMALL_LEFT_MARGIN = 22, SMALL_RIGHT_MARGIN = 295;
  const WIDE_LEFT_MARGIN = 4, WIDE_RIGHT_MARGIN = 313;
  const BOX_TOP_GAP = 3, BOX_BOTTOM_GAP = 1, FIRST_BASELINE = 6;
  const ORPHAN_LEN = 20;

  G.DiskfontBase = 0;		/* D_21FC6: diskfont.library, or 0 */
  G.MyFont = 0;			/* D_21FCA: the open disk font, or 0 */

  // C strings: a pointer {buf, off} or a JS string literal
  const chr = (p, i = 0) => typeof p === 'string' ? (i < p.length ? p.charCodeAt(i) & 0xFF : 0) : (p.buf[p.off + i] || 0);
  const strlen = s => { let n = 0; while (chr(s, n)) n++; return n; };
  const ptradd = (p, n) => typeof p === 'string' ? p.slice(n) : padd(p, n);
  const poke = (p, v) => { p.buf[p.off] = v; };

  // $04CB6
  async function open_font(name, size){
    G.box_left = 0;
    G.box_right = SCREEN_RIGHT;
    G.SmallBox = 0;
    G.LeftMargin = LEFT_MARGIN;
    G.RightMargin = RIGHT_MARGIN;
    await close_font();
    G.text_attr.ta_Name = name;
    G.text_attr.ta_YSize = u16(size);
    G.text_attr.ta_Style = FS_NORMAL;
    G.text_attr.ta_Flags = FPF_NONE;
    G.DiskfontBase = 1;			/* OpenLibrary("diskfont.library", 0L) */
    G.MyFont = E.gl.OpenDiskFont(G.text_attr);
    if (G.MyFont) {
      E.gl.SetFont(G.AniRastPort, G.MyFont);
      E.gl.SetDrMd(G.AniRastPort, JAM1);
      return 1;
    }
    return 0;
  }

  // $04D46
  async function close_font(){
    if (G.DiskfontBase) {
      /* CloseLibrary(DiskfontBase): nothing to close */
      G.DiskfontBase = 0;
    }
    if (G.MyFont) {
      E.gl.CloseFont(G.MyFont);
      G.MyFont = 0;
    }
  }

  // $04D76
  async function DPrintLen(text, x, y, pen, len){
    G.AniRastPort.BitMap = G.OffBitMap;
    E.gl.SetAPen(G.AniRastPort, pen);
    E.gl.Move(G.AniRastPort, x, y);
    E.gl.Text(G.AniRastPort, text, len);
  }

  // $04DCA
  async function DPrint(text, x, y, pen){
    let len;

    G.AniRastPort.BitMap = G.OffBitMap;
    E.gl.SetAPen(G.AniRastPort, pen);
    E.gl.Move(G.AniRastPort, x, y);
    len = strlen(text);
    E.gl.Text(G.AniRastPort, text, len);
  }

  // $04E2E
  async function DPrintCentred(text, x, y, pen){
    let len, width;

    len = strlen(text);
    width = u32(E.gl.TextLength(G.AniRastPort, text, len));
    x = s16(x - (width >>> 1));
    await DPrintLen(text, x, y, pen, len);
  }

  // $04E84
  /* @sync */
  function FitLine(text){
    let width, p;

    G.LineLen = 0;
    width = 0;
    p = 0;
    G.text_width = s16(G.RightMargin - G.LeftMargin);
    while (width < G.text_width && chr(text, p)) {
      width = s16(width + E.gl.TextLength(G.AniRastPort, ptradd(text, p), 1));
      G.LineLen = u32(G.LineLen + 1);
      p++;				/* (sic) *p++ */
    }
    if (width >= G.text_width) {
      while (chr(text, G.LineLen) !== 0x20 && G.LineLen)
        G.LineLen = u32(G.LineLen - 1);
      return 1;
    }
    return 0;
  }

  // $04F0A
  async function PrintPara(text, pen){
    let more;

    more = 1;
    while (more) {
      more = FitLine(text);
      await DPrintLen(text, G.LeftMargin, G.text_y, pen, G.LineLen);
      text = ptradd(text, G.LineLen + 1);
      G.text_y = s16(G.text_y + G.text_attr.ta_YSize);
    }
  }

  // $04F5C
  /* @sync */
  function ParaHeight(text){
    let height, more;

    height = 1;
    more = 1;
    while (more) {
      more = FitLine(text);
      height = s16(height + G.text_attr.ta_YSize);
      text = ptradd(text, G.LineLen + 1);
    }
    return s16(height + 1);
  }

  // $04F9E
  async function OutlineBox(pen, x1, y1, x2, y2){
    G.AniRastPort.BitMap = G.OffBitMap;
    E.gl.SetAPen(G.AniRastPort, pen);
    E.gl.RectFill(G.AniRastPort, x1, y1, x2, y2);
    E.gl.SetAPen(G.AniRastPort, BACK_PEN);
    E.gl.RectFill(G.AniRastPort, x1 + 1, y1 + 1, x2 - 1, y2 - 1);
  }

  // $05012
  async function ScreenPrint(text, pen){
    let height, old_left, old_right;

    height = u16(ParaHeight(text));
    old_left = G.LeftMargin;
    old_right = G.RightMargin;
    if (G.SmallBox) {
      G.box_right = SMALL_BOX_RIGHT;
      G.LeftMargin = SMALL_LEFT_MARGIN;
      G.RightMargin = SMALL_RIGHT_MARGIN;
      G.box_left = SMALL_BOX_LEFT;
    }
    await OutlineBox(u16(pen), G.box_left,
        u16(G.AniHeight - BOX_TOP_GAP - height),
        G.box_right, u16(G.AniHeight - BOX_BOTTOM_GAP));
    G.text_y = s16(G.AniHeight + FIRST_BASELINE - height);
    await PrintPara(text, pen);
    G.LeftMargin = old_left;
    G.RightMargin = old_right;
    G.LastMessage = text;
    G.box_left = 0;
    G.box_right = SCREEN_RIGHT;
  }

  // $050CA
  async function MessageWait(text, pen){
    G.LeftMargin = WIDE_LEFT_MARGIN;
    G.RightMargin = WIDE_RIGHT_MARGIN;
    await ScreenPrint(text, pen);
    await C.FlipAniDisplay();
    await ScreenPrint(text, pen);
    await C.WaitButton();
    G.LeftMargin = LEFT_MARGIN;
    G.RightMargin = RIGHT_MARGIN;
  }

  // $0510E
  /* @sync */
  function SplitPages(text, per_page){
    let count, pages, prev_break;

    count = 0;
    pages = 1;
    prev_break = 0;
    while (FitLine(text)) {
      prev_break = text;
      text = ptradd(text, G.LineLen);
      count++;
      if (count === per_page) {
        poke(text, 0);		/* *text++ = 0 */
        text = ptradd(text, 1);
        count = 0;
        pages++;
      }
    }
    if (G.LineLen < ORPHAN_LEN && !count && prev_break) {
      text = ptradd(text, -1);
      poke(text, 0x20);		/* *--text = ' ' */
      poke(prev_break, 0);
    }
    return pages;
  }

  // $0518E
  /* @sync */
  function NextPage(s){
    s = ptradd(s, strlen(s));
    poke(s, 0x20);			/* *s++ = ' ' */
    return ptradd(s, 1);
  }

  return {open_font, close_font, DPrintLen, DPrint, DPrintCentred, FitLine, PrintPara,
    ParaHeight, OutlineBox, ScreenPrint, MessageWait, SplitPages, NextPage};
});
