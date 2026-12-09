'use strict';
// tests/wio.test.js - wio.js's loaders through arc_open / E.assets.read on a
// synthetic tilemaps and obs.dat: the 99 screen slots in order, tile n ->
// (n - 1) * 2, the TileOffs formula, ObsDat, and InitScreenMap's types.
// Run: node tests/wio.test.js
const assert = require('assert');
const tilemaps = new Uint8Array(99 * 800), obs = new Uint8Array(720);
for (let s = 0; s < 99; s++) for (let j = 0; j < 400; j++){
  const n = (s * 7 + j) % 594 + 1; tilemaps[s * 800 + j * 2] = n >> 8; tilemaps[s * 800 + j * 2 + 1] = n & 0xFF;
}
for (let i = 0; i < 720; i++) obs[i] = i % 5;
const ctx = require('./war_engine')(['src/wio.js'],
  { files: { 'Desert3:t/tilemaps': Buffer.from(tilemaps).toString('base64'), 'Desert3:t/obs.dat': Buffer.from(obs).toString('base64') } });
const { G, C, E } = ctx;
(async () => {
  C.arc_open = async name => E.assets.open('Desert3:t/' + name, 1005) || 0;
  C.arc_close = async fh => E.assets.close(fh);
  C.LoadSmshPic = async () => Object.assign(E.gfx.bitmap(560, 180), { BytesPerRow: 70, Rows: 180 });
  C.InitBlitTile = async () => {};
  C.SetTMap = async () => {};
  G.StartXPos = 40; G.StartYPos = 50;
  await C.LoadWTiles();
  assert.deepStrictEqual([G.STMapW, G.STMapH, G.TOLen, G.ObsLen], [70, 18, 1260, 630]);
  assert.deepStrictEqual(Array.from(G.ObsDat.slice(0, 6)), [0, 1, 2, 3, 4, 0]);
  await C.WLoadTMap();
  const slots = [];
  for (let i = 0; i < 184; i++) if (G.TileScreens[i]) slots.push(i);
  assert.strictEqual(slots.length, 99);
  assert.deepStrictEqual([slots[53], slots[54], slots[68], slots[69], slots[73], slots[74], slots[98]], [53, 127, 141, 149, 153, 159, 183]);
  // slot 127 is the 55th screen in the file (index 54): tile n stored as (n - 1) * 2
  assert.strictEqual(G.TileScreens[127][3], ((54 * 7 + 3) % 594) * 2);
  assert.strictEqual(G.TileOffs[2 * 18 + 5], 5 * 10 * 70 + 2 * 2);
  assert.deepStrictEqual([G.SXPos, G.SYPos, G.OldSX, G.OldSY], [40, 50, 40, 50]);
  // InitScreenMap: n -> n - 1, 0 -> a sand type 127..130
  let k = 0;
  C.rng = async n => (k++ % n);
  await C.InitScreenMap();
  assert.strictEqual(G.ScreenMap[0], 0x81);                     // stored 0x82: type 129 (top border)
  assert.ok(G.ScreenMap[4 * 60 + 10] >= 127 && G.ScreenMap[4 * 60 + 10] <= 130);
  console.log('wio.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
