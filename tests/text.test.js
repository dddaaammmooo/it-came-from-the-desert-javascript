'use strict';
// node tests/text.test.js - view.js (pages as E.gfx bitmaps, Views as
// E.screen descriptions, FlipAniDisplay pacing), text.js (newnem from the
// original files, DPrint, FitLine/PrintPara/ParaHeight, ScreenPrint's box,
// SplitPages/NextPage), util.js (WaitButton's debounce time).
// make_view is stubbed as the ViewX contract proposed to port-move.
const H = require('./gfx_harness.js');
const {G, C, E, run, tester} = H(['src/view.js', 'src/palette.js', 'src/text.js', 'src/util.js'], {files: true});
const t = tester('text');
const cstr = run('cstr'), jstr = run('jstr');
const frame = n => E.clock.step(n || 1);
async function drive(p){ let done = false; p.then(() => { done = true; }, () => { done = true; }); await new Promise(r => setImmediate(r)); while (!done) await frame(); return p; }

C.make_view = async (bitmap, width, height, modes) => {
  const palette = new Uint16Array(32);
  const DxOffset = (640 - 2 * width) / 4 + 0x81, DyOffset = (256 - height) / 2 + 0x2C;
  const v = {ViewPort: {DWidth: width, DHeight: height, Modes: modes, RasInfo: {BitMap: bitmap}},
    Modes: modes, DxOffset, DyOffset, NumCRegs: 32, buffer: bitmap, palette, CRegL: palette, CRegS: palette,
    x: DxOffset - 0x61, y: DyOffset - 0x1C, width, height};
  v.View = v;
  return v;
};
C.free_view = async r => { r.v = 0; };
C.free_planes = async () => {};
C.debug_msg = async () => {};
C.PauseGame = async () => {};

(async () => {
  const keep = setInterval(() => {}, 1000);
  const g = E.gfx;
  t.eq(await C.OpenAniDisplay(), 1, 'OpenAniDisplay');
  t.eq(G.OnBitMap.w, 336, 'page 336 wide'); t.eq(G.OnBitMap.h, 216, '216 rows'); t.eq(G.OnBitMap.BytesPerRow, 42, 'BytesPerRow kept');
  t.eq(G.AniWidth, 320, 'AniWidth visible');
  t.eq(await C.open_font('newnem.font', 7), 1, 'open_font newnem 7');
  t.eq(G.AniRastPort.Font.tf_YSize, 7, 'AniRastPort font'); t.eq(G.AniRastPort.DrawMode, 0, 'JAM1');
  await frame();
  t.eq(E.screen.current, G.OnView, 'front View shown');
  // draw on the back page, flip, see it on the screen
  G.OffCMap.fill(0); G.OffCMap[1] = 0xFFF; G.palette_dirty = 1;
  await C.OutlineBox(1, 10, 10, 20, 20);
  t.eq(g.get(G.OffBitMap, 10, 10), 1, 'OutlineBox frame'); t.eq(g.get(G.OffBitMap, 15, 15), 0, 'inside cleared');
  await C.DPrint('Hi', 40, 50, 1);
  let ink = 0;
  for (let y = 44; y <= 51; y++) for (let x = 40; x < 52; x++) ink += g.get(G.OffBitMap, x, y) ? 1 : 0;
  t.ok(ink > 8, 'DPrint drew glyph pixels');
  const drawn = G.OffBitMap, f0 = E.clock.frame;
  await drive(C.FlipAniDisplay());
  t.eq(G.OnBitMap, drawn, 'flip: drawn page in front');
  t.ok(E.clock.pos > f0, 'flip waits for the beam (WaitBOVP)');
  // light passes flip at beam line 272: several flips can share a frame
  await frame();
  const k0 = E.clock.frame;
  await drive(C.FlipAniDisplay());
  t.eq(E.clock.frame, k0, 'first flip: waits for line 272 in the same frame');
  t.ok(Math.abs(E.clock.pos - (k0 + 272 / 313)) < 1e-9, 'program at line 272');
  E.clock.spend(0.05);                // a light pass of drawing: ends below line 272
  await drive(C.FlipAniDisplay());
  t.eq(E.clock.frame, k0, 'second flip: beam already below line 272, WaitBOVP returns at once');
  t.ok(Math.abs(E.clock.pos - (k0 + 272 / 313 + 0.05)) < 1e-9, 'no wait');
  await frame(2);
  E.screen.render();
  const F = E.screen.frame, W = E.screen.width, rgb = E.screen.rgb;
  t.eq(F[(44 + 10) * W + 32 + 10], rgb(0xFFF), 'box corner on screen');
  t.eq(F[(44 + 15) * W + 32 + 15], rgb(0x000), 'box inside on screen');
  // second open: the back page is wiped plane by plane
  G.OffBitMap.pix.fill(7);
  await C.OpenAniDisplay();
  t.eq(g.get(G.OffBitMap, 3, 3), 0, 'reopen clears the back page');
  t.eq(G.AniUsers, 2, 'user counted');
  await C.CloseAniDisplay();
  // FitLine / ParaHeight / ScreenPrint
  G.LeftMargin = 19; G.RightMargin = 300;
  const words = cstr('The ants came from the desert and the town did not believe it until it was too late for anyone.');
  t.eq(C.FitLine(words), 1, 'FitLine: more to come');
  t.eq(words.buf[G.LineLen], 0x20, 'breaks at a space');
  t.ok(E.gl.TextLength(G.AniRastPort, words, G.LineLen) <= 281 + 8, 'line fits (one character of slack)');
  t.eq(C.ParaHeight(words), 2 * 7 + 2, 'two lines: ParaHeight 16');
  await C.ScreenPrint(words, 1);
  t.eq(g.get(G.OffBitMap, 0, 199), 1, 'box bottom at AniHeight - 1');
  t.eq(g.get(G.OffBitMap, 0, 200 - 3 - 16), 1, 'box top at AniHeight - 3 - height');
  t.eq(g.get(G.OffBitMap, 0, 200 - 4 - 16), 0, 'nothing above it');
  t.eq(G.LastMessage, words, 'LastMessage');
  t.eq(C.FitLine('a JS string literal'), 0, 'JS strings accepted');
  // SplitPages / NextPage
  const speech = cstr('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five');
  const before = jstr(speech);
  const pages = C.SplitPages(speech, 1);
  t.ok(pages >= 2, 'SplitPages: ' + pages + ' pages');
  let p = speech;
  for (let i = 1; i < pages; i++) p = C.NextPage(p);
  t.eq(jstr(speech), before, 'NextPage restores the text');
  // WaitButton: the debounce costs 10.2 frames of CPU after the press
  G.FireDown = 0;
  let done = -1;
  C.WaitButton().then(() => { done = E.clock.frame; });
  await frame(3); G.FireDown = 1; const pressed = E.clock.frame + 1;
  await frame(1); G.FireDown = 0;
  await frame(30);
  t.ok(done >= pressed + 10 && done <= pressed + 24, `WaitButton returned after both debounces (frame ${done}, press ${pressed})`);
  clearInterval(keep);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
