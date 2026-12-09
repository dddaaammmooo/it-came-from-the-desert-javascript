'use strict';
// node tests/gfx.engine.test.js - E.gfx (fill/pixel/line/blit ops, planes,
// draw modes, areaFill, scroll, timing charges), fonts (topaz 8, newnem
// from the original files, checked against a Python parse), E.gl,
// E.screen (window, border, palette read live, splits, dual playfield,
// show() at the next frame), E.input (stick, mouse, keys).
const H = require('./gfx_harness.js');
const {E, run, tester, py} = H([], {files: true});
const cstr = run('cstr');
const t = tester('gfx.engine');
const g = E.gfx;

(async () => {
  const keep = setInterval(() => {}, 1000);
  g.charging = false;
  // ---- fill / pixel / line, draw modes, plane masks ----
  const bm = g.bitmap(32, 8, 5);
  g.fill(bm, 3, 1, 12, 2, 5);
  t.eq(g.get(bm, 3, 1), 5, 'fill'); t.eq(g.get(bm, 12, 2), 5, 'fill inclusive'); t.eq(g.get(bm, 13, 2), 0, 'fill edge');
  g.fill(bm, 10, 2, 14, 2, 0, {mode: g.COMPLEMENT});
  t.eq(g.get(bm, 10, 2), 26, 'complement: 5 ^ 31'); t.eq(g.get(bm, 14, 2), 31, 'complement 0');
  g.fill(bm, 0, 5, 0, 5, 7, {planes: 1});
  t.eq(g.get(bm, 0, 5), 1, 'plane mask');
  g.fill(bm, -5, -5, 2, 0, 9);
  t.eq(g.get(bm, 0, 0), 9, 'clipped fill');
  g.line(bm, 0, 7, 7, 4, 3);
  t.eq(g.get(bm, 0, 7), 3, 'line start'); t.eq(g.get(bm, 7, 4), 3, 'line end');
  // ---- blit ops ----
  const src = g.bitmap(4, 1); src.pix.set([1, 0, 2, 3]); src.mask = Uint8Array.from([1, 0, 1, 0]);
  const dst = g.bitmap(4, 1); dst.pix.fill(8);
  g.blit(src, 0, 0, dst, 0, 0, 4, 1);
  t.eq([...dst.pix].join(), '1,0,2,3', 'copy');
  dst.pix.fill(8); g.blit(src, 0, 0, dst, 0, 0, 4, 1, {op: 'cookie'});
  t.eq([...dst.pix].join(), '1,8,2,8', 'cookie through src.mask');
  dst.pix.fill(8); g.blit(src, 0, 0, dst, 0, 0, 4, 1, {transparent: 0});
  t.eq([...dst.pix].join(), '1,8,2,3', 'transparent colour');
  dst.pix.fill(8); g.blit(src, 0, 0, dst, 0, 0, 4, 1, {op: 'complement', mask: true});
  t.eq([...dst.pix].join(), '23,8,23,8', 'complement through mask');
  dst.pix.fill(8); g.blit(src, 0, 0, dst, 0, 0, 4, 1, {op: 'copy', planes: 3});
  t.eq([...dst.pix].join(), '9,8,10,11', 'copy limited to planes 0-1');
  dst.pix.fill(8); g.blit(src, 0, 0, dst, 1, 0, 4, 1);
  t.eq([...dst.pix].join(), '8,1,0,2', 'clipped at the right');
  dst.pix.set([1, 2, 3, 4]); g.blit(dst, 0, 0, dst, 1, 0, 3, 1);
  t.eq([...dst.pix].join(), '1,1,2,3', 'overlapping copy goes the safe way');
  dst.pix.fill(1); g.blit(src, 0, 0, dst, 0, 0, 4, 1, {op: (s, d) => s + d});
  t.eq([...dst.pix].join(), '2,1,3,4', 'function op');
  // ---- areaFill, scroll ----
  const a = g.bitmap(16, 16);
  g.areaFill(a, [[2, 2], [10, 2], [10, 6], [2, 6]], 4);
  t.eq(g.get(a, 2, 2), 4, 'area corner'); t.eq(g.get(a, 10, 6), 4, 'area far corner'); t.eq(g.get(a, 11, 4), 0, 'area outside');
  g.scroll(a, 2, 0, 0, 0, 15, 15);
  t.eq(g.get(a, 0, 4), 4, 'scroll left by 2'); t.eq(g.get(a, 15, 4), 0, 'uncovered part filled');
  // ---- timing: charges go to the clock ----
  g.charging = true;
  const p0 = E.clock.pos;
  g.fill(g.bitmap(320, 200), 0, 0, 319, 199, 1);
  E.clock.waitBlit();
  const cost = E.clock.pos - p0;
  t.ok(Math.abs(cost - (20 * 200 * 5 * 2 / 71051 + 400 / 142102)) < 1e-9, 'full-screen fill costs 40000 blitter cycles: ' + cost.toFixed(4));
  g.charging = false;
  // ---- fonts ----
  const tz = g.font('topaz.font', 8);
  const tb = g.bitmap(64, 10, 1);
  t.eq(g.text(tb, tz, 2, 7, 'A', 1), 10, 'topaz advance 8');
  let row = ''; for (let x = 2; x < 10; x++) row += g.get(tb, x, 1) ? '#' : '.';
  t.eq(row, '..##....', 'topaz A top row at baseline - 6');
  const nn = g.font('newnem.font', 7);
  t.ok(nn, 'newnem 7 from the original files');
  t.eq(nn && nn.tf_Baseline, 6, 'newnem baseline'); t.eq(g.font('newnem.font', 7), nn, 'fonts are cached');
  const ref = JSON.parse(py(`
import struct, json
b = open('original/files/A/fonts/newnem/7','rb').read()
h = b[0x20:]; tf = 58; lo = h[tf+32]
sp, kern = struct.unpack('>I', h[tf+44:tf+48])[0], struct.unpack('>I', h[tf+48:tf+52])[0]
w = sum(struct.unpack('>h', h[kern+2*(ord(c)-lo):kern+2*(ord(c)-lo)+2])[0] + struct.unpack('>h', h[sp+2*(ord(c)-lo):sp+2*(ord(c)-lo)+2])[0] for c in 'It Came from the Desert')
print(json.dumps({'w': w}))`));
  t.eq(g.textWidth(nn, 'It Came from the Desert'), ref.w, 'newnem width matches the file');
  t.eq(g.textWidth(nn, cstr('It Came from the Desert')), ref.w, 'C string pointer accepted');
  // JAM2 background, complement text
  const tb2 = g.bitmap(16, 8, 2);
  g.text(tb2, tz, 0, 6, ' ', 1, g.JAM2, {bg: 2});
  t.eq(g.get(tb2, 0, 0), 2, 'JAM2 background cell');
  // ---- E.gl facade ----
  const rp = E.gl.InitRastPort({});
  t.eq(rp.FgPen, -1, 'InitRastPort FgPen -1'); t.eq(rp.DrawMode, 1, 'JAM2'); t.eq(rp.Font, E.gfx.topaz8, 'topaz default');
  rp.BitMap = g.bitmap(32, 16);
  E.gl.SetAPen(rp, 3); E.gl.SetDrMd(rp, E.gl.JAM1); E.gl.RectFill(rp, 1, 1, 4, 4);
  t.eq(E.gl.ReadPixel(rp, 4, 4), 3, 'RectFill'); E.gl.Move(rp, 0, 10); E.gl.Draw(rp, 5, 10);
  t.eq(rp.cp_x, 5, 'Draw moves the pen');
  E.gl.Move(rp, 0, 15); E.gl.Text(rp, 'Hi', 2);
  t.eq(rp.cp_x, 16, 'Text advances cp_x');
  t.eq(E.gl.TextLength(rp, 'Hello', 5), 40, 'TextLength');
  const b2 = g.bitmap(4, 1); b2.pix.set([1, 2, 3, 4]); const d2 = g.bitmap(4, 1); d2.pix.fill(6);
  E.gl.BltBitMap(b2, 0, 0, d2, 0, 0, 4, 1, 0x60, 0xFF);   // minterm $60: B xor C
  t.eq([...d2.pix].join(), '7,4,5,2', 'BltBitMap minterm $60 = xor');
  // COMPLEMENT through a RastPort (Mask $FF) inverts only the bitmap's planes
  rp.BitMap.pix[0] = 3; E.gl.SetDrMd(rp, E.gl.COMPLEMENT); E.gl.RectFill(rp, 0, 0, 0, 0);
  t.eq(rp.BitMap.pix[0], 28, 'COMPLEMENT on depth 5: 3 ^ 31');
  // ---- E.screen ----
  const S = E.screen, F = S.frame, at = (x, y) => F[y * S.width + x];
  const scr = g.bitmap(320, 200);
  scr.pix.fill(1); scr.pix[0] = 2; scr.pix[10 * 320 + 5] = 3;
  const pal = new Uint16Array(32); pal.set([0x000, 0xF00, 0x0F0, 0x00F]);
  S.show({buffer: scr, palette: pal});
  S.render();
  t.eq(at(32, 44), S.rgb(0x000), 'show() is not current before the next frame');
  await E.clock.step(1);
  S.render();
  t.eq(at(32, 44), S.rgb(0x0F0), 'window top-left at (32, 44)');
  t.eq(at(37, 54), S.rgb(0x00F), 'pixel (5, 10)');
  t.eq(at(31, 44), S.rgb(0x000), 'border left: colour 0');
  t.eq(at(32, 43), S.rgb(0x000), 'border above');
  // a show() made after the program has spent into a later frame waits for it
  const other = {buffer: g.bitmap(320, 200), palette: new Uint16Array(32)};
  const keepD = S.current;
  E.clock.spend(1.5);
  S.show(other);
  await E.clock.step(1);
  t.eq(S.current, keepD, 'not yet: the program is in a later frame');
  await E.clock.step(1);
  t.eq(S.current, other, 'shown from the frame after the program position');
  S.showNow(keepD);
  pal[1] = 0xFFF; S.render();
  t.eq(at(40, 50), S.rgb(0xFFF), 'palette read when the frame is rendered');
  const d = S.current;
  d.splits = [{line: 100, palette: {1: 0x0F0}}, {line: 150, scrollY: 0}];
  S.render();
  t.eq(at(40, 44 + 99), S.rgb(0xFFF), 'above the split'); t.eq(at(40, 44 + 100), S.rgb(0x0F0), 'split palette');
  t.eq(at(37, 44 + 160), S.rgb(0x00F), 'split scrollY 0 restarts the buffer at line 150: pixel (5, 10) at 160');
  d.splits = []; d.scrollX = 5; S.render();
  t.eq(at(32, 54), S.rgb(0x00F), 'scrollX');
  // dual playfield
  const back = g.bitmap(320, 200); back.pix.fill(9);
  const front = g.bitmap(320, 200); front.pix[0] = 1;
  pal[9] = 0x555;
  S.showNow({buffer: front, palette: pal, under: {buffer: back}});
  S.render();
  t.eq(at(32, 44), S.rgb(0xFFF), 'front playfield'); t.eq(at(33, 44), S.rgb(0x555), 'back seen through colour 0');
  // ---- E.input ----
  E.input.inject({dirs: 1 | 4, fire: true, dx: 3, dy: -2, left: true, key: 0x45});
  E.input.sample();
  t.eq(`${E.input.stick.x},${E.input.stick.y},${E.input.stick.fire}`, '-1,-1,true', 'stick up-left fire');
  t.eq(`${E.input.mouse.dx},${E.input.mouse.dy},${E.input.mouse.left}`, '3,-2,true', 'mouse');
  t.eq(E.input.events.join(), '69', 'key events of the frame'); t.ok(E.input.keys.has(0x45), 'key held');
  E.input.inject({dirs: 4 | 8});
  E.input.sample();
  t.eq(E.input.stick.x, -1, 'left wins over right');
  t.eq(E.input.events.length, 0, 'events cleared next frame');
  clearInterval(keep);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
