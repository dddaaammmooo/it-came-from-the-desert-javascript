'use strict';
// node tests/script.test.js - script.js's scene chooser on the real
// desert.dat, and whole visits (scene.js VisitLocation -> ScriptTick ->
// RunScenes -> locmenu.js DoScene/DoMenu/DoMenuAction -> people.js,
// phone.js, evidence.js) for every place and day with a random player,
// all other owners' units stubbed (tests/storyA_harness.js).
const assert = require('assert');
const {load} = require('./storyA_harness');

const NOSCENE = -100, WEWEREHERE = -101, ABNORMALSCENE = -102;

(async () => {
  // ---- ChooseScene ----
  {
    const h = load();
    const {G, C, SA} = h;
    await C.CreateLocTable(0, 0x41);
    const resetDay = () => G.LocTable.forEach(d => d.forEach(l => { l.visitFlag = 0; l.uVisitFlag = 0; }));

    // 9-6A, Cook's Stud Farm on DDay 8: scene 0 is the plain one; with
    // flag 31 its event leads to scene 1
    G.DDay = 8; G.CurrMapLoc = 5; G.DHour = 10; G.UniversalFlag = 0;
    C.ClearEvents(); resetDay();
    await C.LoadLocation(0, G.LocTable[8][5].fileOffset);
    C.ClearExclusives(); G.RepeatScene = 0;
    const first = await C.ChooseScene(G.FirstScene, 1);
    assert.strictEqual(first, 0);
    assert.strictEqual(G.LocTable[8][5].visitFlag, 1, 'scene 0 marked seen');
    C.ClearExclusives();
    const again = await C.ChooseScene(G.FirstScene, 1);
    assert.notStrictEqual(again, 0, 'a seen scene is not chosen again today');
    C.SetEvent(31); resetDay(); C.ClearExclusives();
    const s1 = (await C.FindScene(1));
    const want = s1.startHour <= 10 && s1.endHour > 10 ? 1 : null;
    const got = await C.ChooseScene(G.FirstScene, 1);
    if (want !== null) assert.strictEqual(got, 1, 'event 31 -> scene 1');
    assert.ok(G.Exclusives.slice(0, 20).includes(1), 'scene 1 excluded as an event target');

    // OutOfHours / SceneForHour
    G.DHour = 7;
    assert.strictEqual(C.OutOfHours(8, 18), 1);
    assert.strictEqual(C.OutOfHours(7, 8), 0);
    assert.strictEqual(C.OutOfHours(0, 0), 1);

    // every record, every hour: results are scenes that exist, or codes
    let n = 0;
    for (let day = 0; day < 15; day++)
      for (let loc = 0; loc < 39; loc++)
        for (let hour = 0; hour < 24; hour += 3) {
          C.ClearEvents(); resetDay();
          G.DDay = day; G.CurrMapLoc = loc; G.DHour = hour; G.UniversalFlag = 0; G.AutoLoc = 0;
          G.FirstScene = 0;
          await C.LoadLocation(0, G.LocTable[day][loc].fileOffset);
          C.ClearExclusives(); G.RepeatScene = 0;
          const r = await C.ChooseScene(G.FirstScene, 1);
          assert.ok(r == NOSCENE || r == WEWEREHERE || r == ABNORMALSCENE || await C.FindScene(r),
                    `day ${day} loc ${loc} hour ${hour}: ${r}`);
          n++;
        }
    console.log(`script.test.js: ChooseScene ok (${n} choices)`);
  }

  // ---- whole visits with a random player ----
  let visits = 0, scenes = 0;
  for (let seed = 1; seed <= 3; seed++) {
    const player = {
      joy: rng => { const r = rng(); return r < 0.15 ? -1 : r < 0.45 ? 1 : 0; },
      fire: rng => rng() < 0.25 ? 1 : 0,
    };
    const h = load({seed, player, maxFrames: 1e9});
    const {G, C} = h;
    await C.CreateLocTable(0, 0x41);
    C.ClearEvents(); C.InitResFlags(); C.InitEvidence(); C.ForgetCalls();
    for (let day = 14; day >= 0; day--)
      for (let loc = 0; loc < 39; loc++)
        for (const hour of [9, 14, 20]) {
          G.DDay = day; G.DHour = hour; G.CurrMapLoc = loc;
          G.UniversalFlag = 0; G.AutoLoc = 0; G.keep_display = 0;
          h.calls.length = 0;
          try {
            await C.VisitLocation();
            // a jump left pending is visited next, as game.c's loop does
            for (let k = 0; k < 4 && G.AutoLoc; k++) { G.AutoLoc = 0; await C.VisitLocation(); }
          } catch (e) {
            e.message = `seed ${seed} DDay ${day} loc ${loc} hour ${hour}: ` + e.message;
            throw e;
          }
          visits++;
          scenes += h.calls.filter(c => c == 'FadeInView').length;
        }
  }
  console.log(`script.test.js: ok (${visits} visits, ${scenes} scenes played)`);
})().catch(e => { console.error(e); process.exit(1); });
