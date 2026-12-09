'use strict';
// node tests/hospmap.test.js - src/hospmap.js: LoadFloor, and collision
// (ProbePen, WallPush, WallPush4, FindWheelSpot) on the real floors 1 and 2
// drawn from tiles.dat into the hidden screen, as BlitBackTiles leaves it
// for a tile-aligned view.
const assert = require('assert');
const H = require('./action2_harness');

const WALL_MASK = 0xFFFF83FF | 0;

async function floorEnv(fl){
  const env = H.load({statics: true}), {G, C} = env;
  H.stubFiles(env);
  G.map_height = 200; G.map_width = 336; G.ScrollYStep = 10;
  await C.InitScroll();
  await C.LoadFloor(fl);
  await C.LoadTiles('tiles.dat', 5, 5);
  G.DPlanes = H.bitmap(336, 216);
  const sheet = H.fixtures().sheets['tiles.dat'];
  // the hidden screen for a view whose top left is map pixel (cx, cy)
  env.render = (cx, cy) => {
    G.DPlanes.pix.fill(0);
    for (let vy = 0; vy < 200; vy++) for (let vx = 0; vx < 336; vx++){
      const bx = cx + 48 + vx, by = cy + 40 + vy;           // bordered map pixel
      const col = Math.floor(bx / 48), row = Math.floor(by / 40);
      let pen = 0;
      if (col >= 0 && row >= 0 && col <= G.TMapW / 3 && row < G.TMapH){
        const t = G.TMap[col * G.TMapH + row] >> 1;
        const c = Math.floor(t / 5), r = t % 5;
        pen = sheet.pixels[(r * 40 + by % 40) * sheet.bpr * 8 + c * 48 + bx % 48];
      }
      G.DPlanes.pix[vy * 336 + vx] = pen;
    }
    G.cam_x = cx; G.cam_y = cy;
  };
  // view round map point (mx, my), tile aligned
  env.viewAt = (mx, my) => env.render(Math.max(-48, Math.floor((mx - 160) / 48) * 48),
    Math.max(-40, Math.floor((my - 100) / 40) * 40));
  env.solid = (mx, my) => C.ProbePen(mx - G.cam_x, my - G.cam_y, WALL_MASK);
  return env;
}

(async () => {
  H.fixtures();

  await H.test('LoadFloor copies the floor tables and sets NewFloor, BlankTile', async () => {
    for (const fl of [1, 2]){
      const {G} = await floorEnv(fl);
      const F = 'Fl' + fl;
      assert.strictEqual(G.CurrFloor, fl); assert.strictEqual(G.NewFloor, fl);
      assert.strictEqual(G.BlankTile, 86);
      for (let i = 0; i < G.InterCount[fl]; i++){
        assert.strictEqual(G.CellX[i], G[F + 'InterX'][i]);
        assert.deepStrictEqual(Array.from(G.CellLinks[i]), Array.from(G[F + 'InterLinks'][i]));
      }
      for (let i = 0; i < G.room_count[fl]; i++){
        assert.strictEqual(G.RoomY1[i], G[F + 'RoomBottom'][i]);
        assert.deepStrictEqual(Array.from(G.PathWait[i]), Array.from(G[F + 'PathWait'][i]));
      }
      assert.strictEqual(G.DoorKind[G.door_count[fl] - 1], 5);      // the lift
      assert.strictEqual(G.FurnY[G.FurnCount[fl] - 1], G[F + 'FurnY'][G.FurnCount[fl] - 1]);
      // every link names an intersection of the floor
      for (let i = 0; i < G.InterCount[fl]; i++)
        for (const k of G.CellLinks[i]) assert(k >= 0 && k < G.InterCount[fl]);
    }
  });

  await H.test('intersections: open floor, no push at the staff start point', async () => {
    for (const fl of [1, 2]){
      const env = await floorEnv(fl), {G, C} = env;
      for (let i = 0; i < G.InterCount[fl]; i++){
        const x = G.CellX[i] * 48 + 16, y = G.CellY[i] * 40 + 15;
        env.viewAt(x, y);
        assert.strictEqual(env.solid(x, y), 0, `floor ${fl} cell ${i}`);
        await C.WallPush(x, y, 4);
        assert.deepStrictEqual([G.PushX, G.PushY], [0, 0], `floor ${fl} cell ${i}`);
        await C.WallPush4(x, y, 7);
        assert.deepStrictEqual([G.PushX, G.PushY], [0, 0]);
      }
    }
  });

  await H.test('duty rounds: waypoints on the floor (but Fl1 room 6 point 2, y 288)', async () => {
    for (const fl of [1, 2]){
      const env = await floorEnv(fl), {G} = env;
      const bad = [];
      for (let k = 0; k < G.room_count[fl]; k++)
        for (let s = 0; s < 12 && G.PathX[k][s]; s++){
          env.viewAt(G.PathX[k][s], G.PathY[k][s]);
          if (env.solid(G.PathX[k][s], G.PathY[k][s])) bad.push(`${k}.${s}`);
        }
      // Fl1PathY[6] is {228, 228, 288}: the last is probably a typo for 228
      assert.deepStrictEqual(bad, fl === 1 ? ['6.2'] : []);
    }
  });

  await H.test('beds block, hiding places do not; wheel spots are free', async () => {
    for (const fl of [1, 2]){
      const env = await floorEnv(fl), {G, C} = env;
      for (let f = 0; f < G.FurnCount[fl]; f++){
        const k = G.FurnKind[f];
        const x = G.FurnX[f] + (G.FurnW[k] >> 1), y = G.FurnY[f] + (G.FurnH[k] >> 1);
        env.viewAt(x, y);
        if (k === 2 || k === 3) assert.strictEqual(env.solid(x, y), 1, `floor ${fl} bed ${f}`);
        if (k >= 4) assert.strictEqual(env.solid(x, y), 0, `floor ${fl} hide ${f}`);
      }
      for (let w = 0; w < 4; w++){
        env.viewAt(G.WheelSpotX[w], G.WheelSpotY[w]);
        assert.strictEqual(env.solid(G.WheelSpotX[w], G.WheelSpotY[w]), 0);
        await C.FindWheelSpot(G.WheelSpotX[w], G.WheelSpotY[w]);
        assert(G.PushX, `floor ${fl}: no place to leave the chair at spot ${w}`);
        assert.strictEqual(Math.abs(G.PushX - G.WheelSpotX[w]) + Math.abs(G.PushY - G.WheelSpotY[w]), 16);
        assert.strictEqual(env.solid(G.PushX, G.PushY), 0);
      }
    }
  });

  await H.test('ProbePen: off the view is never solid; pens 10-14 are floor', async () => {
    const env = await floorEnv(2), {G, C} = env;
    env.render(0, 0);
    assert.strictEqual(C.ProbePen(-1, 5, -1), 0);
    assert.strictEqual(C.ProbePen(336, 5, -1), 0);
    assert.strictEqual(C.ProbePen(5, 200, -1), 0);
    G.DPlanes.pix.fill(0);
    for (let pen = 0; pen < 32; pen++){
      G.DPlanes.pix[3 * 336 + 13] = pen;
      assert.strictEqual(C.ProbePen(13, 3, WALL_MASK), pen >= 10 && pen <= 14 ? 0 : 1, `pen ${pen}`);
    }
  });

  await H.test('a walk in the corridors of floor 2: the hero\'s feet never on a wall', async () => {
    const env = await floorEnv(2), {G, C} = env;
    let seed = 99; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    C.Range = async n => rnd(n); C.StartAlarm = async () => {};
    G.hosp_escape = 1; G.hero_state = 0; G.HeroSpeedX = 3; G.HeroSpeedY = 2; G.HeroFacing = 1;
    G.DoorSlow = 0; G.JoyTrig = 0; G.CurrFloor = 2;
    for (let i = 0; i < 12; i++){ G.MedX[i] = -999; G.MedY[i] = -999; }
    G.WheelX[0] = -1;
    const sx = G.CellX[4] * 48 + 16, sy = G.CellY[4] * 40 + 15;
    env.viewAt(sx, sy);
    G.hero_x = sx; G.hero_y = sy;
    let jx = 1, jy = 0, moved = 0;
    for (let f = 0; f < 1500; f++){
      if (f % 30 === 0) do { jx = rnd(3) - 1; jy = rnd(3) - 1; } while (!jx && !jy);
      G.WJX = jx; G.WJY = jy;
      const ox = G.hero_x, oy = G.hero_y;
      await C.HospMoveHero();
      const vx = G.hero_x - G.cam_x, vy = G.hero_y - G.cam_y;
      if (vx < 20 || vx > 316 || vy < 20 || vy > 180){ G.hero_x = sx; G.hero_y = sy; continue; }
      assert.strictEqual(env.solid(G.hero_x, G.hero_y), 0, `frame ${f} at ${G.hero_x},${G.hero_y}`);
      moved += Math.abs(G.hero_x - ox) + Math.abs(G.hero_y - oy);
    }
    assert(moved > 800, `moved ${moved}`);
  });

  await H.test('KeepRight lanes; a missing index changes nothing', async () => {
    const {G, C} = H.load();
    G.MedX[3] = 10; G.MedY[3] = 100; G.MedGoalX[3] = 96; G.MedGoalY[3] = 80;
    await C.KeepRight(3);                           // right: lower lane; then, below it, down: left lane
    assert.deepStrictEqual([G.MedGoalX[3], G.MedGoalY[3]], [108, 110]);
    G.MedGoalX[3] = 0; G.MedGoalY[3] = 200; G.MedX[3] = 100; G.MedY[3] = 10;
    await C.KeepRight(3);
    assert.deepStrictEqual([G.MedGoalX[3], G.MedGoalY[3]], [12, 210]);
    const before = Array.from(G.MedGoalX);
    await C.KeepRight();
    assert.deepStrictEqual(Array.from(G.MedGoalX), before);
  });

  await H.test('PlaceWheels and remap_colour', async () => {
    const env = H.load(), {G, C} = env;
    const coins = [0, 0, 1];
    C.NextRng = async () => coins.shift();
    await C.PlaceWheels();
    assert.deepStrictEqual([G.WheelX[0], G.WheelY[0]], [156, 410]);     // third place
    const bm = H.bitmap(16, 2);
    const pens = [24, 25, 24, 3, 0, 24, 31, 24 | 32];
    bm.pix.set(pens);
    C.remap_colour(bm, 24, 12);
    assert.deepStrictEqual(Array.from(bm.pix.slice(0, 8)), [12, 25, 12, 3, 0, 12, 31, 12 | 32]);
  });

  H.done();
})();
