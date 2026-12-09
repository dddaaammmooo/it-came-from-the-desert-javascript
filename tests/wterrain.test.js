'use strict';
// tests/wterrain.test.js - src/wterrain.js (wterrain.asm) on a synthetic map:
// CheckObs on TMap, CheckMapObs on ScreenMap/TileScreens, CheckPObs, the
// craters of ShowRubble (slots, corner tables, trench step on broken ground,
// PutTile's damaged twins, unbreakable neighbours left alone, the screen
// positions handed to BlitOneTile) and DoRubble's chance.
// Run: node tests/wterrain.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

const load = () => require('./war_engine')(['src/wterrain.js']);   // core + real engine + the unit

const { G, C } = load();
const rdw = (m, i) => m[i];
const wrw = (m, i, v) => { m[i] = v; };

// tanks.c's DATA, as wterrain reads it
G.RubbleTiles = [0x160, 0x161, 0x170, 0x171, 0x172, 0x173, 0x182, 0x183, 0x184, 0x185, 0x186, 0x194, 0x195, 0x196, 0x197];
G.CraterBR = [0x264, 0x266, 0x268, 0x26A, 0x26C, 0x26E, 0x270, 0x272, 0x274];
G.CraterBL = [0x252, 0x254, 0x256, 0x258, 0x25A, 0x25C, 0x25E, 0x260, 0x262];
G.CraterTL = [0x253, 0x255, 0x257, 0x259, 0x25B, 0x25D, 0x25F, 0x261, 0x263];
G.CraterTR = [0x265, 0x267, 0x269, 0x26B, 0x26D, 0x26F, 0x271, 0x273, 0x275];
G.CraterX = 0; G.CraterY = 0;
G.unused_24DCA = [10, 28, 46, 64, 82, 100, 118, 136, 154, 172, 122, 140, 158, 190,
  194, 231, 249, 267, 285, 191, 191, 191, 191, 191, 174, 192, 193, 176];

// ObsDat: 630 tiles. Tile 5: wall (4). Tile 6: block (1). Tile 7: rough (2).
// Tile 8: harmless (3). Tiles 20..39: breakable ($81). Tile 21 breakable,
// in column 1 of the sheet (21 % 18 = 3: variant 3). 356, 400: broken + breakable.
G.ObsDat = new Uint8Array(630);
G.ObsDat[5] = 4; G.ObsDat[6] = 1; G.ObsDat[7] = 2; G.ObsDat[8] = 3;
for (let t = 20; t < 40; t++) G.ObsDat[t] = 0x81;
G.ObsDat[356] = 0x81; G.ObsDat[400] = 0x81;

// ---- CheckObs on TMap (20 columns of 20 words, entries tile * 2) ----
G.TMap = new Uint16Array(3600);
wrw(G.TMap, 3 * 20 + 4, 5 * 2);            // column 3, row 4: wall
wrw(G.TMap, 0, 7 * 2);                      // column 0, row 0: rough
assert.strictEqual(C.CheckObs(3 * 16 + 5, 4 * 10 + 9), 4);
assert.strictEqual(C.CheckObs(15, 9), 2);
assert.strictEqual(C.CheckObs(16, 0), 0);

// ---- CheckPObs: crash, slowdown, harmless, always 0 ----
G.DudeX = 100; G.DudeY = 50; G.ShadOff = 4; G.SXSpeed = 2; G.SYSpeed = 1; G.CrashPlane = 0;
assert.strictEqual(C.CheckPObs(3 * 16, 4 * 10, 3, -2), 0);
assert.deepStrictEqual([G.DudeX, G.DudeY, G.ShadOff, G.SXSpeed, G.SYSpeed, G.CrashPlane], [97, 52, 1, 0, 0, 1]);
G.ShadOff = 2; G.SXSpeed = 3; G.SYSpeed = 3; G.CrashPlane = 0;
C.CheckPObs(0, 0, 1, 1);                    // rough, low: forced down and slowed
assert.deepStrictEqual([G.ShadOff, G.SXSpeed, G.SYSpeed, G.CrashPlane], [1, 1, 1, 0]);
G.ShadOff = 3; G.SXSpeed = 3;
C.CheckPObs(0, 0, 1, 1);                    // rough, high: nothing
assert.deepStrictEqual([G.ShadOff, G.SXSpeed], [3, 3]);
G.SXSpeed = 1; G.SYSpeed = 1; G.DudeX = 10;
wrw(G.TMap, 1 * 20, 6 * 2);                 // block, slow: stopped, no crash
C.CheckPObs(16, 0, 1, 0);
assert.deepStrictEqual([G.DudeX, G.SXSpeed, G.SYSpeed, G.CrashPlane], [9, 0, 0, 0]);

// ---- the world: ScreenMap 60 x 60, screen type 3 at (bx 2, by 1), type 4 east of it ----
G.ScreenMap = new Uint8Array(3600);
G.ScreenMap[1 * 60 + 2] = 3;
G.ScreenMap[1 * 60 + 3] = 4;
G.TileScreens = new Array(184).fill(0);
G.TileScreens[3] = new Uint16Array(400);
G.TileScreens[4] = new Uint16Array(400);
const scr = G.TileScreens[3];
for (let i = 0; i < 400; i++) wrw(scr, i, 21 * 2);          // all breakable tile 21
wrw(scr, 10 * 20 + 5, 8 * 2);                               // (10, 5): harmless 3
const wx = (bx, col, px = 0) => bx * 320 + col * 16 + px;
const wy = (by, row, py = 0) => by * 200 + row * 10 + py;
assert.strictEqual(C.CheckMapObs(wx(2, 10, 7), wy(1, 5, 3)), 3);
assert.strictEqual(G.ObsTile, 8);
assert.strictEqual(C.CheckMapObs(wx(2, 4), wy(1, 4)), 0x81);
assert.strictEqual(G.ObsTile, 21);

// ---- ShowRubble ----
let blits = [], rnd = 0;
C.BlitOneTile = (x, y, tile) => { blits.push([x, y, tile]); };
C.GetRandom = () => rnd++;                  // RubbleTiles[rnd % 15]
G.RealSXPos = wx(2, 0); G.RealSYPos = wy(1, 0);

// east on whole ground, centre (col 6, row 7): variant = 21 % 18 = 3 -> index 3
C.CheckMapObs(wx(2, 6), wy(1, 7));
C.ShowRubble(wx(2, 6, 4), wy(1, 7, 2), 1);
const t = (c, r) => rdw(scr, c * 20 + r) >> 1;
assert.strictEqual(t(6, 7), G.CraterTR[3]);                 // centre: top right
assert.strictEqual(t(6, 8), G.CraterBR[3]);                 // S: bottom right
assert.strictEqual(t(5, 7), G.RubbleTiles[0]);              // W: rubble
assert.strictEqual(t(5, 8), G.RubbleTiles[1]);              // SW: rubble
assert.strictEqual(t(7, 7), 21);                             // east untouched
assert.deepStrictEqual(blits, [
  [6 * 16 + 4, 7 * 10 + 2, G.CraterTR[3]],
  [5 * 16 + 4, 7 * 10 + 2, G.RubbleTiles[0]],
  [6 * 16 + 4, 8 * 10 + 2, G.CraterBR[3]],
  [5 * 16 + 4, 8 * 10 + 2, G.RubbleTiles[1]],
]);
assert.deepStrictEqual([G.CraterX, G.CraterY], [6 * 16 + 4, 7 * 10 + 2]);

// unbreakable neighbour (harmless tile 8 at (10, 5)) is left alone; north dig
blits = [];
C.CheckMapObs(wx(2, 10), wy(1, 6));
C.ShowRubble(wx(2, 10), wy(1, 6), 8);                       // north: C TL, E TR, S/SE rubble
assert.strictEqual(t(10, 6), G.CraterTL[3]);
assert.strictEqual(t(11, 6), G.CraterTR[3]);
assert.strictEqual(t(10, 7) >= 0x160, true);
assert.strictEqual(t(10, 5), 8);                             // not touched (not a slot anyway)

// already broken centre: the crater moves one tile along dir (a trench), and
// broken ground gets the damaged twin (356 -> 534) or rubble, not an edge
wrw(scr, 2 * 20 + 2, 356 * 2);                               // (2, 2): broken 356
wrw(scr, 3 * 20 + 2, 356 * 2);                               // (3, 2): broken 356 too
blits = [];
C.CheckMapObs(wx(2, 2), wy(1, 2));
assert.strictEqual(G.ObsTile, 356);
C.ShowRubble(wx(2, 2), wy(1, 2), 1);                         // east: centre moves to (3, 2)
assert.strictEqual(t(3, 2), 534);                            // twin of 356
// variant for broken ObsTile 356: (356 % 18) & ~1 = 14 bytes -> index 7
assert.strictEqual(t(3, 3), G.CraterBR[7]);
assert.strictEqual(G.CraterX, 3 * 16);
assert.strictEqual(blits[0][2], 534);

// EdgeIndex past a 9-word table: whole tile 35 (column 17 -> index 17) reads
// on into the next table: CraterTR[17] = unused_24DCA[6]
G.ObsDat[35] = 0x81;
wrw(scr, 15 * 20 + 15, 35 * 2);
C.CheckMapObs(wx(2, 15), wy(1, 15));
C.ShowRubble(wx(2, 15), wy(1, 15), 1);
assert.strictEqual(t(15, 15), G.unused_24DCA[6]);           // CraterTR index 17
assert.strictEqual(t(15, 16), G.CraterBL[8]);                // CraterBR index 17 = BL[8]

// ---- DoRubble: ShowRubble only when the low word of GetRandom is below 10000 ----
let shown = 0;
const keep = C.ShowRubble;
G.ObsTile = 21;
C.GetRandom = () => 10000;
const before = rdw(scr, 12 * 20 + 12);
C.DoRubble(wx(2, 12), wy(1, 12), 4);
assert.strictEqual(rdw(scr, 12 * 20 + 12), before);
C.GetRandom = () => 0x10000 + 9999;
C.DoRubble(wx(2, 12), wy(1, 12), 4);
assert.notStrictEqual(rdw(scr, 12 * 20 + 12), before);
void keep; void shown;

console.log('wterrain.test.js: ok');
