'use strict';
// tests/diskreq.test.js - diskreq.js on the native engine (E.assets, E.gl
// over E.gfx bitmaps, topaz 8): CheckRead sets the assets' current
// directory and finds files (no requester drawn), an unknown path returns
// 0; CheckWrite/CheckFile create a first save file on DSAVE: without
// destroying an existing one; the requester panel's frames, palette swap
// and centred shadowed text as pixels.
const {load, tester} = require('./os.harness.js');
const t = tester('diskreq');
const store = {data: {}, getItem(k){ return k in this.data ? this.data[k] : null; }, setItem(k, v){ this.data[k] = String(v); }};
const {C, G, E, os} = load(['runtime/engine/gfx.js', 'runtime/engine/topaz8.js', 'src/diskreq.js', 'src/archive.js'],
  {files: true, localStorage: store, before: run => run(`defineUnit('stubs', () => ({ ReadJoystick(){} }))`)});

(async () => {
  const keep = setInterval(() => {}, 1000);
  G.OnBitMap = E.gfx.bitmap(320, 200);
  G.AniRastPort = E.gl.InitRastPort({});
  const px = (x, y) => G.OnBitMap.pix[y * 320 + x];

  t.eq(await C.CheckRead('Desert2:', 'desert.dat', 1), 1, 'CheckRead Desert2: desert.dat');
  t.eq(os.jstrOf(G.VolumeName), 'Desert2', 'VolumeName');
  t.eq(G.PauseClock, 0, 'PauseClock released');
  t.ok(E.assets.file('desert.dat'), 'current directory is Desert2:');
  t.eq(await C.CheckRead('DES4:', 'SCORES', 1), 1, 'DES4:SCORES');
  t.eq(await C.CheckRead('Desert1:sfx', 'exp', 1), 1, 'Desert1:sfx exp');
  t.eq(E.assets.file('exp').length, 8434, 'exp is Desert1:sfx/exp');
  t.ok(G.OnBitMap.pix.every(v => v === 0), 'no requester drawn');
  const warn = console.warn; console.warn = () => {};
  t.eq(await C.CheckRead('Desert9:', 'x', 0), 0, 'unknown volume: 0');
  console.warn = warn;

  // saves
  t.eq(await C.CheckWrite('DSAVE:', 'ICFTD'), 1, 'CheckWrite DSAVE:');
  t.eq(E.assets.save('ICFTD').length, 1, 'CheckFile created a 1-byte save');
  E.assets.save('ICFTD', new Uint8Array([7, 8, 9]));
  t.eq(await C.CheckRead('DSAVE:', 'ICFTD', 0), 1, 'CheckRead on an existing save');
  t.eq(E.assets.save('ICFTD').length, 3, 'an existing save is kept');

  // the requester panel
  for (let i = 0; i < 5; i++) G.colours[i] = 0x100 + i;
  await C.OpenRequester();
  t.eq(Array.from(G.colours.slice(0, 5)).join(), Array.from(G.ReqColors).join(), 'ReqColors installed');
  t.eq(px(0, 0), 0, 'margin pen 0'); t.eq(px(2, 2), 1, 'outer frame pen 1');
  t.eq(px(4, 4), 2, 'inner frame pen 2'); t.eq(px(6, 6), 3, 'panel pen 3'); t.eq(px(313, 193), 3, 'panel to 313,193');
  t.eq(px(314, 193), 2, 'inner frame right');
  await C.PrintCentred('Press button to continue.', 105, 4);
  let minx = 320, maxx = 0, pen4 = 0, pen0 = 0;
  for (let y = 90; y < 110; y++) for (let x = 0; x < 320; x++) {
    const v = px(x, y);
    if (v === 4) { pen4++; minx = Math.min(minx, x); maxx = Math.max(maxx, x); }
    if (v === 0 && x > 6 && x < 313) pen0++;
  }
  const w = E.gl.TextLength(G.AniRastPort, 'Press button to continue.', 25);
  t.ok(pen4 > 0 && pen0 > 0, 'text in pen 4 over a pen-0 shadow');
  t.ok(minx >= 160 - (w >> 1) - 1 && maxx < 160 - (w >> 1) - 1 + w, 'centred');
  await C.CloseRequester();
  t.eq(G.ReqOpen, 0, 'requester closed');
  t.eq(Array.from(G.colours.slice(0, 5)).join(), '256,257,258,259,260', 'palette restored');
  t.ok(G.OnBitMap.pix.every(v => v === 0), 'screen cleared to pen 0');
  clearInterval(keep);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
