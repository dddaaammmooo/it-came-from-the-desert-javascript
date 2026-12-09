// lib/store/tilemaps.js: the tile maps of the three scrolling games (data/tilemaps.js), keyed by the game's path
// (docs/formats/tilemap.md in the amiga-exposed repository). The tile sheets are Smash pictures, the pictures kind's.
//
//   MAPS       the .til maps of the maze (Desert1:UNDER) and the hospital (Desert3:HOSP), read by scrollmap.js's
//              LoadTMap: tile width in words, tile height in lines, the map's width and height in tiles, and its
//              tile numbers column by column (0 empty, n the sheet's tile n counting from 1)
//   SCREENS    the war game's "tilemaps" (Desert3:WANI), read by wio.js's WLoadTMap: its screens in file order, each
//              400 tile numbers, 20 columns of 20
//   OBSTACLES  the war game's "obs.dat", read by wio.js's LoadWTiles: one obstacle byte per tile of the sheet
//
// encode*() write a file back; tools/verify/tilemaps.js checks each is byte for byte the disk's.

/** @param {{tileW: number, tileH: number, width: number, height: number, tiles: Uint16Array}} m */
export function encodeMap(m) {
  const out = new Uint8Array(8 + m.tiles.length * 2);
  [m.tileW, m.tileH, m.width, m.height].forEach((v, i) => { out[2 * i] = v >> 8; out[2 * i + 1] = v & 0xff; });
  m.tiles.forEach((v, i) => { out[8 + 2 * i] = v >> 8; out[9 + 2 * i] = v & 0xff; });
  return out;
}

/** @param {Uint16Array[]} screens */
export function encodeScreens(screens) {
  const out = new Uint8Array(screens.reduce((n, s) => n + s.length * 2, 0));
  let o = 0;
  for (const s of screens) for (const v of s) { out[o++] = v >> 8; out[o++] = v & 0xff; }
  return out;
}

/** @param {Uint8Array} obstacles */
export const encodeObstacles = (obstacles) => Uint8Array.from(obstacles);

/**
 * @param {{MAPS: object, SCREENS: object, OBSTACLES: object}} data
 */
export function build(data) {
  const index = (o) => new Map(Object.entries(o).map(([p, v]) => [p.toLowerCase(), v]));
  const maps = index(data.MAPS), screens = index(data.SCREENS), obstacles = index(data.OBSTACLES);
  const get = (m, p) => (p ? m.get(String(p).toLowerCase()) : undefined);
  return {
    /** Every path of each export, the disks' spelling. */
    paths: { maps: Object.keys(data.MAPS), screens: Object.keys(data.SCREENS), obstacles: Object.keys(data.OBSTACLES) },
    /** The .til map at path (any case): {tileW, tileH, width, height, tiles}, or undefined. */
    map: (p) => get(maps, p),
    /** The war game's screens at path (any case): Uint16Array[], or undefined. */
    screens: (p) => get(screens, p),
    /** The obstacle bytes at path (any case): Uint8Array, or undefined. */
    obstacles: (p) => get(obstacles, p),
    encodeMap, encodeScreens, encodeObstacles,
  };
}
