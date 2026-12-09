// src/wterrain.js - port of src/asm/wterrain.asm (CODE $15E20-$16462): the
// war game's terrain. Register / stack routines called from the #asm
// blocks of dude, tanks, plane, ants and from explode.c:
//   CheckObs(x, y)            obstacle byte under a point of TMap (D0, D1)
//   CheckPObs(x, y, dx, dy)   the plane's ground probe (D0, D1, D2, D3); 0
//   CheckMapObs(x, y)         obstacle byte at a world point; sets ObsTile
//   DoRubble(x, y, dir, d1)   ShowRubble about 15% of the time
//   ShowRubble(x, y, dir, d1) a 2x2 crater into TileScreens and BackPlanes
// and the local helpers RandRubble, EdgeIndex, PutTile, IsBreakable.
//
// No data of its own: RubbleTiles, Crater*, CraterX/Y, ObsTile, NewTile*
// are tanks.c's (G.*).
//
// @sync: all of them (pure computation and blits; called from code ported
// from #asm).
//
// Not ported literally:
//  - Registers become arguments / return values. The optional last
//    argument d1 of DoRubble/ShowRubble stands for the caller's D1, which
//    GetRandom adds in as noise (RandRubble passes ShowRubble's D1, as the
//    asm does).
//  - The crater tables: EdgeIndex can index past a 9-word Crater table into
//    the next one (the four are contiguous in tanks.c's DATA, followed by
//    CraterX, CraterY and unused_24DCA); craterAt() reproduces that layout.
//  - ShowRubble writes neighbours by fixed offsets without bounds checks; a
//    crater on a screen's edge writes outside its 800-byte TileScreens
//    block on the Amiga (into whatever memory follows it). TileScreens are
//    Uint16Array now (wio.js), so such reads give 0 and such writes are
//    dropped.
//  - TMap, TileScreens, ObsDat are typed arrays (ENGINE.md v2); offsets stay
//    the asm's byte offsets.
import { C, G, cdiv, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('wterrain', () => {
  const TILE_SHIFT = 4, TILE_W = 16, TILE_H = 10, MAP_ROWS = 20;
  const COLUMN_BYTES = 40, ROW_BYTES = 2, SCREEN_W = 320, SCREEN_H = 200, WORLD_SCREENS = 60;
  const OBS_BREAKABLE = 0x80, OBS_CLASS = 0x7f, OBS_BLOCK = 1, OBS_ROUGH = 2, OBS_WALL = 4;
  const FIRST_BROKEN = 190, TILES_PER_ROW = 18, NUM_RUBBLE = 15;
  const DIR_E = 1, DIR_W = 2, DIR_S = 4, DIR_N = 8;
  const DIR_SE = DIR_S + DIR_E, DIR_SW = DIR_S + DIR_W, DIR_NE = DIR_N + DIR_E;
  const RUBBLE_CHANCE = 10000;

  // word at a word array + signed byte offset, byte at a byte array + index;
  // outside the array: 0 / dropped
  function rdw(m, n){
    const i = n >> 1;
    if (!m || i < 0 || i >= m.length) return 0;
    return m[i];
  }
  function wrw(m, n, v){
    const i = n >> 1;
    if (!m || i < 0 || i >= m.length) return;
    m[i] = v & 0xFFFF;
  }
  function rdb(m, n){
    if (!m || n < 0 || n >= m.length) return 0;
    return m[n];
  }
  // the DATA after RubbleTiles: CraterBR, CraterBL, CraterTL, CraterTR (9 words
  // each), CraterX, CraterY, unused_24DCA[28]; index from table base in words
  const CRATER_ORDER = ['CraterBR', 'CraterBL', 'CraterTL', 'CraterTR'];
  function craterAt(table, byteOff){
    let i = CRATER_ORDER.indexOf(table) * 9 + (byteOff >> 1);
    if (i < 36) return u16(G[CRATER_ORDER[Math.floor(i / 9)]][i % 9]);
    i -= 36;
    if (i === 0) return u16(G.CraterX);
    if (i === 1) return u16(G.CraterY);
    return u16((G.unused_24DCA || [])[i - 2] || 0);
  }

  // $15E20 /* @sync */  D0 = x, D1 = y on TMap; returns D0.b
  function CheckObs(x, y){
    let d0 = (u16(x) >> TILE_SHIFT) * MAP_ROWS;
    const d1 = cdiv(u16(y), TILE_H) & 0xFFFF;
    d0 = u16(d0 + d1);
    d0 = u16(d0 << 1);
    d0 = u16(rdw(G.TMap, s16(d0)));
    d0 >>= 1;
    return rdb(G.ObsDat, s16(d0));
  }

  // $15E48 /* @sync */  D2, D3 = the plane's last move; always returns 0
  function CheckPObs(x, y, d2, d3){
    let d0 = CheckObs(x, y);
    if (d0 === 0) return 0;
    d0 &= OBS_CLASS;
    let crash = false;
    if (d0 === OBS_WALL) crash = true;
    else if (d0 > OBS_ROUGH) return 0;
    else if (d0 === OBS_BLOCK) crash = true;
    if (!crash){
      if (s16(G.ShadOff) > 2) return 0;
      G.ShadOff = 1;
      G.SXSpeed = 1;
      G.SYSpeed = 1;
      return 0;
    }
    G.DudeX = s16(G.DudeX - d2);
    G.DudeY = s16(G.DudeY - d3);
    G.ShadOff = 1;
    if (s16(G.SXSpeed) >= 2 || !(s16(G.SYSpeed) < 3))
      G.CrashPlane = 1;
    G.SXSpeed = 0;
    G.SYSpeed = 0;
    return 0;
  }

  // world point -> {a0: the screen's tile map, off: byte offset of its tile}
  function worldTile(x, y){
    x = u16(x); y = u16(y);
    const d3 = u16(cdiv(y, SCREEN_H) * WORLD_SCREENS + cdiv(x, SCREEN_W));
    const a0 = G.TileScreens[G.ScreenMap[s16(d3)]];
    const px = x % SCREEN_W, py = y % SCREEN_H;
    const off = u16(((px >> TILE_SHIFT) * MAP_ROWS + cdiv(py, TILE_H)) << 1);
    return { a0, off };
  }

  // $15EB2 /* @sync */
  function CheckMapObs(x, y){
    const t = worldTile(x, y);
    let d0 = u16(rdw(t.a0, s16(t.off))) >> 1;
    G.ObsTile = d0;
    return rdb(G.ObsDat, s16(d0)) & 0xFF;
  }

  // $15F1E: a random rubble tile (D1 is the caller's, used as noise)
  function RandRubble(d1){
    const d0 = C.GetRandom(d1) & 0xFFFF;
    return u16(G.RubbleTiles[d0 % NUM_RUBBLE]);
  }

  // $15F3E: D3 = byte offset of the crater variant for ObsTile
  function EdgeIndex(){
    const d3 = u16(G.ObsTile);
    if (d3 >= FIRST_BROKEN) return (d3 % TILES_PER_ROW) & ~1;
    return (d3 % TILES_PER_ROW) << 1;
  }

  // $15F60: d2 = the tile there now, d1 ShowRubble's D1; returns the tile drawn
  function PutTile(x, y, tile, d2, d1){
    let d0 = tile;
    if (d2 >= FIRST_BROKEN){
      if (d2 === 356) d0 = 534;
      else if (d2 === 357) d0 = 535;
      else if (d2 === 374) d0 = 552;
      else if (d2 === 375) d0 = 553;
      else if (d2 === 417) d0 = 422;
      else if (d2 === 418) d0 = 423;
      else if (d2 === 419) d0 = 424;
      else d0 = RandRubble(d1);
      tile = d0;
    }
    C.BlitOneTile(x, y, tile);
    return d0;
  }

  // $15FC6: d2 = a map word; returns the breakable bit of its tile
  function IsBreakable(d2){
    return rdb(G.ObsDat, s16(u16(d2) >> 1)) & OBS_BREAKABLE;
  }

  // $15FD6 /* @sync */
  function DoRubble(x, y, dir, d1 = 0){
    const d0 = C.GetRandom(d1) & 0xFFFF;
    if (d0 < RUBBLE_CHANCE) return ShowRubble(x, y, dir, d1);
    return 0;
  }

  // $15FEC /* @sync */
  function ShowRubble(x, y, dir){
    let d0 = u16(x), d1 = u16(y);
    const d4 = u16(dir);
    G.NewTileC = G.NewTileE = G.NewTileW = G.NewTileS = G.NewTileN = 0;
    G.NewTileSE = G.NewTileNE = G.NewTileSW = G.NewTileNW = 0;
    G.CraterX = s16(d0 - G.RealSXPos);
    G.CraterY = s16(d1 - G.RealSYPos);
    const t = worldTile(d0, d1);
    const a0 = t.a0;
    d1 = t.off;
    let d3;
    const broken = u16(G.ObsTile) >= FIRST_BROKEN;
    if (d4 === DIR_E){
      if (broken){ d1 = u16(d1 + COLUMN_BYTES); G.CraterX = s16(G.CraterX + TILE_W); }
      d3 = EdgeIndex();
      G.NewTileW = RandRubble(d1);
      G.NewTileSW = RandRubble(d1);
      G.NewTileC = craterAt('CraterTR', d3);
      G.NewTileS = craterAt('CraterBR', d3);
    } else if (d4 === DIR_W){
      if (broken){ d1 = u16(d1 - COLUMN_BYTES); G.CraterX = s16(G.CraterX - TILE_W); }
      d3 = EdgeIndex();
      G.NewTileE = RandRubble(d1);
      G.NewTileSE = RandRubble(d1);
      G.NewTileC = craterAt('CraterTL', d3);
      G.NewTileS = craterAt('CraterBL', d3);
    } else if (d4 === DIR_S){
      if (broken){ d1 = u16(d1 + ROW_BYTES); G.CraterY = s16(G.CraterY + TILE_H); }
      d3 = EdgeIndex();
      G.NewTileN = RandRubble(d1);
      G.NewTileNE = RandRubble(d1);
      G.NewTileC = craterAt('CraterBL', d3);
      G.NewTileE = craterAt('CraterBR', d3);
    } else if (d4 === DIR_N){
      if (broken){ d1 = u16(d1 - ROW_BYTES); G.CraterY = s16(G.CraterY - TILE_H); }
      d3 = EdgeIndex();
      G.NewTileS = RandRubble(d1);
      G.NewTileSE = RandRubble(d1);
      G.NewTileC = craterAt('CraterTL', d3);
      G.NewTileE = craterAt('CraterTR', d3);
    } else if (d4 === DIR_SE){
      if (broken){ d1 = u16(d1 + COLUMN_BYTES + ROW_BYTES); G.CraterX = s16(G.CraterX + TILE_W); G.CraterY = s16(G.CraterY + TILE_H); }
      d3 = EdgeIndex();
      G.NewTileNW = RandRubble(d1);
      G.NewTileC = craterAt('CraterBR', d3);
      G.NewTileN = craterAt('CraterTR', d3);
      G.NewTileW = craterAt('CraterBL', d3);
    } else if (d4 === DIR_NE){
      if (broken){ d1 = u16(d1 + COLUMN_BYTES - ROW_BYTES); G.CraterX = s16(G.CraterX + TILE_W); G.CraterY = s16(G.CraterY - TILE_H); }
      d3 = EdgeIndex();
      G.NewTileSW = RandRubble(d1);
      G.NewTileC = craterAt('CraterTR', d3);
      G.NewTileW = craterAt('CraterTL', d3);
      G.NewTileS = craterAt('CraterBR', d3);
    } else if (d4 === DIR_SW){
      if (broken){ d1 = u16(d1 - (COLUMN_BYTES - ROW_BYTES)); G.CraterX = s16(G.CraterX - TILE_W); G.CraterY = s16(G.CraterY + TILE_H); }
      d3 = EdgeIndex();
      G.NewTileNE = RandRubble(d1);
      G.NewTileC = craterAt('CraterBL', d3);
      G.NewTileE = craterAt('CraterBR', d3);
      G.NewTileN = craterAt('CraterTL', d3);
    } else {                                  // anything else: north-west
      if (broken){ d1 = u16(d1 - (COLUMN_BYTES + ROW_BYTES)); G.CraterX = s16(G.CraterX - TILE_W); G.CraterY = s16(G.CraterY - TILE_H); }
      d3 = EdgeIndex();
      G.NewTileSE = RandRubble(d1);
      G.NewTileC = craterAt('CraterTL', d3);
      G.NewTileE = craterAt('CraterTR', d3);
      G.NewTileS = craterAt('CraterBL', d3);
    }
    // .redraw: each slot with a new tile, where the tile there is breakable
    const o = s16(d1);
    const slots = [
      ['NewTileC', 0, 0, 0],
      ['NewTileE', COLUMN_BYTES, TILE_W, 0],
      ['NewTileW', -COLUMN_BYTES, -TILE_W, 0],
      ['NewTileS', ROW_BYTES, 0, TILE_H],
      ['NewTileN', -ROW_BYTES, 0, -TILE_H],
      ['NewTileSE', COLUMN_BYTES + ROW_BYTES, TILE_W, TILE_H],
      ['NewTileNE', COLUMN_BYTES - ROW_BYTES, TILE_W, -TILE_H],
      ['NewTileSW', -COLUMN_BYTES + ROW_BYTES, -TILE_W, TILE_H],
      ['NewTileNW', -COLUMN_BYTES - ROW_BYTES, -TILE_W, -TILE_H],
    ];
    for (const [slot, mo, dx, dy] of slots){
      d0 = u16(G[slot]);
      if (!d0) continue;
      let d2 = rdw(a0, o + mo);
      if (!IsBreakable(d2)) continue;
      d2 = u16(d2) >> 1;
      d0 = PutTile(s16(G.CraterX + dx), s16(G.CraterY + dy), d0, d2, d1);
      wrw(a0, o + mo, u16(d0 << 1));
    }
  }

  return { CheckObs, CheckPObs, CheckMapObs, DoRubble, ShowRubble };
});
