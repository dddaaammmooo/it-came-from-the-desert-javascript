'use strict';
// node tests/flags.test.js - flags.js (and items.js): the event flag API,
// ParseEvents on hand-made and on every line of the real desert.dat,
// FindULoc/NthULoc on the real universal-location list.
const assert = require('assert');
const {load} = require('./storyA_harness');

(async () => {
  const h = load();
  const {G, C, SA} = h;
  const E = n => G.Events[n];

  // SetEvent / CheckEvent / one-shots / resource mirror / fuel count
  C.ClearEvents();
  C.SetEvent(51); C.SetEvent(51);
  assert.strictEqual(G.FuelBatches, 2);
  C.SetEvent(242);
  assert.ok(E(242) && E(237), '240-243 mirror into 235-238');
  C.SetEvent(245);
  assert.strictEqual(C.CheckEvent(245), 1);
  assert.strictEqual(C.CheckEvent(245), 0, 'one-shot 244+');
  C.SetEvent(196);
  assert.strictEqual(C.CheckEvent(196), 1);
  assert.strictEqual(C.CheckEvent(196), 0, 'one-shot 195-197');
  C.SetEvent(198);
  assert.strictEqual(C.CheckEvent(198), 1);
  assert.strictEqual(C.CheckEvent(198), 1, '198 is not one-shot');

  // ParseEvents
  C.ClearEvents();
  G.DDay = 9; G.CurrMapLoc = 5;
  C.SetEvent(43); C.SetEvent(50);
  let t = SA.cstr("^ >30 >8 -43 -50 You've got to help me mister...");
  let r = C.ParseEvents(t);
  assert.strictEqual(SA.js(r), "You've got to help me mister...");
  assert.ok(E(30) && E(8) && !E(43) && !E(50));
  r = C.ParseEvents(SA.cstr('^ +243 Make a Plaster Cast'));
  assert.strictEqual(r, 0, 'flag 243 clear: hidden');
  assert.strictEqual(G.ResEvent, 243);
  assert.strictEqual(G.LocTable[9][5].evidence, 8, 'evidence bit 3 marked');
  C.SetEvent(243);
  assert.strictEqual(SA.js(C.ParseEvents(SA.cstr('^ +243 Make a Plaster Cast'))), 'Make a Plaster Cast');
  assert.strictEqual(C.ParseEvents(SA.cstr('^ +0 never')), 0);
  r = C.ParseEvents(SA.cstr('^>33E Hello there'));
  assert.strictEqual(SA.js(r), 'Hello there', '"^>33E": the scan runs to the next space');
  assert.ok(E(33));
  const plain = SA.cstr('Just text');
  assert.strictEqual(C.ParseEvents(plain), plain, 'no ^: the same pointer');
  const bare = SA.cstr('^ text');
  assert.strictEqual(SA.js(C.ParseEvents(bare)), '^ text', '^ with no operation');

  // every line of desert.dat parses
  await C.CreateLocTable(0, 0x41);
  let lines = 0, carets = 0;
  for (const rec of h.db.records) {
    C.ClearEvents();
    h.db.LoadLocation(rec.offset);
    for (let s = G.FirstScene; s; s = s.nextScene) {
      let br = s.firstBranch;
      for (let n = s.numBranches; n--; ) {
        const p = br.branchPtr, txt = br.branchType == 0x64 ? p.speakText : p.text;
        if (SA.at(txt) == 0x5E) carets++;
        const out = C.ParseEvents(txt);
        assert.ok(out === 0 || SA.at(out) != 0x5E || SA.js(txt).trim() == '^', 'operations consumed');
        lines++;
        br = p.nextBranch;
      }
      for (let it = s.menu.firstItem; it; it = it.nextItem) C.ParseEvents(it.text);
    }
  }
  assert.ok(lines > 790 && carets > 0);

  // universal locations: "*1".."*39" without 10, 11, in file order
  assert.strictEqual(C.FindULoc(SA.cstr('1')), 0);
  const i26 = C.FindULoc(SA.cstr('26')), i30 = C.FindULoc(SA.cstr('30'));
  assert.ok(i26 > 0 && i30 > 0);
  assert.strictEqual(SA.js(C.NthULoc(i26).name), '26');
  assert.strictEqual(C.FindULoc(SA.cstr('10')), -1);
  let count = 0; for (let u = G.UnivLocs; u; u = u.nextULoc) count++;
  assert.strictEqual(count, 37);

  // RandomDayEvent: once, on DDay 8
  C.ClearEvents(); G.DDay = 8;
  await C.RandomDayEvent();
  assert.ok(E(31) ^ E(44));
  C.ClearEvent(31); C.ClearEvent(44);
  await C.RandomDayEvent();
  assert.ok(!E(31) && !E(44), 'only once');

  // items.js
  C.ClearEvents(); C.InitResFlags();
  assert.ok(E(240) && E(243) && !E(235), 'InitResFlags writes 240-243 directly');
  C.SetEvent(225); C.SetEvent(226);
  assert.strictEqual(await C.CountEvidence(), 2);
  assert.ok(E(232) && E(150) && !E(234));
  await C.ClearResFlags();
  assert.ok(!E(240) && !E(243));

  console.log('flags.test.js: ok (' + lines + ' script lines parsed)');
})().catch(e => { console.error(e); process.exit(1); });
