'use strict';
// node tests/move.store.test.js - the move kind from the store alone: LoadMovE (movefile.js) of every script of
// data/move.js, with its archive open, links the same brushes and strips (every field and line, the start strip,
// ObjCount / NameLen / NameBuf) as the game's LoadMovE on the raw file; a Smash picture member of a script archive
// and a missing name give 0 both ways; the store game has no disk bytes to read.
const {games, check, done, throws} = require('./store_games.js');

(async () => {
  const V = await import('../tools/verify/move.js');
  const {store, oracle} = games();
  const M = store.E.store.move, D = store.E.store.disk;
  const split = p => { const i = p.lastIndexOf('/'); return [p.slice(0, i), p.slice(i + 1)]; };
  for (const p of M.paths) {
    const [arc, member] = split(p);
    check(await V.load(oracle, arc, member) === await V.load(store, arc, member), `${p}: LoadMovE`);
  }
  // not scripts: the first member of a script archive with no script, and a name on no disk
  const arc = split(M.paths.find(p => p.startsWith('Desert2:BACKS/')))[0];
  const pic = D.entry(arc).members.map(m => m.name).find(m => !M.script(`${arc}/${m}`));
  for (const member of [pic, 'NOSUCHFILE']) {
    const want = await V.load(oracle, arc, member), got = await V.load(store, arc, member);
    check(want === got && want.includes('"start":0'), `${arc}/${member}: LoadMovE gives 0`);
  }
  check(throws(() => store.E.assets.file(M.paths[0])), 'the store game reads no disk bytes');
  console.log(`${M.paths.length} scripts`);
  done('move.store');
})().catch(e => { console.error(e); process.exit(1); });
