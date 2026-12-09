'use strict';
// node tests/maze.test.js - src/maze.js: wall and fire probes on the real
// maze maps and Tilz.pic, walking, fire spreading, the burn cycle, turning,
// the fade and BlitBehind (on hw/blitter.js) against a pixel reference.
const assert = require('assert');
const H = require('./action2_harness');

const MAP_ROWS = 39;

async function mazeEnv(m){
  const env = H.load({statics: true}), {G, C, S} = env;
  H.stubFiles(env);
  G.map_height = 216; G.map_width = 320; G.ScrollYStep = 9; G.BlankTile = 101;
  await S.maze.load_maze(m);
  await C.LoadTiles('Tilz.pic', 8, 5);
  C.HospInitBPlanes = async () => {};
  C.UnloadSong = async () => {};
  C.Quiet = async () => {};
  C.PlaySample = async () => {};
  C.StartSample = async () => {};
  let seed = 12345 + m;
  env.rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  C.Range = async n => env.rnd(n);
  return env;
}

const isBurnable = (G, t) => G.burnable.slice(0, -1).includes(t);   // 0 ends the list

function setStick(G, jx, jy){
  G.WJX = jx; G.WJY = jy;
  G.JDir = (jx > 0 ? 1 : jx < 0 ? 2 : 0) | (jy > 0 ? 4 : jy < 0 ? 8 : 0);
}

(async () => {
  H.fixtures();

  await H.test('wall colour sets: the hero\'s walls are a subset of the ants\'', async () => {
    const {G} = H.load();
    assert.strictEqual(G.wall_colours & ~G.ant_wall_colours, 0);
    // FireColours (6, 7, 14, 21) are walls for ants, not for the hero
    assert.strictEqual(G.FireColours & G.wall_colours, 0);
    assert.strictEqual(G.FireColours & ~G.ant_wall_colours, 0);
  });

  await H.test('wall_at matches the Tilz.pic pen of the map tile under the point', async () => {
    const fix = H.fixtures(), sheet = fix.sheets['tilz.pic'];
    for (let m = 0; m < 6; m++){
      const env = await mazeEnv(m), {G, S} = env;
      for (let k = 0; k < 2000; k++){
        const x = env.rnd(50 * 32), y = env.rnd(37 * 27);
        const cell = Math.trunc(x / 32) * MAP_ROWS + Math.trunc(y / 27) + 40;
        const t = G.TMap[cell] >> 1;      // tile number - 1
        const c = Math.floor(t / 8), r = t % 8;
        const pen = sheet.pixels[(r * 27 + y % 27) * sheet.bpr * 8 + c * 32 + x % 32];
        assert.strictEqual(S.maze.wall_at(x, y), (G.wall_colours >>> pen) & 1, `maze ${m} (${x},${y}) pen ${pen}`);
        assert.strictEqual(S.maze.ant_wall_at(x, y), (G.ant_wall_colours >>> pen) & 1);
      }
    }
  });

  await H.test('entries and exits of the six mazes are open floor', async () => {
    for (let m = 0; m < 6; m++){
      const {G, S} = await mazeEnv(m);
      assert.strictEqual(S.maze.wall_at(G.entry_x[m], G.entry_y[m]), 0, `entry ${m}`);
      S.maze.check_walls(G.entry_x[m], G.entry_y[m]);
      assert.deepStrictEqual([G.PushX, G.PushY], [0, 0], `entry push ${m}`);
      assert.strictEqual(S.maze.wall_at(G.exit_x[m], G.exit_y[m]), 0, `exit ${m}`);
    }
  });

  await H.test('random walks: the hero never stands in a wall, and he does move', async () => {
    for (let m = 0; m < 6; m++){
      const env = await mazeEnv(m), {G, S} = env;
      G.hero_state = 1; G.maze_num = m;
      await S.maze.place_player();
      let dist = 0, jx = 1, jy = 0;
      for (let f = 0; f < 2000; f++){
        if (f % 40 === 0) do { jx = env.rnd(3) - 1; jy = env.rnd(3) - 1; } while (!jx && !jy);
        setStick(G, jx, jy);
        G.cam_x = (G.SXPos << 4) - 32; G.cam_y = G.SYPos * 9 - 27;
        const ox = G.hero_x, oy = G.hero_y;
        await S.maze.move_player();
        G.hero_state = 0;                       // stay walking (ignore holes)
        assert.strictEqual(S.maze.wall_at(G.hero_x, G.hero_y), 0, `maze ${m} frame ${f} at ${G.hero_x},${G.hero_y}`);
        dist += Math.abs(G.hero_x - ox) + Math.abs(G.hero_y - oy);
      }
      assert(dist > 1000, `maze ${m} moved only ${dist}`);
    }
  });

  await H.test('walking into a wall stops: pushing one way ends standing still', async () => {
    const env = await mazeEnv(0), {G, S} = env;
    G.hero_state = 1; G.maze_num = 0;
    await S.maze.place_player();
    for (const [jx, jy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]){
      let last = [], f;
      for (f = 0; f < 600; f++){
        setStick(G, jx, jy);
        await S.maze.move_player();
        G.hero_state = 0;
        last.push(G.hero_x * 10000 + G.hero_y);
        if (last.length > 6) last.shift();
        if (last.length === 6 && last.every(v => v === last[0])) break;
      }
      assert(f < 600, `never stopped going ${jx},${jy}`);
      // and the probes round the next step report a wall
      S.maze.check_walls(G.hero_x + 4 * jx, G.hero_y + 3 * jy);
      assert(G.PushX || G.PushY, `no wall going ${jx},${jy}`);
      assert.strictEqual(S.maze.wall_at(G.hero_x, G.hero_y), 0);
    }
  });

  await H.test('ignite: fire spreads to burnable neighbours, one diagonal only', async () => {
    let tried = 0;
    for (let m = 0; m < 6; m++){
      const {G, S} = await mazeEnv(m);
      const tile = c => G.TMap[c] >> 1;
      for (let c = 0; c < G.TMapLen / 2; c++){
        if (!isBurnable(G, tile(c))) continue;
        if (G.BurnState.some(Boolean)) break;    // one patch per maze
        const before = tile(c), k = G.burnable.indexOf(before);
        S.maze.ignite(c);
        tried++;
        assert.strictEqual(tile(c), G.burn_a[k]);
        const burning = [];
        for (let i = 0; i < 64; i++) if (G.BurnState[i]) burning.push(G.BurnCell[i]);
        assert(burning.includes(c));
        if (burning.length < 64)
          for (const b of burning)
            for (const d of [-1, MAP_ROWS - 1, MAP_ROWS, 1, -MAP_ROWS + 1, -MAP_ROWS])
              assert(!isBurnable(G, tile(b + d)), `cell ${b + d} next to ${b} still burnable`);
        break;
      }
    }
    assert(tried >= 6);
  });

  await H.test('burn cycle: BURN_TIME frames alternating burn_b/burn_a, then burnt', async () => {
    const {G, S} = await mazeEnv(1);
    const tile = c => G.TMap[c] >> 1;
    let c = 0;
    while (!isBurnable(G, tile(c))) c++;
    const k = G.burnable.indexOf(tile(c));
    S.maze.add_burn(k, c);
    G.JoyTrig = 0; G.FlamePower = 0; G.fire_held = 0; G.air = 100; G.HeroFacing = 0;
    const seen = [];
    for (let f = 0; f < 33; f++){ await S.maze.FlameThrower(); seen.push(tile(c)); }
    assert.strictEqual(seen[0], G.burn_a[k]);      // timer 31: odd
    assert.strictEqual(seen[1], G.burn_b[k]);
    assert.strictEqual(seen[31], G.burn_b[k]);     // timer 0: even
    assert.strictEqual(seen[32], G.burnt[k]);
    assert.strictEqual(G.BurnState[0], 0);
  });

  await H.test('turn_toward and fade_out', async () => {
    const env = H.load({statics: true}), {G, S} = env;
    const t = S.maze.turn_toward;
    assert.strictEqual(t(0, 4), 1); assert.strictEqual(t(0, 12), 15);
    assert.strictEqual(t(0, 8), 0);                // exactly opposite: no turn
    assert.strictEqual(t(15, 1), 0); assert.strictEqual(t(5, 5), 5);
    G.hosp_copper = {palette: new Uint16Array(32)};
    for (let n = 0; n < 32; n++) G.hosp_copper.palette[n] = n === 5 ? 0xF3A : 0x111;
    let steps = 0;
    while (!S.maze.fade_out()) steps++;
    assert.strictEqual(steps, 15);
    for (let n = 0; n < 32; n++) assert.strictEqual(G.hosp_copper.palette[n], 0);
  });

  await H.test('CheckFire counts frames on the fire colours of the hidden screen', async () => {
    const env = H.load({statics: true}), {G, S} = env;
    G.ScrWidth = 40;
    G.DPlanes = H.bitmap(320, 240);
    G.cam_x = 100; G.cam_y = 50; G.hero_x = 100 + 77; G.hero_y = 50 + 33;
    const setPen = (x, y, pen) => { G.DPlanes.pix[y * 320 + x] = pen; };
    G.FireCount = 0;
    setPen(77, 33, 21); S.maze.CheckFire(); S.maze.CheckFire();
    assert.strictEqual(G.FireCount, 2);
    setPen(77, 33, 20); S.maze.CheckFire();
    assert.strictEqual(G.FireCount, 0);
    setPen(77, 33, 7); setPen(78, 33, 0); S.maze.CheckFire();
    assert.strictEqual(G.FireCount, 1);
  });

  await H.test('BlitBehind draws the shape only over non-zero screen pixels', async () => {
    const env = H.load({statics: true}), {G, S} = env;
    G.ScrWidth = 40; G.ScrHeight = 216;
    const W = 320, Hh = 216, scr = new Uint8Array(W * Hh);
    let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let i = 0; i < scr.length; i++) scr[i] = rnd(3) ? 1 + rnd(31) : 0;
    // a 27 x 12 shape (bpr 4), pens 0 (transparent) .. 31, with its mask
    const bw = 27, bpr = 4, rows = 12, pix = new Uint8Array(bpr * 8 * rows), mask = new Uint8Array(pix.length);
    for (let y = 0; y < rows; y++) for (let x = 0; x < bw; x++) pix[y * 32 + x] = rnd(4) ? rnd(32) : 0;
    for (let i = 0; i < pix.length; i++) mask[i] = pix[i] ? 1 : 0;
    const bob = {BytesPerRow: bpr, Rows: rows, Flags: bw, Depth: 5, w: 32, h: rows, depth: 5, pix, mask};
    // positions: whole, shifted, bottom-clipped, past line 199 (not drawn),
    // and at the right edge, where only (words on screen - 1) * 16 columns
    // are drawn (checked against the register-level original on the
    // emulated blitter during the port, 800 random cases)
    for (const [x, y] of [[0, 0], [13, 40], [100, 7], [255, 190], [17, 199], [64, 210], [290, 20], [297, 60], [305, 9], [319, 100]]){
      G.DPlanes = {w: W, h: Hh, depth: 5, pix: scr.slice()};
      S.maze.BlitBehind(x, y, bob);
      const got = G.DPlanes.pix, want = scr.slice();
      const xb = (x >> 4) * 2;
      const cols = xb + bpr <= 38 ? 32 : ((40 - xb) / 2 - 1) * 16;
      if (y <= 199)
        for (let yy = 0; yy < rows; yy++) for (let xx = 0; xx < cols; xx++){
          const sx = x + xx, sy = y + yy;
          if (sy >= Hh || sx >= W) continue;
          if (pix[yy * 32 + xx] && scr[sy * W + sx]) want[sy * W + sx] = pix[yy * 32 + xx];
        }
      for (let i = 0; i < want.length; i++)
        assert.strictEqual(got[i], want[i], `x ${x} y ${y}: pixel ${i % W},${Math.floor(i / W)}`);
    }
  });

  // PACING: as the hospital (hosp.test.js), for UnderGame's loop
  for (const cost of [0.5, 1.5, 2.66])
    await H.test(`UnderGame paces at ${Math.floor(cost) + 1} frame(s) a pass with MAZE_LOOP_COST ${cost}`, async () => {
      const env = H.load({patch: [['const MAZE_LOOP_COST = 2.66;', `const MAZE_LOOP_COST = ${cost};`]]}), {G, C, E} = env;
      H.stubFiles(env);
      let s = 5; const rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return n ? (s >> 8) % n : 0; };
      C.Range = async n => rnd(n);
      for (const f of ['PlayNewSong', 'CheckRead', 'ReadIFFSample', 'OpenNewDos', 'LoadGroup', 'CheckTilePause',
        'BlitBackTiles', 'BlitClip', 'ReleaseChannels', 'UnloadSong', 'StopAllSound', 'FreeNewDos',
        'FreeBlitter', 'FreePics', 'PlaySample', 'Quiet', 'StartSample'])
        C[f] = async () => 0;
      G.SonixBase = {tb_Volume: 0};
      G.maze_order[1] = 0; G.FuelBatches = 2; G.TotalAntsKilled = 0;
      G.OnBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
      G.OffBitMap = Object.assign(H.bitmap(336, 216), {BytesPerRow: 42});
      G.AniRastPort = E.gl.InitRastPort({});
      for (let i = 0; i < 43; i++) G.HeroBMaps[i] = {Flags: 16, Rows: 16};
      const flips = [], passes = [], charging = [];
      C.FlipBitMaps = () => { flips.push(E.clock.frame); const t = G.OffBitMap; G.OffBitMap = G.OnBitMap; G.OnBitMap = t; };
      C.ReadJoystick = async () => {
        passes.push(E.clock.frame);
        charging.push(E.gfx.charging);
        G.WJX = G.WJY = G.JDir = G.JoyTrig = 0;
        if (passes.length === 30) G.maze_over = 8;
      };
      let done = false;
      assert.strictEqual(E.gfx.charging, true);
      C.UnderGame().then(() => { done = true; });
      for (let f = 0; f < 400 && !done; f++) await E.clock.step(1);
      assert(done, 'UnderGame did not end');
      // E.gfx charges nothing during the loop (the pass cost has the drawing)
      assert(charging.every(c => c === false));
      assert.strictEqual(E.gfx.charging, true);
      const gaps = passes.slice(1).map((v, i) => v - passes[i]);
      assert(gaps.every(g => g === Math.floor(cost) + 1), 'gaps ' + gaps.join(' '));
      // a pass's frame is shown at the first vertical blank after its work
      for (let i = 0; i + 1 < passes.length; i++) assert.strictEqual(flips[i], passes[i + 1], 'flip ' + i);
      assert.strictEqual(G.SonixBase.tb_Volume, 100);
    });

  H.done();
})();
