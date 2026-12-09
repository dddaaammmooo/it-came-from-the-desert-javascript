'use strict';
// node tests/car.test.js - src/car.js (car.c) on the native engine: the
// copper list as data (bands, colour swaps, shake, mountain scroll), its
// E.screen description and a rendered frame, the road drawing, Ice's car,
// TryChicken. The engine (clock, gfx, screen) is real; game functions of
// other units are stubbed.
const assert = require('assert');
const H = require('./gfx_harness.js');
// values from the vm context have its prototypes: compare as JSON
const deq = (a, b, m) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);

let pass = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n' + e.stack); process.exitCode = 1; }
}

function load() {
  const r = H(['src/car.js']);
  r.E.gfx.charging = false;
  return r;
}
// pictures: E.gfx bitmaps with the BitMap fields LoadSmshPic leaves
function pic(E, w, h, depth, fill) {
  const bm = Object.assign(E.gfx.bitmap(w, h, depth), {BytesPerRow: w >> 3, Rows: h, Depth: depth});
  if (fill) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bm.pix[y * w + x] = fill(x, y);
  return bm;
}
async function setup(r) {
  const {G, C, E} = r;
  G.OnBitMap = pic(E, 320, 200, 5); G.OffBitMap = pic(E, 320, 200, 5);
  G.OffView = {name: 'OffView'};
  G.roof_bm = pic(E, 368, 39, 4, (x, y) => y === 37 ? 10 : 1);
  G.dash_bm = pic(E, 368, 37, 5, () => 2);
  G.mtns_bm = pic(E, 640, 35, 3, x => (x >> 4) & 7);
  G.mtns1_bm = pic(E, 640, 35, 2, () => 3);
  for (let i = 0; i < 32; i++) { G.roof_pal[i] = 0x100 + i; G.mtns_pal[i] = 0x200 + i; G.dash_pal[i] = 0x300 + i; }
  await C.init_car_bitmap();
  C.build_copper(); C.set_palettes();
  await C.make_copper();
}
const BAND = 4, MTNS = 2, ROAD = 3;

(async () => {
  await test('stripe_wrap = band heights in the section table', async () => {
    const {G} = load();
    const lines = G.car_screen.sections.slice(BAND, BAND + 12).map(s => s.line);
    lines.push(G.car_screen.sections[BAND + 12].line);       // the dashboard
    deq(lines.slice(1).map((l, i) => l - lines[i]), [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 16, 16]);
  });

  await test('build_copper / set_palettes fill the section table', async () => {
    const r = load(), {G} = r;
    await setup(r);
    const t = G.car_screen.sections;
    assert.strictEqual(t[0].buffer, G.roof_bm);
    assert.strictEqual(t[16].buffer, G.dash_bm);
    assert.strictEqual(t[0].colours[0], 0x100); assert.strictEqual(t[0].colours[15], 0x10F);
    assert.strictEqual(t[2].colours[7], 0x207); assert.strictEqual(t[2].colours[9], 0x0966);
    assert.strictEqual(t[3].colours[0], 0x0A64); assert.strictEqual(t[3].colours[1], 0x301);
    assert.strictEqual(t[3].colours[27], 0x31B); assert.strictEqual(t[3].colours[28], 0x0444);
  });

  await test('make_copper: the description (window, split lines, black above the roof)', async () => {
    const r = load(), {G, E} = r;
    await setup(r);
    const v = G.hosp_copper.view;
    assert.strictEqual(G.OldCL.name, 'OffView');
    deq([v.x, v.y, v.width, v.height], [0, 1, 368, 216]);
    const lines = v.splits.map(s => s.line);
    // roof, colour 10, mountains, road, bands, dash, off (from the window's line 1)
    deq(lines, [0, 37, 39, 64, 64, 66, 69, 73, 78, 84, 92, 102, 114, 128, 144, 160, 176, 213]);
    assert.strictEqual(v.splits[ROAD].buffer, G.DPlanes);      // before the first CarFrame
    deq(Array.from(v.palette), Array(32).fill(0));             // BORDER_ABOVE_ROOF: black
  });

  await test('section table: lines and heights as the original showed them', async () => {
    const {G} = load();
    const S = G.car_screen;
    deq(S.window, {x: 0, y: 1, width: 368, height: 216});        // DIW $1D61-$F5D1
    const sec = S.sections;
    // roof $1D 39 lines, colour 10 at $42, mountains $44 25, road $5D 112, dash $CD 37, off $F2
    deq([sec[0].line, sec[0].height], [1, 39]);
    deq([sec[1].line, sec[1].height], [38, 2]);
    deq([sec[2].line, sec[2].height], [40, 25]);
    deq([sec[3].line, sec[3].height], [65, 112]);
    deq([sec[16].line, sec[16].height], [177, 37]);
    deq([sec[17].line, sec[17].blank], [214, true]);
    // contiguous: roof + mountains + road + dashboard + off fill the window
    assert.strictEqual(sec[0].line + sec[0].height, sec[2].line);
    assert.strictEqual(sec[2].line + sec[2].height, sec[3].line);
    assert.strictEqual(sec[3].line + sec[3].height, sec[16].line);
    assert.strictEqual(sec[16].line + sec[16].height, sec[17].line);
    assert.strictEqual(sec[17].line + sec[17].height, S.window.y + S.window.height);
    // bands: each to the next, the last to the dashboard; heights = stripe_wrap
    const b = sec.slice(BAND, BAND + 12);
    for (let n = 0; n < 12; n++)
      assert.strictEqual(b[n].line + b[n].height, n < 11 ? b[n + 1].line : sec[16].line, 'band ' + n);
    deq(b.map(x => x.height), [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 16, 16]);
    assert.strictEqual(b[0].line, sec[3].line);
  });

  await test('rendered frame: roof, mountains, road bands, dashboard, border', async () => {
    const r = load(), {G, C, E} = r;
    await setup(r);
    G.DPlanes1.pix.fill(28);                                    // the shown road: all road grey
    G.FlipFlag = 1; G.WJY = 0; G.speed = 0; G.swerve = 0; G.swerve_shift = 0;
    C.CarFrame();                                               // swap: shows the other buffer
    G.DPlanes1.pix.fill(28);
    E.screen.showNow(G.hosp_copper.view);
    E.screen.render();
    const px = (x, y) => E.screen.frame[y * 384 + x];
    const rgb = E.screen.rgb;
    assert.strictEqual(px(5, 0), rgb(0));                       // above the window: border, colour 0
    assert.strictEqual(px(5, 1), rgb(0x101));                   // roof row 0, colour 1 = roof_pal[1]
    assert.strictEqual(px(370, 1), rgb(0x100));                 // border right: the roof's colour 0
    assert.strictEqual(px(5, 37), rgb(0x101));                  // roof row 36
    assert.strictEqual(px(5, 38), rgb(0x009D));                 // $42: colour 10 is $09D
    assert.strictEqual(px(20, 40), rgb(0x201));                 // $44 mountains: pf1 colour 1
    assert.strictEqual(px(5, 40), rgb(0x0757));                 // pf1 0: pf2 3 = colour 11
    assert.strictEqual(px(5, 65), rgb(0x0444));                 // $5D road, band 0's colour 28
    assert.strictEqual(px(5, 67), rgb(0x0445));                 // $5F band 1
    assert.strictEqual(px(370, 65), rgb(0x0A64));               // border: the sand colour 0
    assert.strictEqual(px(5, 177), rgb(0x302));                 // $CD dashboard colour 2
    assert.strictEqual(px(370, 177), rgb(0));                   // border black
    assert.strictEqual(px(5, 214), rgb(0));                     // $F2 off
  });

  await test('CarFrame: buffers swap; 16 phases move bands back and swap colour pairs', async () => {
    const r = load(), {G, C} = r;
    await setup(r);
    G.speed = 0; G.WJY = -1; G.swerve = 0; G.swerve_shift = 0; G.stripe_phase = 0;
    const L = G.hosp_copper.sections;
    const lines = () => L.slice(BAND, BAND + 12).map(s => s.line);
    const l0 = lines(), c0 = L[BAND].colours[28], c1 = L[BAND + 1].colours[28];
    const a = G.DPlanes, b = G.DPlanes1;
    G.FlipFlag = 1; C.CarFrame();
    assert.strictEqual(G.FlipFlag, 0);
    assert.strictEqual(G.speed, 1);
    assert.strictEqual(G.stripe_phase, 2);
    assert.strictEqual(G.DPlanes1, a); assert.strictEqual(G.DPlanes, b);
    assert.strictEqual(G.car_bitmap.pix, b.pix);
    assert.strictEqual(L[ROAD].buffer, a);
    assert.strictEqual(G.hosp_copper.view.splits[ROAD].buffer, a);
    deq(lines().map((l, i) => l - l0[i]), [1,1,1,1,1,1,1,2,2,2,2,2]);
    C.CarFrame(); assert.strictEqual(G.stripe_phase, 2);          // no FlipFlag: nothing
    G.FlipFlag = 1; C.CarFrame();                                  // speed 2: 3 steps -> 5
    G.speed = 9; G.WJY = 0;
    G.FlipFlag = 1; C.CarFrame();                                  // 10 steps -> 15
    assert.strictEqual(G.stripe_phase, 15);
    G.speed = 0; G.WJY = -1;                                       // 2 steps: wraps -> 1
    G.FlipFlag = 1; C.CarFrame();
    assert.strictEqual(G.stripe_phase, 1);
    deq(lines().map((l, i) => l - l0[i]), Array(12).fill(1));
    assert.strictEqual(L[BAND].colours[28], c1); assert.strictEqual(L[BAND + 1].colours[28], c0);
    assert.strictEqual(L[BAND].colours[0], 0x0A64);                // sand not swapped
  });

  await test('ShakeRoad: every section and the window 10 lines down, then back', async () => {
    const r = load(), {G, C} = r;
    await setup(r);
    const before = G.hosp_copper.sections.map(s => s.line);
    C.ShakeRoad();
    deq(G.hosp_copper.sections.map(s => s.line), before.map(l => l + 10));
    assert.strictEqual(G.hosp_copper.window.y, 11); assert.strictEqual(G.hosp_copper.window.height, 216);
    C.ShakeRoad();
    deq(G.hosp_copper.sections.map(s => s.line), before);
    assert.strictEqual(G.ShakeDown, 0);
    // through CarFrame while swerving: the view moves
    G.swerve = 15; G.swerve_shift = 0; G.WJY = 0; G.speed = 0;
    G.FlipFlag = 1; C.CarFrame();
    assert.strictEqual(G.hosp_copper.view.y, 11);
    assert.strictEqual(G.hosp_copper.view.splits[0].line, 0);    // relative to the window
  });

  await test('CarFrame mountain scroll (swerve_shift 15) and the composed playfields', async () => {
    const r = load(), {G, C} = r;
    await setup(r);
    G.speed = 0; G.WJY = 0; G.swerve = 0; G.swerve_shift = 15; G.scroll_reg = 0;
    const cl = G.hosp_copper, mt = cl.sections[MTNS];
    G.FlipFlag = 1; C.CarFrame();
    // pf1: 0 - 30 < 0 -> 15, pointer +2; pf2: 0 - 15 < 0 -> 15, +2
    assert.strictEqual(G.scroll_reg, 0xFF); assert.strictEqual(mt.scroll, 0xFF);
    deq(Array.from(mt.shift), [2, 2, 2, 2, 2]);
    G.FlipFlag = 1; C.CarFrame();
    // pf1: 15 - 30 < 0 -> 15, +2; pf2: 15 - 15 = 0, no move
    assert.strictEqual(G.scroll_reg, 0x0F);
    deq(Array.from(mt.shift), [4, 4, 4, 2, 2]);
    // composed: pf1 delay 15, 4 bytes on: x shows mtns column x - 15 + 32 of row 5
    const v = mt.buffer, W = 368;
    assert.strictEqual(v.pix[0], 8 + 3);                          // x < pf1's delay: pf2 shows
    for (const x of [15, 40, 300]) {
      const want = ((x - 15 + 32) >> 4) & 7;
      assert.strictEqual(v.pix[x], want ? want : 8 + 3, 'x ' + x);
    }
    // a line runs on into the next picture row: x where column >= 640
    G.mtns_bm.pix.fill(0); for (let x = 0; x < 640; x++) G.mtns_bm.pix[6 * 640 + x] = 5;
    mt.shift[0] = 80 - 46 + 10;                                     // 44 bytes in: col 352 + x - 15
    C.car_mountains();
    assert.strictEqual(v.pix[0 * W + 303], 5);                    // col 640 -> row 6, col 0
    assert.strictEqual(v.pix[0 * W + 302], 8 + 3);                // col 639: row 5 (empty) -> pf2
  });

  await test('TryChicken decision and chicken_aftermath', async () => {
    const r = load(), {G, C} = r;
    const calls = [];
    for (const f of ['MapMessage', 'FadeOutScene', 'UnloadSong', 'TimePenalty', 'SetHospital'])
      C[f] = () => calls.push(f);
    let outcome = 'crash';
    C.ChickenRun = () => {
      calls.push('run');
      G.IceSwerved = outcome === 'ice' ? 1 : 0;
      G.swerve_time = outcome === 'player' ? 61 : 0;
    };
    C.reset_chicken();
    G.DDay = 5;
    assert.strictEqual(await C.TryChicken(1, 2, null), 0);
    assert.strictEqual(await C.TryChicken(6, 22, null), 0);       // both ends: no
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(await C.TryChicken(39, 1, null), 1);       // "'" = 39: drive-in
    assert.strictEqual(G.hit_left, 120); assert.strictEqual(G.hit_right, 260);
    assert.strictEqual(G.MapTarget, 29); assert.ok(calls.includes('SetHospital'));
    assert.strictEqual(G.chicken_count, 1); assert.strictEqual(G.ShowdownDue, 1);
    assert.strictEqual(G.text_top, 200);
    assert.strictEqual(await C.TryChicken(39, 1, null), 0);       // played already
    G.DDay = 11; outcome = 'player'; G.MapTarget = 0;
    assert.strictEqual(await C.TryChicken(1, 6, null), 1);
    assert.strictEqual(G.hit_left, 130); assert.strictEqual(G.hit_right, 250);
    assert.strictEqual(G.MapTarget, 23); assert.ok(calls.includes('TimePenalty'));
    G.DDay = 13; outcome = 'ice'; G.MapTarget = 0;
    assert.strictEqual(await C.TryChicken(12, 3, null), 1);
    assert.strictEqual(G.MapTarget, 0);
    G.DDay = 9; G.IceBeaten = 1;
    assert.strictEqual(await C.TryChicken(21, 1, null), 0);
    const ev = [];
    C.SetEvent = e => ev.push(e); C.StartUniversalLoc = () => ev.push('s'); C.LoadUniversalLoc = () => ev.push('l');
    G.CurrMapLoc = 38; G.ShowdownDue = 1;
    await C.chicken_aftermath();
    deq(ev, [52, 's', 'l']);
    assert.strictEqual(G.ShowdownFight, 1); assert.strictEqual(G.ShowdownDue, 0);
  });

  await test('draw_rod: placement arithmetic (16-bit centre*100), stepping, Ice swerves', async () => {
    const r = load(), {G, C} = r;
    const blits = [];
    C.BlitDraw = (...a) => blits.push(a);
    C.BlitBMap = () => {};
    C.Range = n => 0;
    C.skid_sound = () => blits.push('skid');
    G.rod_shapes = Array.from({length: 18}, (_, i) => ({Rows: 60 - 3 * i, Flags: 100, mask: null, Planes: [0, 0, 0, 0, 0, 0, 0x43210, null]}));
    C.init_rods();
    G.speed = 9; G.road_vx = 184; G.road_cx = 200; G.hit_left = 120; G.hit_right = 260;
    G.swerve_time = 0; G.run_done = 0;
    await C.draw_rod();
    assert.strictEqual(G.rod_x, 184);
    assert.strictEqual(blits[0][4], 184);
    assert.strictEqual(G.rod_delay, 19);
    G.road_cx = 400; G.rod_frame = 0; blits.length = 0;
    await C.draw_rod();
    assert.strictEqual(G.rod_x, -109);                            // 400 * 100 wraps to -25536
    C.init_rods(); G.road_cx = 200; G.rod_frame = 2; G.rod_delay = 0; blits.length = 0;
    await C.draw_rod();
    assert.strictEqual(G.rod_frame, 1); assert.strictEqual(G.IceSwerved, 1);
    assert.strictEqual(G.swerve_x, G.rod_x - 80); assert.ok(blits.includes('skid'));
  });

  await test('draw_road: steering, drift, crash; the road filled into car_bitmap', async () => {
    const r = load(), {G, C} = r;
    await setup(r);
    C.ClearBMap = bm => bm.pix.fill(0);
    C.Abs = n => Math.abs(n);
    let rv = 0; C.Range = n => rv;
    C.init_road();
    G.speed = 4; G.WJX = -1; G.swerve_time = 0; G.swerve = 0;
    await C.draw_road();
    deq([G.road_ly, G.road_ry, G.road_cx], [42, 109, 10]);
    const at = (x, y) => G.car_bitmap.pix[y * 368 + x];
    assert.strictEqual(at(200, 110), 28);                         // road surface
    assert.strictEqual(at(0, 20), 0);                             // sand above the left edge
    assert.strictEqual(at(11, 111), 30);                          // the centre line's foot
    assert.strictEqual(G.car_bitmap.pix, G.DPlanes.pix);
    G.WJX = 0; rv = 0;                                            // drift right
    await C.draw_road();
    assert.strictEqual(G.WJX, 1);
    deq([G.road_ly, G.road_ry, G.road_cx], [42, 105, 10]);
    G.speed = 0; G.WJX = 0; G.last_steer = -1;
    await C.draw_road();
    assert.strictEqual(G.last_steer, 1);
    G.speed = 9; G.swerve_time = 1; G.swerve = 15; G.road_ry = 100;
    await C.draw_road();
    assert.strictEqual(G.road_ry, 105); assert.strictEqual(G.road_crash, 1);
    for (let i = 0; i < 17; i++) await C.draw_road();
    assert.strictEqual(G.road_crash, 18);
    await C.draw_road();
    assert.strictEqual(G.road_cx, 10000); assert.strictEqual(G.road_vx, 10000);
  });

  await test('restore_view: road buffers written back into their pages; old view shown', async () => {
    const r = load(), {G, C, E} = r;
    await setup(r);
    G.DPlanes.pix.fill(7); G.DPlanes1.pix.fill(9);
    const pa = G.DPlanes.page, pb = G.DPlanes1.page;
    await C.restore_view();
    assert.strictEqual(pa.pix[0], 7); assert.strictEqual(pa.pix[368 * 112 - 1], 7);
    assert.strictEqual(pa.pix[368 * 112], 0);
    assert.strictEqual(pb.pix[1000], 9);
    assert.strictEqual(G.hosp_copper, 0);
  });

  await test('ChickenRun end to end on E.clock: the head-on crash', async () => {
    const r = load(), {G, C, E} = r;
    G.OnBitMap = pic(E, 320, 200, 5); G.OffBitMap = pic(E, 320, 200, 5);
    G.OffView = {name: 'OffView'};
    const log = [];
    const shape = (w, h) => Object.assign(pic(E, w, h, 5, () => 4), {Flags: w, Planes: [0, 0, 0, 0, 0, 0, 0x43210, null]});
    C.OpenNewDos = C.FreeNewDos = C.FreePics = C.CheckRead = () => {};
    C.LoadSmshBrush = () => shape(368, 40);
    C.LoadSmshPic = (n, vp, pal) => { const w = jn(n).startsWith('mtns') ? 640 : 368; return pic(E, w, 39, 5); };
    const jn = p => r.run('jstr')(p);
    C.LoadGroup = (n, k, a) => { for (let i = 0; i < k; i++) a[i] = shape(20, 60 - 3 * i); };
    C.ReadIFFSample = (n, per, len) => { per.v = 400; len.v = 1000; return 1; };
    C.PlaySample = (d, p, l, ch) => log.push('play' + ch);
    C.SetSampVals = () => {}; C.Quiet = ch => log.push('quiet' + ch); C.StopAllSound = () => log.push('stop');
    const passes = [];
    C.ReadJoystick = () => { passes.push(E.clock.frame); G.WJX = 0; G.WJY = -1; G.JoyTrig = 0; };
    C.Range = n => 1; C.Abs = n => Math.abs(n);
    const chargingSeen = new Set();
    C.ClearBMap = bm => { chargingSeen.add(E.gfx.charging); bm.pix.fill(0); };
    C.BlitDraw = () => {}; C.BlitBMap = () => {};
    E.gfx.charging = true;
    C.FlipAniDisplay = () => log.push('flip');
    G.hit_left = 120; G.hit_right = 260;
    let done = false;
    C.ChickenRun().then(() => { done = true; });
    let frames = 0;
    while (!done && frames < 2000) { await E.clock.step(1); frames++; }
    assert.ok(done, 'the run ended'); console.log('     run + crash: ' + frames + ' frames');
    assert.strictEqual(G.IceSwerved, 0); assert.strictEqual(G.swerve_time, 0);
    assert.ok(log.includes('play2') && log.includes('stop') && log.filter(x => x === 'flip').length === 2);
    assert.strictEqual(G.speed, 9);
    const gaps = passes.slice(1).map((f, i) => f - passes[i]);
    deq([...new Set(gaps)], [4]);                                 // CAR_FRAME_COST 3.68: 4 frames a pass
    deq([...chargingSeen], [false]);                              // no per-draw charge in the loop
    assert.strictEqual(E.gfx.charging, true);                     // restored after it
    assert.ok(frames > 150 && frames < 400, 'frames ' + frames);   // the run + 150 of crash
    assert.strictEqual(E.screen.current.name, 'OffView');           // restore_view's LoadView(OffView)
  });

  console.log(`${pass} passed`);
  process.exit(process.exitCode || 0);
})();
