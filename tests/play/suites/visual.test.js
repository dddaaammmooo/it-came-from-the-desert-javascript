#!/usr/bin/env node
'use strict';
// tests/play/suites/visual.test.js - UI identity: the screens the ORIGINAL
// game showed in the emulator (the PNG screenshots tests/emu/pathways.py
// took in every run dir of build/emutest/coverage.json) rendered again by
// the port through the play API, compared pixel by pixel.
//
// Where the original took its pictures (tests/emu/pathways.py Run.shot),
// this suite takes the port's, at the same program points of the same
// pathway run (tests/play/pathways.js run, unchanged):
//   NN-map.png      Run.trip: the map up, its messages pressed away, before
//                   the arrow is steered   -> Player.travel / Player.save entry
//   NN-end-map.png  save_and_read: the map before the final save sign
//                                          -> Player.save entry
//   NN-menu.png     do_input menu/door/wells/homemenu: the menu screen
//                   returned by next_screen -> the menu driver's ctx.next
//   NN-look.png     do_input look            -> the look driver's ctx.next
//   NN-ending.png   check_ending: the ending's text seen -> Player.ending
//   NN-menu.png     misread (log.txt "not the menu expected"): a message in
//                   the text box before the menu -> class "message", against
//                   the waiting texts the port pressed before that menu
// (timeout.png is the emulator harness's failure dump; last.png its grab
// when the emulator stopped, after the save, at no program point: neither
// is compared.) Shots are paired per class (map+end-map, menu, look,
// ending) in order; messages per menu input.
// Text is exact: any differing pixel inside the text box or the map's
// location box is a finding whatever THRESHOLD says (textDiff).
//
// Geometry and colour: an original PNG is the 320x200 game display (every
// other hires pixel of FS-UAE's frame from game pixel (37,46), emu.py
// GAME_X/GAME_Y), colours 12-bit $RGB scaled x17. The port's E.screen.frame
// is 384x272 (ABGR words) with the display window at (32,44) by default; the
// crop offset is ORIGIN below (measured: see --align). Both are compared in
// 12-bit colour (each channel >> 4), so palette scaling does not count.
// Per screen: pct = differing pixels / 64000 * 100, also split into the
// picture (rows 0-133) and the text box (rows 134-199); best = the lowest
// pct within +-2 pixels of ORIGIN (a shifted screen shows up as best < pct).
// A screen over THRESHOLD % (default 0.1, VISUAL_THRESHOLD) is a finding (a
// port difference to look at, not a harness failure).
// What is NOT the port's doing, and so not counted: when the shot is taken
// the waiting screen settles (frames run with no input until its text box
// stands still, as the emulator sat while it grabbed); an animation the
// original caught in another phase is searched for (up to 3000 frames, the
// text box unchanged); the map's arrow and the place it rests on depend on
// each harness's steering (both arrows' boxes masked: masked_pct); a town
// map scrolled to another spot by the steering path matches shifted
// (scroll, harness). Pathway outcomes are unchanged by this (all-4 against
// a plain sweep: 0 differences in status or end save).
//
//   node tests/play/suites/visual.test.js              the test: a fixed set
//        of pathways covering every screenshot class (~1 min); exit 1 when a
//        screen is over the threshold or a pathway cannot be compared
//   node tests/play/suites/visual.test.js --all [--jobs J] [--kind K,..]
//        [--ids ID,..|@FILE|PREFIX*] [--sample N] [--out RUN] [--timeout SEC]
//        every pathway whose original run has screenshots (status pass by
//        default; --any-status: all with a run dir), in up to 47 worker
//        processes (+1 = 48 node processes)
//   node tests/play/suites/visual.test.js --one ID [--out DIR]
//   node tests/play/suites/visual.test.js --pathways [--all ...] > F
//        the ids in scope (the test's set, or with --all/--kind/--ids the
//        selection), for node tests/play/sweep.js --out R --ids @F
//   node tests/play/suites/visual.test.js --align ID   offset search
//
// Output (only under build/webport/play/visual/RUN/): per pathway
// pathways/<id>/{result.json (pathways.js's), visual.json, port-NN-<class>.png
// for every shot, diff-NN-<class>.png (red = differing pixels) for screens
// over the threshold}; RUN/visual.json (every screen), RUN/summary.txt.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const {fork} = require('child_process');

const PLAY = path.join(__dirname, '..');
const play = require(path.join(PLAY, 'play.js'));
const story = require(path.join(PLAY, 'story.js'));

const ROOT = story.ROOT;
const OUT = path.join(story.OUT, 'play', 'visual');
const GW = 320, GH = 200, TEXT_TOP = 134;
const ORIGIN = {x: 32, y: 44};          // the port frame's pixel that is the PNG's (0,0)
const THRESHOLD = +(process.env.VISUAL_THRESHOLD || 0.1);   // % of the display (64 pixels)
const MAX_WORKERS = 47;

// ---- PNG ------------------------------------------------------------------
function pngRead(file){
  const d = fs.readFileSync(file);
  let pos = 8, w = 0, h = 0, depth = 0, ctype = 0;
  const idat = [];
  while (pos < d.length){
    const n = d.readUInt32BE(pos), kind = d.toString('latin1', pos + 4, pos + 8);
    const body = d.subarray(pos + 8, pos + 8 + n);
    if (kind === 'IHDR'){ w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; }
    else if (kind === 'IDAT') idat.push(body);
    pos += 12 + n;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error(`${file}: only 8-bit RGB/RGBA PNGs`);
  const bpp = ctype === 2 ? 3 : 4, stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rgb = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride), i = 0;
  for (let y = 0; y < h; y++){
    const ft = raw[i++], line = Buffer.from(raw.subarray(i, i + stride));
    i += stride;
    for (let k = 0; k < stride; k++){
      const a = k >= bpp ? line[k - bpp] : 0, b = prev[k], c = k >= bpp ? prev[k - bpp] : 0;
      let v = line[k];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4){ const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[k] = v & 255;
    }
    for (let x = 0; x < w; x++){ const s = x * bpp, o = (y * w + x) * 3; rgb[o] = line[s]; rgb[o + 1] = line[s + 1]; rgb[o + 2] = line[s + 2]; }
    prev = line;
  }
  return {w, h, rgb};
}
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf){ let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function pngWrite(file, w, h, rgb){
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const chunk = (kind, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const kd = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(kd));
    return Buffer.concat([len, kd, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, {level: 6})), chunk('IEND', Buffer.alloc(0))]));
}

// ---- frames -----------------------------------------------------------------
// the port's last rendered frame (E.screen.frame, rendered at each frame
// boundary: 384x272 words 0xAABBGGRR) as 12-bit colours
function grab(player){
  const E = player.E, W = E.screen.width, H = E.screen.height, f = E.screen.frame;
  const out = new Uint16Array(W * H);
  for (let i = 0; i < W * H; i++){ const v = f[i]; out[i] = ((v & 0xF0) << 4) | ((v >> 8) & 0xF0) | ((v >> 20) & 0x0F); }
  return {W, H, c12: out, frame: player.frame};
}
// the text box's inside (its frame's side columns carry moving studs on
// some screens: not text)
const boxKey = p => { let h = 0; for (let y = TEXT_TOP; y < GH; y++){ const r = (y + ORIGIN.y) * p.W + ORIGIN.x; for (let x = 12; x < GW - 12; x++) h = (Math.imul(h, 31) + p.c12[r + x]) | 0; } return h; };
const fullKey = p => { let h = 0; for (let i = 0; i < p.c12.length; i += 3) h = (Math.imul(h, 31) + p.c12[i]) | 0; return h; };
// The screen a waiting loop shows. The play API calls a screen waiting as
// soon as its loop polls, which can be frames before its drawing reaches
// the display (a scene's menu: 6 frames, the next page flip). The original
// harness pictured a screen its OCR had already read. So: let the waiting
// screen run (no input: the stick centred, fire up, as the emulator sat
// while it grabbed) until the text box has stood still for SETTLE frames,
// keeping every distinct frame since the box last changed: the animation's
// pages (a flickering torch, a page flip every 6 frames) the original's
// picture may have caught in any phase. At most SETTLE_MAX frames.
const SETTLE = 16, SETTLE_MAX = 150;
// On the town map there is no text box to watch (the bottom rows are map,
// with the blinking frame round the current place): every frame counts.
async function settle(player, cls){
  const keyOf = cls === 'map' ? () => 0 : boxKey;
  let cur = grab(player), key = keyOf(cur), same = 0;
  let cands = new Map([[fullKey(cur), cur]]);
  for (let n = 0; n < SETTLE_MAX && same < SETTLE; n++){
    const s = player.screen();
    if (!s.waiting) break;
    await player.step(1);
    cur = grab(player);
    const k = keyOf(cur);
    if (k !== key){ key = k; same = 0; cands = new Map(); } else same++;
    if (cands.size < 12) cands.set(fullKey(cur), cur);
  }
  return [...cands.values()];
}
// an original PNG (320x200 8-bit RGB, $RGB x17) as 12-bit colours
function orig12(png){
  const out = new Uint16Array(png.w * png.h);
  for (let i = 0; i < out.length; i++)
    out[i] = ((png.rgb[3 * i] >> 4) << 8) | ((png.rgb[3 * i + 1] >> 4) << 4) | (png.rgb[3 * i + 2] >> 4);
  return out;
}
// differing pixels with the port's crop at (ox, oy)
function diffCount(o, p, ox, oy, mask){
  let all = 0, text = 0, masked = 0;
  for (let y = 0; y < GH; y++){
    const py = y + oy, prow = py * p.W;
    for (let x = 0; x < GW; x++){
      const px = x + ox;
      const pc = py >= 0 && py < p.H && px >= 0 && px < p.W ? p.c12[prow + px] : -1;
      if (pc === o[y * GW + x]) continue;
      if (mask && mask.some(m => m && x >= m.x0 && x <= m.x1 && y >= m.y0 && y <= m.y1)){ masked++; continue; }
      all++; if (y >= TEXT_TOP) text++;
    }
  }
  return {all, text, pic: all - text, masked};
}
const pct = (n, of) => Math.round(n / of * 100000) / 1000;
function compareShot(origFile, port, opt = {}){
  const png = pngRead(origFile);
  if (png.w !== GW || png.h !== GH) return {error: `original ${png.w}x${png.h}, not ${GW}x${GH}`};
  const o = orig12(png);
  const d = diffCount(o, port, ORIGIN.x, ORIGIN.y, opt.mask);
  let best = {pct: pct(d.all, GW * GH), dx: 0, dy: 0};
  if (d.all){
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++){
      if (!dx && !dy) continue;
      const e = diffCount(o, port, ORIGIN.x + dx, ORIGIN.y + dy);
      if (pct(e.all, GW * GH) < best.pct) best = {pct: pct(e.all, GW * GH), dx, dy};
    }
  }
  const r = {pct: pct(d.all, GW * GH), masked_pct: opt.mask ? pct(d.masked, GW * GH) : undefined, pic_pct: pct(d.pic, GW * TEXT_TOP), text_pct: pct(d.text, GW * (GH - TEXT_TOP)),
    best_pct: best.pct, best_shift: best.dx || best.dy ? [best.dx, best.dy] : null};
  r.colours = colourStats(o, port);
  if (opt.dump){
    pngWrite(opt.dump.port, GW, GH, cropRGB(port));
    if (r.pct > 0) pngWrite(opt.dump.diff, GW, GH, diffRGB(o, port));
  }
  return r;
}
// a hint for a finding: the original's and the port's most common colours that differ
function colourStats(o, p){
  const ho = new Map(), hp = new Map();
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++){
    const a = o[y * GW + x], b = p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x];
    if (a === b) continue;
    ho.set(a, (ho.get(a) || 0) + 1); hp.set(b, (hp.get(b) || 0) + 1);
  }
  const top = h => [...h].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([c, n]) => '$' + c.toString(16).padStart(3, '0') + ':' + n);
  return ho.size ? {orig: top(ho), port: top(hp)} : null;
}
const rgb12 = c => [((c >> 8) & 15) * 17, ((c >> 4) & 15) * 17, (c & 15) * 17];
function cropRGB(p){
  const b = Buffer.alloc(GW * GH * 3);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++){
    const [r, g, bl] = rgb12(p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x]);
    const o = (y * GW + x) * 3; b[o] = r; b[o + 1] = g; b[o + 2] = bl;
  }
  return b;
}
// the original dimmed, differing pixels red
function diffRGB(o, p){
  const b = Buffer.alloc(GW * GH * 3);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++){
    const a = o[y * GW + x], k = (y * GW + x) * 3;
    if (a !== p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x]){ b[k] = 255; b[k + 1] = 0; b[k + 2] = 0; }
    else { const [r, g, bl] = rgb12(a); b[k] = r >> 2; b[k + 1] = g >> 2; b[k + 2] = bl >> 2; }
  }
  return b;
}

// ---- the original's screenshots ------------------------------------------------
const CLASS = {map: 'map', 'end-map': 'map', menu: 'menu', look: 'look', ending: 'ending'};
// The emulator harness re-shot a menu when its OCR read something else in
// the text box first (pathways.py do_input: "not the menu expected (...):
// a message?" in the run's log.txt, then a press and a new shot): those
// shots picture a message, not the menu, and the port's menu driver has
// no such step. They are marked misread (from the log: per menu input,
// one misread shot per such line) and left out of the pairing.
const MENU_INPUTS = new Set(['menu', 'door', 'wells', 'homemenu']);
function originalShots(dir){
  if (!dir || !fs.existsSync(dir)) return [];
  const shots = fs.readdirSync(dir).map(f => /^(\d+)-(.+)\.png$/.exec(f)).filter(m => m && CLASS[m[2]])
    .sort((a, b) => +a[1] - +b[1]).map(m => ({n: +m[1], name: m[2], cls: CLASS[m[2]], file: path.join(dir, m[0])}));
  const log = path.join(dir, 'log.txt');
  if (!fs.existsSync(log)) return shots;
  const plan = [], forcedBefore = [];
  let forced = false;
  for (const line of fs.readFileSync(log, 'utf8').split('\n')){
    const m = /^input \d+: (\{.*)/.exec(line);
    if (m){ const d = /"decision": "(\w+)"/.exec(m[1]); if (d && MENU_INPUTS.has(d[1])){ plan.push(0); forcedBefore.push(forced); forced = false; } }
    else if (/^not the menu expected/.test(line) && plan.length) plan[plan.length - 1]++;
    else if (/^game: forcing /.test(line)) forced = true;
  }
  const menus = shots.filter(s => s.cls === 'menu');
  const flags = plan.flatMap(n => [...Array(n).fill(true), false]);
  const group = plan.flatMap((n, g) => Array(n + 1).fill(g));
  // a run that stopped inside a menu input took fewer shots than planned
  if (plan.some(n => n) && flags.length >= menus.length) menus.forEach((s, i) => { s.misread = flags[i]; s.group = group[i]; });
  // A misread shot pictures the message the original showed in the text
  // box before menu input `group` (pathways.py: a message drawn in the
  // menu's light pen): it is compared, as class "message", with the
  // waiting texts the port pressed through before that menu (see shoot).
  // forced: an action game was forced (games.py force_game) since the
  // previous menu input, so the picture behind the message is that game's
  // field as the force left it.
  for (const s of menus) if (s.misread){ s.cls = 'message'; s.forced = !!forcedBefore[s.group]; }
  return shots;
}

// ---- the port's shots: hooks on the play API (this process only) -------------------
// The program points of tests/emu/pathways.py's Run.shot, as wrappers of
// Player methods and of the menu/look drivers' ctx.next. A shot lets the
// waiting screen settle (see settle: frames pass with no input, as they
// did while the emulator harness grabbed its picture) and pairs it with
// the original's next screenshot of its class at once.
// The map's arrow (map.js: the arrow brush drawn with its tip at CursorX-17,
// CursorY-18, about 20x20) rests where the harness's steering stopped it:
// tests/emu's recipes.travel and the play API's travel stop at different
// points of the same place. Differences inside the arrow's box (widened by
// ARROW_SLACK each way) are counted apart (masked_pct), not as a finding.
const ARROW_SLACK = 10;
const arrowMask = c => c && {x0: c[0] - 17 - ARROW_SLACK, x1: c[0] + 3 + ARROW_SLACK, y0: c[1] - 18 - ARROW_SLACK, y1: c[1] + 1 + ARROW_SLACK};
// ... and where the original's arrow rests further away: its white body
// (the port's arrow pixels of the arrow's lightest colour, as a template)
// looked for over the whole original picture; found (90% of the template),
// its box is masked too.
function origArrowMask(o, p, c){
  if (!c) return null;
  const at = (x, y) => p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x];
  const x0 = c[0] - 17, y0 = c[1] - 18, pts = [];
  let light = -1;
  for (let y = y0; y <= y0 + 19; y++) for (let x = x0; x <= x0 + 20; x++)
    if (x >= 0 && x < GW && y >= 0 && y < GH){ const v = at(x, y), l = (v >> 8) + ((v >> 4) & 15) + (v & 15); if (l > light) light = l; }
  for (let y = y0; y <= y0 + 19; y++) for (let x = x0; x <= x0 + 20; x++)
    if (x >= 0 && x < GW && y >= 0 && y < GH){ const v = at(x, y); if ((v >> 8) + ((v >> 4) & 15) + (v & 15) === light) pts.push([x - x0, y - y0, v]); }
  if (pts.length < 8) return null;
  let best = null;
  for (let oy = -18; oy < GH; oy++) for (let ox = -20; ox < GW; ox++){
    let n = 0;
    for (const [dx, dy, v] of pts){ const x = ox + dx, y = oy + dy; if (x >= 0 && x < GW && y >= 0 && y < GH && o[y * GW + x] === v) n++; }
    if (!best || n > best.n) best = {n, ox, oy};
  }
  if (best.n < 0.9 * pts.length) return null;
  return {x0: best.ox - 2, x1: best.ox + 22, y0: best.oy - 2, y1: best.oy + 21, at: [best.ox + 17, best.oy + 18]};
}
let RUN = null;                           // the current run's shots, or null (not capturing)
async function shoot(player, name){
  if (!RUN || !player) return;
  if (RUN.align){ if (!RUN.port){ RUN.port = (await settle(player))[0]; RUN.cls = CLASS[name]; } return; }
  const cls = CLASS[name], k = RUN.count[cls] = (RUN.count[cls] || 0);
  RUN.count[cls]++;
  const screen = play.describe(player.screen()), frame = player.frame, G = player.G;
  const cursor = cls === 'map' ? [G.CursorX, G.CursorY] : null;
  const o = RUN.orig.filter(x => x.cls === cls)[k];
  if (!o){ RUN.unpaired.push(`port ${cls} shot #${k + 1} (${screen}): no original screenshot`); return; }
  const cands = await settle(player, cls);
  const oc = orig12(pngRead(o.file));
  const mask = cursor ? [arrowMask(cursor)] : null;
  let best = null;
  for (const c of cands){ const d = diffCount(oc, c, ORIGIN.x, ORIGIN.y, mask).all; if (!best || d < best.d) best = {d, c}; }
  // an animation the original caught in another phase (the Drive-In's
  // film, ...): let the waiting screen run on, while its text box stays
  // as it is, and keep the closest frame
  if (mask && best.d){
    const om = origArrowMask(oc, best.c, cursor);
    if (om){ mask.push(om); best.d = diffCount(oc, best.c, ORIGIN.x, ORIGIN.y, mask).all; }
  }
  // the town map scrolled to another spot (the arrow pushed the map at an
  // edge on another path): the map compared shifted, the location box not
  let scroll = null, phase = 0;
  if (pct(best.d, GW * GH) > THRESHOLD && cls === 'map'){
    scroll = mapScroll(oc, best.c, mask);
    if (scroll.pct <= THRESHOLD && scroll.box_pct <= THRESHOLD) scroll.harness = true;
  }
  if (best.d && !(scroll && scroll.harness)) phase = await phaseSearch(player, oc, mask, best, cls);
  if (scroll && !scroll.harness && phase){ scroll = mapScroll(oc, best.c, mask); if (scroll.pct <= THRESHOLD && scroll.box_pct <= THRESHOLD) scroll.harness = true; }
  const tag = String(o.n).padStart(2, '0') + '-' + o.name;
  const r = compareShot(o.file, best.c, {mask, dump: {port: path.join(RUN.out, `port-${tag}.png`), diff: path.join(RUN.out, `diff-${tag}.png`)}});
  const rec = {shot: path.basename(o.file), cls, port_frame: frame, cursor, settled_frames: best.c.frame - frame, candidates: cands.length,
    phase_frames: phase || undefined, port_screen: screen, ...r, scroll: scroll || undefined};
  rec.text_strict = textDiff(oc, best.c, cls, mask);
  rec.over = !r.error && (r.pct > THRESHOLD || rec.text_strict > 0);
  if (rec.over && !rec.text_strict && scroll && scroll.harness){ rec.over = false; rec.harness = `map scrolled by ${scroll.shift} (the harness's steering path)`; }
  RUN.screens.push(rec);
}
// Text is held to no tolerance: one wrong digit of a time or one wrong
// letter is a few pixels, far under THRESHOLD. Any differing pixel inside
// the text box (its inside: the side columns' studs move) or the map's
// location box (outside the arrows' masks) makes the screen a finding.
const TEXT_IN = {x0: 12, x1: GW - 13, y0: TEXT_TOP, y1: GH - 1};
function textDiff(o, p, cls, mask){
  const b = cls === 'map' ? MAP_BOX_IN : TEXT_IN;
  let n = 0;
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++){
    if (p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x] === o[y * GW + x]) continue;
    if (mask && mask.some(m => inBox(m, x, y))) continue;
    n++;
  }
  return n;
}
// the share of the text box frame's side columns (x 0-11 and 308-319,
// the box's rows) that differ
function frameSide(o, p){
  let d = 0, n = 0;
  for (let y = TEXT_TOP; y < GH; y++) for (const x0 of [0, GW - 12]) for (let x = x0; x < x0 + 12; x++){
    n++; if (p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x] !== o[y * GW + x]) d++;
  }
  return d / n;
}
// Before menu input g's menu shot: the original's misread shots of that
// input (messages) against every waiting text the port pressed since the
// previous menu input (the closest one counts; the original took its
// pictures at moments its OCR chose, the port presses each page once).
function messages(player){
  if (!RUN || RUN.align) return;
  const g = RUN.menuIdx++, buf = RUN.msgBuf;
  RUN.msgBuf = [];
  for (const o of RUN.orig.filter(x => x.cls === 'message' && x.group === g)){
    RUN.count.message = (RUN.count.message || 0) + 1;
    if (!buf.length){ RUN.unpaired.push(`original ${path.basename(o.file)}: no port message shot (no waiting text pressed before menu input ${g + 1})`); continue; }
    const oc = orig12(pngRead(o.file));
    let best = null;
    for (const c of buf){ const d = diffCount(oc, c, ORIGIN.x, ORIGIN.y).all; if (!best || d < best.d) best = {d, c}; }
    const tag = String(o.n).padStart(2, '0') + '-message';
    const r = compareShot(o.file, best.c, {dump: {port: path.join(RUN.out, `port-${tag}.png`), diff: path.join(RUN.out, `diff-${tag}.png`)}});
    const rec = {shot: path.basename(o.file), cls: 'message', group: g, port_frame: best.c.frame, candidates: buf.length, port_screen: 'message', ...r};
    rec.text_strict = textDiff(oc, best.c, 'message', null);
    rec.over = !r.error && (r.pct > THRESHOLD || rec.text_strict > 0);
    // After a forced action game the field behind the message is where each
    // harness's force stopped the game (games.py: "stopped at $..." at its
    // own pass; the port forces its own way): picture differences there are
    // the harnesses', not counted - the text box is still held exact. An
    // original shot with no text box at all (its frame's side columns not
    // the port's) pictured the forced game itself, which the port's force
    // never shows: not comparable, not counted either.
    if (rec.over && o.forced){
      const side = frameSide(oc, best.c);
      if (side > 0.5){ rec.over = false; rec.harness = 'the original pictured its forced action game (no text box)'; }
      else if (!rec.text_strict){ rec.over = false; rec.harness = 'forced action game field behind the message'; }
    }
    RUN.screens.push(rec);
  }
}
const PHASE_MAX = +(process.env.VISUAL_PHASE_MAX || 3000);
// A portrait's eye/mouth strip can hold one cel for many passes: !F1's
// F1Eye (Main Street south) keeps its eyes open for WAIT 62 passes, about
// 6 frames each in DoMenu/LookMenu (372 frames), before the 2-pass E3b
// blink the original caught. So the search keeps going through a still
// stretch of up to PHASE_STILL frames.
const PHASE_STILL = +(process.env.VISUAL_PHASE_STILL || 1000);
async function phaseSearch(player, oc, mask, best, cls){
  const keyOf = cls === 'map' ? () => 0 : boxKey;
  const key = keyOf(best.c);
  let n = 0, still = 0, last = fullKey(best.c);
  for (; n < PHASE_MAX && still < PHASE_STILL; n++){
    if (!player.screen().waiting) break;
    await player.step(1);
    const c = grab(player);
    if (keyOf(c) !== key) break;
    const f = fullKey(c);
    if (f === last) still++; else { still = 0; last = f; }
    const d = diffCount(oc, c, ORIGIN.x, ORIGIN.y, mask).all;
    if (d < best.d){ best.d = d; best.c = c; }
    if (!d) break;
  }
  return n;
}
// The map's location box (map.js DPrintCentred box, top left) and the rest.
const MAP_BOX = {x0: 0, x1: 205, y0: 0, y1: 46}, MAP_BOX_IN = {x0: 4, x1: 200, y0: 4, y1: 40};
const inBox = (b, x, y) => b && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
function mapScroll(o, p, mask, R = 12){
  const at = (x, y) => p.c12[(y + ORIGIN.y) * p.W + x + ORIGIN.x];
  let boxDiff = 0, boxN = 0;
  for (let y = MAP_BOX_IN.y0; y <= MAP_BOX_IN.y1; y++) for (let x = MAP_BOX_IN.x0; x <= MAP_BOX_IN.x1; x++){ boxN++; if (at(x, y) !== o[y * GW + x]) boxDiff++; }
  let best = null;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++){
    let d = 0, n = 0;
    for (let y = Math.max(0, -dy); y < Math.min(GH, GH - dy); y++) for (let x = Math.max(0, -dx); x < Math.min(GW, GW - dx); x++){
      if (inBox(MAP_BOX, x, y) || inBox(MAP_BOX, x + dx, y + dy) || (mask || []).some(m => inBox(m, x, y) || inBox(m, x + dx, y + dy))) continue;
      n++;
      if (at(x + dx, y + dy) !== o[y * GW + x]) d++;
    }
    if (n && (!best || d / n < best.r)) best = {r: d / n, shift: [dx, dy], n};
  }
  return {shift: best.shift, pct: Math.round(best.r * 100000) / 1000, compared: best.n, box_pct: pct(boxDiff, boxN)};
}
let hooked = false;
function hook(){
  if (hooked) return;
  hooked = true;
  const P = play.Player.prototype;
  const travel = P.travel, save = P.save, ending = P.ending, press = P.press;
  // the waiting texts pressed before a menu input whose original shots
  // include misread messages: each pictured (settled) before its press
  P.press = async function(opt){
    if (RUN && !RUN.align && RUN.msgGroups && RUN.msgGroups.has(RUN.menuIdx) && this.screen().waiting){
      RUN.msgBuf.push(...await settle(this, 'message'));
      if (RUN.msgBuf.length > 96) RUN.msgBuf.splice(0, RUN.msgBuf.length - 96);
    }
    return press.call(this, opt);
  };
  P.travel = async function(loc, opt){ await this.mapReady(); await shoot(this, 'map'); return travel.call(this, loc, opt); };
  P.save = async function(opt){ await this.mapReady(); await shoot(this, 'map'); return save.call(this, opt); };
  P.ending = async function(opt){ const r = await ending.call(this, opt); await shoot(this, 'ending'); return r; };
  // the drivers as pathways.js loads them (drivers/index.js reads each
  // module's handles when pathways.js is required: wrap them before)
  const wrapNext = (mod, decisions, name, kinds) => {
    const d = require(path.join(PLAY, 'drivers', mod));
    for (const k of decisions){
      const h = d.handles[k];
      if (!h) continue;
      d.handles[k] = async (ctx, inp) => {
        const next = ctx.next;
        let first = true;
        ctx.next = async function(ks){
          const s = await next.call(this, ks);
          if (first && kinds.includes(s.kind)){
            first = false;
            if (name === 'menu') messages(ctx.player);
            await shoot(ctx.player, name);
          }
          return s;
        };
        try { return await h(ctx, inp); }
        finally { ctx.next = next; if (name === 'menu' && first) messages(ctx.player); }
      };
    }
  };
  wrapNext('menu.js', ['menu', 'door', 'wells', 'homemenu'], 'menu', ['menu', 'wells']);
  wrapNext('look.js', ['look'], 'look', ['look']);
}
hook();
const pathways = require(path.join(PLAY, 'pathways.js'));

// ---- one pathway --------------------------------------------------------------
async function runOne(id, out){
  const cov = (story.coverage().pathways || {})[id] || null;
  const orig = originalShots(cov && cov.dir);
  fs.mkdirSync(out, {recursive: true});
  const run = RUN = {orig, out, count: {}, screens: [], unpaired: [], menuIdx: 0, msgBuf: [],
    msgGroups: new Set(orig.filter(o => o.cls === 'message').map(o => o.group))};
  let r;
  try { r = await pathways.run(id, {out}); }
  finally { RUN = null; }
  const res = {id, kind: r.kind, status: r.status, reason: r.reason, vs_original: r.vs_original, original: cov ? cov.status : null,
    original_dir: cov ? cov.dir : null, orig_shots: orig.length, port_shots: Object.values(run.count).reduce((a, b) => a + b, 0),
    screens: run.screens, unpaired: run.unpaired};
  const paired = orig.filter(o => !o.misread);
  res.original_misread = orig.filter(o => o.misread).map(o => path.basename(o.file));
  for (const [cls, n] of Object.entries(paired.reduce((m, o) => (m[o.cls] = (m[o.cls] || 0) + 1, m), {})))
    for (let k = run.count[cls] || 0; k < n; k++)
      res.unpaired.push(`original ${path.basename(paired.filter(o => o.cls === cls)[k].file)}: no port ${cls} shot #${k + 1}`);
  res.over = res.screens.filter(s => s.over).length;
  res.max_pct = res.screens.reduce((m, s) => Math.max(m, s.pct || 0), 0);
  fs.writeFileSync(path.join(out, 'visual.json'), JSON.stringify(res, null, 1));
  return res;
}

// ---- selection ------------------------------------------------------------------
function args(argv){
  const a = {_: []};
  for (let i = 0; i < argv.length; i++){
    if (argv[i].startsWith('--')){
      const k = argv[i].slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
    } else a._.push(argv[i]);
  }
  return a;
}
function select(a){
  const cov = story.coverage().pathways || {};
  let ps = story.load().pathways.filter(p => cov[p.id] && cov[p.id].dir && (a['any-status'] || cov[p.id].status === 'pass'));
  ps = ps.filter(p => originalShots(cov[p.id].dir).length);
  if (a.kind){ const ks = new Set(String(a.kind).split(',')); ps = ps.filter(p => ks.has(p.kind)); }
  if (a.ids){
    let ids = String(a.ids);
    ids = ids.startsWith('@') ? fs.readFileSync(ids.slice(1), 'utf8').split('\n').map(s => s.trim()).filter(Boolean) : ids.split(',');
    const exact = new Set(ids.filter(i => !i.endsWith('*'))), pre = ids.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    ps = ps.filter(p => exact.has(p.id) || pre.some(x => p.id.startsWith(x)));
  }
  if (a.sample && +a.sample < ps.length){
    const step = ps.length / +a.sample;
    ps = Array.from({length: +a.sample}, (_, i) => ps[Math.floor(i * step)]);
  }
  return ps.map(p => p.id);
}

// ---- many pathways in workers ---------------------------------------------------
function worker(){
  process.on('message', async m => {
    let r;
    try { r = await runOne(m.id, m.out); }
    catch (x){ r = {id: m.id, status: 'error', reason: 'visual: ' + (x.stack || x.message), screens: [], unpaired: []}; }
    process.send(r);
  });
  process.send({ready: true});
}

async function sweep(ids, run, a){
  const dir = path.join(OUT, run);
  fs.mkdirSync(path.join(dir, 'pathways'), {recursive: true});
  const jobs = Math.max(1, Math.min(MAX_WORKERS, +(a.jobs || process.env.PLAY_JOBS || 32), ids.length));
  const timeout = (+(a.timeout || 300)) * 1000;
  if (!a.quiet) console.log(`visual: ${ids.length} pathways, ${jobs} workers -> ${dir}`);
  const queue = ids.slice(), results = [];
  let done = 0;
  const report = r => {
    results.push(r); done++;
    if (!a.quiet) console.log(`[${done}/${ids.length}] ${String(r.status).padEnd(11)} ${r.id}  screens ${(r.screens || []).length}` +
      ` over ${r.over || 0} max ${r.max_pct || 0}%${(r.unpaired || []).length ? ' unpaired ' + r.unpaired.length : ''}`);
  };
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => { report({id: cur, status: 'timeout', reason: `no result in ${timeout / 1000}s`, screens: [], unpaired: []}); cur = null; w.kill('SIGKILL'); }, timeout);
        w.send({id: cur, out: path.join(dir, 'pathways', pathways.dirName(cur))});
      };
      w.on('message', m => { if (m.ready) return give(); if (cur && m.id === cur){ report(m); give(); } });
      w.on('exit', () => {
        clearTimeout(timer); live--;
        if (cur){ report({id: cur, status: 'error', reason: 'the worker died', screens: [], unpaired: []}); cur = null; }
        spawn();
      });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  return summarize(results, dir, run);
}

// counts per screen class, the distribution of differences, the screens over the threshold
function summarize(results, dir, run){
  const screens = [];
  for (const r of results) for (const s of r.screens || []) screens.push({id: r.id, ...s});
  const cls = {};
  for (const s of screens){
    const c = cls[s.cls] = cls[s.cls] || {screens: 0, identical: 0, under: 0, over: 0, harness: 0, errors: 0};
    c.screens++;
    if (s.error) c.errors++; else if (s.pct === 0) c.identical++; else if (s.over) c.over++; else if (s.harness) c.harness++; else c.under++;
  }
  const status = {};
  for (const r of results) status[r.status] = (status[r.status] || 0) + 1;
  const over = screens.filter(s => s.over).sort((x, y) => y.pct - x.pct);
  // findings grouped by what the port showed and where the difference is
  const sig = s => s.harness ? `${s.cls} harness: ${s.cls === 'map' ? 'map scrolled elsewhere (steering path)' : s.harness}` : `${s.cls} ${s.port_screen ? s.port_screen.split(/[\s:(]/)[0] : '?'} ${s.text_pct > s.pic_pct ? 'text-box' : 'picture'}` +
    `${s.best_shift ? ' shifted' : ''}${s.colours && s.colours.orig ? ' orig ' + s.colours.orig[0].split(':')[0] + ' port ' + s.colours.port[0].split(':')[0] : ''}`;
  const groups = {};
  for (const s of over) (groups[sig(s)] = groups[sig(s)] || []).push(s);
  const minor = {};
  for (const s of screens.filter(s => !s.over && s.pct > 0)) (minor[sig(s)] = minor[sig(s)] || []).push(s);
  const harness = screens.filter(s => s.harness);
  // an original screenshot with no port shot is a finding (the port did not
  // reach that screen); a port shot with no original screenshot is not (the
  // emulator harness took no picture inside its forced games' runs)
  const unpaired = results.filter(r => (r.unpaired || []).length).map(r => ({id: r.id, unpaired: r.unpaired}));
  const missing = unpaired.filter(u => u.unpaired.some(x => x.startsWith('original')));
  // ... but only where the original's run stopped early (its status fail:
  // a harness failure inside or after a forced game). An original run that
  // PASSED took a picture at every one of these program points, so a port
  // shot it has no counterpart for is a screen the port showed and the
  // original did not: a finding.
  const origStatus = Object.fromEntries(results.map(r => [r.id, r.original]));
  const extra = unpaired.filter(u => origStatus[u.id] === 'pass' && u.unpaired.some(x => x.startsWith('port')));
  const errors = screens.filter(s => s.error).map(s => `${s.id} ${s.shot}: ${s.error}`);
  // a pathway the suite could not compare at all (its worker threw, died or
  // timed out): never a vacuous pass
  const crashed = results.filter(r => r.status === 'timeout' || /^visual: |worker died/.test(String(r.reason || '')))
    .map(r => `${r.id}: ${r.status} ${String(r.reason || '').split('\n')[0].slice(0, 160)}`);
  const bins = [0.1, 0.5, 1, 2, 5, 10, 25, 50, 101];
  const ok = screens.filter(s => !s.error);
  const histo = [['0%', ok.filter(s => s.pct === 0).length],
    ...bins.map((h, i) => [`${i ? bins[i - 1] : 0}-${h}%`, ok.filter(s => s.pct > 0 && s.pct >= (i ? bins[i - 1] : 0) && s.pct < h).length])];
  const summary = {run, threshold: THRESHOLD, pathways: results.length, pathway_status: status, screens: screens.length, by_class: cls,
    histogram: histo, over: over.length, harness_map_scroll: harness.length, unpaired_pathways: unpaired.length,
    original_shots_missing: missing.length, port_extra_vs_passed_original: extra.length, screen_errors: errors, crashed,
    minor: Object.entries(minor).sort((x, y) => y[1].length - x[1].length)
      .map(([signature, ss]) => ({signature, count: ss.length, max_pct: Math.max(...ss.map(s => s.pct)), examples: ss.slice(0, 4).map(s => `${s.id} ${s.shot} ${s.pct}%`)})),
    groups: Object.entries(groups).sort((x, y) => y[1].length - x[1].length)
      .map(([signature, ss]) => ({signature, count: ss.length, max_pct: ss[0].pct, examples: ss.slice(0, 6).map(s => `${s.id} ${s.shot} ${s.pct}%`)}))};
  if (dir){
    fs.writeFileSync(path.join(dir, 'visual.json'), JSON.stringify({summary, results}, null, 1));
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
    const txt = [`visual ${run}: ${results.length} pathways, ${screens.length} screens compared, threshold ${THRESHOLD}%`,
      'pathway status ' + JSON.stringify(status), 'by class ' + JSON.stringify(cls),
      'difference histogram ' + histo.map(([k, n]) => `${k}:${n}`).join(' '),
      `over the threshold: ${over.length} screens; harness-dependent, not counted (map scrolled by the steering, forced game field): ${harness.length}`,
      `original screenshots the port never reached: ${missing.length} pathways; pathways with extra port shots: ${unpaired.length - missing.length}` +
        ` (of them ${extra.length} where the original run passed: findings)`,
      `screens that could not be compared: ${errors.length}`, ...errors.slice(0, 20).map(e => '  ' + e),
      `pathways not compared (visual error, worker died, timeout): ${crashed.length}`, ...crashed.map(c => '  ' + c), '',
      'FINDINGS (over the threshold):',
      ...summary.groups.map(g => `${String(g.count).padStart(5)}  ${g.signature} (max ${g.max_pct}%)\n         ${g.examples.join(' | ')}`), '',
      'under the threshold, not identical:',
      ...summary.minor.map(g => `${String(g.count).padStart(5)}  ${g.signature} (max ${g.max_pct}%)\n         ${g.examples.join(' | ')}`), '',
      'original screenshots not reached:', ...missing.map(u => `  ${u.id}: ${u.unpaired.filter(x => x.startsWith('original')).join('; ')}`), '',
      'port screens a PASSED original run never showed (findings):', ...extra.map(u => `  ${u.id}: ${u.unpaired.filter(x => x.startsWith('port')).join('; ')}`), '',
      'extra port shots:', ...unpaired.filter(u => !missing.includes(u)).slice(0, 40).map(u => `  ${u.id}: ${u.unpaired.join('; ')}`)];
    fs.writeFileSync(path.join(dir, 'summary.txt'), txt.join('\n') + '\n');
  }
  return summary;
}

// ---- the offset search (how ORIGIN was measured) ---------------------------------
async function align(id){
  const cov = story.coverage().pathways[id];
  const run = RUN = {align: true};
  try { await pathways.run(id, {out: path.join(OUT, 'align', pathways.dirName(id))}); } finally { RUN = null; }
  if (!run.port) return console.log('no shot');
  const o = originalShots(cov.dir).find(x => x.cls === run.cls);
  const oc = orig12(pngRead(o.file)), port = run.port;
  let best = null;
  for (let oy = 0; oy <= port.H - GH; oy++) for (let ox = 0; ox <= port.W - GW; ox++){
    const d = diffCount(oc, port, ox, oy).all;
    if (!best || d < best.d) best = {ox, oy, d};
  }
  console.log(`${id} ${path.basename(o.file)}: best origin (${best.ox},${best.oy}) ${pct(best.d, GW * GH)}% differing (ORIGIN is (${ORIGIN.x},${ORIGIN.y}))`);
}

// ---- the test --------------------------------------------------------------------
// One pathway per screenshot class and per kind of screen behind it
// (scene menus, the door menu, Wells, look, the map with a message before,
// the end map, an ending, a game's aftermath), all original passes.
const TEST_IDS = ['arrive/0', 'door/10-24A/1/answer', 'look/34/1', 'wells/visit', 'map/closed/22',
  'sleep/nap', 'phone/14/5/0', 'ending/3/time_out', 'hospital/195', 'map/refused/0', 'scene/6-39A/0'];

async function test(a){
  const {tester} = require(path.join(PLAY, '..', 'os.harness.js'));
  const t = tester('play.visual');
  const cov = story.coverage().pathways || {};
  const all = new Set(story.load().pathways.map(p => p.id));
  const ids = TEST_IDS.map(id => all.has(id) ? id : null).filter(Boolean);
  // a missing id (pathways.json regenerated): the first pass of its kind instead
  for (const id of TEST_IDS) if (!all.has(id)){
    const k = id.split('/')[0];
    const alt = story.load().pathways.find(p => p.kind === k && cov[p.id] && cov[p.id].status === 'pass');
    if (alt) ids.push(alt.id);
  }
  // PNG round trip
  const tmp = path.join(OUT, 'selftest');
  fs.mkdirSync(tmp, {recursive: true});
  const rgb = Buffer.alloc(GW * GH * 3); for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7) & 255;
  pngWrite(path.join(tmp, 'rt.png'), GW, GH, rgb);
  t.ok(pngRead(path.join(tmp, 'rt.png')).rgb.equals(rgb), 'png: write/read round trip');
  // one wrong pixel of text is a finding though far under THRESHOLD
  { const o = new Uint16Array(GW * GH), p = {W: 384, H: 272, c12: new Uint16Array(384 * 272)};
    p.c12[(150 + ORIGIN.y) * p.W + 100 + ORIGIN.x] = 0xFFF;
    t.ok(textDiff(o, p, 'menu', null) === 1 && diffCount(o, p, ORIGIN.x, ORIGIN.y).all === 1, 'text: one differing pixel in the text box counts');
    p.c12[(150 + ORIGIN.y) * p.W + 100 + ORIGIN.x] = 0; p.c12[(20 + ORIGIN.y) * p.W + 50 + ORIGIN.x] = 0xFFF;
    t.ok(textDiff(o, p, 'map', null) === 1, 'text: one differing pixel in the map location box counts'); }
  const run = a.out || 'test';
  const summary = await sweep(ids, run, {jobs: ids.length, quiet: a.quiet, timeout: a.timeout});
  const res = JSON.parse(fs.readFileSync(path.join(OUT, run, 'visual.json'), 'utf8')).results;
  const classes = new Set();
  for (const r of res){
    t.ok((r.screens || []).length > 0, `${r.id}: screens compared (${(r.screens || []).length}; status ${r.status} ${String(r.reason || '').slice(0, 80)})`);
    const miss = (r.unpaired || []).filter(x => x.startsWith('original'));
    t.ok(!miss.length, `${r.id}: every original screenshot has its port shot: ${miss.join('; ')}`);
    const extra = r.original === 'pass' ? (r.unpaired || []).filter(x => x.startsWith('port')) : [];
    t.ok(!extra.length, `${r.id}: no port screen the passed original run never showed: ${extra.join('; ')}`);
    for (const s of r.screens || []){
      classes.add(s.cls);
      t.ok(!s.error, `${r.id} ${s.shot}: ${s.error}`);
      t.ok(!s.over, `${r.id} ${s.shot}: ${s.pct}% of the display differs from the original (picture ${s.pic_pct}%, text box ${s.text_pct}%` +
        `${s.best_shift ? ', ' + s.best_pct + '% shifted by ' + s.best_shift : ''}; port ${s.port_screen}) - see ${path.join(OUT, run, 'pathways', pathways.dirName(r.id))}`);
    }
  }
  for (const c of ['map', 'menu', 'look', 'ending', 'message']) t.ok(classes.has(c), `a ${c} screenshot compared`);
  console.log(fs.readFileSync(path.join(OUT, run, 'summary.txt'), 'utf8').split('\n').slice(0, 6).join('\n'));
  t.done();
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker) return worker();
  if (a.align) return align(a.align).then(() => process.exit(0));
  // the pathways in scope, for tests/play/sweep.js --ids @FILE (the plain
  // pathway run, without the pictures)
  if (a.pathways || a.list){ for (const id of (a.all || a.list || a.kind || a.ids ? select(a) : TEST_IDS)) console.log(id); process.exit(0); }
  if (a.one){
    const out = a.out ? path.resolve(a.out) : path.join(OUT, 'single', pathways.dirName(a.one));
    const r = await runOne(a.one, out);
    console.log(JSON.stringify(r, null, 1));
    process.exit(r.over || r.unpaired.some(x => x.startsWith('original')) || !r.screens.length ? 1 : 0);
  }
  if (a.all){
    const ids = select(a);
    const run = a.out || ('all-' + new Date().toISOString().replace(/[:.]/g, '-'));
    const s = await sweep(ids, run, a);
    console.log(fs.readFileSync(path.join(OUT, run, 'summary.txt'), 'utf8'));
    process.exit(s.over || s.original_shots_missing || s.port_extra_vs_passed_original || s.screen_errors.length || s.crashed.length ? 1 : 0);
  }
  return test(a);
}

module.exports = {runOne, compareShot, originalShots, pngRead, pngWrite, summarize, ORIGIN, THRESHOLD, TEST_IDS};
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
