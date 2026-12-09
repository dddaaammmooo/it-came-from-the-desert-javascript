// src/vblank.js - port of src/c/vblank.c (CODE $1E386-$1E452): "MovE_VB",
// the animation player's vertical-blank interrupt server.
//
//   VBIServer  $1E386  per frame: count VBIFrames; while a display is open,
//                      step a fade, cycle colours, poke the palette into
//                      both Views' copper lists
//   StartVBI   $1E3F6  add it to the VERTB chain (priority 0)
//   StopVBI    $1E43C  remove it
//
// Owns DATA VBIFrames, unused_265BA and BSS vb_int, unused_26866.
//
// @sync: VBIServer (it is the server; it calls only palette.c's @sync
// FadeTick, CycleColors and SetViewColors).
//
// Engine: the server was an exec Interrupt on the VERTB chain (priority 0);
// it is now an E.clock.every task at priority 0, run once per frame before
// the main program resumes, as the interrupt was. vb_int keeps the node's
// fields for reference and holds the task handle. The #asm entry/exit
// (MOVEM of D2-D7/A2-A4, JSR geta4) has no JS counterpart. The return value
// 0 (go on with the chain) has no meaning for a task and is kept only as
// the function's result.
import { C, E, G, defineUnit, s32 } from "../runtime/core.js";

defineUnit('vblank', () => {
  const NT_INTERRUPT = 2, INTB_VERTB = 5, VB_PRI = 0;

  G.VBIFrames = 0;			/* D_265B6: frames since StartVBI */
  G.unused_265BA = -1;			/* D_265BA: referenced nowhere */

  /* The Interrupt node exec links into its VERTB chain (StartVBI). */
  const vb_int = {is_Node: {ln_Succ: 0, ln_Pred: 0, ln_Type: 0, ln_Pri: 0, ln_Name: 0},
    is_Data: 0, is_Code: 0, task: 0};	/* D_26850; task: the E.clock handle */
  let unused_26866 = 0;			/* D_26866, never referenced */

  // $1E386
  /* @sync */
  function VBIServer(){
    G.VBIFrames = s32(G.VBIFrames + 1);
    if (G.AniUsers) {
      if (G.fading)
        C.FadeTick();
      if (G.Cycling) {
        C.CycleColors();
        C.SetViewColors(G.OnView, G.CycleCMap);
        C.SetViewColors(G.OffView, G.CycleCMap);
      } else {
        C.SetViewColors(G.OnView, G.colours);
        C.SetViewColors(G.OffView, G.colours);
      }
    }
    return 0;
  }

  // $1E3F6
  async function StartVBI(){
    vb_int.is_Data = 0;
    vb_int.is_Code = VBIServer;
    vb_int.is_Node.ln_Succ = 0;
    vb_int.is_Node.ln_Pred = 0;
    vb_int.is_Node.ln_Type = NT_INTERRUPT;
    vb_int.is_Node.ln_Pri = VB_PRI;
    vb_int.is_Node.ln_Name = 'MovE_VB';
    vb_int.task = E.clock.every(() => vb_int.is_Code(vb_int.is_Data), vb_int.is_Node.ln_Pri);
    return 1;
  }

  // $1E43C
  async function StopVBI(){
    if (vb_int.task) E.clock.stopEvery(vb_int.task);
    vb_int.task = 0;
  }

  return {VBIServer, StartVBI, StopVBI};
});
