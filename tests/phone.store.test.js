'use strict';
// node tests/phone.store.test.js - the phone kind from the store alone: LoadPhone (phone.js) gives the same text as
// on the raw phone.dat, and FindPhoner finds the same conversation (offset and line) for every day (DDay 14 to 0),
// number and hour, with no story flags and with all of them set; the store game has no disk bytes to read.
const {games, check, done, throws} = require('./store_games.js');

(async () => {
  const V = await import('../tools/verify/phone.js');
  const {store, oracle} = games();
  await oracle.C.LoadPhone();
  await store.C.LoadPhone();
  const a = oracle.G.PhoneText.buf, b = store.G.PhoneText.buf;
  check(oracle.G.PhoneSize === store.G.PhoneSize && a.length === b.length && a.every((v, i) => v === b[i]), 'LoadPhone');
  let n = 0, found = 0;
  for (const allFlags of [false, true])
    for (let dday = 14; dday >= 0; dday--)
      for (let number = 0; number < 7; number++)
        for (let hour = 0; hour < 24; hour++) {
          const want = await V.find(oracle, dday, hour, number, allFlags);
          check(want === await V.find(store, dday, hour, number, allFlags), `DDay ${dday} number ${number} hour ${hour}`);
          n++;
          if (want !== '0') found++;
        }
  check(found > 500, `${found} conversations found`);
  check(throws(() => store.E.assets.file(store.E.store.phone.path)), 'the store game reads no disk bytes');
  console.log(`${n} lookups, ${found} conversations`);
  done('phone.store');
})().catch(e => { console.error(e); process.exit(1); });
