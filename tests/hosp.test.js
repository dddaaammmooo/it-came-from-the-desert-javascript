'use strict';
// node tests/hosp.test.js - src/hosp.js game logic on the real floor tables:
// the starting bed and view, the staff placement and their walk, being
// caught or out, stairs and lift, the fade, the depth sort.
const assert = require('assert');
const H = require('./action2_harness');


async function hospEnv(fl = 2, seed = 1){
  const env = H.load({statics: true}), {G, C, os} = env;
  H.stubFiles(env);
  G.map_height = 200; G.map_width = 336; G.ScrollYStep = 10;
  await C.InitScroll();
  await C.LoadFloor(fl);
  let s = seed;
  env.rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return n ? (s >> 8) % n : 0; };
  C.Range = async n => env.rnd(n);
  C.NextRng = async () => env.rnd(0x10000);
  C.HospInitBPlanes = async () => { env.bplanes = (env.bplanes || 0) + 1; };
  env.blits = [];
  C.BlitClip = async (x, y, bm) => { env.blits.push([x, y, bm]); };
  for (const f of ['play_bell', 'play_scream', 'PlayScream2', 'play_spotted', 'play_seen', 'StartAlarm'])
    C[f] = async () => { env.calls = (env.calls || []); env.calls.push(f); };
  return env;
}

(async () => {
  H.fixtures();

  await H.test('InitHosp: an empty bed (not 13), view on it, staff placed', async () => {
    for (let seed = 1; seed < 40; seed++){
      const env = await hospEnv(2, seed), {G, C} = env;
      G.hero_state = 0; G.hosp_escape = 0;
      await C.InitHosp();
      const k = G.HideKind;
      assert(k === 2 || k === 3, 'kind ' + k);
      const i = [...Array(G.FurnCount[2]).keys()].find(n => G.FurnX[n] === G.HideX && G.FurnY[n] === G.HideY);
      assert(i !== undefined && i !== 13);
      assert.strictEqual(G.hero_state, 2);                      // INBED
      assert.strictEqual(G.hero_y, G.HideY + 12);
      assert.strictEqual(G.hero_x, k === 2 ? G.HideX + 25 : G.HideX);
      assert.strictEqual(G.HideFrame, k * 4 - 8);
      // view: whole tiles, inside columns 0..10 and rows 0..7
      const col = G.SXPos / 3, row = G.SYPos / 4;
      assert(Number.isInteger(col) && col >= 0 && col <= 10);
      assert(Number.isInteger(row) && row >= 0 && row <= 7);
      assert.strictEqual(G.StartTile, (col * G.TMapH + row) * 2);
      assert.strictEqual(G.SXCount, 15); assert.strictEqual(env.bplanes, 1);
      // the bed is on screen
      const vx = G.HideX - (G.SXPos * 16 - 48), vy = G.HideY - (G.SYPos * 10 - 40);
      assert(vx >= 0 && vx < 320 && vy >= 0 && vy < 200, `bed at ${vx},${vy}`);
      for (let m = 0; m < 12; m++){
        assert.strictEqual(G.MedState[m], 0);
        const c = G.MedCell[m];
        assert.strictEqual(G.MedX[m], G.CellX[c] * 48 + 16);
        assert.strictEqual(G.MedType[m], G.staff_kinds[m]);
      }
      assert(G.WheelX[0] > 0);
    }
  });

  await H.test('InitMeds on floor 1: desk nurses; staff in the lift area stay', async () => {
    const env = await hospEnv(1), {G, C} = env;
    G.hero_state = 1;                                          // riding: chair kept
    G.WheelX[0] = -1;
    G.MedX[5] = 400; G.MedY[5] = 300; G.MedState[5] = 3;       // in the lift
    for (const m of [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11]) G.MedX[m] = 0;
    await C.InitMeds();
    assert.deepStrictEqual([G.MedX[0], G.MedY[0], G.MedType[0], G.MedState[0]], [0x148, 0x1AE, 2, 5]);
    assert.deepStrictEqual([G.MedX[1], G.MedY[1], G.MedType[1], G.MedState[1]], [0x180, 0x1AE, 2, 5]);
    assert.deepStrictEqual([G.MedX[5], G.MedY[5], G.MedState[5]], [400, 300, 3]);
    assert.strictEqual(G.WheelX[0], -1);
    assert.strictEqual(G.maze_over, 0); assert.strictEqual(G.RoomsTaken, 0);
  });

  await H.test('CheckCaught: CAUGHTTIME frames cornered; out below EXIT_Y', async () => {
    const {G, C} = await hospEnv();
    G.hosp_escape = 0; G.CaughtTime = 0; G.maze_over = 0; G.hero_y = 100;
    G.MedsNear = 2;
    for (let f = 0; f < 32; f++) await C.CheckCaught();
    assert.strictEqual(G.maze_over, 0);
    await C.CheckCaught();
    assert.strictEqual(G.maze_over, 100); assert.strictEqual(G.Success, 0);
    G.MedsNear = 1; G.DoorChase = 0; G.maze_over = 0;
    await C.CheckCaught();
    assert.strictEqual(G.CaughtTime, 0);
    G.hero_y = 0x1B9;
    for (let f = 0; f < 8; f++) await C.CheckCaught();
    assert.strictEqual(G.Success, 1); assert.strictEqual(G.maze_over, 8);
  });

  await H.test('CheckFloor: stairs and lift ask for a floor; the fade then loads it', async () => {
    const env = await hospEnv(2), {G, C} = env;
    G.hosp_escape = 0;
    G.hosp_copper = {palette: new Uint16Array(32).fill(0xFFF)};
    G.hero_x = 0x1B0; G.hero_y = 220; G.LiftState = 0; G.LiftOpen = 0;
    await C.CheckFloor();
    assert.strictEqual(G.NewFloor, 1);                          // right of the stairs, floor 2: down
    let frames = 0;
    while (G.CurrFloor !== 1){ await C.CheckFloor(); frames++; }
    assert.strictEqual(frames, 16);                             // 15 steps to black, then the swap
    assert.strictEqual(G.FadeInDelay, 2);
    assert.strictEqual(G.CellX[0], G.Fl1InterX[0]);
    // floor 1: the same place does not lead straight back up
    await C.CheckFloor();
    assert.strictEqual(G.NewFloor, 1);
    // inside the lift with the doors shut: ride to the other floor
    G.hero_x = 400; G.hero_y = 300;
    await C.CheckFloor();
    assert.strictEqual(G.NewFloor, 2); assert.strictEqual(G.LiftState, 2); assert.strictEqual(G.LiftDelay, 40);
  });

  await H.test('FadeDown: one step per call, 1 when all black', async () => {
    const {G, C} = await hospEnv();
    const cop = {palette: new Uint16Array(32)};
    cop.palette[0] = 0xA31;
    assert.strictEqual(C.FadeDown(cop, 41), 0);
    assert.strictEqual(cop.palette[0], 0x920);
    let n = 1; while (!C.FadeDown(cop, 41)) n++;
    assert.strictEqual(n, 10);
  });

  await H.test('DrawPeople: back to front by y, the hero by his state', async () => {
    const env = await hospEnv(), {G, C} = env;
    for (let m = 0; m < 12; m++){ G.MedX[m] = 50 + m; G.MedY[m] = (m * 37) % 101; G.MedType[m] = m % 3; G.MedShape[m] = m; }
    for (let k = 0; k < 3; k++) for (let i = 0; i < 40; i++) G.staff_frames[k][i] = {k, i};
    G.hero_x = 200; G.hero_y = 55; G.hero_state = 0; G.HeroShape = 2; G.HeroStep = 3;
    for (let i = 0; i < 43; i++) G.HeroBMaps[i] = {hero: i};
    G.cam_x = 0; G.cam_y = 0;
    await C.DrawPeople();
    const ys = Array.from(G.spr_y);
    assert.deepStrictEqual(ys, ys.slice().sort((a, b) => a - b));
    assert.strictEqual(env.blits.length, 13);
    const hero = env.blits.find(b => b[2].hero !== undefined);
    assert.deepStrictEqual([hero[0], hero[1], hero[2].hero], [194, 48, 13]);
    const doc = env.blits.find(b => b[2].k === 1 && b[2].i === 4);
    assert.deepStrictEqual([doc[0], doc[1]], [54 - 6, (4 * 37) % 101 - 7]);
    env.blits.length = 0;
    G.hero_state = 6;                                          // HIDDENUNDER: not drawn
    await C.DrawPeople();
    assert.strictEqual(env.blits.length, 12);
  });

  await H.test('MoveMeds: 3000 frames on floor 2 stay on the map, rooms get visited', async () => {
    const env = await hospEnv(2, 7), {G, C} = env;
    G.hero_state = 0; G.hosp_escape = 0;
    await C.InitHosp();
    // ProbePen needs a screen: a plain floor pen 10 view (walls only off the map)
    G.DPlanes = H.bitmap(336, 216);
    G.DPlanes.pix.fill(10);
    G.cam_x = 0; G.cam_y = 0; G.Alarm = 0;
    let duty = 0, steps = 0;
    for (let f = 0; f < 3000; f++){
      const ox = Array.from(G.MedX), oy = Array.from(G.MedY);
      await C.MoveMeds();
      for (let m = 0; m < 12; m++){
        assert(G.MedState[m] >= 0 && G.MedState[m] <= 5);
        assert(G.MedX[m] > 0 && G.MedX[m] < 18 * 48 && G.MedY[m] > 0 && G.MedY[m] < 14 * 40, `med ${m} at ${G.MedX[m]},${G.MedY[m]}`);
        assert(Math.abs(G.MedX[m] - ox[m]) <= 4 && Math.abs(G.MedY[m] - oy[m]) <= 4);
        steps += Math.abs(G.MedX[m] - ox[m]) + Math.abs(G.MedY[m] - oy[m]);
        if (G.MedState[m] === 1) duty++;
      }
      // a room is never visited by two of the staff at once
      const routes = [];
      for (let m = 0; m < 12; m++) if (G.MedState[m] === 1) routes.push(G.MedRoute[m]);
      assert.strictEqual(new Set(routes).size, routes.length);
    }
    assert(duty > 0, 'nobody went on duty');
    assert(steps > 20000, 'steps ' + steps);
  });

  // PACING: a pass of HospGame's loop takes one frame plus the whole frames
  // its 68000 time covers (HOSP_LOOP_COST here set to 0.5, 1.5, 2.2)
  for (const cost of [0.5, 1.5, 2.2, 4.21])
    await H.test(`HospGame paces at ${Math.floor(cost) + 1} frame(s) a pass with HOSP_LOOP_COST ${cost}`, async () => {
      const env = H.load({patch: [['const HOSP_LOOP_COST = 4.21;', `const HOSP_LOOP_COST = ${cost};`]]}), {G, C, E} = env;
      H.stubFiles(env);
      let s = 5; const rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return n ? (s >> 8) % n : 0; };
      C.Range = async n => rnd(n); C.NextRng = async () => rnd(0x10000);
      for (const f of ['LoadSong', 'hosp_load_sfx', 'OpenNewDos', 'hosp_load_sprites', 'ReleaseChannels',
        'CheckTilePause', 'BlitBackTiles', 'BlitClip', 'UnloadSong', 'FreeNewDos', 'WTextBox', 'FreePics',
        'hosp_free_sfx', 'StartAlarm', 'play_bell', 'play_seen', 'play_spotted'])
        C[f] = async () => {};
      G.OnBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
      G.OffBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
      const flips = [];
      C.FlipBitMaps = () => { flips.push(E.clock.frame); const t = G.OffBitMap; G.OffBitMap = G.OnBitMap; G.OnBitMap = t; };
      const passes = [], charging = [];
      C.ReadJoystick = async () => {
        passes.push(E.clock.frame);
        charging.push(E.gfx.charging);
        G.WJX = G.WJY = G.JDir = G.JoyTrig = 0;
        if (passes.length === 40) G.maze_over = 100;
      };
      let done = false;
      assert.strictEqual(E.gfx.charging, true);
      C.HospGame().then(() => { done = true; });
      for (let f = 0; f < 400 && !done; f++) await E.clock.step(1);
      assert(done, 'HospGame did not end');
      // E.gfx charges nothing during the loop (the pass cost has the drawing)
      assert(charging.every(c => c === false));
      assert.strictEqual(E.gfx.charging, true);
      const gaps = passes.slice(1).map((v, i) => v - passes[i]);
      assert(gaps.every(g => g === Math.floor(cost) + 1), 'gaps ' + gaps.join(' '));
      // the frame drawn in a pass is shown at the first vertical blank after
      // its work (not before it is finished): each pass opens with a flip
      for (let i = 0; i < passes.length; i++) assert.strictEqual(flips[i], passes[i], 'flip ' + i);
      // shown from the frame after the program's position (the last pass's time)
      await E.clock.step(Math.floor(cost) + 2);
      assert.strictEqual(E.screen.current, null);   // the screen before (none) is back
    });

  await H.test('HospGame restores E.gfx.charging when its loop is left by an error', async () => {
    const env = H.load(), {G, C, E} = env;
    H.stubFiles(env);
    C.Range = async () => 0; C.NextRng = async () => 1;
    for (const f of ['LoadSong', 'hosp_load_sfx', 'OpenNewDos', 'hosp_load_sprites']) C[f] = async () => {};
    G.OnBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
    G.OffBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
    C.FlipBitMaps = () => {};
    C.ReadJoystick = async () => { throw new Error('stop'); };
    let err = null;
    C.HospGame().catch(e => { err = e; });
    for (let f = 0; f < 10 && !err; f++) await E.clock.step(1);
    assert(err && err.message === 'stop');
    assert.strictEqual(E.gfx.charging, true);
  });

  H.done();
})();
