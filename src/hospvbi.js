// src/hospvbi.js - port of src/c/hospvbi.c, the hospital's (and maze's)
// display and its "HospVBI" vertical-blank interrupt (CODE $17F34-$1819A,
// JT_066-JT_069).
//
// HospNewCopList puts the hospital/maze screen up (all colours black) and
// starts HospVBI; HospInitBPlanes points the display at the top of the
// buffers (after every jump of the scroll position); HospInitColors copies
// OffCMap into its colours; HospCleanCopList stops the server and puts the
// game's own screen back. HospVBIServer runs scrollvbi.js's HospCopint every
// vertical blank.
//
// @sync: HospVBIServer (a per-frame task), HospInitBPlanes, HospInitColors.
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - DATA D_24EB2-D_24F97 was a copper-list template (WCOPLIST.C's WCLIns
//   less the weapon bar) that HospNewCopList copied into chip memory as
//   hosp_copper and grafted onto OnView. hosp_copper is now the E.screen
//   description of the screen that list made, kept and updated in place:
//     x, y = 47, 16, width 288, height 180: DIWSTRT $2C90 / DIWSTOP $E0B0,
//       a 288 x 180 window from beam position ($90, $2C), in the canvas
//       whose top left is ($61, $1C) (five planes on from line $1D to $E5
//       lie outside it, so they need no split);
//     buffer, scrollY: the bitmap and first line BPL1PT..BPL5PT pointed at
//       (CPlanes1: TOP_MARGIN lines into the buffer, plus the scroll);
//     scrollX: 15 - the BPLCON1 delay (the fetch, DDFSTRT $38 to DDFSTOP
//       $C8, starts 15 pixels left of the window and the delay moves the
//       picture right; the template's BPLCON1 $00FF is delay 15, scrollX 0);
//       the modulos (the rest of a map_width line) are the bitmap's width;
//     palette: COLOR00-COLOR31, black until HospInitColors; hosp.c's
//       FadeDown and maze.c's fade_out darken it in place, and the screen
//       reads it every frame, as the copper did.
//   HospCopint (scrollvbi.js) sets buffer/scrollY/scrollX every flip with the
//   arithmetic that produced the pointer and BPLCON1 values.
// - LoadView(OnView) with our list -> E.screen.show(hosp_copper); the
//   OnView list saved in OldCL/OldMC -> the screen shown before
//   (E.screen.current), shown again by HospCleanCopList.
// - AddIntServer(INTB_VERTB) of the "HospVBI" Interrupt at priority -60 ->
//   E.clock.every(HospVBIServer, -60); RemIntServer -> E.clock.stopEvery.
//   The copper read the list after the VBI had patched it (it starts at
//   line $1B), so what the task sets shows in the frame that starts.
// - A4Holder (the small-data base for the server) has no meaning in JS.
import { C, E, G, defineUnit } from "../runtime/core.js";

defineUnit('hospvbi', () => {
  const NUM_COLOURS = 32;
  const TOP_MARGIN = 10, HOSPVBI_PRI = -60;
  /* the display window in the 384 x 272 PAL area of the presenter, whose
   * top left is beam position ($61, $1C) (hw/display.js's default) */
  const DIW_H = 0x90, DIW_V = 0x2C, PAL_H0 = 0x61, PAL_V0 = 0x1C;
  const DIW_W = 288, DIW_HT = 180;
  const FETCH_LEAD = 15;            // DIWSTRT $90 - first fetched pixel $81

  /* $17F34 (JT_066): put the hospital/maze screen up (black), take over
   * from OnView's display, point it at the buffers, start HospVBI. */
  async function HospNewCopList(){
    /* the template copied into hosp_copper (words up to $FACE) */
    G.hosp_copper = {buffer: null, scrollY: 0,
      scrollX: FETCH_LEAD - (0x00FF & 15),          /* BPLCON1 $00FF */
      palette: new Uint16Array(NUM_COLOURS),        /* all black */
      width: DIW_W, height: DIW_HT, x: DIW_H - PAL_H0, y: DIW_V - PAL_V0};
    /* OldCL/OldMC: what OnView showed until now */
    G.OldCL = E.screen.current;
    G.OldMC = 0;
    HospInitBPlanes();
    E.screen.show(G.hosp_copper);                 // LoadView(OnView)
    await StartHospVBI();
  }

  /* $17FDC (JT_067): CPlanes/CPlanes1 TOP_MARGIN lines into DPlanes/
   * DPlanes1; the screen shows CPlanes. @sync */
  function HospInitBPlanes(){
    /* for (plane = 0; plane < NUM_PLANES; plane++) ... + ScrWidth * TOP_MARGIN */
    G.CPlanes = {bm: G.DPlanes, line: TOP_MARGIN};
    G.CPlanes1 = {bm: G.DPlanes1, line: TOP_MARGIN};
    /* the five shown pointers into the list: CPlanes (the drawn buffer) */
    G.hosp_copper.buffer = G.CPlanes.bm;
    G.hosp_copper.scrollY = G.CPlanes.line;
  }

  /* $1806E (JT_068): OffCMap into the screen's colours. @sync */
  function HospInitColors(){
    let colour;

    for (colour = 0; colour < NUM_COLOURS; colour++)
      G.hosp_copper.palette[colour] = G.OffCMap[colour];
  }

  /* $180AE (JT_069): stop HospVBI, show OnView's own screen again */
  async function HospCleanCopList(){
    await StopHospVBI();
    E.screen.show(G.OldCL);                       // cl->start = OldCL; LoadView(OnView)
    /* FreeMem(hosp_copper, NEWCLEN): nothing to free */
  }

  /* $180F0: the server: the scroll body (it updates the screen
   * description). @sync */
  function HospVBIServer(){
    C.HospCopint();                               // @sync (scrollvbi.js)
    return 0;
  }

  /* $18108: start the "HospVBI" task at priority -60 */
  async function StartHospVBI(){
    G.VBI = E.clock.every(HospVBIServer, HOSPVBI_PRI);
  }

  /* $18176: stop it */
  async function StopHospVBI(){
    E.clock.stopEvery(G.VBI);
  }

  return { HospNewCopList, HospInitBPlanes, HospInitColors, HospCleanCopList,
    HospVBIServer, StartHospVBI, StopHospVBI };
});
