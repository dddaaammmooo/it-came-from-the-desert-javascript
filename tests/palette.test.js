'use strict';
// node tests/palette.test.js - palette.js (fades as the #asm computes them,
// colour cycling, UpdateColors' requests) and vblank.js (MovE_VB on the
// vblank chain, poking both Views' copper words).
const H = require('./gfx_harness.js');
const {G, C, E, tester} = H(['src/palette.js', 'src/vblank.js']);
const t = tester('palette');

// a ViewX as make_view builds it: an E.screen description whose palette
// is also CRegL
function viewx(){
  const palette = new Uint16Array(32);
  const v = {Modes: 0, NumCRegs: 32, palette, CRegL: palette, CRegS: palette};
  v.View = v;
  return v;
}
const creg = (v, i) => v.palette[i];

// ---- the fade example of the C comment: red 15 -> 0 in 4 steps ----
G.colours.fill(0); G.colours[0] = 0xF00;
G.DestCMap.fill(0);
G.FadeSteps = 4; G.FadeDelay = 1;
C.SetupFade();
t.eq(G.FadeLevel[0][0], 0xF000, 'level = from << 12');
t.eq(G.FadeDelta[0][0], 0x3C00, 'delta = (from - to) / steps');
t.eq(G.FadeCount, 4, 'FadeCount'); t.eq(G.FadeTimer, 1, 'FadeTimer starts at 1');
G.fading = 1;
const reds = [];
for (let i = 0; i < 4; i++){ C.FadeTick(); reds.push(G.colours[0] >> 8); }
t.eq(reds.join(','), '11,7,3,0', 'levels B4, 78, 3C then the exact end');
t.eq(G.fading, 0, 'last step clears fading');
// upward fade with a borrow: 0 -> $0F8 in 3 steps, FadeDelay 2
G.colours.fill(0); G.DestCMap.fill(0); G.DestCMap[5] = 0x0F8;
G.FadeSteps = 3; G.FadeDelay = 2;
C.SetupFade();
t.eq(G.FadeDelta[5][1], -0x5000, 'negative delta (green)');
t.eq(G.FadeDelta[5][2], s16v(-0x2AAA), 'negative delta (blue)');
G.fading = 1;
const seq = [];
for (let i = 0; i < 6; i++){ C.FadeTick(); seq.push(G.colours[5].toString(16)); }
t.eq(seq.join(','), '52,52,a5,a5,f8,f8', 'every FadeReload frames, ends exact');
function s16v(x){ return (x << 16) >> 16; }
// one step: DIVS overflow is harmless, the end colours are copied
G.colours.fill(0x000); G.DestCMap.fill(0xFFF); G.FadeSteps = 0; G.FadeDelay = 0;
C.SetupFade(); G.fading = 1; C.FadeTick();
t.eq(G.colours[31], 0xFFF, 'FadeSteps 0 = one step to the end');

// ---- IFFCMapToColorMap ----
const cmap = new Uint8Array(96); cmap.set([0xFF, 0x80, 0x1F, 0x12, 0x34, 0x56]);
// (a plain byte array; a {buf, off} pointer works the same)
const rgb = new Uint16Array(32);
C.IFFCMapToColorMap(cmap, rgb);
t.eq(rgb[0], 0xF81, 'CMAP -> RGB4'); t.eq(rgb[1], 0x135, 'CMAP -> RGB4 (2)');

// ---- cycling ----
C.ResetCycleMap();
for (let i = 0; i < 32; i++) G.colours[i] = i;
G.CRanges[0].low = 2; G.CRanges[0].high = 4; G.CRanges[0].rate = 8192; G.CRanges[0].flags = 0; G.CRanges[0].count = 0;
for (const r of G.CRanges.slice(1)){ r.low = r.high = 0; }
C.CycleColors();
t.eq(G.CycleCMap[2], 2, 'half rate: no step on the first frame');
C.CycleColors();
t.eq([G.CycleCMap[2], G.CycleCMap[3], G.CycleCMap[4]].join(), '4,2,3', 'rotated up: high wraps to low');
G.CRanges[0].flags = 2; G.CRanges[0].rate = 16384;
C.CycleColors();
t.eq([G.CycleCMap[2], G.CycleCMap[3], G.CycleCMap[4]].join(), '2,3,4', 'reverse rotates back');
G.CRanges[0].rate = 36; C.CycleColors();
t.eq(G.CRanges[0].count, 0, 'RNG_NORATE never moves');

// ---- UpdateColors + the VBI server on the vblank chain ----
(async () => {
  const keep = setInterval(() => {}, 1000);
  G.OnView = viewx(); G.OffView = viewx();
  G.OffCMap.fill(0x123); G.OKToSetColors = 0; G.palette_dirty = 1;
  G.fade_mode = 0; G.CycleOn = 0;
  C.UpdateColors();
  t.eq(creg(G.OffView, 7), 0x123, 'UpdateColors pokes OffCMap into the hidden View');
  t.eq(creg(G.OnView, 7), 0, 'not into the shown one');
  await C.StartVBI();
  G.AniUsers = 1;
  await E.clock.step(1);
  t.eq(creg(G.OnView, 7), 0x123, 'VBI pokes colours into both Views');
  t.eq(G.VBIFrames, 1, 'VBIFrames counts');
  // a fade request goes through UpdateColors to the VBI
  G.DestCMap.fill(0); G.FadeSteps = 2; G.FadeDelay = 1; G.fade_mode = 1; G.fade_on = 1;
  C.UpdateColors();
  t.eq(G.fading, 1, 'fade started');
  await E.clock.step(2);
  t.eq(creg(G.OnView, 7), 0, 'faded to black after two vblanks');
  await C.StopVBI();
  G.colours[7] = 0x777;
  await E.clock.step(1);
  t.eq(creg(G.OnView, 7), 0, 'StopVBI: no more pokes');
  clearInterval(keep); t.done();
})();
