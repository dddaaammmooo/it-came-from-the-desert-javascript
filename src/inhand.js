// src/inhand.js - port of src/c/inhand.c (CODE $1E1AE-$1E386): the game's
// input.device handler "MovE_InHand" (priority 51, ahead of Intuition).
//
//   input_handler      $1E1AE  #asm, called by input.device with the event chain
//   OpenInputHandler   $1E292  open input.device, IND_ADDHANDLER
//   CloseInputHandler  $1E322  IND_REMHANDLER, close, free
//
// Owns DATA $26580-$265B5 (HandlerActive, InputToSystem, last_key,
// last_qualifier, KeyDown, KeyUp, button_state, ButtonUpFlag,
// ButtonDownFlag, input_open, input_req, input_port, input_int), set
// below; mouse_dx, mouse_dy, unused_2C468 are BSS commons in vars.js.
//
// @sync: input_handler (called from the input task below, once a frame).
//
// Engine: the original opened input.device and added input_int to its
// handler chain (IND_ADDHANDLER); input.device then called input_handler
// with each batch of InputEvents. There is no input.device now:
// OpenInputHandler starts an E.clock.every task (input_int.task) that, each
// frame, builds the InputEvent chain input.device would have delivered
// from E.input (RAWMOUSE: the frame's movement with IECODE_NOBUTTON, then
// any left/right button change as IECODE_LBUTTON/RBUTTON with the up bit
// on release; then RAWKEY events for the raw key codes of the frame) and
// calls input_handler with it. The events are JS objects {ie_NextEvent,
// ie_Class, ie_SubClass, ie_Code, ie_Qualifier, ie_X, ie_Y}. The handler's
// result (pass on or swallow) has nobody to go to; the system's own
// handlers (Intuition) do not exist. CloseInputHandler stops the task.
// input_port/input_req stay as flags (1 while open) for the code that
// tests them.
//  - The original's bug is kept: after the RAWMOUSE test, "cmpi.b
//    #IECLASS_RAWKEY ... bra ih_exit" ends the walk at the first event
//    that is not a mouse event, so the keyboard code (ih_dead) never runs.
//  - button_state: SEQ/ANDI.B wrote the HIGH byte of the 16-bit int, so it
//    reads $100 while the button is held (low byte kept).
//  - Mouse events come before key events within a frame (input.device
//    delivered them in time order, which a frame sample no longer has).
import { E, G, defineUnit, s16, s8, u16 } from "../runtime/core.js";

defineUnit('inhand', () => {
  const NT_INTERRUPT = 2, INHAND_PRI = 51;
  const IECLASS_RAWKEY = 1, IECLASS_RAWMOUSE = 2;
  const IECODE_LBUTTON = 0x68, IECODE_UP_BIT = 7, IEQUALIFIERB_LCOMMAND = 6;
  const KEY_N = 0x36, KEY_M = 0x37;

  G.HandlerActive = 0;			/* a game display is up: filter input */
  G.InputToSystem = 1;			/* the system owns the input */
  G.last_key = 0;			/* last raw key code (unreachable) */
  G.last_qualifier = 0;			/* its ie_Qualifier (unreachable) */
  G.KeyDown = 0;			/* last key pressed, code & $7F */
  G.KeyUp = 0;				/* last key released, code & $7F */
  G.button_state = new Int16Array(2);	/* [0] left, [1] right: $100 while down */
  G.ButtonUpFlag = new Int16Array(2);	/* set to 1 when the button is released */
  G.ButtonDownFlag = new Int16Array(2);	/* set to 1 when the button is pressed */
  G.input_open = 0;			/* input.device is open, handler added */
  G.input_req = 0;			/* request used to add/remove */
  G.input_port = 0;			/* its reply port */
  /* is_Data is unused; the pointer stored there is the handler's own address */
  G.input_int = {
    is_Node: {ln_Succ: 0, ln_Pred: 0, ln_Type: NT_INTERRUPT, ln_Pri: INHAND_PRI, ln_Name: 'MovE_InHand'},
    is_Data: 0, is_Code: 0, task: 0,
  };

  // $1E1AE (#asm)
  /* @sync */
  function input_handler(a0, a1){
    let d0 = a0;			// default result: pass the chain on
    if (!d0)
      return d0;			// no events
    if (!G.HandlerActive)
      return d0;			// no game display: leave input alone
    if (!G.InputToSystem)
      d0 = 0;				// game owns input: swallow it all
    for (;;) {
      // ih_event
      if (a0.ie_Class === IECLASS_RAWMOUSE) {
        // ih_mouse
        if (!G.InputToSystem) {
          G.mouse_dx = s16(G.mouse_dx + a0.ie_X);
          G.mouse_dy = s16(G.mouse_dy + a0.ie_Y);
          let d1 = u16((a0.ie_Code & 0x7F) - IECODE_LBUTTON);
          if (d1 <= 1) {			// bhi: no button
            const down = !((a0.ie_Code >> IECODE_UP_BIT) & 1);
            G.button_state[d1] = (G.button_state[d1] & 0xFF) | (down ? 0x100 : 0);
            if (!down) G.ButtonUpFlag[d1] = 1;
            else G.ButtonDownFlag[d1] = 1;
          }
        }
      } else {
        // cmpi.b #IECLASS_RAWKEY,ie_Class(a0) / bra ih_exit (BUG: meant BEQ)
        return d0;
      }
      // ih_next
      a0 = a0.ie_NextEvent;
      if (!a0)
        return d0;
    }
  }

  // $1E230: the keyboard code, unreachable in the original (see above).
  // Returns the new D0 for event a0 with D0 = d0.
  /* @sync */
  function ih_dead(a0, d0){
    if (G.InputToSystem) {
      if (!((a0.ie_Qualifier >> IEQUALIFIERB_LCOMMAND) & 1)) return d0;
      if (a0.ie_Code !== KEY_M) return d0;
      G.InputToSystem = 0;		// Left-Amiga M: back to the game
      d0 = 0;				// and swallow from here on
    }
    // ih_key
    if (((a0.ie_Qualifier >> IEQUALIFIERB_LCOMMAND) & 1) && a0.ie_Code === KEY_N) {
      G.InputToSystem = 1;		// Left-Amiga N: hand input to the system
      if (!d0)
        d0 = a0;			// pass on the chain from this event
    }
    // ih_raw
    G.last_key = s8(a0.ie_Code & 0xFF);
    G.last_qualifier = s16(a0.ie_Qualifier);
    const k = s8(G.last_key & 0x7F);
    if ((a0.ie_Code >> IECODE_UP_BIT) & 1) G.KeyUp = k;
    else G.KeyDown = k;
    return d0;
  }
  G.input_int.is_Data = input_handler;
  G.input_int.is_Code = input_handler;

  // the events input.device would have delivered this frame
  let lastL = false, lastR = false;
  function input_task(){
    const evs = [], m = E.input.mouse;
    const ev = (cls, code, x, y) => evs.push({ie_NextEvent: 0, ie_Class: cls, ie_SubClass: 0,
      ie_Code: code, ie_Qualifier: 0, ie_X: x, ie_Y: y});
    if (m.dx || m.dy) ev(IECLASS_RAWMOUSE, 0xFF, m.dx, m.dy);
    if (m.left !== lastL) ev(IECLASS_RAWMOUSE, IECODE_LBUTTON | (m.left ? 0 : 0x80), 0, 0);
    if (m.right !== lastR) ev(IECLASS_RAWMOUSE, (IECODE_LBUTTON + 1) | (m.right ? 0 : 0x80), 0, 0);
    lastL = m.left; lastR = m.right;
    for (const k of E.input.events) ev(IECLASS_RAWKEY, k, 0, 0);
    for (let i = 0; i + 1 < evs.length; i++) evs[i].ie_NextEvent = evs[i + 1];
    if (evs.length) G.input_int.is_Code(evs[0], G.input_int.is_Data);
  }

  // $1E292: was CreatePort, CreateStdIO, OpenDevice("input.device") and
  // DoIO(IND_ADDHANDLER); now the input task (see the header)
  async function OpenInputHandler(){
    G.input_port = 1;
    G.input_req = 1;
    G.input_open = 1;
    lastL = E.input.mouse.left; lastR = E.input.mouse.right;
    G.input_int.task = E.clock.every(input_task, INHAND_PRI);
    return 1;
  }

  // $1E322: was DoIO(IND_REMHANDLER), CloseDevice, DeleteStdIO, DeletePort
  async function CloseInputHandler(){
    if (G.input_open) {
      E.clock.stopEvery(G.input_int.task);
      G.input_int.task = 0;
    }
    G.input_open = 0;
    G.input_port = 0;
    G.input_req = 0;
  }

  return {input_handler, OpenInputHandler, CloseInputHandler};
});
