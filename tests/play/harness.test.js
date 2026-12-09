'use strict';
// node tests/play/harness.test.js - the play API (tests/play/play.js) on the
// port: boot and the load requester, the frozen clock, screens and the
// transcript, menus by text and by position, narration and dialogue,
// the phone book, the sleep chooser, the town map (travel, map messages,
// the save sign), saves read back through tools/story, loading a save,
// unsaved start fields, a forced action game, and the errors a test gets
// when the game does not show what it waits for.
const fs = require('fs');
const play = require('./play.js');
const story = require('./story.js');
const {tester} = require('../os.harness.js');
const t = tester('play.harness');

(async () => {
  // ---- a new game ----------------------------------------------------------
  const p = await play.boot({answer: null});
  let s = p.screen();
  t.eq(s.kind, 'requester', 'boot: the load requester');
  t.eq(s.what, 'load', 'boot: what = load');
  t.eq(s.lines[0], 'Lizard Breath has been awaiting your return.', 'boot: its first line');
  t.eq(s.selected, 'NO', 'boot: NO is lit');
  t.eq(p.template().length, 12444, 'template: the two saved blocks');
  await p.no();
  s = await p.waitFor('narration');
  t.ok(/small desert town/.test(s.lines[0]), 'new game: the opening narration');
  // the clock stands still while the game waits (tests/emu's freeze)
  const clock0 = p.clock();
  await p.step(3000);
  t.eq(p.G.TickCount, 0, 'frozen clock: TickCount stays 0');
  t.eq(p.clock(), clock0, 'frozen clock: no minute passes in 3000 frames');
  t.eq(p.screen().kind, 'narration', 'a waiting screen stays');
  // press through the narration to the door menu, choose by text
  let r = await p.choose('Answer the Door');
  t.eq(r.items.join('|'), 'Go to Map|Make a Call|Answer the Door|Sleep', 'door menu: its items');
  t.eq(p.G.menu_choice, 2, 'door menu: menu_choice');
  t.eq(r.steps, 0, 'door menu: the door is preselected');
  r = await p.choose(0);
  t.eq(r.items[0], 'Ask Geez About Donkey', 'choose by position');
  r = await p.choose('look at samples');
  t.eq(r.steps, 2, 'choose: two stick pushes down to the third item');
  t.ok(p.transcript.some(x => x.kind === 'status' && /SPOOKY/.test(x.lines[0])) ||
       (await p.waitFor('status')).lines[0].includes('SPOOKY'), 'dialogue: a status screen');
  // the phone book from the next menu: number 6 (the police), the call's lines
  await p.choose('Make a Call');
  r = await p.dial(5);
  t.eq(r.number, 5, 'dial: number 5');
  s = await p.advance(['menu']);
  t.ok(p.transcript.some(x => x.kind === 'status' && x.frame > 0), 'phone: the call shows status lines');
  t.eq(s.kind, 'menu', 'phone: back to the menu');
  // to the map, a trip, the scene at the police
  await p.choose('Go to the Map');
  s = await p.mapReady();
  t.eq(s.kind, 'map', 'map: up');
  t.eq(s.place, 'Home Base', 'map: the arrow on Home Base');
  t.ok(/^June 1, 1951 - \d\d:\d\d/.test(s.date), 'map: the date in the location box: ' + s.date);
  const before = p.clock();
  r = await p.travel('Lizard Breath Police');
  t.ok(r.took, 'travel: the trip is taken');
  t.eq(p.G.CurrMapLoc, 31, 'travel: CurrMapLoc');
  t.eq(p.clock(), before + 10 + 1, 'travel: the ETA (10 minutes) plus MapTick\'s minute');
  t.eq(r.screen.kind, 'narration', 'travel: the police scene starts');
  // the save sign
  s = await p.advance(['map']);
  const buf = await p.save();
  t.ok(buf && buf.length === 12444, 'save: the game wrote 12444 bytes');
  const f = p.decodeSave(buf);
  t.eq(f.CurrMapLoc, 31, 'save: CurrMapLoc');
  t.eq(f.DDay, 14, 'save: DDay');
  t.ok(f.flags.includes(2) && f.flags.includes(4), 'save: the events of the choices (2: door, 4: samples)');
  t.ok(p.transcript.some(x => x.kind === 'requester' && x.what === 'save' && x.selected === 'YES'), 'save: the requester answered YES');
  t.ok(p.transcript.some(x => x.kind === 'menu' && x.selected === 2), 'transcript: menu selections');
  p.close();

  // ---- a synthesized save (tools/story encode over the port's template):
  // June 12th (DDay 3), 15:00, at the police; an unsaved start field ------
  const q = await play.boot({answer: null});
  const syn = story.encode(q.template(), {DDay: 3, DHour: 15, CurrMapLoc: 31, FuelBatches: 2, Fatigue: 7}, [51]);
  q.setSave(syn);
  q.setUnsaved({MayorAlert: 1});
  await q.yes();
  s = await q.mapReady();
  const alert = q.transcript.find(x => x.kind === 'map_message');
  t.ok(alert && /mayor has called a general alert/.test(alert.message), 'load: the mayor\'s alert (an unsaved field set at the requester)');
  t.eq(s.place, 'Lizard Breath Police', 'load: the map at the saved place');
  t.ok(/^June 12, 1951/.test(s.date), 'load: the saved day in the location box: ' + s.date);
  t.eq(q.G.DHour, 15, 'load: the saved hour');
  // errors: waiting for a screen the game is not going to show
  let err = null;
  try { await q.waitFor('phone', {stuck: 100}); } catch (e) { err = e; }
  t.ok(err && err.name === 'PlayError' && /game waits on map/.test(err.message), 'waitFor: stuck on another screen is an error: ' + (err && err.message));
  // sleep: Home Base, the sleep chooser
  await q.travel('Home Base');
  s = await q.advance(['menu']);
  t.ok(s.items.includes('Sleep'), 'Home Base: a Sleep item');
  await q.choose('Sleep');
  r = await q.sleepHours(2);
  t.eq(r.hours, 2, 'sleep: two hours chosen with the stick');
  t.eq(r.text, 'Sleep for 2 hours.', 'sleep: the chooser\'s line');
  s = await q.advance(['menu', 'map']);
  t.ok(q.G.DHour * 60 + q.G.game_minutes >= 15 * 60 + 120, 'sleep: two hours passed');
  // the same fields come back in the save the game writes
  if (q.screen().kind !== 'map') await q.choose('Go to Map');
  const back = q.decodeSave(await q.save());
  t.eq(back.DDay, 3, 'round trip: DDay');
  t.eq(back.FuelBatches, 2, 'round trip: FuelBatches');
  t.ok(back.Fatigue < 7, 'round trip: Fatigue 7 from the save, less after the sleep: ' + back.Fatigue);
  t.ok(back.flags.includes(51), 'round trip: event 51');
  q.close();

  // ---- a forced action game (needs the story oracle's pathways.json) ---------
  if (fs.existsSync(require('path').join(story.ROOT, 'build', 'story', 'pathways.json'))){
    const pw = story.byId('arrive/6');      // the giant ant (killed), then the battle (won)
    const g = await play.boot({answer: null});
    const enc = story.seed(pw, g.template());
    g.setSave(enc.save);
    await g.yes();
    await g.travel(pw.precondition.CurrMapLoc, {arrive: false});
    const run = play.gameRun(pw.inputs, 0).run;
    s = await g.forceOutcome(run[0].game, run[0].outcome, {then: run.slice(1)});
    t.eq(g.forced.length, 2, 'forceOutcome: the ant and its battle');
    t.eq(g.forced[0].game + '/' + g.forced[0].pass, 'bigant/3', 'forceOutcome: the ant at its third pass');
    t.eq(g.forced[1].game + '/' + g.forced[1].anchor, 'war/DoExplode', 'forceOutcome: the battle at DoExplode');
    t.ok(play.SHELL.has(s.kind), 'forceOutcome: the shell has the screen again');
    t.ok(g.G.Events[54] === 1 || g.gameLines.length > 0, 'forceOutcome: the game went on with its own code');
    g.close();
  }
  t.done();
})().catch(e => { console.error(e); process.exit(1); });
