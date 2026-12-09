'use strict';
// tests/play/drivers/sleep.js - sleep, the nightmare and the situation map's
// army: a pathway driver and a node test suite.
//
// 1. Driver (tests/play/drivers/index.js contract): the decision 'sleep'
//    (pathways.py "sleep" -> ui.sleep): the sleep chooser (sleep.c
//    Sleeper), hours with the stick, fire. The situation map's decision
//    'sitmap' stays with drivers/sitmap.js (no deployment, as the oracle).
//
// 2. Suite: node tests/play/drivers/sleep.js [--only NAME,..] [--verbose]
//    What the pathways do not reach, played through the stick and fire and
//    checked against the rules of src/c/sleep.c, clock.c (AdvanceClock) and
//    map.c (ArmyOverlay, AntBattle) - the reconstruction of the original:
//    - chooser/<h>  every sleep length 0..24 at Home Base (June 5, 9:00,
//                   Fatigue 10): the chooser's line, the clock (h*60 + 1
//                   minutes), DDay over midnight, Fatigue (+1 per hour
//                   crossed, -3 per hour slept, not below 0), Exhausted,
//                   SleepHours cleared, event 53 cleared by an hour, the
//                   wake-up narration (>= 4 h "much needed", 1-3 "short
//                   nap", 0 none); the live globals and the save the game
//                   writes at the save sign agree. chooser/0 and chooser/24
//                   first hold the stick past the ends (0 and 24 are kept).
//    - exhausted/<F>-<h>  Fatigue F (Exhausted 0: a seed with Exhausted 1
//                   goes to the hospital on entry), h hours: Tire sets
//                   Exhausted over 24 during the sleep, Rest clears it under
//                   18 (30-6 stays exhausted at 18, 30-7 not at 16, 24-1 is
//                   made exhausted by a one-hour nap).
//    - nightmare/zero-then-one  DDay 12, DreamState 0: a 0-hour sleep plays
//                   no nightmare (Sleeper only for SleepHours > 0); the next
//                   1-hour sleep does (the dream texts, DreamState 1).
//    - sitmap/deploy  the situation map (police, June 11): menu box
//                   selection wraps both ways (fire + left/right), units
//                   posted (fire + up, at most 5 a step, the reserve's rest
//                   at the end) and withdrawn (fire + down) at the S.W.
//                   Volcanic Cone, posting at a place that takes no units
//                   (Fortune Teller) goes to Main Street (34), the location
//                   box "A:%d P:%d C:%d T:%d", DONE; the save holds
//                   AMenAtLoc and ant_stock.
//    - sitmap/battle  then Home Base and a 3-hour sleep: three hours of
//                   AntBattle on the posted units at the Cone (the ants on
//                   June 11's route), against a model of map.c's AntBattle.
//    Output: build/webport/play/suite-sleep/<case>.json (transcript, notes).
//    Exit status 1 when a check fails (a port bug or a test bug: see the
//    message).
const fs = require('fs'), path = require('path');

// ---- driver --------------------------------------------------------------------
// input: {decision: 'sleep', hours, hold_right_frames}
async function sleep(ctx, inp){
  const p = ctx.player;
  await ctx.next(['sleep']);
  const r = await p.sleepHours(inp.hours);
  if (r.hours !== inp.hours) throw new ctx.Fail(`slept ${r.hours} hours, not ${inp.hours}`);
  if (r.text !== `Sleep for ${inp.hours} hours.`) throw new ctx.Fail(`the sleep chooser shows ${JSON.stringify(r.text)}`);
  if (inp.hold_right_frames !== undefined && r.pushes !== inp.hold_right_frames)
    ctx.note(`sleep: ${r.pushes} pushes, the oracle's recipe holds ${inp.hold_right_frames} frames`);
}

// ---- helpers (play API) ----------------------------------------------------------
const MENU_DONE = 4, MOVE_MAX = 5, ARMY_LOSSES = [1, 1, 2, 3], LOC_MAIN_ST_N = 34;
const WAKE_LONG = 'I woke up from a much needed sleep and pondered my next move.';
const WAKE_NAP = 'I woke up from my short nap. As my head cleared I thought about my next move.';

// A start state: a pathway's seed (tools/story seed_state) with the
// precondition's fields overridden; loaded with YES. Entry 'auto' plays the
// location at once; 'map' takes the trip to CurrMapLoc.
async function start(play, story, id, fields = {}, opt = {}){
  const pw = JSON.parse(JSON.stringify(story.byId(id)));
  pw.precondition.fields = Object.assign({}, pw.precondition.fields || {}, fields);
  for (const k of ['DDay', 'DHour', 'CurrMapLoc']) if (k in fields){ pw.precondition[k] = fields[k]; delete pw.precondition.fields[k]; }
  if (opt.set) pw.precondition.set = [...pw.precondition.set, ...opt.set];
  const p = await play.boot({answer: null, log: opt.log});
  const enc = story.seed(pw, p.template());
  p.setSave(enc.save);
  p.setUnsaved(enc.unsaved);
  await p.yes();
  if (pw.precondition.entry === 'map') await p.travel(pw.precondition.CurrMapLoc);
  return p;
}

// The situation map: the arrow onto location loc (fire up, as TownMap
// steering: closed loop per MapTick, the speed +1 per held tick).
async function sitmapGoto(p, loc){
  const {G} = p, {DIRS} = require('../play.js');
  await p.advance(['sitmap']);
  const L = G.MapLocs[loc];
  let tx = (L.x + L.x1) >> 1, ty = (L.y + L.y1) >> 1;
  if (p.locAt(tx, ty) !== loc){
    const pts = [];
    for (let y = L.y; y <= L.y1; y++) for (let x = L.x; x <= L.x1; x++) if (p.locAt(x, y) === loc) pts.push([x, y]);
    [tx, ty] = pts[pts.length >> 1];
  }
  const axis = (rem, sp, pos, neg) => {
    if (!rem) return 0;
    const dir = rem > 0 ? 1 : -1;
    if (sp * dir < 0) return 0;
    if (Math.abs(sp) + 1 <= Math.abs(rem) || !sp) return dir > 0 ? pos : neg;
    return 0;
  };
  let done = false;
  p.steer = (mode, d) => {
    if (mode !== 'map') return;
    const [mx, my] = p.arrowPoint();
    if (p.locAt(mx, my) === loc){ p.inject({dirs: 0, fire: false}); if (!d.sdx && !d.sdy) done = true; return; }
    p.inject({dirs: axis(tx - mx, d.sdx, DIRS.right, DIRS.left) | axis(ty - my, d.sdy, DIRS.down, DIRS.up), fire: false});
  };
  const t0 = p.frame;
  try {
    while (!done){
      if (p.frame - t0 > 3000) throw new Error(`sitmap: could not put the arrow on ${loc}`);
      await p.step(1);
    }
  } finally { p.steer = null; p.inject({dirs: 0, fire: false}); }
  for (let n = 0; n < 8; n++) await p.step(1);
  if (G.MapTarget !== loc) throw new Error(`sitmap: MapTarget ${G.MapTarget}, wanted ${loc}`);
}

// Fire held, the stick left or right (via, or the short way) until menu box
// `kind` is selected (0-3 A P C T, 4 DONE; ArmyOverlay steps once every 4th
// tick, so the stick is centred the frame the selection arrives); then fire
// and stick let go. Returns the ant_sel values seen on the way.
async function army(p, {kind, via = null}){
  const {G} = p, {DIRS} = require('../play.js');
  const seen = [G.ant_sel];
  const note = () => { if (seen[seen.length - 1] !== G.ant_sel) seen.push(G.ant_sel); };
  // the button down, the stick centred: ArmyOverlay's first (immediate) step does nothing
  p.inject({fire: true, dirs: 0});
  for (let n = 0; n < 6; n++){ await p.step(1); note(); }
  const lr = via || ((kind - G.ant_sel + 5) % 5 <= 2 ? 'right' : 'left');
  const t0 = p.frame;
  while (G.ant_sel !== kind){
    if (p.frame - t0 > 2000) throw new Error(`sitmap: could not select box ${kind}`);
    p.inject({fire: true, dirs: DIRS[lr]});
    await p.step(1);
    note();
    if (G.ant_sel === kind) p.inject({fire: true, dirs: 0});
  }
  for (let n = 0; n < 6; n++){ await p.step(1); note(); }
  p.inject({fire: false, dirs: 0});
  for (let n = 0; n < 6; n++){ await p.step(1); note(); }
  return seen;
}

// Pushes of the stick with fire held, counted on ArmyOverlay's repeat delay
async function armyMove(p, kind, steps, dy){
  const {G} = p, {DIRS} = require('../play.js');
  await army(p, {kind});                  // select (fire let go afterwards)
  p.inject({fire: true, dirs: 0});
  for (let n = 0; n < 6; n++) await p.step(1);
  let count = 0, prev = G.ArmyJoyDelay;
  const before = [G.ant_stock[kind], ...[...Array(39).keys()].map(l => armyAt(G, l, kind))];
  const t0 = p.frame;
  p.inject({fire: true, dirs: dy < 0 ? DIRS.up : DIRS.down});
  while (count < steps){
    if (p.frame - t0 > 3000) throw new Error(`sitmap: ${count}/${steps} pushes`);
    await p.step(1);
    const d = G.ArmyJoyDelay;
    if (d === 0 && prev !== 0 && G.JoyY === (dy < 0 ? -1 : 1)) count++;
    prev = d;
    if (count >= steps) p.inject({fire: true, dirs: 0});
  }
  for (let n = 0; n < 6; n++) await p.step(1);
  p.inject({fire: false, dirs: 0});
  for (let n = 0; n < 6; n++) await p.step(1);
  return before;
}
const armyAt = (G, loc, kind) => { const r = G.AMenAtLoc[loc]; const v = r.buf ? r.buf[r.off + kind] : r[kind]; return (v << 24) >> 24; };
const strengthAt = (G, day, i) => { const s = G.AntsAtLocs[day]; return s.buf ? s.buf[s.off + i] : s[i]; };
const routeAt = (G, day, i) => { const s = G.AntMapData[day]; return s.buf ? s.buf[s.off + i] : s.charCodeAt(i) || 0; };

// map.c AntBattle(), one hour, on a plain model {men[loc][kind], strength[i], route[i], killed}
function antBattleModel(m, dday){
  const floor = dday ? 5 : 30;
  for (let i = 0; m.route[i]; i++){
    const loc = m.route[i] - 1;
    if (loc < 39 && m.strength[i]){
      for (let kind = 0; kind < 4; kind++){
        let men = m.men[loc][kind];
        if (men && m.strength[i]){
          men -= ARMY_LOSSES[kind];
          if (men < 0) men = 0;
          else { if (m.strength[i] > floor) m.strength[i]--; m.killed++; }
          m.men[loc][kind] = men;
        }
      }
    }
  }
}

// sleep.c + clock.c: the state after Sleeper(h) from {DDay, DHour, game_minutes, Fatigue, Exhausted}
function sleepModel(s0, h){
  const s = Object.assign({}, s0);
  s.game_minutes += h * 60;              // TimePenalty
  s.game_minutes++;                      // AdvanceClock
  s.hours = 0;
  while (s.game_minutes > 59){
    s.Fatigue++; if (s.Fatigue > 24) s.Exhausted = 1;      // Tire
    s.hours++;
    s.game_minutes -= 60;
    s.DHour++;
    if (s.DHour === 24){ s.DDay--; s.DHour = 0; s.midnight = true; }
  }
  s.Fatigue -= h * 3; if (s.Fatigue < 0) s.Fatigue = 0;     // Rest
  if (s.Fatigue < 18) s.Exhausted = 0;
  return s;
}

// ---- suite -------------------------------------------------------------------------
async function suite(argv){
  const play = require('../play.js');
  const story = require('../story.js');
  const OUT = path.join(story.OUT, 'play', 'suite-sleep');
  fs.mkdirSync(OUT, {recursive: true});
  const only = (() => { const i = argv.indexOf('--only'); return i >= 0 ? argv[i + 1].split(',') : null; })();
  const verbose = argv.includes('--verbose');
  let n = 0, failed = 0;
  const failures = [];
  const cases = [];
  const add = (name, fn) => cases.push({name, fn});

  // check helpers bound to a case
  const mk = name => {
    const c = {name, checks: [], notes: []};
    c.eq = (a, b, msg) => { n++; const ok = JSON.stringify(a) === JSON.stringify(b); c.checks.push({msg, ok, got: a, want: b});
      if (!ok){ failed++; failures.push(`${name}: ${msg}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); } };
    c.ok = (v, msg) => { n++; c.checks.push({msg, ok: !!v}); if (!v){ failed++; failures.push(`${name}: ${msg}`); } };
    return c;
  };
  const texts = p => p.transcript.filter(t => ['narration', 'status', 'gametext', 'map_message'].includes(t.kind)).map(t => (t.lines || []).join(' '));
  const snap = (G, names) => Object.fromEntries(names.map(k => [k, G[k]]));
  const CLOCK = ['DDay', 'DHour', 'game_minutes', 'Fatigue', 'Exhausted'];

  // every sleep length; the stick held past both ends of the chooser
  for (let h = 0; h <= 24; h++) add(`chooser/${h}`, async c => {
    const p = await start(play, story, 'sleep/nap', {Fatigue: 10, DreamState: 1}, {set: [53]});
    const {G} = p;
    await p.choose('Sleep');
    await p.advance(['sleep']);
    if (h === 24 || h === 0){
      await p.hold(h ? 'right' : 'left', 60);
      if (h) { c.eq(G.SleepHours, 24, 'the stick held right 60 frames stops at 24'); }
      else {
        await p.hold('right', 3); await p.hold('left', 60);
        c.eq(G.SleepHours, 0, 'the stick held left 60 frames stops at 0');
      }
      await p.step(3);
      c.eq(p.screen().lines[0], `Sleep for ${G.SleepHours} hours.`, 'the chooser shows the clamped value');
    }
    const s0 = snap(G, CLOCK);
    const r = await p.sleepHours(h);
    c.eq(r.text, `Sleep for ${h} hours.`, 'the chooser line');
    const s = await p.advance(['menu', 'map', 'door', 'look'], {limit: 40});
    const want = sleepModel(s0, h);
    for (const k of CLOCK) c.eq(G[k], want[k], `${k} after ${h} h (from ${s0[k]})`);
    c.eq(G.SleepHours, 0, 'SleepHours cleared (WakeUp)');
    c.eq(G.Events[53], want.hours ? 0 : 1, 'event 53 (Wells out) cleared by an hour crossed');
    const tx = texts(p);
    c.ok(tx.includes(WAKE_LONG) === (h >= 4), `"much needed sleep" iff >= 4 h`);
    c.ok(tx.includes(WAKE_NAP) === (h >= 1 && h < 4), `"short nap" iff 1-3 h`);
    c.ok(!tx.some(t => /dreaming/.test(t)), 'no nightmare (DreamState 1)');
    c.eq(G.DreamState, 1, 'DreamState stays 1 (the seed: the nightmare already dreamt)');
    // the same in the save the game writes
    if (s.kind !== 'map'){ if (s.kind === 'menu' && s.items.some(x => /^Go to (the )?Map$/i.test(x))) await p.choose(s.items.find(x => /^Go to (the )?Map$/i.test(x))); }
    const f = p.decodeSave(await p.save());
    for (const k of CLOCK) c.eq(f[k], want[k], `SAVE:${k}`);
    c.eq(f.SleepHours, 0, 'SAVE:SleepHours');
    return p;
  });

  // Exhausted around a sleep: Rest clears under 18, Tire sets over 24
  for (const [F, h, ex] of [[30, 1, 1], [30, 4, 1], [30, 6, 1], [30, 7, 0], [24, 1, 1], [20, 3, 0]]) add(`exhausted/${F}-${h}`, async c => {
    const p = await start(play, story, 'sleep/nap', {Fatigue: F, Exhausted: 0, DreamState: 1});
    const {G} = p;
    await p.choose('Sleep');
    const s0 = snap(G, CLOCK);
    await p.sleepHours(h);
    await p.advance(['menu', 'map', 'door', 'look'], {limit: 40});
    const want = sleepModel(s0, h);
    c.eq(want.Exhausted, ex, 'the model (sleep.c) agrees with the case table');
    c.eq(G.Fatigue, want.Fatigue, 'Fatigue');
    c.eq(G.Exhausted, want.Exhausted, 'Exhausted');
    return p;
  });

  // no nightmare in a sleep of 0 hours; the next real sleep has it
  add('nightmare/zero-then-one', async c => {
    const p = await start(play, story, 'sleep/nightmare', {});
    const {G} = p;
    await p.choose('Sleep');
    await p.sleepHours(0);
    await p.advance(['menu', 'door'], {limit: 40});
    c.eq(G.DreamState, 0, 'after 0 hours: DreamState still 0');
    c.ok(!texts(p).some(t => /dreaming/.test(t)), 'after 0 hours: no dream text');
    await p.choose('Sleep');
    await p.sleepHours(1);
    await p.advance(['menu', 'door'], {limit: 60});
    c.eq(G.DreamState, 1, 'after 1 hour: DreamState 1 (the dream played)');
    const tx = texts(p);
    c.ok(tx.some(t => /This can't be. I must be dreaming/.test(t)), 'the dream\'s first text');
    c.ok(tx.some(t => /What a nightmare/.test(t)), 'the dream\'s last text');
    return p;
  });

  // the situation map: selection, posting, withdrawing, the Main Street rule; then the battle
  const sitmapCase = battle => async c => {
    const p = await start(play, story, 'choice/*32/0/situation', {});
    const {G} = p;
    await p.choose('Situation Map');
    await p.advance(['sitmap']);
    c.eq(G.ant_sel, 0, 'the selection starts on A');
    // wrap: right through all boxes back to A, then left to DONE and back
    let seen = await army(p, {kind: 4, via: 'right'});
    c.eq(seen, [0, 1, 2, 3, 4], 'fire + right: A P C T DONE');
    seen = await army(p, {kind: 0, via: 'right'});
    c.eq(seen, [4, 0], 'fire + right from DONE wraps to A');
    seen = await army(p, {kind: 4, via: 'left'});
    c.eq(seen, [0, 4], 'fire + left from A wraps to DONE');
    c.eq(G.ArmyDoneState, 1, 'DONE and the button let go arms the end (ArmyDoneState 1)');
    seen = await army(p, {kind: 3, via: 'left'});
    c.eq(G.ArmyDoneState, 0, 'a new selection disarms it');
    c.ok(G.MapResult !== 1 && p._find('SitMap'), 'the situation map is still up');
    // posting at the S.W. Volcanic Cone (17)
    await sitmapGoto(p, 17);
    const stock0 = [...G.ant_stock];
    c.eq(stock0, [99, 40, 60, 80], 'the reserve of a new game');
    await armyMove(p, 0, 3, -1);
    c.eq(armyAt(G, 17, 0), 15, 'A: 3 pushes up post 15');
    c.eq(G.ant_stock[0], 84, 'A: the reserve 99 - 15');
    await armyMove(p, 1, 9, -1);
    c.eq(armyAt(G, 17, 1), 40, 'P: 9 pushes post all 40 (8 x 5, the 9th moves nothing)');
    c.eq(G.ant_stock[1], 0, 'P: the reserve empty');
    await armyMove(p, 2, 1, -1);
    c.eq(armyAt(G, 17, 2), 5, 'C: 1 push posts 5');
    await armyMove(p, 3, 2, -1);
    c.eq(armyAt(G, 17, 3), 10, 'T: 2 pushes post 10');
    await armyMove(p, 3, 1, +1);
    c.eq(armyAt(G, 17, 3), 5, 'T: 1 push down withdraws 5');
    c.eq(G.ant_stock[3], 75, 'T: the reserve 80 - 10 + 5');
    await armyMove(p, 2, 2, +1);
    c.eq(armyAt(G, 17, 2), 0, 'C: withdrawing past 0 stops at 0');
    c.eq(G.ant_stock[2], 60, 'C: the reserve whole again');
    await armyMove(p, 2, 1, -1);
    await p.step(10);
    c.eq(p.screen().lines[2], 'A:15 P:40 C:5 T:5', 'the location box counts at the Cone');
    // a place that takes no units: the Fortune Teller (22) -> Main Street (34)
    await sitmapGoto(p, 22);
    await armyMove(p, 0, 2, -1);
    c.eq(armyAt(G, 22, 0), 0, 'Fortune Teller: nothing posted there');
    c.eq(armyAt(G, LOC_MAIN_ST_N, 0), 10, 'Fortune Teller: posted on Main Street instead');
    c.eq(G.ant_stock[0], 74, 'A: the reserve 84 - 10');
    // DONE
    await p.sitmapDone();
    const posted = [...Array(39).keys()].map(l => [0, 1, 2, 3].map(k => armyAt(G, l, k)));
    const s = await p.advance(['menu']);
    c.eq(s.items, ['Go to Map', 'Situation Map'], 'back at the police menu');
    if (!battle){
      await p.choose('Go to Map');
      const f = p.decodeSave(await p.save());
      c.eq(f.AMenAtLoc, posted, 'SAVE:AMenAtLoc');
      c.eq(f.ant_stock, [74, 0, 55, 75], 'SAVE:ant_stock');
      return p;
    }
    // the battle: three hours asleep at Home Base while June 11's ants hold the Cone
    await p.choose('Go to Map');
    await p.travel('Home Base');
    let m = await p.advance(['menu', 'door'], {limit: 40});
    const day = G.DDay;
    const model = {men: [...Array(39).keys()].map(l => [0, 1, 2, 3].map(k => armyAt(G, l, k))), strength: [], route: [], killed: G.TotalAntsKilled};
    for (let i = 0; routeAt(G, day, i); i++){ model.route.push(routeAt(G, day, i)); model.strength.push(strengthAt(G, day, i)); }
    model.route.push(0);
    c.ok(model.route.includes(18), `the Cone (18) is on the day's ant route ${model.route}`);
    c.ok(m.items.includes('Sleep'), 'Home Base offers Sleep');
    await p.choose('Sleep');
    const s0 = snap(G, CLOCK);
    await p.sleepHours(3);
    await p.advance(['menu', 'door', 'map'], {limit: 40});
    const hours = sleepModel(s0, 3).hours;
    c.eq(hours, 3, 'three hours crossed');
    // the model plays every hour on `day`'s route: no midnight in the sleep
    c.ok(!sleepModel(s0, 3).midnight && G.DDay === day, `no midnight in the sleep (DDay ${day} -> ${G.DDay})`);
    for (let k = 0; k < hours; k++) antBattleModel(model, day);
    c.eq([0, 1, 2, 3].map(k => armyAt(G, 17, k)), model.men[17], 'the units at the Cone after 3 hours of battle');
    c.eq([0, 1, 2, 3].map(k => armyAt(G, 17, k)), [12, 37, 0, 0], 'the same, worked by hand (losses 1 1 2 3; a short kind kills nothing)');
    c.eq(model.route.slice(0, -1).map((_, i) => strengthAt(G, day, i)), model.strength, 'the ant columns after the battle');
    c.eq(G.TotalAntsKilled, model.killed, 'TotalAntsKilled');
    c.eq([0, 1, 2, 3].map(k => armyAt(G, LOC_MAIN_ST_N, k)), [10, 0, 0, 0], 'Main Street (not on the route) untouched');
    return p;
  };
  add('sitmap/deploy', sitmapCase(false));
  add('sitmap/battle', sitmapCase(true));

  for (const cs of cases){
    if (only && !only.some(o => cs.name === o || (o.endsWith('*') && cs.name.startsWith(o.slice(0, -1))))) continue;
    const c = mk(cs.name);
    const t0 = Date.now();
    let p = null;
    const failsBefore = failed;
    try { p = await cs.fn(c); }
    catch (e){ n++; failed++; failures.push(`${cs.name}: ${e.name}: ${e.message}`); c.error = String(e.stack || e); }
    const rec = {name: cs.name, ok: failed === failsBefore, seconds: (Date.now() - t0) / 1000, checks: c.checks, error: c.error,
      transcript: p ? p.transcript : null};
    fs.writeFileSync(path.join(OUT, cs.name.replace(/\//g, '_') + '.json'), JSON.stringify(rec, null, 1));
    if (verbose || !rec.ok) console.log(`${rec.ok ? 'ok  ' : 'FAIL'} ${cs.name} (${rec.seconds}s)`);
    if (p) p.close();
  }
  // --only that names no case runs nothing: not a pass
  if (!n){ n++; failed++; failures.push(`no case ran (--only ${only})`); }
  for (const f of failures) console.log('FAIL', f);
  console.log(`play.sleep: ${n - failed}/${n} passed`);
  process.exit(failed ? 1 : 0);
}

module.exports = {family: 'sleep', handles: {sleep},
  // for other drivers and tests
  start, sitmapGoto, army, armyMove, sleepModel, antBattleModel,
  suite: 'node tests/play/drivers/sleep.js'};

if (require.main === module) suite(process.argv.slice(2)).catch(e => { console.error(e); process.exit(1); });
