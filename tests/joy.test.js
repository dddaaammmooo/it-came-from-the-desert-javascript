'use strict';
// node tests/joy.test.js - joy.js (PollJoystick on E.input: directions,
// FireDown/FirePressed latching) and inhand.js (the input task feeding
// input_handler: mouse sums, button_state, flags, the RAWKEY bug kept).
const H = require('./gfx_harness.js');
const {G, C, E, tester} = H(['src/joy.js', 'src/inhand.js']);
const t = tester('joy');
const frame = () => E.clock.step(1);

(async () => {
  const keep = setInterval(() => {}, 1000);
  const UP = 1, DOWN = 2, LEFT = 4, RIGHT = 8;
  const cases = [[0, 0, 0], [UP, 0, -1], [DOWN, 0, 1], [LEFT, -1, 0], [RIGHT, 1, 0],
    [UP | LEFT, -1, -1], [DOWN | RIGHT, 1, 1], [UP | RIGHT, 1, -1], [DOWN | LEFT, -1, 1]];
  for (const [d, x, y] of cases){
    E.input.inject({dirs: d, fire: false}); await frame();
    C.PollJoystick();
    t.eq(`${G.JoyX},${G.JoyY}`, `${x},${y}`, 'stick ' + d);
  }
  G.FireDown = G.FirePressed = 0;
  E.input.inject({dirs: 0, fire: true}); await frame(); C.PollJoystick();
  t.eq(G.FireDown, 1, 'FireDown'); t.eq(G.FirePressed, 1, 'FirePressed');
  G.FirePressed = 0; await frame(); C.PollJoystick();
  t.eq(G.FirePressed, 0, 'held fire does not repeat');
  E.input.inject({fire: false}); await frame(); C.PollJoystick();
  t.eq(G.FireDown, 0, 'released');
  E.input.setTouch(RIGHT, true); await frame(); C.PollJoystick();
  t.eq(G.JoyX, 1, 'touch right'); t.eq(G.FireDown, 1, 'touch fire');
  E.input.setTouch(0, false);

  // ---- inhand ----
  t.eq(await C.OpenInputHandler(), 1, 'OpenInputHandler');
  t.ok(G.input_int.task, 'input task running');
  G.HandlerActive = 1; G.InputToSystem = 0;
  E.input.inject({left: true, dx: 3, dy: 4}); await frame();
  t.eq(G.button_state[0], 0x100, 'button_state high byte while held');
  t.eq(G.ButtonDownFlag[0], 1, 'ButtonDownFlag');
  t.eq(G.mouse_dx, 3, 'mouse_dx summed'); t.eq(G.mouse_dy, 4, 'mouse_dy summed');
  E.input.inject({left: false}); await frame();
  t.eq(G.button_state[0], 0, 'released'); t.eq(G.ButtonUpFlag[0], 1, 'ButtonUpFlag');
  // the BRA bug: the walk ends at the first key event
  E.input.inject({key: 0x20}); await frame();
  t.eq(G.KeyDown, 0, 'keyboard code unreachable');
  E.input.inject({key: 0x21, right: true}); await frame();
  t.eq(G.ButtonDownFlag[1], 1, 'mouse events come first in the frame');
  const ev = {ie_NextEvent: 0, ie_Class: 2, ie_Code: 0xFF, ie_Qualifier: 0, ie_X: 0, ie_Y: 0};
  t.eq(C.input_handler(ev, 0), 0, 'game owns input: swallowed');
  G.InputToSystem = 1;
  t.eq(C.input_handler(ev, 0), ev, 'system owns input: passed on');
  const before = G.mouse_dx;
  E.input.inject({dx: 7}); await frame();
  t.eq(G.mouse_dx, before, 'system owns input: mouse not summed');
  await C.CloseInputHandler();
  t.eq(G.input_open, 0, 'input_open cleared'); t.eq(G.input_int.task, 0, 'task stopped');
  clearInterval(keep);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
