// runtime/engine/screen.js - E.screen: what the monitor shows, described
// instead of programmed. Owner: gfx. See ENGINE.md.
//
// The canvas is the PAL raster the A500 put on a monitor: 384 x 272
// pixels, low-res, from horizontal position $61 and line $1C. In it:
//   - the standard 320 x 256 window ($81, $2C) is at (32, 16);
//   - the game's 320 x 200 animation display (view.c/mvdisplay.c's Views,
//     DIW from line $48) is at (32, 44);
//   - the car chase's overscan window (DIWSTRT $1D61) starts at (0, 1).
// Everything outside the described window is the border: colour 0 of the
// palette in force on that line, as on the Amiga.
//
// E.screen.show(desc) - takes effect at the next frame (LoadView + the
//   next vertical blank). desc (all optional but buffer):
//     buffer    an E.gfx bitmap
//     palette   32 (or 64) colours $0RGB, read when the frame is rendered:
//               pass the array the game's fades and cycling write, and the
//               screen follows them every frame
//     x, y      the window's top-left in the canvas (default 32, 44)
//     width, height  the window size (default 320 x 200)
//     scrollX, scrollY  the buffer pixel shown at the window's top-left
//     under     {buffer, scrollX, scrollY}: a second playfield behind
//               `buffer`, seen where buffer's pixel is 0 (dual playfield;
//               its pixels carry their own colour numbers, e.g. 8-15)
//     ehb       true: 6-bit pixels, 32-63 = colour & 31 at half brightness
//     splits    [{line, palette, buffer, scrollX, scrollY, under, ehb,
//               blank}]: from `line` (relative to y) down, change any of
//               these, as a copper list did mid-screen. A split's palette is
//               an array (replaces colours 0..n-1) or an object
//               {index: colour} (only those). blank: true shows the border
//               colour on those lines (bitplanes off).
//   show(null) shows border colour only (black).
//   The descriptor object is kept, not copied: changing its fields (the
//   VBI moving scrollY, a split's line) changes what the next rendered frame
//   shows, as patching the copper list did.
// E.screen.showNow(desc)  current at once: for E.clock.every tasks (the
//   VBI servers), whose copper-list writes the Amiga showed in the same
//   frame. A task runs after the frame hook, so the frame it starts is
//   rendered with this description.
// E.screen.current      the description being shown
// E.screen.attach(canvas)  draw into it (384 x 272)
// E.screen.present()    copy the last frame to the canvas (call from
//                       requestAnimationFrame)
// E.screen.render()     render the current description now (tests)
// E.screen.install()    hook into E.clock (done at load if E.clock exists)
// E.screen.frame / width / height / rgb(c)
//
// Timing: at each frame boundary (E.clock.onFrame, before the every()
// tasks) the frame that has just ended is rendered from the description
// shown during it, then a pending show() becomes current. Game code takes no
// time, so a buffer must not be drawn into until the frame after it stopped
// being shown, or the frame must be latched first: E.screen.latch() renders
// the program's current frame at once (view.js's WaitBOVP at line 272,
// where the window has been displayed), and the boundary then skips it.
import { E } from "../core.js";

E.screen = (() => {
  const W = 384, H = 272;
  const frame = new Uint32Array(W * H);
  const LUT = new Uint32Array(4096);
  for (let c = 0; c < 4096; c++){
    const r = ((c >> 8) & 15) * 17, g = ((c >> 4) & 15) * 17, b = (c & 15) * 17;
    LUT[c] = (0xFF000000 | (b << 16) | (g << 8) | r) >>> 0;
  }
  const rgb = c => LUT[c & 0xFFF];
  let current = null, pending, hasPending = false, pendingAt = 0;
  let latched = -1;                    // frame rendered early by latch()
  let canvas = null, ctx = null, img = null;
  const pal = new Uint16Array(64), lut = new Uint32Array(64);

  function setPalette(p){
    if (!p) return;
    if (Array.isArray(p) || ArrayBuffer.isView(p)) for (let i = 0; i < p.length && i < 64; i++) pal[i] = p[i];
    else for (const k of Object.keys(p)) pal[k | 0] = p[k];
  }

  function render(){
    const d = current;
    if (!d || !d.buffer){ frame.fill(rgb(0)); return; }
    pal.fill(0);
    setPalette(d.palette);
    const x0 = d.x === undefined ? 32 : d.x, y0 = d.y === undefined ? 44 : d.y;
    const ww = d.width || 320, wh = d.height || 200;
    let buf = d.buffer, sx = d.scrollX | 0, sy = d.scrollY | 0, under = d.under || null, ehb = !!d.ehb, blank = false;
    const splits = (d.splits || []).slice().sort((a, b) => a.line - b.line);
    let si = 0;
    let base = 0;                      // window line where the current band began
    for (let y = 0; y < H; y++){
      const wy = y - y0;               // line inside the window
      while (si < splits.length && wy >= splits[si].line){
        const s = splits[si++];
        if (s.palette) setPalette(s.palette);
        if (s.buffer){ buf = s.buffer; }
        if (s.buffer || s.scrollX !== undefined || s.scrollY !== undefined){
          sx = s.scrollX !== undefined ? s.scrollX | 0 : (s.buffer ? 0 : sx);
          sy = s.scrollY !== undefined ? s.scrollY | 0 : (s.buffer ? 0 : sy + (wy - base));
          base = wy;
        }
        if (s.under !== undefined) under = s.under;
        if (s.ehb !== undefined) ehb = !!s.ehb;
        if (s.blank !== undefined) blank = !!s.blank;
      }
      for (let i = 0; i < 64; i++) lut[i] = rgb(i < 32 || !ehb ? pal[i] : (pal[i & 31] >> 1) & 0x777);
      const border = lut[0], o = y * W;
      if (wy < 0 || wy >= wh || blank){ frame.fill(border, o, o + W); continue; }
      const by = sy + (wy - base);
      const P = buf.pix, bw = buf.w, rowOk = by >= 0 && by < buf.h;
      const U = under && under.buffer, uy = under ? (under.scrollY | 0) + wy : 0, ux = under ? under.scrollX | 0 : 0;
      const uok = U && uy >= 0 && uy < U.h;
      for (let x = 0; x < W; x++){
        const wx = x - x0;
        if (wx < 0 || wx >= ww){ frame[o + x] = border; continue; }
        const bx = sx + wx;
        let c = rowOk && bx >= 0 && bx < bw ? P[by * bw + bx] : 0;
        if (!c && uok){ const ubx = ux + wx; if (ubx >= 0 && ubx < U.w) c = U.pix[uy * U.w + ubx]; }
        frame[o + x] = lut[c & 63];
      }
    }
  }

  // the frame hook (installed at load when E.clock exists, else by install())
  let installed = false;
  function install(){
    if (installed || !E.clock) return;
    installed = true;
    const tick = k => {
      if (latched !== k - 1) render();           // a latched frame is already final
      if (hasPending && E.clock.frame >= pendingAt){ current = pending; hasPending = false; }
    };
    if (E.clock.onFrame) E.clock.onFrame(tick); else E.clock.every(tick, 10000);
  }
  install();

  return {
    W, H, rgb, render, install,
    get frame(){ return frame; }, get width(){ return W; }, get height(){ return H; },
    get current(){ return current; },
    // from the first frame after the program's time position (a main loop
    // that has spent into later frames shows later, as LoadView did)
    show(desc){ pending = desc; hasPending = true; pendingAt = E.clock ? Math.floor(E.clock.pos) + 1 : 0; },
    showNow(desc){ current = desc; hasPending = false; },
    // The beam has left the window (WaitBOVP's line 272): the frame the
    // program is in is complete on screen, so render it now, before the
    // program draws into the page it showed. Rendering only at the frame's
    // end would show the next pass half drawn into the old page for a frame.
    latch(){
      const f = E.clock.frame;
      if (Math.floor(E.clock.pos) === f && latched !== f){ render(); latched = f; }
    },
    attach(cv){
      canvas = cv; canvas.width = W; canvas.height = H;
      ctx = canvas.getContext('2d'); img = ctx.createImageData(W, H);
    },
    present(){
      if (!ctx) return;
      new Uint32Array(img.data.buffer).set(frame);
      ctx.putImageData(img, 0, 0);
    },
  };
})();
