'use strict';
// tests/dbload.test.js - dbload.js against tools/formats/desertdat.py on
// Desert2:desert.dat: CreateLocTable for scenarios A and Z (LocTable offsets
// and scenarios, LocCount, the UnivLocs list), then LoadLocation of every
// record and a field-by-field comparison of the loaded scenes with the
// Python parse; FreeLocation returns every block (os.memInUse back to its
// value before). Also ClearLocTable and diskreq's CheckRead on the way.
const {load, py, tester} = require('./os.harness.js');
const t = tester('dbload');
const {C, G, E, os, run} = load(['src/diskreq.js', 'src/archive.js', 'src/dbload.js'], {files: true,
  before: run => run(`defineUnit('stubs', () => ({
    ReadJoystick(){},
    FindULoc(name){            // flags.c $07338
      let index = 0, uloc = G.UnivLocs;
      while (uloc) { if (!os.strcmp(uloc.name, name)) return index; index = s8(index + 1); uloc = uloc.nextULoc; }
      return -1;
    },
  }))`)});

const db = JSON.parse(py(`
import json, desertdat
print(json.dumps(desertdat.parse(open('original/files/B/desert.dat', 'rb').read())))`));
const js = os.jstrOf, s8 = run('s8'), u8 = run('u8');
// CreateLocTable charges its A500 time (LOCTABLE_COST, E.clock.spend + sync):
// step the clock until the call returns
async function paced(p){
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  while (!done) await E.clock.step(1);
  return p;
}

function binfoEq(b, want, what){
  t.eq(b.branchNum, want.branch, what + ' branchNum');
  if (want.branch === -2) { t.eq(u8(b.day), want.day, what + ' day'); t.eq(u8(b.loc), want.loc, what + ' loc'); t.eq(u8(b.scen), want.scen, what + ' scen'); }
  if (want.branch === -3) {
    const idx = db.records.filter(r => r.name[0] === '*').findIndex(r => r.name.slice(1) === want.univ);
    t.eq(b.day, idx, what + ' univ index'); t.eq(b.loc, s8(+want.univ - 1), what + ' univ loc');
  }
}

(async () => {
  G.index_reset = 1;
  await C.ClearLocTable();
  t.eq(G.index_reset, 0, 'ClearLocTable clears index_reset');
  t.eq(await C.CheckRead('Desert2:', 'desert.dat', 1), 1, 'CheckRead Desert2:desert.dat');
  G.ReadUnivLocs = 1;
  await paced(C.CreateLocTable('desert.dat', 'A'.charCodeAt(0)));
  t.eq(G.LocCount, db.records.length, 'LocCount');
  // expected table: scenario A, then Z rebuild on top
  const want = (scen, base) => {
    const tab = base || Array.from({length: 15}, () => Array.from({length: 39}, () => [0, 0]));
    for (const r of db.records) {
      const m = /^(\d+)-(\d+)([A-Z])/.exec(r.name);
      if (!m || m[3] !== scen) continue;
      const d = +m[1] - 1, l = +m[2] - 1;
      if (d >= 0 && d < 15 && l >= 0 && l < 39) tab[d][l] = [r.offset, m[3].charCodeAt(0) - 65];
    }
    return tab;
  };
  const check = (tab, what) => {
    let bad = 0;
    for (let d = 0; d < 15; d++) for (let l = 0; l < 39; l++) {
      const e = G.LocTable[d][l];
      if (e.fileOffset !== tab[d][l][0] || e.scenario !== tab[d][l][1]) bad++;
    }
    t.eq(bad, 0, what);
  };
  const tabA = want('A');
  check(tabA, 'LocTable for scenario A');
  const univ = db.records.filter(r => r.name[0] === '*');
  const got = [];
  for (let u = G.UnivLocs; u; u = u.nextULoc) got.push([js(u.name), u.fileOffset]);
  t.eq(JSON.stringify(got), JSON.stringify(univ.map(r => [r.name.slice(1), r.offset])), 'UnivLocs list');
  G.ReadUnivLocs = 0;
  await paced(C.CreateLocTable('desert.dat', 'Z'.charCodeAt(0)));
  check(want('Z', tabA), 'LocTable after the scenario Z rebuild');
  t.eq(G.UnivLocs ? js(G.UnivLocs.name) : null, univ[0].name.slice(1), 'Z rebuild keeps UnivLocs');

  // every record: LoadLocation, compare, FreeLocation
  let scenes = 0;
  for (const r of db.records) {
    await C.FreeLocation();
    await C.LoadLocation('desert.dat', r.offset);
    t.eq(G.NumScenes, r.scenes.length, r.name + ' NumScenes');
    let sc = G.FirstScene;
    for (const [i, s] of r.scenes.entries()) {
      const w = `${r.name} scene ${i}`;
      scenes++;
      t.eq(sc.sceneNum, s.num, w + ' sceneNum');
      const cast = [0, 1, 2, 3].map(k => js(sc.cast[k])).filter(Boolean);
      t.eq(cast.join(','), (s.cast || []).join(','), w + ' cast');
      t.eq(sc.numBranches, s8(s.branches.length), w + ' numBranches');
      let br = sc.firstBranch;
      for (const b of s.branches) {
        if (b.move !== undefined) {
          t.eq(br.branchType, 100, w + ' dialogue');
          const dl = br.branchPtr;
          t.eq(js(dl.moveName), b.move, w + ' moveName'); t.eq(js(dl.speaker), b.speaker, w + ' speaker');
          t.eq(js(dl.speakText), b.text, w + ' speakText');
          br = dl.nextBranch;
        } else {
          t.eq(js(br.branchPtr.text), b.thought, w + ' thought');
          br = br.branchPtr.nextBranch;
        }
      }
      t.eq(br.branchType, s.end, w + ' end type');
      t.eq(sc.backGround, s.background === undefined ? 0 : s8(s.background), w + ' backGround');
      t.eq(sc.menu.numresp, s.menu.length, w + ' numresp');
      let it = sc.menu.firstItem;
      for (const m of s.menu) {
        t.eq(js(it.text), m.text, w + ' menu text');
        binfoEq(it.bInfo, m.to, w + ' menu');
        t.eq(it.eventToSet, m.set, w + ' menu eventToSet');
        it = it.nextItem;
      }
      t.eq(it, 0, w + ' menu list end');
      t.eq(u8(sc.startHour), s.start, w + ' startHour'); t.eq(u8(sc.endHour), s.endhour, w + ' endHour');
      t.eq(sc.eventToSet, s.set, w + ' eventToSet'); t.eq(sc.numEvents, s.events.length, w + ' numEvents');
      let ev = sc.firstEvent;
      for (const e of s.events) { t.eq(ev.event, e.event, w + ' event'); binfoEq(ev.bInfo, e.to, w + ' event'); ev = ev.nextEvent; }
      t.eq(ev, 0, w + ' event list end');
      sc = sc.nextScene;
    }
    t.eq(sc, 0, r.name + ' scene list end');
    binfoEq(G.DefaultBInfo, r.default, r.name + ' default');
  }
  await C.FreeLocation();
  await C.LoadLocation('desert.dat', 0);
  t.eq(G.LocFileOff, 0, 'LoadLocation(0) loads nothing');
  console.log(`  ${db.records.length} records, ${scenes} scenes`);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
