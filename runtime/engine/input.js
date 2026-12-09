// runtime/engine/input.js - E.input: the joystick, the mouse and the keys,
// sampled once per frame. Owner: gfx. See ENGINE.md.
//
// What the game read and how it reads it now:
//   joystick in port 2 (JOY1DAT, fire on CIA-A PRA bit 7)
//       -> E.input.stick {x: -1|0|1, y: -1|0|1, fire}
//       Two opposite directions held: left and up win, as the original's
//       tests (left after right, up after down) made them win.
//   mouse in port 1 (JOY0DAT counters, left button on PRA bit 6, right on
//   POTGO)
//       -> E.input.mouse {x, y, dx, dy, left, right}: x, y the pointer over
//       the canvas in its 384 x 272 pixels (clamped), dx, dy the movement
//       during the last frame in low-res pixels (one counter step each)
//   keyboard (raw key codes through input.device and CIA-A SDR)
//       -> E.input.keys: a Set of the raw codes held; E.input.events: the
//       raw codes (bit 7 = release) that arrived during the last frame, in
//       order; E.input.lastKey: the last raw code (what SDR held).
// Control schemes: E.input.scheme 'original' (default) plays as the 1989 game
// did: stick and fire, the left mouse button pauses. 'mouse' turns on the
// pointer play of runtime/mouse.js (page link #mouse).
// The pause line (MOUSE-DESIGN.md section 3): the original paused on the
// left mouse button (PRA bit 6, read by clock.c and joystick.c). The port
// keeps that button for play and gives the pause its own line:
//       -> E.input.pause: true while P, Pause/Break, gamepad Start (button
//       9) or the touch pause is held; a tap shorter than a frame still
//       gives PAUSE_MIN frames, so the game sees both edges.
//       runtime/mouse.js ORs in a left click while the game is paused and
//       a pulse when the page leaves fullscreen (E.input.fsExits counts
//       those exits; Escape in fullscreen leaves fullscreen).
// For the mouse adapter (runtime/mouse.js), per frame:
//   mouse.down {left, right}       the mouse's own buttons (mouse.right
//                                  also carries gamepad button 1)
//   mouse.presses / releases {left, right}  edges since the last sample
//                                  (a click inside one frame still counts)
//   mouse.wheel                    wheel notches since the last sample
//                                  (+ = towards the user / down)
//   mouse.inside                   the pointer is over the canvas
//   mouse.moved                    pixels the pointer moved this frame
//   lastDevice                     'none' | 'keys' | 'pad' | 'mouse' |
//                                  'touch': the device used last (a key or
//                                  pad press, a pointer move of 3+ pixels,
//                                  a button or the wheel)
//   canvas                         the canvas attached (for the cursor)
//   declare(mode, data)            a game loop telling the adapter what it
//                                  shows (no-op until runtime/mouse.js
//                                  installs E.input.onDeclare)
// Browser: arrows/WASD = stick, Space/Ctrl = fire, P/Pause = pause, the
// mouse or touch on the canvas (Pointer Events; a touch is the left
// button), a gamepad (standard mapping: d-pad or left stick, button 0 =
// fire, button 1 = right mouse button, button 9 = pause). Touch controls
// call E.input.setTouch(dirBits, fire, pause), dirBits bit 0 up, 1 down,
// 2 left, 3 right.
// Tests: E.input.inject({dirs, fire, dx, dy, left, right, key, pause, px,
// py, wheel, fsExit}) and E.input.sample() (normally run by the frame
// hook; E.input.install() hooks it into E.clock, done at load if E.clock
// exists).
import { E } from "../core.js";

globalThis.E = globalThis.E || {};

E.input = (() => {
  const RAW = {
    Backquote: 0x00, Digit1: 0x01, Digit2: 0x02, Digit3: 0x03, Digit4: 0x04, Digit5: 0x05,
    Digit6: 0x06, Digit7: 0x07, Digit8: 0x08, Digit9: 0x09, Digit0: 0x0A, Minus: 0x0B,
    Equal: 0x0C, Backslash: 0x0D, Numpad0: 0x0F,
    KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
    KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1A, BracketRight: 0x1B,
    Numpad1: 0x1D, Numpad2: 0x1E, Numpad3: 0x1F,
    KeyA: 0x20, KeyS: 0x21, KeyD: 0x22, KeyF: 0x23, KeyG: 0x24, KeyH: 0x25, KeyJ: 0x26,
    KeyK: 0x27, KeyL: 0x28, Semicolon: 0x29, Quote: 0x2A,
    Numpad4: 0x2D, Numpad5: 0x2E, Numpad6: 0x2F, IntlBackslash: 0x30,
    KeyZ: 0x31, KeyX: 0x32, KeyC: 0x33, KeyV: 0x34, KeyB: 0x35, KeyN: 0x36, KeyM: 0x37,
    Comma: 0x38, Period: 0x39, Slash: 0x3A, NumpadDecimal: 0x3C,
    Numpad7: 0x3D, Numpad8: 0x3E, Numpad9: 0x3F,
    Space: 0x40, Backspace: 0x41, Tab: 0x42, NumpadEnter: 0x43, Enter: 0x44, Escape: 0x45,
    Delete: 0x46, NumpadSubtract: 0x4A, ArrowUp: 0x4C, ArrowDown: 0x4D, ArrowRight: 0x4E,
    ArrowLeft: 0x4F, F1: 0x50, F2: 0x51, F3: 0x52, F4: 0x53, F5: 0x54, F6: 0x55, F7: 0x56,
    F8: 0x57, F9: 0x58, F10: 0x59, NumpadDivide: 0x5C, NumpadMultiply: 0x5D,
    NumpadAdd: 0x5E, Help: 0x5F, ShiftLeft: 0x60, ShiftRight: 0x61, CapsLock: 0x62,
    ControlLeft: 0x63, ControlRight: 0x63, AltLeft: 0x64, AltRight: 0x65,
    MetaLeft: 0x66, MetaRight: 0x67,
  };
  // keys that are the stick or its fire button (they make 'keys' the last device)
  const STICK_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA',
    'KeyS', 'KeyD', 'Space', 'ControlLeft', 'ControlRight']);
  const PAUSE_KEYS = new Set(['KeyP', 'Pause']);
  const PAUSE_MIN = 2;                  // frames a pause tap lasts at least
  const MOVE_MIN = 3;                   // pixels of pointer movement that make the mouse the last device
  const down = new Set();               // browser codes held
  let touchDirs = 0, touchFire = false, injDirs = 0, injFire = false;
  let touchPause = false, injPause = false, pauseHold = 0;
  let lmb = false, rmb = false, injL = false, injR = false;
  let mdx = 0, mdy = 0, px = 192, py = 136;
  let pressL = 0, pressR = 0, relL = 0, relR = 0, wheelAcc = 0, moveAcc = 0, moved = 0, inside = false;
  let lastDevice = 'none', padLast = 0, fsExits = 0, cv = null;
  const queue = [];
  const stick = {x: 0, y: 0, fire: false};
  const mouse = {x: 192, y: 136, dx: 0, dy: 0, left: false, right: false,
    down: {left: false, right: false}, presses: {left: 0, right: 0}, releases: {left: 0, right: 0},
    wheel: 0, inside: false, moved: 0};
  const keys = new Set();
  let events = [], lastKey = 0xFF;
  let pause = false;
  let scheme = 'original';              // 'original' | 'mouse' (runtime/mouse.js modes)

  function raw(code){
    queue.push(code);
    if (code & 0x80) keys.delete(code & 0x7F); else keys.add(code);
    lastKey = code;
  }
  function pad(){
    const r = {d: 0, fire: false, right: false, start: false};
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return r;
    for (const g of navigator.getGamepads() || []){
      if (!g) continue;
      const b = i => g.buttons[i] && g.buttons[i].pressed, ax = g.axes[0] || 0, ay = g.axes[1] || 0;
      if (b(12) || ay < -0.5) r.d |= 1;
      if (b(13) || ay > 0.5) r.d |= 2;
      if (b(14) || ax < -0.5) r.d |= 4;
      if (b(15) || ax > 0.5) r.d |= 8;
      if (b(0)) r.fire = true;
      if (b(1)) r.right = true;
      if (b(9)) r.start = true;
    }
    return r;
  }
  function sample(){
    const k = c => down.has(c), gp = pad();
    let d = touchDirs | injDirs | gp.d;
    if (k('ArrowUp') || k('KeyW')) d |= 1;
    if (k('ArrowDown') || k('KeyS')) d |= 2;
    if (k('ArrowLeft') || k('KeyA')) d |= 4;
    if (k('ArrowRight') || k('KeyD')) d |= 8;
    stick.x = d & 4 ? -1 : d & 8 ? 1 : 0;
    stick.y = d & 1 ? -1 : d & 2 ? 1 : 0;
    stick.fire = touchFire || injFire || gp.fire || k('Space') || k('ControlLeft') || k('ControlRight');
    const padNow = gp.d | (gp.fire ? 16 : 0) | (gp.start ? 32 : 0);
    if (padNow && padNow !== padLast) lastDevice = 'pad';
    padLast = padNow;
    const dx = Math.trunc(mdx), dy = Math.trunc(mdy);
    mdx -= dx; mdy -= dy;
    mouse.dx = dx; mouse.dy = dy;
    mouse.x = px; mouse.y = py;
    mouse.left = lmb || injL;
    mouse.right = rmb || injR || gp.right;
    mouse.down.left = lmb || injL;
    mouse.down.right = rmb || injR;
    mouse.presses.left = pressL; mouse.presses.right = pressR;
    mouse.releases.left = relL; mouse.releases.right = relR;
    pressL = pressR = relL = relR = 0;
    mouse.wheel = wheelAcc; wheelAcc = 0;
    mouse.moved = moved; moved = 0;
    mouse.inside = inside;
    let p = touchPause || injPause || gp.start;
    for (const c of PAUSE_KEYS) if (k(c)) p = true;
    if (pauseHold > 0){ pauseHold--; p = true; }
    // the original scheme: the left mouse button is the pause line, as on the
    // Amiga (CIA-A PRA bit 6); the mouse scheme (runtime/mouse.js) frees it for play
    if (scheme === 'original' && mouse.left) p = true;
    pause = p;
    events = queue.splice(0);
  }
  let installed = false;
  function install(){
    if (installed || !E.clock) return;
    installed = true;
    if (E.clock.onFrame) E.clock.onFrame(sample); else E.clock.every(sample, 9999);
  }
  install();

  // pointer bookkeeping shared by the browser events and inject()
  function pointerMove(ddx, ddy, device){
    mdx += ddx; mdy += ddy;
    const m = Math.abs(ddx) + Math.abs(ddy);
    moved += m; moveAcc += m;
    if (moveAcc >= MOVE_MIN){ moveAcc = 0; lastDevice = device; }
  }
  function button(b, isDown, device){
    if (b === 0){
      if (isDown && !lmb) pressL++;
      if (!isDown && lmb) relL++;
      lmb = isDown;
    } else if (b === 2){
      if (isDown && !rmb) pressR++;
      if (!isDown && rmb) relR++;
      rmb = isDown;
    }
    if (isDown) lastDevice = device;
  }

  return {
    stick, mouse, keys, RAW, sample, install,
    get events(){ return events; },
    get lastKey(){ return lastKey; },
    get pause(){ return pause; },
    set pause(v){ pause = !!v; },             // runtime/mouse.js ORs its sources in
    get lastDevice(){ return lastDevice; },
    get scheme(){ return scheme; },
    set scheme(v){ scheme = v === 'mouse' ? 'mouse' : 'original'; },
    get fsExits(){ return fsExits; },
    get canvas(){ return cv; },
    onDeclare: null,
    declare(mode, data){ if (this.onDeclare) this.onDeclare(mode, data); },
    setTouch(d, f, p){ touchDirs = d & 15; touchFire = !!f; touchPause = !!p; },
    inject(o){
      if (o.dirs !== undefined){ injDirs = o.dirs & 15; if (injDirs) lastDevice = 'keys'; }
      if (o.fire !== undefined){ injFire = !!o.fire; if (injFire) lastDevice = 'keys'; }
      if (o.pause !== undefined){ injPause = !!o.pause; if (injPause) pauseHold = PAUSE_MIN; }
      if (o.dx || o.dy){
        pointerMove(o.dx || 0, o.dy || 0, 'mouse');
        px = Math.max(0, Math.min(383, px + (o.dx || 0))); py = Math.max(0, Math.min(271, py + (o.dy || 0)));
        inside = true;
      }
      if (o.px !== undefined || o.py !== undefined){
        const nx = o.px !== undefined ? Math.max(0, Math.min(383, o.px | 0)) : px;
        const ny = o.py !== undefined ? Math.max(0, Math.min(271, o.py | 0)) : py;
        pointerMove(nx - px, ny - py, 'mouse');
        px = nx; py = ny; inside = true;
      }
      if (o.inside !== undefined) inside = !!o.inside;
      if (o.left !== undefined){ if (!!o.left !== injL){ if (o.left) pressL++; else relL++; } injL = !!o.left; if (injL) lastDevice = 'mouse'; }
      if (o.right !== undefined){ if (!!o.right !== injR){ if (o.right) pressR++; else relR++; } injR = !!o.right; if (injR) lastDevice = 'mouse'; }
      if (o.wheel){ wheelAcc += o.wheel; lastDevice = 'mouse'; }
      if (o.fsExit) fsExits++;
      if (o.key !== undefined) raw(o.key & 0xFF);
    },
    attach(canvas, win){
      win = win || (typeof window !== 'undefined' ? window : null);
      if (!win) return;
      const GAME = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab', 'Backspace']);
      win.addEventListener('keydown', e => {
        if (GAME.has(e.code)) e.preventDefault();
        if (e.repeat) return;
        down.add(e.code);
        if (STICK_KEYS.has(e.code)) lastDevice = 'keys';
        if (PAUSE_KEYS.has(e.code)) pauseHold = PAUSE_MIN;
        if (RAW[e.code] !== undefined) raw(RAW[e.code]);
      });
      win.addEventListener('keyup', e => {
        down.delete(e.code);
        if (RAW[e.code] !== undefined) raw(RAW[e.code] | 0x80);
      });
      win.addEventListener('blur', () => {
        for (const c of down) if (RAW[c] !== undefined) raw(RAW[c] | 0x80);
        down.clear();
        if (lmb) relL++;
        if (rmb) relR++;
        lmb = rmb = false;
      });
      // leaving fullscreen (Escape does it) asks for a pause (runtime/mouse.js)
      const doc = win.document;
      if (doc) doc.addEventListener('fullscreenchange', () => { if (!doc.fullscreenElement) fsExits++; });
      if (!canvas) return;
      cv = canvas;
      const scale = () => canvas.width / (canvas.clientWidth || canvas.width);
      const kind = e => e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'mouse';
      const place = e => {
        const s = scale();
        const nx = Math.max(0, Math.min(canvas.width - 1, Math.floor(e.offsetX * s)));
        const ny = Math.max(0, Math.min(canvas.height - 1, Math.floor(e.offsetY * s)));
        // mice report their own counts (movementX); touch has none: use the position
        const ddx = kind(e) === 'mouse' ? (e.movementX || 0) * s : nx - px;
        const ddy = kind(e) === 'mouse' ? (e.movementY || 0) * s : ny - py;
        pointerMove(ddx, ddy, kind(e));
        px = nx; py = ny;
      };
      canvas.addEventListener('pointermove', place);
      canvas.addEventListener('pointerenter', () => { inside = true; });
      canvas.addEventListener('pointerleave', e => { if (kind(e) === 'mouse') inside = false; });
      canvas.addEventListener('pointerdown', e => {
        inside = true;
        place(e);
        if (scheme !== 'original') button(kind(e) === 'touch' && !e.isPrimary ? 2 : e.button, true, kind(e));
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      });
      const up = e => {
        if (scheme !== 'original') button(kind(e) === 'touch' && !e.isPrimary ? 2 : e.button, false, kind(e));
        if (kind(e) === 'touch' && e.isPrimary) inside = false;
      };
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        if (e.deltaY) wheelAcc += e.deltaY > 0 ? 1 : -1;
        lastDevice = 'mouse';
      }, {passive: false});
      canvas.addEventListener('contextmenu', e => e.preventDefault());
      canvas.style.touchAction = 'none';
    },
  };
})();
