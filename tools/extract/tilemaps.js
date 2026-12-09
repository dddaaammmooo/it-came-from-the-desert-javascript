// tools/extract/tilemaps.js: the tile maps, for data/tilemaps.js (lib/store/tilemaps.js). The files are read as their
// loaders read them: a .til map (scrollmap.js LoadTMap) is four header words and width x height tile words, column by
// column; "tilemaps" (wio.js WLoadTMap) is screens of 400 words back to back; "obs.dat" (wio.js LoadWTiles) is bytes.
// None is packed. tools/verify/tilemaps.js checks each encodes back to the disk's bytes and that the loaders build
// the same tables from the store as from the files.
const SCREEN_WORDS = 400;                 // wio.c SCRTSIZE

const word = (b, o) => (b[o] << 8) | b[o + 1];

/** The kind's files among the disks' paths: [export name, path]. */
export function* tileFiles(raw, assets) {
  for (const p of Object.keys(raw.files)) {
    const ms = assets.members(p);
    for (const path of ms.length ? ms.map((m) => `${p}/${m.name}`) : [p]) {
      const leaf = path.slice(path.lastIndexOf("/") + 1);
      if (/\.til$/i.test(leaf)) yield ["MAPS", path];
      else if (/^tilemaps$/i.test(leaf)) yield ["SCREENS", path];
      else if (/^obs\.dat$/i.test(leaf)) yield ["OBSTACLES", path];
    }
  }
}

/** A .til file: {tileW, tileH, width, height, tiles}. */
export function decodeMap(b) {
  const width = word(b, 4), height = word(b, 6);
  if (b.length !== 8 + width * height * 2) throw new Error(`tilemaps: a .til of ${b.length} bytes holds ${width} x ${height}`);
  const tiles = new Uint16Array(width * height);
  for (let i = 0; i < tiles.length; i++) tiles[i] = word(b, 8 + 2 * i);
  return { tileW: word(b, 0), tileH: word(b, 2), width, height, tiles };
}

/** "tilemaps": its screens of 400 tile words. */
export function decodeScreens(b) {
  if (b.length % (SCREEN_WORDS * 2)) throw new Error(`tilemaps: ${b.length} bytes is not whole screens`);
  const out = [];
  for (let o = 0; o < b.length; o += SCREEN_WORDS * 2) {
    const s = new Uint16Array(SCREEN_WORDS);
    for (let i = 0; i < SCREEN_WORDS; i++) s[i] = word(b, o + 2 * i);
    out.push(s);
  }
  return out;
}

export async function extract(ctx) {
  const A = ctx.oracle().E.assets;
  const out = { MAPS: {}, SCREENS: {}, OBSTACLES: {} };
  const decoders = { MAPS: decodeMap, SCREENS: decodeScreens, OBSTACLES: (b) => Uint8Array.from(b) };
  for (const [kind, path] of tileFiles(ctx.raw, A)) out[kind][path] = decoders[kind](A.file(path));
  ctx.emit.module("tilemaps", out, [
    "the tile maps, keyed by the game's path (lib/store/tilemaps.js): the maze and hospital .til maps (tile",
    "numbers column by column), the war game's screens (400 tile numbers each) and its obstacle bytes.",
  ]);
  const n = (o) => Object.keys(o).length;
  return `${n(out.MAPS)} .til maps, ${n(out.SCREENS)} screen file (${Object.values(out.SCREENS).map((s) => s.length)} ` +
    `screens), ${n(out.OBSTACLES)} obstacle file`;
}
