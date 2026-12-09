// src/wcoplist.js - port of src/c/wcoplist.c (CODE $11F3E-$12132),
// Cinemaware's WCOPLIST.C: the war game's own display.
//   ReadKeyboard   #asm poll of the last keyboard byte (never called in dshell)
//   WNewCopList    install the battle display in place of the system View
//   WInitBPlanes   CPlanes/CPlanes1 = DPlanes/DPlanes1 + 10 lines; the shown
//                  buffer and the bar into the display
//   WInitColors    OffCMap into the display's palette
//   WCleanCopList  give the screen back to the system View
//
// WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW (ENGINE.md v2)
// The original built a copper list (WCLIns copied to chip RAM as WCL) and
// put it in OnView's place. What that list made the monitor show is now an
// E.screen description, G.WCL, shown once by WNewCopList and then updated
// in place (E.screen keeps the object: field changes show from the frame
// they are made in, as patching the list did):
//   x, y = 47, 16    the window DIWSTRT $2C90 (column $90, line $2C) in the
//                    PAL area that starts at column $61, line $1C
//   width, height    288 x 180: DIWSTOP $E0B0 (to column $1B0, line $E0)
//   buffer, scrollY  the shown buffer and its first line: the BPLxPT moves
//                    held CPlanes = DPlanes + 400 bytes (10 lines of 40)
//                    plus the vertical scroll (wcopint.c)
//   scrollX          15 - SXCount: the fetch (DDFSTRT $38) starts 15 pixels
//                    left of the window and BPLCON1 = SXCount * $11 delays
//                    the picture by SXCount, so buffer column 15 - SXCount
//                    is at the window's left edge (BPLCON1 $FF: column 0)
//   palette          COLOR00-COLOR31, black until WInitColors (OffCMap)
//   splits[0]        the weapon / plane bar: from window line $E0 - $2C =
//                    180 (hidden: past the window) or $CA - $2C = 158 (rbar.c
//                    shows it) the bar bitmap RBarPlanes from its first line,
//                    unscrolled (BPLCON1 $FF), with the same 32 colours (the
//                    list set the palette once, at the top)
// The lines above the window ($1B-$2B) and below $E0 show the border.
//
// Owns BSS D_2A85A-D_2A8A1 (WCL, CPlanes, CPlanes1, WaitVBI, OldCL, OldMC,
// RBarPlanes). WCLIns (DATA D_24A90-D_24BA5) is the template above.
//
// @sync: ReadKeyboard.
import { E, G, defineUnit } from "../runtime/core.js";

defineUnit('wcoplist', () => {
  const NCOLORS = 32, PLANE_SKIP = 400, ROWBYTES = 40;
  const PAL_H0 = 0x61, PAL_V0 = 0x1C;            // the PAL area's origin
  const DIW_H = 0x90, DIW_V = 0x2C, DIW_W = 288, DIW_BOTTOM = 0xE0;
  const BAR_HIDDEN = 0xE0;                       // the bar's line in WCLIns

  G.WCL = 0;
  G.CPlanes = { bm: 0, y: 0 };
  G.CPlanes1 = { bm: 0, y: 0 };
  G.WaitVBI = 0; G.OldCL = 0; G.OldMC = 0;
  G.RBarPlanes = 0;                              // the bar's bitmap (rbar.c)

  // $11F3E /* @sync */  KeyDir 1 for a release, KeyVal the raw key code
  function ReadKeyboard(){
    G.KeyDir = 0;
    const k = E.input.lastKey | 0;                 // CIA-A SDR, decoded: raw code, bit 7 = up
    if (k & 0x80) G.KeyDir = 1;
    G.KeyVal = k & 0x7F;
  }

  // $11F64
  async function WNewCopList(){
    G.WaitVBI = 0;
    // WCL = AllocMem + copy of WCLIns: the description, all black
    const palette = new Uint16Array(NCOLORS);
    G.WCL = {
      x: DIW_H - PAL_H0, y: DIW_V - PAL_V0, width: DIW_W, height: DIW_BOTTOM - DIW_V,
      buffer: 0, scrollX: 0, scrollY: 0, palette,
      splits: [{ line: BAR_HIDDEN - DIW_V, buffer: 0, scrollX: 0, scrollY: 0, palette }],
    };
    // OnView's list saved (OldCL / OldMC) and replaced
    G.OldCL = E.screen.current || 0;
    G.OldMC = 0;
    await WInitBPlanes();
    E.screen.show(G.WCL);                        // LoadView(OnView)
  }

  // $1200C
  async function WInitBPlanes(){
    G.CPlanes = { bm: G.DPlanes, y: PLANE_SKIP / ROWBYTES };
    G.CPlanes1 = { bm: G.DPlanes1, y: PLANE_SKIP / ROWBYTES };
    // the #asm: CPlanes into the play-field pointers, RBarPlanes into the bar's
    G.WCL.buffer = G.CPlanes.bm;
    G.WCL.scrollY = G.CPlanes.y;
    G.WCL.splits[0].buffer = G.RBarPlanes;
  }

  // $120B4
  async function WInitColors(){
    let color;
    for (color = 0; color < NCOLORS; color++)
      G.WCL.palette[color] = G.OffCMap[color];
  }

  // $120F4
  async function WCleanCopList(){
    // the View's own list back, LoadView(OnView), FreeMem(WCL)
    E.screen.show(G.OldCL || null);
    G.WCL = 0;
  }

  return { ReadKeyboard, WNewCopList, WInitColors, WCleanCopList };
});
