// runtime/engine/gfx.js - E.gfx: indexed bitmaps, drawing, the original
// Amiga fonts, and E.gl, a thin graphics.library-style facade over them.
// Owner: gfx. See ENGINE.md.
//
// BITMAPS. E.gfx.bitmap(w, h, depth = 5) -> {w, h, depth, pix}: pix is a
// Uint8Array(w * h), one colour index per pixel, row-major. `depth` is the
// number of bitplanes the Amiga picture had: it bounds the colour indices
// (complement inverts the low `depth` bits, as inverting every plane did)
// and sets the drawing cost. A brush may carry `mask` (Uint8Array(w * h),
// 1 = opaque), `grabx`, `graby`.
//
// DRAWING (synchronous, clipped to the destination bitmap). Every call
// takes an optional `o` with:
//   planes  plane mask: only these bits of a pixel change (rp->Mask, MovE's
//           DrawDepth, a SrcDstMap that leaves planes alone). Default: all.
//   mode    for fill/pixel/line/text: E.gfx.JAM1 (pen where the source is
//           set), JAM2 (also BgPen where it is clear), COMPLEMENT (invert
//           the `planes` bits where set), INVERSVID (source inverted).
//   bg      the background pen for JAM2.
//   noCharge  do not charge time for this call.
// E.gfx.costScale (default 1) multiplies every charge: a scene calibrated
// against the original's measured pacing sets it for its loop and restores
// it after (the per-call model leaves out bitplane DMA contention and the
// CPU work around the calls).
// E.gfx.charging (default true): when false, no draw charges time. Scenes
// whose loops charge a measured cost per pass (war, hospital, maze, car,
// fight, fire, big ant) set it false for the loop and restore it after.
//   fill(bm, x0, y0, x1, y1, pen, o)        inclusive rectangle
//   pixel(bm, x, y, pen, o) / get(bm, x, y)
//   line(bm, x0, y0, x1, y1, pen, o)        both ends included (Bresenham)
//   blit(src, sx, sy, dst, dx, dy, w, h, o) o.op:
//       'copy'       d = s                    (default)
//       'cookie'     d = s where the mask is set (o.mask, default src.mask)
//       'complement' d ^= planes where the mask (or s != 0) is set
//       'clear'      d = 0 where the mask (or s != 0) is set
//       'set'        d = o.pen where the mask (or s != 0) is set
//       'or' | 'and' | 'xor'                   bitwise with s
//       a function (s, d, m) -> new d          anything else the original's
//                                              minterms did per pixel
//     o.transparent: a source colour that is never drawn. o.mask: a
//     Uint8Array laid out like src (or {pix} of a bitmap), or true for
//     src.mask.
//   areaFill(bm, points, pen, o)   polygon(s): [[x, y], ...] or an array of
//       them (all filled together, even-odd); edges included. o.outline: pen.
//   scroll(bm, dx, dy, x0, y0, x1, y1, o)  ScrollRaster: contents move by
//       (-dx, -dy) inside the rectangle, the uncovered part becomes o.fill (0)
//   clear(bm, pen = 0)
// TEXT
//   font(name, size) -> TextFont: the original Amiga font files from the
//     assets (FONTS:name is the .font contents file; its entry of that height
//     names the hunk file with the glyphs). 'topaz.font' 8 is built in.
//     Cached: the same object comes back for the same name and size. With
//     E.store.fonts (the standalone port) the entries and the TextFont come
//     from the store, which tools/extract/fonts.js made with fontFromHunk.
//   fontFromHunk(bytes, name) -> TextFont from a font hunk file.
//   text(bm, font, x, y, str, pen, mode = JAM1, o) -> x after the text. y is
//     the baseline; proportional fonts use CharSpace/CharKern; characters
//     outside LoChar..HiChar draw the font's last glyph. str: a JS string
//     or a C string pointer {buf, off}; o.count limits the length.
//   textWidth(font, str, count)
//
// TIME. Each call charges the time the Amiga's blitter took for the same
// operation to E.clock.blit (in frames of 71051 colour clocks; it overlaps
// the CPU until someone waits for the blitter), plus a fixed CPU cost for
// the library call to E.clock.spend. Blitter cycles per word written, by
// the channels the operation used (Hardware Reference Manual, "Blitter
// speed"): D only 2 (fill, clear), A+D 2 (copy), C+D 2 (complement),
// A+B+C+D 4 (cookie-cut, text via BltTemplate, masked ops). Words = the
// 16-pixel words a row spans (+1 when the source is shifted), times rows,
// times the `planes` touched. Lines cost 4 cycles per pixel per plane (line
// mode). A colour clock is one blitter cycle; bitplane DMA contention is not
// counted. CPU overhead per call: 400 CPU cycles (0.0028 frames).
//
// E.gl: graphics.library names on RastPorts that hold these bitmaps, only
// where the call maps 1:1 (see the bottom of this file).
import { E, jstr, s16, s8 } from "../core.js";

E.gfx = (() => {
  const JAM1 = 0, JAM2 = 1, COMPLEMENT = 2, INVERSVID = 4;
  const FRAME_CC = 71051, CPU_FRAME = 2 * FRAME_CC, CALL = 400 / CPU_FRAME;
  let charging = true, costScale = 1;

  // the CPU's library call, then the blit (E.clock.blit: it starts when the
  // blitter is free and runs alongside the CPU)
  function charge(cc, o){
    if (!charging || (o && o.noCharge) || !E.clock) return;
    E.clock.spend(CALL * costScale);
    if (cc > 0) E.clock.blit(cc * costScale / FRAME_CC);
  }
  const popcount = m => { let n = 0; for (; m; m &= m - 1) n++; return n; };
  // the planes a draw may touch: o.planes (rp->Mask, DrawDepth ...) limited
  // to the planes the bitmap has, as a mask of $FF only reaches those
  const planesOf = (bm, o) => ((o && o.planes !== undefined) ? o.planes & 0xFF : 0xFF) & ((1 << (bm.depth || 5)) - 1);
  const words = (x0, x1) => (x1 >> 4) - (x0 >> 4) + 1;

  function bitmap(w, h, depth = 5){ return {w, h, depth, pix: new Uint8Array(w * h)}; }
  function clear(bm, pen = 0, o){
    bm.pix.fill(pen);
    charge(words(0, bm.w - 1) * bm.h * (bm.depth || 5) * 2, o);
  }

  // a pixel under a draw mode: on = the source bit is set
  function put(bm, i, on, pen, mode, bg, pm){
    if (mode & INVERSVID) on = !on;
    if (mode & COMPLEMENT){ if (on) bm.pix[i] ^= pm; return; }
    if (!on && !(mode & JAM2)) return;
    const v = on ? pen : bg;
    bm.pix[i] = (bm.pix[i] & ~pm) | (v & pm);
  }

  function fill(bm, x0, y0, x1, y1, pen, o){
    if (x1 < x0 || y1 < y0) return;
    const ox0 = x0, ox1 = x1, oy0 = y0, oy1 = y1;
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(bm.w - 1, x1); y1 = Math.min(bm.h - 1, y1);
    const pm = planesOf(bm, o), mode = o && o.mode || JAM1;
    if (x1 >= x0 && y1 >= y0){
      for (let y = y0; y <= y1; y++){
        const r = y * bm.w;
        if (mode === JAM1 || mode === JAM2){
          if ((pm | ((1 << (bm.depth || 5)) - 1)) === pm) bm.pix.fill(pen & pm, r + x0, r + x1 + 1);
          else for (let x = x0; x <= x1; x++) bm.pix[r + x] = (bm.pix[r + x] & ~pm) | (pen & pm);
        } else for (let x = x0; x <= x1; x++) put(bm, r + x, true, pen, mode, o && o.bg || 0, pm);
      }
    }
    charge(words(ox0, ox1) * (oy1 - oy0 + 1) * popcount(pm & ((1 << (bm.depth || 5)) - 1)) * 2, o);
  }

  function pixel(bm, x, y, pen, o){
    if (x < 0 || y < 0 || x >= bm.w || y >= bm.h) return;
    put(bm, y * bm.w + x, true, pen, o && o.mode || JAM1, o && o.bg || 0, planesOf(bm, o));
    charge(0, o);
  }
  const get = (bm, x, y) => (x < 0 || y < 0 || x >= bm.w || y >= bm.h) ? -1 : bm.pix[y * bm.w + x];

  function line(bm, x0, y0, x1, y1, pen, o){
    const pm = planesOf(bm, o), mode = o && o.mode || JAM1, bg = o && o.bg || 0;
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx - dy, n = 0;
    for (;;){
      if (x0 >= 0 && y0 >= 0 && x0 < bm.w && y0 < bm.h) put(bm, y0 * bm.w + x0, true, pen, mode, bg, pm);
      n++;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy){ err -= dy; x0 += sx; }
      if (e2 < dx){ err += dx; y0 += sy; }
    }
    charge(n * 4 * popcount(pm & ((1 << (bm.depth || 5)) - 1)), o);
  }

  function blit(src, sx, sy, dst, dx, dy, w, h, o){
    o = o || {};
    const op = o.op || 'copy';
    let mask = o.mask === true ? src.mask : o.mask;
    if (mask && mask.pix) mask = mask.pix;
    if (!mask && op === 'cookie') mask = src.mask;
    const tr = o.transparent;
    const pm = planesOf(dst, o);
    const ow = w, oh = h;
    // clip to both bitmaps
    if (sx < 0){ dx -= sx; w += sx; sx = 0; }
    if (sy < 0){ dy -= sy; h += sy; sy = 0; }
    if (dx < 0){ sx -= dx; w += dx; dx = 0; }
    if (dy < 0){ sy -= dy; h += dy; dy = 0; }
    w = Math.min(w, src.w - sx, dst.w - dx);
    h = Math.min(h, src.h - sy, dst.h - dy);
    const S = src.pix, D = dst.pix, fn = typeof op === 'function' ? op : null;
    // overlapping copies inside one bitmap go the safe way, as DESC mode did
    const back = src === dst && (sy < dy || (sy === dy && sx < dx));
    for (let j = 0; j < h; j++){
      const yy = back ? h - 1 - j : j;
      const si = (sy + yy) * src.w + sx, di = (dy + yy) * dst.w + dx;
      for (let k = 0; k < w; k++){
        const i = back ? w - 1 - k : k;
        const s = S[si + i];
        if (tr !== undefined && s === tr) continue;
        const m = mask ? mask[si + i] : 1;
        const d = D[di + i];
        let v;
        if (fn) v = fn(s, d, m);
        else switch (op){
          case 'copy': v = s; break;
          case 'cookie': if (!m) continue; v = s; break;
          case 'complement': if (!(mask ? m : s)) continue; v = d ^ pm; break;
          case 'clear': if (!(mask ? m : s)) continue; v = 0; break;
          case 'set': if (!(mask ? m : s)) continue; v = o.pen; break;
          case 'or': v = d | s; break;
          case 'and': v = d & s; break;
          case 'xor': v = d ^ s; break;
          default: throw new Error('E.gfx.blit: unknown op ' + op);
        }
        D[di + i] = (d & ~pm) | (v & pm);
      }
    }
    if (ow > 0 && oh > 0){
      const shifted = ((sx ^ dx) & 15) ? 1 : 0;
      const cyc = (op === 'copy' || op === 'or' || op === 'xor' && !mask) ? (op === 'copy' ? 2 : 3)
        : (op === 'complement' || op === 'clear' || op === 'set') && !mask ? 2 : 4;
      charge((words(dx, dx + ow - 1) + shifted) * oh * popcount(pm & ((1 << (dst.depth || 5)) - 1)) * cyc, o);
    }
  }

  function areaFill(bm, points, pen, o){
    const polys = Array.isArray(points[0][0]) ? points : [points];
    const pm = planesOf(bm, o), mode = o && o.mode || JAM1;
    const edges = [];
    let ymin = Infinity, ymax = -Infinity, xmin = Infinity, xmax = -Infinity;
    for (const p of polys){
      for (let i = 0; i < p.length; i++){
        const a = p[i], b = p[(i + 1) % p.length];
        ymin = Math.min(ymin, a[1]); ymax = Math.max(ymax, a[1]);
        xmin = Math.min(xmin, a[0]); xmax = Math.max(xmax, a[0]);
        if (a[1] !== b[1]) edges.push(a[1] < b[1] ? [a, b] : [b, a]);
      }
    }
    for (let y = Math.max(0, ymin); y <= Math.min(bm.h - 1, ymax); y++){
      const xs = [];
      for (const [a, b] of edges)
        if ((y >= a[1] && y < b[1]) || (y === ymax && y === b[1]))
          xs.push(Math.round(a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])));
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2){
        const x0 = Math.max(0, xs[i]), x1 = Math.min(bm.w - 1, xs[i + 1]);
        for (let x = x0; x <= x1; x++) put(bm, y * bm.w + x, true, pen, mode, 0, pm);
      }
    }
    if (o && o.outline !== undefined)
      for (const p of polys) for (let i = 0; i < p.length; i++){
        const a = p[i], b = p[(i + 1) % p.length];
        line(bm, a[0], a[1], b[0], b[1], o.outline, {planes: pm, noCharge: true});
      }
    // the Amiga: edges into the TmpRas, a fill blit over it, a cookie-cut per plane
    if (ymax >= ymin){
      const wd = words(xmin, xmax) + 1, rows = ymax - ymin + 1;
      charge(wd * rows * (2 + 2 + 4 * popcount(pm & ((1 << (bm.depth || 5)) - 1))), o);
    }
  }

  function scroll(bm, dx, dy, x0, y0, x1, y1, o){
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(bm.w - 1, x1); y1 = Math.min(bm.h - 1, y1);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, f = o && o.fill || 0;
    if (w <= 0 || h <= 0) return;
    const old = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) old.set(bm.pix.subarray((y0 + y) * bm.w + x0, (y0 + y) * bm.w + x0 + w), y * w);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++){
        const sx = x + dx, sy = y + dy;
        bm.pix[(y0 + y) * bm.w + x0 + x] = (sx >= 0 && sy >= 0 && sx < w && sy < h) ? old[sy * w + sx] : f;
      }
    charge(words(x0, x1) * h * (bm.depth || 5) * 4, o);
  }

  // ---- fonts ----
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const s16v = v => (v << 16) >> 16;
  // the first code/data hunk of an Amiga load file
  function firstHunk(b){
    if (be32(b, 0) !== 0x3F3) return null;
    let o = 4;
    while (be32(b, o)) o += 4 + be32(b, o) * 4;
    o += 4;
    const first = be32(b, o + 4), last = be32(b, o + 8);
    o += 12 + (last - first + 1) * 4;
    const type = be32(b, o) & 0x3FFFFFFF;
    if (type !== 0x3E9 && type !== 0x3EA) return null;
    return b.subarray(o + 8, o + 8 + be32(b, o + 4) * 4);
  }
  // A font hunk: MOVEQ #0,D0 / RTS, a DiskFontHeader (Node, dfh_FileID $0F80,
  // Revision, Segment, Name[32]) and its TextFont; with one hunk the relocated
  // pointers are offsets into it.
  function fontFromHunk(file, name){
    const h = firstHunk(file);
    if (!h) return null;
    const DFH = 4, TF = DFH + 54;
    if (be16(h, DFH + 14) !== 0x0F80) return null;
    const lo = h[TF + 32], hi = h[TF + 33], n = hi - lo + 2;
    const pData = be32(h, TF + 34), pLoc = be32(h, TF + 40), pSpace = be32(h, TF + 44), pKern = be32(h, TF + 48);
    const loc = new Uint32Array(n);
    for (let i = 0; i < n; i++) loc[i] = be32(h, pLoc + i * 4);
    const wordsOf = p => { if (!p) return null; const a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = s16v(be16(h, p + i * 2)); return a; };
    return {name, tf_YSize: be16(h, TF + 20), tf_Style: h[TF + 22], tf_Flags: h[TF + 23],
      tf_XSize: be16(h, TF + 24), tf_Baseline: be16(h, TF + 26), tf_BoldSmear: be16(h, TF + 28),
      tf_LoChar: lo, tf_HiChar: hi, tf_CharData: h.subarray(pData), tf_Modulo: be16(h, TF + 38),
      tf_CharLoc: loc, tf_CharSpace: wordsOf(pSpace), tf_CharKern: wordsOf(pKern)};
  }
  function assetFile(name){
    if (!E.assets) return null;
    let b = null;
    try { b = E.assets.font ? E.assets.font(name) : E.assets.file('FONTS:' + name); } catch (e) { b = null; }
    return b || null;
  }
  const fonts = new Map();
  // FONTS:name is a FontContentsHeader ($0F00, count, then 260-byte entries:
  // file name[256], YSize, Style, Flags); its entries [{file, ysize}], or null
  function contentsOf(c){
    if (!(c && be16(c, 0) === 0x0F00)) return null;
    const list = [];
    for (let i = 0; i < be16(c, 2); i++){
      const o = 4 + i * 260;
      let s = '';
      for (let j = 0; j < 256 && c[o + j]; j++) s += String.fromCharCode(c[o + j]);
      list.push({file: s, ysize: be16(c, o + 256)});
    }
    return list;
  }
  // the standalone port's fonts (E.store.fonts, lib/store/fonts.js: the
  // contents entries and TextFonts the files give), or null: the files
  const storeFonts = () => E.store && E.store.fonts && E.assets ? E.store.fonts : null;
  // the entry of this height (else the nearest) names the glyph file
  function font(name, size){
    const key = name.toLowerCase() + '/' + size;
    if (fonts.has(key)) return fonts.get(key);
    let f = null;
    const S = storeFonts();
    if (name.toLowerCase() === 'topaz.font') f = E.gfx.topaz8;
    else {
      const list = S ? S.contents(E.assets.resolve('FONTS:' + name)) : contentsOf(assetFile(name));
      if (list){
        list.sort((a, b) => Math.abs(a.ysize - size) - Math.abs(b.ysize - size));
        if (list.length){
          if (S) f = S.textFont(E.assets.resolve('FONTS:' + list[0].file), name);
          else {
            const g = assetFile(list[0].file);
            if (g) f = fontFromHunk(g, name);
          }
        }
      }
    }
    if (f) fonts.set(key, f);
    return f || null;
  }
  const byteOf = (s, i) => typeof s === 'string' ? (i < s.length ? s.charCodeAt(i) & 0xFF : 0) : (s.buf[s.off + i] || 0);
  const lenOf = s => { if (typeof s === 'string') { const z = s.indexOf('\0'); return z < 0 ? s.length : z; } let n = 0; while (s.buf[s.off + n]) n++; return n; };
  function glyph(f, c){ return (c < f.tf_LoChar || c > f.tf_HiChar) ? f.tf_HiChar - f.tf_LoChar + 1 : c - f.tf_LoChar; }
  function adv(f, i){ return {k: f.tf_CharKern ? f.tf_CharKern[i] : 0, s: f.tf_CharSpace ? f.tf_CharSpace[i] : f.tf_XSize}; }
  function textWidth(f, str, count){
    if (count === undefined) count = lenOf(str);
    let w = 0;
    for (let n = 0; n < count; n++){ const a = adv(f, glyph(f, byteOf(str, n))); w += a.k + a.s; }
    return w;
  }
  function text(bm, f, x, y, str, pen, mode = JAM1, o){
    const count = o && o.count !== undefined ? o.count : lenOf(str);
    const pm = planesOf(bm, o), bg = o && o.bg || 0;
    const top = y - f.tf_Baseline, H = f.tf_YSize, data = f.tf_CharData, mod = f.tf_Modulo;
    let cost = 0;
    for (let n = 0; n < count; n++){
      const i = glyph(f, byteOf(str, n)), a = adv(f, i);
      const loc = f.tf_CharLoc[i] >>> 0, b0 = loc >>> 16, bw = loc & 0xFFFF;
      const gx = x + a.k;
      if ((mode & JAM2) && !(mode & COMPLEMENT))
        for (let r = 0; r < H; r++) for (let c = 0; c < a.s; c++){
          const px = x + c, py = top + r;
          if (px >= 0 && py >= 0 && px < bm.w && py < bm.h) put(bm, py * bm.w + px, false, pen, mode, bg, pm);
        }
      for (let r = 0; r < H; r++){
        const py = top + r;
        if (py < 0 || py >= bm.h) continue;
        for (let b = 0; b < bw; b++){
          const px = gx + b;
          if (px < 0 || px >= bm.w) continue;
          const bp = b0 + b;
          const on = (data[r * mod + (bp >> 3)] >> (7 - (bp & 7))) & 1;
          if (on || (mode & INVERSVID)) put(bm, py * bm.w + px, !!on, pen, mode & ~JAM2, bg, pm);
        }
      }
      cost += (((bw + 15) >> 4) + 1) * H;
      x += a.k + a.s;
    }
    // BltTemplate per character: an A B C D blit per plane
    charge(cost * popcount(pm & ((1 << (bm.depth || 5)) - 1)) * 4, o);
    return x;
  }

  return {JAM1, JAM2, COMPLEMENT, INVERSVID, bitmap, clear, fill, pixel, get, line, blit, areaFill,
    scroll, font, fontFromHunk, firstHunk, text, textWidth, charge,
    set charging(v){ charging = !!v; }, get charging(){ return charging; },
    set costScale(v){ costScale = +v || 1; }, get costScale(){ return costScale; }};
})();

// ---- E.gl: graphics.library names on RastPorts over E.gfx bitmaps ----
// A RastPort is {BitMap (an E.gfx bitmap), FgPen, BgPen, DrawMode, Mask,
// Font, cp_x, cp_y, AOlPen, Flags, AreaInfo}. Only calls that are 1:1:
//   InitRastPort, SetAPen, SetBPen, SetDrMd, SetWrMsk, SetFont, Move, Draw,
//   RectFill, WritePixel, ReadPixel, SetRast, Text, TextLength, BltBitMap,
//   BltClear (whole bitmap), AreaMove/AreaDraw/AreaEnd (polygon collected
//   on rp, filled by E.gfx.areaFill), OpenDiskFont(ta)/OpenFont(ta) ->
//   E.gfx.font, CloseFont (nothing).
// InitRastPort defaults are 1.3's: FgPen -1 (all bits), BgPen 0, JAM2,
// Mask $FF, topaz 8.
E.gl = (() => {
  const g = E.gfx;
  const opts = rp => ({planes: rp.Mask & 0xFF, mode: rp.DrawMode, bg: rp.BgPen & 0xFF});
  const pen = p => p & 0xFF;
  const gl = {
    JAM1: 0, JAM2: 1, COMPLEMENT: 2, INVERSVID: 4,
    InitRastPort(rp){
      Object.assign(rp, {Layer: 0, BitMap: 0, Mask: 0xFF, FgPen: -1, BgPen: 0, AOlPen: -1,
        DrawMode: 1, Flags: 0, cp_x: 0, cp_y: 0, AreaInfo: 0, TxSpacing: 0});
      gl.SetFont(rp, g.topaz8);
      return rp;
    },
    SetAPen(rp, p){ rp.FgPen = s8(p); },
    SetBPen(rp, p){ rp.BgPen = s8(p); },
    SetOPen(rp, p){ rp.AOlPen = s8(p); rp.Flags |= 8; },
    SetDrMd(rp, m){ rp.DrawMode = m & 0xFF; },
    SetWrMsk(rp, m){ rp.Mask = m & 0xFF; },
    SetFont(rp, f){ if (!f) return; rp.Font = f; rp.TxHeight = f.tf_YSize; rp.TxWidth = f.tf_XSize; rp.TxBaseline = f.tf_Baseline; },
    Move(rp, x, y){ rp.cp_x = s16(x); rp.cp_y = s16(y); },
    Draw(rp, x, y){
      x = s16(x); y = s16(y);
      g.line(rp.BitMap, rp.cp_x, rp.cp_y, x, y, pen(rp.FgPen), opts(rp));
      rp.cp_x = x; rp.cp_y = y;
    },
    RectFill(rp, x0, y0, x1, y1){
      const o = opts(rp);
      // a solid pattern is all "set": INVERSVID turns it all "clear"
      if (o.mode & 4){ if (!(o.mode & 1)) return; o.mode = 1; g.fill(rp.BitMap, s16(x0), s16(y0), s16(x1), s16(y1), o.bg, o); return; }
      g.fill(rp.BitMap, s16(x0), s16(y0), s16(x1), s16(y1), pen(rp.FgPen), o);
    },
    WritePixel(rp, x, y){ g.pixel(rp.BitMap, s16(x), s16(y), pen(rp.FgPen), opts(rp)); return 0; },
    ReadPixel(rp, x, y){ return g.get(rp.BitMap, s16(x), s16(y)); },
    SetRast(rp, p){ g.fill(rp.BitMap, 0, 0, rp.BitMap.w - 1, rp.BitMap.h - 1, pen(p), {planes: rp.Mask & 0xFF}); },
    Text(rp, str, count){
      rp.cp_x = s16(g.text(rp.BitMap, rp.Font, rp.cp_x, rp.cp_y, str, pen(rp.FgPen), rp.DrawMode,
        Object.assign(opts(rp), {count})));
      return 0;
    },
    TextLength(rp, str, count){ return g.textWidth(rp.Font, str, count) & 0xFFFF; },
    // BltBitMap(src, sx, sy, dst, dx, dy, w, h, minterm, mask): the minterm
    // per plane with A = 1, B = source bit, C = destination bit
    BltBitMap(src, sx, sy, dst, dx, dy, w, h, minterm = 0xC0, mask = 0xFF){
      const lf = minterm & 0xF0;
      let op;
      if (lf === 0xC0) op = 'copy';
      else if (lf === 0x00) op = (s, d) => 0;
      else op = (s, d) => {
        let v = 0;
        for (let b = 0; b < 8; b++){
          const sb = (s >> b) & 1, db = (d >> b) & 1;
          if ((lf >> (4 + sb * 2 + db)) & 1) v |= 1 << b;
        }
        return v;
      };
      g.blit(src, sx, sy, dst, dx, dy, w, h, {op, planes: mask & 0xFF});
      return w > 0 && h > 0 ? 1 : 0;
    },
    BltClear(bm){ g.clear(bm, 0); },
    AreaMove(rp, x, y){ (rp._area = rp._area || []).push([[s16(x), s16(y)]]); return 0; },
    AreaDraw(rp, x, y){ const a = rp._area = rp._area || [[[rp.cp_x, rp.cp_y]]]; a[a.length - 1].push([s16(x), s16(y)]); return 0; },
    AreaEnd(rp){
      if (rp._area && rp._area.length){
        const o = opts(rp);
        if (rp.Flags & 8) o.outline = pen(rp.AOlPen);
        g.areaFill(rp.BitMap, rp._area, pen(rp.FgPen), o);
      }
      rp._area = null;
      return 0;
    },
    OpenDiskFont(ta){ return g.font(typeof ta.ta_Name === 'string' ? ta.ta_Name : jstr(ta.ta_Name), ta.ta_YSize) || 0; },
    OpenFont(ta){ return gl.OpenDiskFont(ta); },
    CloseFont(f){},
  };
  return gl;
})();
