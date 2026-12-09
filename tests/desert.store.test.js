'use strict';
// node tests/desert.store.test.js - the desert kind from the store alone: CreateLocTable (dbload.js) builds the same
// LocTable, LocCount and UnivLocs for scenario A and then Z as on the raw desert.dat, and LoadLocation loads the same
// scenes, branches, menus, events and default branch for every record (at the offsets the raw file gives); the store
// game has no disk bytes to read.
const {games, check, done, throws} = require('./store_games.js');

(async () => {
  const V = await import('../tools/verify/desert.js');
  const {FILE, decode} = await import('../tools/extract/desert.js');
  const {store, oracle} = games();
  check(await V.locTable(oracle) === await V.locTable(store), 'CreateLocTable');
  check(store.G.LocCount === store.E.store.desert.records.length, 'LocCount');
  const offsets = decode(oracle.E.assets.file(FILE)).OFFSETS;
  for (const [i, pos] of offsets.entries()) {
    check(await V.location(oracle, pos) === await V.location(store, pos), `record ${i} at ${pos}: LoadLocation`);
    check(store.G.NumScenes === store.E.store.desert.records[i].scenes.length, `record ${i}: NumScenes`);
  }
  check(throws(() => store.E.assets.file(FILE)), 'the store game reads no disk bytes');
  console.log(`${offsets.length} records`);
  done('desert.store');
})().catch(e => { console.error(e); process.exit(1); });
