'use strict';
// node tests/tilemaps.store.test.js - the tilemaps kind from the store alone: LoadTMap (scrollmap.js) of every .til
// map of data/tilemaps.js, with its archive open, builds the same TMap, TileW, TileH, TMapW, TMapH, TMapLen and
// SYLimit as on the raw file, and gives 0 for the hospital's 0flr.til (on no disk) both ways; LoadWTiles and WLoadTMap
// (wio.js) build the same ObsDat and TileScreens (the tile sheet, tiles.pic, from the pictures kind).
const {games, check, done, throws} = require('./store_games.js');

(async () => {
  const V = await import('../tools/verify/tilemaps.js');
  const {store, oracle} = games();
  const T = store.E.store.tilemaps;
  const split = p => { const i = p.lastIndexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  for (const p of [...T.paths.maps, 'Desert3:HOSP/0flr.til']) {
    const [arc, member] = split(p);
    const want = await V.loadTMap(oracle, arc, member), got = await V.loadTMap(store, arc, member);
    check(want === got, `${p}: LoadTMap`);
    check(/0flr/.test(p) ? want.startsWith('[0,') : want.startsWith('[1,'), `${p}: LoadTMap's result`);
  }
  check(await V.loadWar(oracle) === await V.loadWar(store), 'LoadWTiles and WLoadTMap');
  check(throws(() => store.E.assets.file(T.paths.maps[0])), 'the store game reads no disk bytes');
  console.log(`${T.paths.maps.length} .til maps, ${T.paths.screens.length} screen file, ${T.paths.obstacles.length} obstacle file`);
  done('tilemaps.store');
})().catch(e => { console.error(e); process.exit(1); });
