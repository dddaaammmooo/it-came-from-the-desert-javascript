// src/joystick.js - port of src/c/joystick.c (CODE $11BF0-$11CC4), Cinemaware's
// JOYSTICK.C: ReadJoystick, the #asm read of the port 2 stick (JOY1DAT),
// its fire button and the left mouse button (CIA-A PRA bits 7 and 6).
//
// Owns DATA D_24A80-D_24A8F (WJX, WJY, JoyTrig, JDir, MouseButt, AltJFlag,
// ButtonCount, TrigRelease, all 0) and BSS D_2A848-D_2A84F (AltJX, AltJY,
// AltJDir, AltJTrig).
//
// @sync: ReadJoystick (register code; no waiting).
//
// WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW (ENGINE.md v2)
// The #asm decoded JOY1DAT (right = bit 1, left = bit 9, down/up = the XOR
// of bits 1/0 and 9/8) and read the fire buttons on CIA-A PRA (bit 7 port 2
// fire, bit 6 the left mouse button, both active low). Here the same
// directions and buttons come from E.input.stick {x, y, fire} and
// E.input.pause, the port's pause line in place of the left mouse button
// (sampled once per frame); everything after the decode
// (JDir bits, JoyTrig / ButtonCount / TrigRelease, MouseButt, the AltJ
// redirection) is the asm's logic unchanged.
import { E, G, defineUnit, s16 } from "../runtime/core.js";

defineUnit('joystick', () => {
  const CIAB_GAMEPORT1 = 7, CIAB_GAMEPORT0 = 6;

  G.WJX = 0; G.WJY = 0; G.JoyTrig = 0; G.JDir = 0; G.MouseButt = 0;
  G.AltJFlag = 0; G.ButtonCount = 0; G.TrigRelease = 0;
  G.AltJX = 0; G.AltJY = 0; G.AltJDir = 0; G.AltJTrig = 0;

  // $11BF0 /* @sync */
  function ReadJoystick(){
    let d2 = 0, d3 = 0, d0;
    G.JDir = 0;
    const st = E.input.stick;                         // JOY1DAT, decoded
    if (st.x > 0){ d2 = 1; G.JDir |= 1; }               // right
    if (st.x < 0){ d2 = -1; G.JDir |= 2; }              // left
    if (st.y > 0){ d3 = 1; G.JDir |= 4; }               // down
    if (st.y < 0){ d3 = -1; G.JDir |= 8; }              // up
    // CIA-A PRA: /FIR1 (port 2 fire), /FIR0 (left mouse button), active low;
    // /FIR0 is the port's pause line (MOUSE-DESIGN.md 3): the button plays
    d0 = 0xFF & ~((st.fire ? 1 << CIAB_GAMEPORT1 : 0) | (E.input.pause ? 1 << CIAB_GAMEPORT0 : 0));
    if (d0 & (1 << CIAB_GAMEPORT1)){                      // fire up
      if (G.JoyTrig) G.TrigRelease = 1;
      G.JoyTrig = 0;
      G.ButtonCount = 0;
    } else {
      G.JoyTrig = 1;
      G.ButtonCount = s16(G.ButtonCount + 1);
    }
    G.MouseButt = 0;
    if (!(d0 & (1 << CIAB_GAMEPORT0))) G.MouseButt = 1;
    G.WJX = d2;
    G.WJY = d3;
    if (G.AltJFlag){
      G.AltJX = G.WJX; G.WJX = 0;
      G.AltJY = G.WJY; G.WJY = 0;
      G.AltJDir = G.JDir; G.JDir = 0;
      G.AltJTrig = G.JoyTrig; G.JoyTrig = 0;
      G.TrigRelease = 0;
    }
    return 0;
  }

  return { ReadJoystick };
});
