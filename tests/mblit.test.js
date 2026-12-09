'use strict';
// node tests/mblit.test.js - BlitDraw (mblit.js) drawing indexed brushes
// into a 320x200 indexed page through E.gfx.blit, against a pixel-by-pixel
// reference of what the original's per-plane blits did: the cookie cut,
// the plane map (srcdstmap nibbles), the clipping (rows down to text_top,
// the row step yskip, srcy), and the hardware's quirks: a solid brush's
// last word drawn whole, spilling into the next row when not cut at the
// right edge (the clip tests use sizex).
const {load, check, done} = require('./move_harness');
const X = load();
const {G, C, E} = X;

let seed = 12345;
const rnd = n => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) % n; };

function brush(w, h){
  const W = ((w + 15) >> 4) * 16;
  const bm = Object.assign(E.gfx.bitmap(W, h), {BytesPerRow: W >> 3, Rows: h, Depth: 5, Flags: 0});
  for (let i = 0; i < bm.pix.length; i++) bm.pix[i] = rnd(256);   // bits 5-7: planes past the depth
  const mask = new Uint8Array(W * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[y * W + x] = rnd(3) ? 1 : 0;
  return {bm, mask, w, h};
}

function reference(dst, b, dx, dy, sizex, sizey, map, useMask, yskip, srcy0){
  const src = b.bm, SW = src.w, W = dst.w;
  let bottom = Math.min(dst.Rows, G.text_top), srcy = srcy0;
  if (src.Rows - srcy <= 0) return;
  let width = useMask ? sizex : Math.ceil(sizex / 16) * 16;
  let s = Math.abs(yskip || 1), ys = yskip || 1;
  let rows = Math.floor(Math.min(sizey, src.Rows - srcy) / s);
  if (dx + sizex <= 0) return;
  const rightCut = dx + sizex > W - 1;
  if (dy + rows > bottom) rows = bottom - dy;
  if (dy < 0) { rows += dy; srcy -= dy; dy = 0; }
  for (let r = 0; r < rows; r++) {
    const sy = ys > 0 ? srcy + (r + 1) * ys - 1 : srcy + (rows - 1 - r) * s;
    for (let x = 0; x < width; x++) {
      const X = dx + x;
      if (X < 0 || (X >= W && rightCut)) continue;
      if (useMask && !b.mask[sy * SW + x]) continue;
      const i = (dy + r) * W + X;
      if (i >= dst.pix.length) continue;
      const sp = src.pix[sy * SW + x];
      for (let k = 0; k < 5; k++) {
        const nib = (map >>> (4 * k)) & 15;
        if (nib === 8) continue;
        const v = nib < 8 ? (sp >> nib) & 1 : nib & 1;
        if (v) dst.pix[i] |= 1 << k; else dst.pix[i] &= ~(1 << k);
      }
    }
  }
}

(async () => {
  const maps = [0xCCC43210, 0xCCC43D10, 0x88843210, 0xCCC4321C, 0xCC8C3210, 0xCCC01234, 0x88876543];
  let cases = 0;
  for (let t = 0; t < 600; t++) {
    const w = 1 + rnd(70), h = 1 + rnd(40), b = brush(w, h);
    const useMask = rnd(4) !== 0;
    const yskip = t % 5 === 0 ? [2, -1, -2, 3][rnd(4)] : 1;
    const dx = rnd(400) - 60, dy = yskip === 1 ? rnd(260) - 40 : rnd(150);
    G.text_top = t % 7 === 0 ? 150 : 200;
    const map = maps[rnd(maps.length)];
    const srcy = t % 3 === 0 ? rnd(h + 2) : 0;
    const mk = () => { const bm = Object.assign(E.gfx.bitmap(320, 200), {BytesPerRow: 40, Rows: 200, Depth: 5}); for (let i = 0; i < bm.pix.length; i++) bm.pix[i] = (i * 7 + 3) & 31; return bm; };
    const want = mk(), got = mk();
    await C.BlitDraw(b.bm, 0, srcy, got, dx, dy, w, h, 0xCA, map, useMask ? b.mask : 0, yskip);
    reference(want, b, dx, dy, w, h, map, useMask, yskip, srcy);
    let diff = 0, first = -1;
    for (let i = 0; i < got.pix.length; i++) if (got.pix[i] !== want.pix[i]) { diff++; if (first < 0) first = i; }
    check(diff === 0, `case ${t}: w=${w} h=${h} dx=${dx} dy=${dy} yskip=${yskip} srcy=${srcy} mask=${useMask} map=${map.toString(16)} top=${G.text_top}: ${diff} pixels differ, first at ${first % 320},${Math.floor(first / 320)}`);
    cases++;
  }
  console.log(`${cases} blits`);
  done('mblit');
})();
