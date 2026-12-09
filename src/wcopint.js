// src/wcopint.js - port of src/c/wcopint.c (CODE $11CC4-$11F3E), Cinemaware's
// WCOPINT.C: the war game's vertical-blank interrupt.
//   WInit       reset the main loop / interrupt handshake
//   WCopint     (file-level #asm) on a requested flip: FlipBitMaps, BPLCON1
//               = SXCount fine scroll, CPlanes/CPlanes1 += SYOff and swap,
//               the just-drawn set into WCL's BPLxPT moves, DPlanes <->
//               DPlanes1, one scroll step along ScrollDir (SXPos/SYPos,
//               SetTMFlag, DudeX/DudeY, SYOff), Real* positions,
//               FlipState; always clears VBIWait and FlipFlag
//   WVBIServer  the exec server (is_Code): A4 from is_Data, WCopint, 0
//   StartWVBI   "WGameVBI", VERTB server, priority -60
//   StopWVBI    remove it
//
// Owns BSS D_2A850-D_2A859: RealSXPos, RealSYPos, FlipState, VBI.
//
// @sync: WCopint, WVBIServer (run as an E.clock.every task: no waiting).
//
// WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW (ENGINE.md v2)
// WVBIServer was an exec VERTB interrupt server; it is now an E.clock.every
// task at the same priority (-60), synchronous like the server, doing the
// same work each frame. It rewrote the copper list's BPLCON1 and BPLxPT
// values; now it sets the fields of the screen description G.WCL
// (wcoplist.js) that those values produced: scrollX = 15 - SXCount, and
// buffer / scrollY = the display start just drawn. CPlanes/CPlanes1 are
// display starts {bm, y} (a buffer and its first shown line); SYOff (bytes,
// 40 a line) moves both by SYOff / 40 lines, as the asm's add.l moved the
// pointers. DPlanes/DPlanes1 are the two buffers. The scroll arithmetic is
// the asm's, unchanged. The task runs after the frame's render hook, so its
// changes show from that frame on, as the VBI's writes did before the
// copper read them at line 27.
import { C, E, G, cdiv, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('wcopint', () => {
  const NT_INTERRUPT = 2, WVBI_PRI = -60;
  const TILEW = 16, TILEH = 10, ROWBYTES = 40, TILEROW = ROWBYTES * TILEH, SCRTILES = 20;
  const POSMAX = 1160, POSMIN = 40;
  const JRIGHT = 0, JLEFT = 1, JDOWN = 2, JUP = 3;

  G.RealSXPos = 0; G.RealSYPos = 0; G.FlipState = 0; G.VBI = 0;

  // $11CC4
  async function WInit(){
    G.FlipFlag = 0;
    G.VBIWait = 0;
    G.SetTMFlag = 0;
    G.FlipState = 0;
  }

  // $11CDC /* @sync */
  function WCopint(){
    if (G.FlipFlag){
      // Step 1
      C.FlipBitMaps();
      // Step 2: fine scroll (BPLCON1 = SXCount * $11: buffer column 15 - SXCount at the left)
      G.WCL.scrollX = 15 - (u16(G.SXCount) & 15);
      // Step 3: both display starts follow last flip's SYOff, then swap; the
      // just-drawn one (old CPlanes) is shown
      const lines = cdiv(G.SYOff | 0, ROWBYTES);
      G.CPlanes.y += lines;
      G.CPlanes1.y += lines;
      const d1 = G.CPlanes, d2 = G.CPlanes1;
      G.CPlanes1 = d1;
      G.WCL.buffer = d1.bm;
      G.WCL.scrollY = d1.y;
      G.CPlanes = d2;
      const dp = G.DPlanes1;
      G.DPlanes1 = G.DPlanes;
      G.DPlanes = dp;
      G.SYOff = 0;
      // Step 4: one scroll step
      if (G.ScrollDir){
        const d0 = u16(G.SXSpeed), d1 = u16(G.SYSpeed);
        const dir = G.ScrollDir & 0xFF;
        if (dir & (1 << JRIGHT)){
          G.SXCount = s16(G.SXCount - d0);
          if (G.SXCount < 0){
            G.DudeX = s16(G.DudeX - TILEW);
            G.SXCount = s16(G.SXCount + TILEW);
            G.SXPos = s16(G.SXPos + 1);
            G.SetTMFlag = 1;
            if (!(G.SXPos < POSMAX)) G.SXPos = s16(G.SXPos - SCRTILES);
          }
        }
        if (dir & (1 << JLEFT)){
          G.SXCount = s16(G.SXCount + d0);
          if (!(G.SXCount < TILEW)){
            G.DudeX = s16(G.DudeX + TILEW);
            G.SXCount = s16(G.SXCount - TILEW);
            G.SXPos = s16(G.SXPos - 1);
            G.SetTMFlag = 1;
            if (!(G.SXPos > POSMIN)) G.SXPos = s16(G.SXPos + SCRTILES);
          }
        }
        // vertical: d0v = SYSpeed lines in bytes, d2 = a tile row less that
        let d0v = (d1 * ROWBYTES) >>> 0;
        let d2 = (TILEROW & 0xFFFF0000) | u16(TILEROW - d0v);       // sub.w
        if (dir & (1 << JDOWN)){
          G.SYOff = d0v | 0;
          G.SYCount = s16(G.SYCount + d1);
          if (!(G.SYCount < TILEH)){
            G.DudeY = s16(G.DudeY - TILEH);
            G.SYCount = s16(G.SYCount - TILEH);
            G.SYPos = s16(G.SYPos + 1);
            G.SetTMFlag = 1;
            d2 = -d2 | 0;
            G.SYOff = d2;
            if (!(G.SYPos < POSMAX)) G.SYPos = s16(G.SYPos - SCRTILES);
          }
        }
        if (dir & (1 << JUP)){
          d0v = -d0v | 0;
          G.SYOff = d0v;
          G.SYCount = s16(G.SYCount - d1);
          if (G.SYCount < 0){
            G.DudeY = s16(G.DudeY + TILEH);
            G.SYCount = s16(G.SYCount + TILEH);
            G.SYPos = s16(G.SYPos - 1);
            G.SetTMFlag = 1;
            G.SYOff = d2 | 0;
            if (!(G.SYPos > POSMIN)) G.SYPos = s16(G.SYPos + SCRTILES);
          }
        }
      }
      // Step 5: map positions
      G.RealSXPos = s16(G.SXPos << 4);
      G.RealSYPos = s16(u16(G.SYPos) * TILEH);
      G.RealDudeX = s16(G.DudeX + G.RealSXPos);
      G.RealDudeY = s16(G.DudeY + G.RealSYPos);
      G.FlipState ^= 1;
    }
    G.VBIWait = 0;
    G.FlipFlag = 0;
  }

  // $11E92 /* @sync */  exec calls it with is_Data (&A4Holder)
  function WVBIServer(data){
    WCopint();
    return 0;
  }

  // $11EAA
  async function StartWVBI(){
    G.A4Holder = 'A4';                // move.l a4,_A4Holder: the program's data base
    // AllocMem(sizeof(struct Interrupt), MEMF_PUBLIC|MEMF_CLEAR): a cleared node
    G.VBI = { is_Node: { ln_Succ: 0, ln_Pred: 0, ln_Type: 0, ln_Pri: 0, ln_Name: 0 }, is_Data: 0, is_Code: 0 };
    G.VBI.is_Node.ln_Type = NT_INTERRUPT;
    G.VBI.is_Node.ln_Pri = WVBI_PRI;
    G.VBI.is_Node.ln_Name = "WGameVBI";
    G.VBI.is_Data = { get v(){ return G.A4Holder; } };   // &A4Holder
    G.VBI.is_Code = WVBIServer;
    // AddIntServer(INTB_VERTB, VBI): a per-frame task at the server's priority
    G.VBI.handle = E.clock.every(() => WVBIServer(G.VBI.is_Data), WVBI_PRI);
  }

  // $11F1A
  async function StopWVBI(){
    E.clock.stopEvery(G.VBI.handle);          // RemIntServer; FreeMem(VBI)
  }

  return { WInit, WCopint, WVBIServer, StartWVBI, StopWVBI };
});
