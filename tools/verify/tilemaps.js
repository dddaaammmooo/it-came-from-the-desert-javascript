// tools/verify/tilemaps.js: every tile map file of the disks is in the store and encodes back to its bytes; LoadTMap
// builds the same TMap (and TileW, TileH, TMapW, TMapH, TMapLen, SYLimit) from the store as from each .til file, and
// gives 0 for the hospital's missing 0flr.til both ways; LoadWTiles and WLoadTMap build the same ObsDat and
// TileScreens.
import { tileFiles } from "../extract/tilemaps.js";
import { storeGame } from "./move.js";

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** LoadTMap(member) with archive arc open, as the maze and the hospital call it. */
export async function loadTMap(g, arc, member) {
  const { C, G } = g;
  await C.OpenNewDos(arc);
  G.TMap = 0;
  G.BlankTile = 101;                       // maze.c's; the hospital's border tile differs, the code is the same
  G.map_height = 216;
  G.ScrollYStep = 9;
  const r = await C.LoadTMap(member);
  return JSON.stringify([r, G.TileW, G.TileH, G.TMapW, G.TMapH, G.TMapLen, G.SYLimit, G.arc_length, Array.from(G.TMap || [])]);
}

/** LoadWTiles and WLoadTMap with Desert3:WANI open, as wgamer.c calls them. */
export async function loadWar(g) {
  const { C, G } = g;
  await C.OpenNewDos("Desert3:WANI");
  G.StartXPos = 0;
  G.StartYPos = 0;
  await C.LoadWTiles();
  await C.WLoadTMap();
  const screens = Array.from(G.TileScreens, (s) => (s ? Array.from(s) : s));
  const out = JSON.stringify([G.ObsLen, Array.from(G.ObsDat), screens]);
  await C.WFreeTMap();
  return out;
}

export async function verify(ctx) {
  const failures = [];
  const T = ctx.store.tilemaps;
  const oracle = ctx.oracle();
  const A = oracle.E.assets;
  let checked = 0;
  const onDisk = [...tileFiles(ctx.raw, A)];
  const get = { MAPS: T.map, SCREENS: T.screens, OBSTACLES: T.obstacles };
  const enc = { MAPS: T.encodeMap, SCREENS: T.encodeScreens, OBSTACLES: T.encodeObstacles };
  for (const [kind, path] of onDisk) {
    checked++;
    const v = get[kind](path);
    if (!v) { failures.push(`${path}: not in the store`); continue; }
    if (!same(enc[kind](v), A.file(path))) failures.push(`${path}: encodes to other bytes`);
  }
  const stored = [...T.paths.maps, ...T.paths.screens, ...T.paths.obstacles];
  if (stored.length !== onDisk.length) failures.push(`${stored.length} stored files, ${onDisk.length} on the disks`);
  const g = storeGame(ctx);
  // LoadTMap on every .til, and on the floor the hospital names but no disk has
  const tils = onDisk.filter(([k]) => k === "MAPS").map(([, p]) => p);
  for (const p of [...tils, "Desert3:HOSP/0flr.til"]) {
    const i = p.lastIndexOf("/"), arc = p.slice(0, i), member = p.slice(i + 1);
    checked++;
    const want = await loadTMap(oracle, arc, member), got = await loadTMap(g, arc, member);
    if (want !== got) failures.push(`${p}: LoadTMap differs`);
    if (/0flr/.test(p) && !want.startsWith("[0,")) failures.push(`${p}: LoadTMap should give 0`);
  }
  checked++;
  if ((await loadWar(oracle)) !== (await loadWar(g))) failures.push("LoadWTiles / WLoadTMap differ");
  for (const x of [oracle, g]) x.C.FreeNewDos();
  return { checked, failures };
}
