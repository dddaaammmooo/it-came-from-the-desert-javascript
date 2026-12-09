// src/joy.js - port of src/c/joy.c (CODE $0A500-$0A5B6): PollJoystick, the
// port 2 joystick reader that clock.c's ClockVBIServer calls once per
// vertical blank.
//
// @sync: PollJoystick (runs in the VBI task).
//
// Engine: the #asm read JOY1DAT ($DFF00C) and decoded the stick from its
// counter bits (right = bit 1, left = bit 9, down = bit 0 ^ bit 1, up =
// bit 8 ^ bit 9), then the fire button from CIA-A PRA bit 7 (0 = pressed).
// Now the directions come from E.input.stick, which resolves opposite
// directions as those tests did (left over right, up over down), and the
// button from E.input.stick.fire. The FireDown/FirePressed logic and the
// dead tail (a direction byte built in D1 and dropped) are kept.
import { E, G, defineUnit } from "../runtime/core.js";

defineUnit('joy', () => {

  // $0A500
  /* @sync */
  function PollJoystick(){
    // --- directions: start centred, then set from the switches ---
    G.JoyX = 0;
    G.JoyY = 0;
    const st = E.input.stick;
    if (st.x > 0)			// right?
      G.JoyX = 1;
    if (st.x < 0)			// left?
      G.JoyX = -1;
    if (st.y > 0)			// down?
      G.JoyY = 1;
    if (st.y < 0)			// up?
      G.JoyY = -1;
    // --- fire button: CIA-A port A bit 7, 0 while held ---
    if (st.fire) {			// CIA-A PRA bit 7 low
      if (!G.FireDown) {			// a new press latches FirePressed
        G.FirePressed = 1;
        G.FireDown = 1;
      }
    } else
      G.FireDown = 0;			// FirePressed is left alone
    // --- dead tail: pack the state into a bit mask in d1, then drop it ---
    let d1 = 0;
    if (G.JoyX) d1 |= G.JoyX < 0 ? 1 << 2 : 1 << 3;
    if (G.JoyY) d1 |= G.JoyY < 0 ? 1 << 0 : 1 << 1;
    if (G.FireDown) d1 |= 1 << 4;
    if (G.FirePressed) d1 |= 1 << 5;
  }

  return {PollJoystick};
});
