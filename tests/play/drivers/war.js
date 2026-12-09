'use strict';
// tests/play/drivers/war.js - the war game (WGame): the ant battle
// (WGame(WAR_ANTS), pathways game/war/...) and the plane flight
// (WGame(WAR_FLIGHT), game/flight/...), every outcome.
//
// As a driver (tests/play/pathways.js, sweep.js) it handles the decisions
// 'game:war' and 'game:flight' (a run that starts with a giant ant -
// killed ant, then its battle - is the bigant decision's, drivers/game.js).
// The outcome is forced as tests/emu/games.py force_game did
// (Player.forceOutcome: the WAR_FLAGS written at C.DoExplode on the third
// loop pass; a won battle drives today's column off CurrMapLoc; landed:
// GetRecording from the second half; emergency: WPenalty's walk minutes),
// and on top of that this driver checks what only a war game has:
//   - the game that starts is WGame with the input's mode (WAR_FLIGHT for
//     a flight, WAR_ANTS for a battle), not another game, and it starts
//     after the choice (not before);
//   - the outcome was forced in WGame's own loop (a forced record per
//     game of the run; a chained game that never came is a note);
//   - the result flags OutcomeText reads (on its entry) are the outcome's:
//     the port's loop tail kept what was forced.
// PLAY_WAR=real (env) plays the outcomes that need no aim for real, with
// the stick, instead of forcing them: 'killed' (the dude stands still
// until the ants reach him) and 'stranded' (he walks away from his start
// until the sun gets him, CheckWandering); every other outcome is still
// forced. The rest of the pathway (hospital, save, comparison with the
// original's end save) is the same, so a real run must end where the
// forced one did.
//
// As a test: node tests/play/drivers/war.js [--real] [--sweep RUN]
//   - one pathway per outcome of each game (forced) through
//     pathways.run, each must pass (or be as-original where the original
//     failed the oracle too);
//   - --real (default on): killed and stranded played for real on the
//     same pathways; their end saves must equal the original's;
//   - --sweep RUN: checks build/webport/play/RUN/results.json of a sweep
//     over game/war/* and game/flight/*: every runnable pathway was
//     forced in its own war game with its outcome.
// Outputs go under build/webport/play/war-test/.

const play = require('../play.js');

const WAR_ANTS = 2, WAR_FLIGHT = 6;
const FLAGS = ['GameOver', 'Success', 'DudeDead', 'DudeFried', 'DeadInTank', 'DudeStranded', 'CrashPlane',
  'GoodLanding', 'PlaneStranded', 'PlaneFlown', 'AtAirport', 'NestFlag', 'DriveEmOff', 'AllAntsDead'];
// the flags each outcome must leave for OutcomeText (games.py WAR, the
// ones that are 1; 'won' may have been ended by AntLeaveWait instead)
const WANT = {
  won: ['DriveEmOff'], killed: ['DudeDead'], shelled: ['DudeFried'], tank: ['DeadInTank'],
  stranded: ['DudeStranded'], nest: ['NestFlag'], landed: ['GoodLanding', 'PlaneFlown'],
  crash: ['CrashPlane', 'PlaneFlown'], crash_airport: ['CrashPlane', 'PlaneFlown', 'AtAirport'],
  emergency: ['PlaneStranded', 'PlaneFlown'],
};
const REAL = new Set(['killed', 'stranded']);
const realMode = () => /^(1|real|yes|on)$/i.test(process.env.PLAY_WAR || '');

// watch WGame's entries and OutcomeText's start for this run (instance
// wrappers on top of the Player's; observe only)
function watch(player){
  if (player._warWatch) return player._warWatch;
  const w = {games: [], outcome: []};
  const {C} = player;
  const push = player._push;
  player._push = function(name, args){
    const e = push.call(this, name, args);
    if (e.game) w.games.push({game: e.game, name, mode: args[0], frame: this.frame});
    return e;
  };
  const ot = C.OutcomeText;
  C.OutcomeText = function(...a){
    const v = {};
    for (const k of FLAGS) v[k] = player.G[k] | 0;
    w.outcome.push({frame: player.frame, flags: v});
    return ot.apply(this, a);
  };
  player._warWatch = w;
  return w;
}

// ---- real play ----------------------------------------------------------------
// wait (pressing the lines before it) until WGame runs
async function toGame(ctx, want){
  const p = ctx.player;
  for (let n = 0; n < 20000; n++){
    const g = p._game();
    if (g && !g.gone) return g;
    const s = p.screen();
    if (s.waiting && (play.TEXT_KINDS.has(s.kind) || s.prompt)){
      p.gameLines.push(...(s.lines || []).filter(Boolean));
      await p.press();
      continue;
    }
    if (s.waiting && play.SHELL.has(s.kind))
      throw new ctx.Fail(`${want}: ${play.describe(s)} came up instead of the game`);
    await p.step(1);
  }
  throw new ctx.Fail(`${want}: the game did not start`);
}

// the loop ends by itself; the game's texts are pressed until the shell
async function handBack(ctx, g){
  const p = ctx.player;
  for (let n = 0; n < 60000; n++){
    const s = p.screen();
    if (g.gone && s.waiting && play.SHELL.has(s.kind)) return s;
    if (s.waiting && (s.prompt || s.kind === 'message')){
      p.gameLines.push(...(s.lines || []).filter(Boolean));
      await p.press();
      continue;
    }
    if (p.ended() && p._on('CheckWinLose')) return s;
    await p.step(1);
  }
  throw new ctx.Fail('the war game did not hand back');
}

// killed: stand still; the column finds him (ants.c DrawAnts). Gives up
// after `max` frames of the loop.
async function playKilled(ctx, g, max = 40000){
  const p = ctx.player, G = p.G, t0 = p.frame;
  p.inject({dirs: 0, fire: false});
  while (!G.GameOver && !g.gone && p.frame - t0 < max) await p.step(1);
  return G.GameOver || g.gone;
}

// stranded: walk away from the start (stick only, no fire), away from the
// nearest ant; when the dude stops (terrain), the next heading that moves
// him. CheckWandering ends the game past 960 x or 600 y from his start.
// His map position is DudeX/DudeY plus the view's RealSXPos/RealSYPos
// (RealDudeX/RealDudeY move only with whole tiles of scrolling).
const R = 8, L = 4, D = 2, U = 1;
async function playStranded(ctx, g, max = 120000){
  const p = ctx.player, G = p.G, t0 = p.frame;
  const pos = () => [G.DudeX + G.RealSXPos, G.DudeY + G.RealSYPos];
  const heads = [R, R | D, D, L | D, L, L | U, U, R | U];
  const vec = h => [(h & R ? 1 : 0) - (h & L ? 1 : 0), (h & D ? 1 : 0) - (h & U ? 1 : 0)];
  // the loop's first passes: the dude is down, the view placed
  for (let n = 0; n < 2000 && !(G.DudeFlag && G.StartDudeX && G.RealSXPos) && !g.gone; n++) await p.step(1);
  await p.step(8);
  const sx = G.StartDudeX, sy = G.StartDudeY;
  // the heading closest to (dx, dy)
  const toward = (dx, dy) => {
    let best = 0, bv = -1e9;
    for (let i = 0; i < heads.length; i++){
      const [vx, vy] = vec(heads[i]);
      const v = (vx * dx + vy * dy) / Math.hypot(vx, vy);
      if (v > bv){ bv = v; best = i; }
    }
    return best;
  };
  const nearestAnt = () => {
    const [x, y] = pos();
    let best = null, bd = 1e9;
    for (let i = 0; i < (G.MaxAnts | 0); i++){
      const a = G.Ants[i];
      if (!a || !a.active || (!a.x && !a.y)) continue;
      const d = Math.abs(a.x - x) + Math.abs(a.y - y);
      if (d < bd){ bd = d; best = a; }
    }
    return best && bd < 400 ? best : null;
  };
  // the headings ordered by how well they go along (dx, dy)
  const ranked = (dx, dy) => heads.map((hd, i) => {
    const [vx, vy] = vec(hd);
    return [i, (vx * dx + vy * dy) / Math.hypot(vx, vy)];
  }).sort((u, v) => v[1] - u[1]).map(u => u[0]);
  const want = () => {
    const [x, y] = pos(), a = nearestAnt();
    let dx = (x - sx) / 960 || 0.001, dy = (y - sy) / 600;
    if (a){ const n = Math.hypot(x - a.x, y - a.y) || 1; dx += 2 * (x - a.x) / n; dy += 2 * (y - a.y) / n; }
    return [dx, dy];
  };
  let h = toward(...want()), commit = 0, turns = 0;
  while (!G.GameOver && !g.gone && p.frame - t0 < max){
    if (!commit) h = toward(...want());
    const [x0, y0] = pos();
    p.inject({dirs: heads[h], fire: false});
    await p.step(8);
    let [x, y] = pos();
    if (commit) commit--;
    if (x === x0 && y === y0){
      // blocked: the best heading that moves him, kept for a while
      turns++;
      for (const c of ranked(...want())){
        if (c === h) continue;
        const [a0, b0] = pos();
        p.inject({dirs: heads[c], fire: false});
        await p.step(8);
        if (G.GameOver || g.gone) break;
        [x, y] = pos();
        if (x !== a0 || y !== b0){ h = c; commit = 12; break; }
      }
    }
    if (process.env.PLAY_WAR_TRACE && (p.frame - t0) % 400 < 8) ctx.log(`war: walk ${x - sx},${y - sy} heading ${heads[h]}`);
  }
  p.inject({dirs: 0, fire: false});
  const [x, y] = pos();
  ctx.log(`war: real stranded walk: ${p.frame - t0} frames, ${turns} turns, ${x - sx},${y - sy} from the start`);
  return G.GameOver || g.gone;
}

async function real(ctx, r, w){
  const p = ctx.player;
  const g = await toGame(ctx, `${r.game}/${r.outcome}`);
  const ok = r.outcome === 'killed' ? await playKilled(ctx, g) : await playStranded(ctx, g);
  if (!ok) throw new ctx.Fail(`real play: ${r.outcome} not reached in the time given`);
  p.forced.push({game: r.game, outcome: r.outcome, next: null, pass: null, anchor: 'real', frame: p.frame, set: {}});
  await handBack(ctx, g);
  const got = w.outcome[w.outcome.length - 1];
  const want = WANT[r.outcome];
  if (!got || !want.every(k => got.flags[k]))
    throw new ctx.Fail(`real play: the game ended as ${got ? FLAGS.filter(k => got.flags[k]).join('+') : '?'}, ` +
      `not ${r.outcome} (${want.join('+')})`);
}

// ---- the handler -------------------------------------------------------------------
async function war(ctx, inp){
  const p = ctx.player;
  const run = ctx.gameRun || [{game: inp.game, outcome: String(inp.outcome), next: null}];
  const [first, ...then] = run;
  const w = watch(p);
  const g0 = w.games.length, o0 = w.outcome.length, f0 = p.forced.length;
  // a battle that already started (after a giant ant that walked away the
  // game goes on into it with no shell screen between: forceOutcome takes
  // it from where it is)
  const run0 = p._game();
  const pre = run0 && !run0.gone && run0.name === 'WGame' ? [{game: run0.game, name: 'WGame', mode: run0.args[0], frame: run0.frame}] : [];
  if (realMode() && REAL.has(first.outcome) && first.game === 'war' && !then.length) await real(ctx, first, w);
  else {
    try {
      await p.forceOutcome(first.game, first.outcome, {next: first.next, then});
    } catch (x){
      // the game the input expects did not come: the game shows something
      // else (a finding, as pathways.py reported it)
      if (x instanceof play.GameError) throw new ctx.Fail(`${first.game}/${first.outcome}: ${x.message}`);
      throw x;
    }
  }
  // the games that ran, in order
  const games = pre.concat(w.games.slice(g0));
  const mine = games.filter(e => e.name === 'WGame');
  if (!mine.length) throw new ctx.Fail(`${first.game}/${first.outcome}: no war game ran (${games.map(e => e.game).join(', ') || 'none'})`);
  const mode = first.game === 'flight' ? WAR_FLIGHT : WAR_ANTS;
  if (mine[0].mode !== mode)
    throw new ctx.Fail(`${first.game}/${first.outcome}: WGame(${mine[0].mode}) ran, expected WGame(${mode})`);
  if (games[0] !== mine[0])
    throw new ctx.Fail(`${first.game}/${first.outcome}: ${games[0].game} ran before the war game`);
  // the forced records of this run
  const forced = p.forced.slice(f0);
  for (const r of run){
    const f = forced.find(x => x.game === r.game && x.outcome === r.outcome);
    if (!f){
      if (r === first) throw new ctx.Fail(`${r.game}/${r.outcome}: the outcome was not forced in its loop`);
      ctx.note(`${r.game}/${r.outcome}: not reached after ${first.game}/${first.outcome}`);
    }
  }
  // what OutcomeText read
  const ot = w.outcome.slice(o0);
  if (!ot.length) throw new ctx.Fail(`${first.game}/${first.outcome}: OutcomeText never ran`);
  const want = WANT[first.outcome] || [];
  const got = ot[0].flags;
  const missing = want.filter(k => !got[k]);
  // a won battle may also end by AntLeaveWait (Success 1, DriveEmOff 0)
  if (missing.length && !(first.outcome === 'won' && got.Success))
    throw new ctx.Fail(`${first.game}/${first.outcome}: OutcomeText read ${FLAGS.filter(k => got[k]).join('+')}, ` +
      `missing ${missing.join('+')}`);
  if (first.outcome === 'landed' && first.next != null && (p.G.GetRecording | 0) !== (first.next === 'recording' ? 1 : 0))
    ctx.note(`flight/landed: GetRecording ${p.G.GetRecording} after the game, the run's second half ${first.next}`);
  ctx.log(`war: ${first.game}/${first.outcome} in WGame(${mine[0].mode}), OutcomeText read ` +
    FLAGS.filter(k => got[k]).join('+'));
}

module.exports = {family: 'war', handles: {'game:war': war, 'game:flight': war}, skip: () => null, FLAGS, WANT};

// ---- the test ------------------------------------------------------------------------
if (require.main === module) (async () => {
  const fs = require('fs'), path = require('path');
  const story = require('../story.js');
  const {run, skipReason, OUT_ROOT} = require('../pathways.js');
  const {tester} = require('../../os.harness.js');
  const t = tester('play.war');
  const argv = process.argv.slice(2);
  const opt = k => { const i = argv.indexOf('--' + k); return i < 0 ? null : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
  const out = path.join(OUT_ROOT, 'war-test');
  if (!fs.existsSync(path.join(story.ROOT, 'build', 'story', 'pathways.json'))){
    console.log('play.war: no build/story/pathways.json, skipped'); process.exit(0);
  }
  const all = story.load().pathways.filter(p => /^game\/(war|flight)\//.test(p.id));
  const cov = story.coverage().pathways || {};
  // the games the pathway's inputs force, in order ([game, outcome, next];
  // a flight's second half is the next of its first): the run's forced
  // records must be exactly these - nothing forced twice, no other game
  // forced, a landing's recording / an emergency's walk minutes the input's
  const wantForced = p => {
    const exp = [], ins = p.inputs || [];
    for (let k = 0; k < ins.length; k++){
      const i = ins[k];
      if (i.decision !== 'game' || play.isSecondHalf(i.game, i.outcome)) continue;
      const n = ins[k + 1];
      exp.push([i.game, String(i.outcome), n && n.decision === 'game' && play.isSecondHalf(n.game, n.outcome) ? String(n.outcome) : null]);
    }
    return JSON.stringify(exp);
  };
  const gotForced = r => JSON.stringify((r.forced || []).map(f => [f.game, f.outcome, f.next]));
  // a war game played for real only where real play exists
  const realOk = r => (r.forced || []).every(f => f.anchor !== 'real' || (f.game === 'war' && REAL.has(f.outcome)));
  // 'as-original' (the oracle's check fails, the end save equals the
  // original's) is a pass only where the original's own run failed the
  // oracle too: where the original passed, an oracle/text failure with the
  // same end save is the port showing something the original did not
  const passed = (r, id) => r.status === 'pass' || (r.status === 'as-original' && (cov[id] || {}).status !== 'pass');
  const sweepRun = opt('sweep');
  if (sweepRun){
    // a sweep's results: every runnable war/flight pathway, its game forced
    const R = JSON.parse(fs.readFileSync(path.join(OUT_ROOT, sweepRun, 'results.json'), 'utf8')).results;
    const by = new Map(R.map(r => [r.id, r]));
    // passes the original's run cannot confirm (its harness failed and
    // left no end save): checked against the oracle only, listed apart
    const unverified = [];
    for (const p of all){
      const r = by.get(p.id);
      t.ok(r, `${p.id}: in the sweep`);
      if (!r) continue;
      if (skipReason(p)){ t.eq(r.status, 'skip', `${p.id}: skipped`); continue; }
      t.ok(passed(r, p.id), `${p.id}: ${r.status} ${r.reason || ''}`);
      const g = p.id.split('/')[1], o = p.id.split('/').pop().split('+')[0];
      // forced in WGame's loop (the DoExplode anchor) or played for real
      t.ok((r.forced || []).some(f => f.game === g && f.outcome === o && (f.anchor === 'DoExplode' || f.anchor === 'real')),
        `${p.id}: ${g}/${o} forced in WGame's loop`);
      t.eq(gotForced(r), wantForced(p), `${p.id}: the games forced are the inputs' (game, outcome, second half)`);
      t.ok(realOk(r), `${p.id}: only war killed/stranded played for real`);
      const c = cov[p.id];
      const origEnd = !!(c && c.dir && fs.existsSync(path.join(c.dir, 'end.ICFTD')));
      // wherever the original left an end save (pass or not), the port's
      // must equal it; where it passed, only an ending has none
      if (origEnd) t.eq(r.vs_original, 'same', `${p.id}: the original's end save`);
      else if (c && c.status === 'pass') t.eq(r.vs_original, 'n/a (an ending)', `${p.id}: the original passed with no end save: an ending`);
      else {
        t.ok(/^original-harness-limit/.test(r.original_note || '') || r.status !== 'pass',
          `${p.id}: a pass the original's run cannot confirm is marked (original_note)`);
        unverified.push(`${p.id}  (original: ${String(c ? c.reason : 'no run').slice(0, 90)})`);
      }
    }
    if (unverified.length){
      console.log(`play.war: ${unverified.length} pathways passed against the oracle only (no original end save, ` +
        `the original's run failed): NOT confirmed against the original game`);
      for (const u of unverified) console.log('  ' + u);
    }
    t.done();
    return;
  }
  // one pathway per (game, outcome): preferably one whose original run
  // passed AND left an end save (so the port's end save is compared, not
  // only the ending's flag), else one whose original passed, else any
  const rank = p => {
    const c = cov[p.id];
    if (!c || c.status !== 'pass') return 0;
    return c.dir && fs.existsSync(path.join(c.dir, 'end.ICFTD')) ? 2 : 1;
  };
  const pick = new Map();
  for (const p of all){
    if (skipReason(p)) continue;
    // a battle the giant ant opens is the bigant driver's run
    if (p.inputs.find(i => i.decision === 'game').game !== p.id.split('/')[1]) continue;
    const key = p.id.split('/')[1] + '/' + p.id.split('/').pop();
    if (!pick.has(key) || rank(p) > rank(pick.get(key))) pick.set(key, p);
  }
  for (const [key, p] of [...pick].sort()){
    const r = await run(p.id, {out: path.join(out, 'forced', p.id.replace(/\//g, '_'))});
    t.ok(passed(r, p.id), `forced ${key} (${p.id}): ${r.status} ${r.reason || ''}`);
    if (rank(p) === 2) t.eq(r.vs_original, 'same', `forced ${key} (${p.id}): end save as the original's`);
    else console.log(`play.war: forced ${key} (${p.id}): no original end save to compare (${r.vs_original})`);
    const [g, o] = key.split('/');
    t.ok((r.forced || []).some(f => f.game === g && f.outcome === o.split('+')[0] && f.anchor === 'DoExplode'),
      `forced ${key}: forced in WGame's loop`);
    t.eq(gotForced(r), wantForced(p), `forced ${key}: the games forced are the inputs'`);
    t.ok((r.forced || []).every(f => f.anchor !== 'real'), `forced ${key}: nothing played for real`);
  }
  if (opt('real') !== 'no'){
    // played for real: battles that start from the shell (no giant ant
    // first), where the original's run passed
    process.env.PLAY_WAR = 'real';
    for (const o of ['killed', 'stranded']){
      const ps = all.filter(p => p.id.startsWith('game/war/') && p.id.endsWith('/' + o) && !skipReason(p) &&
        p.inputs.find(i => i.decision === 'game').game === 'war' && (cov[p.id] || {}).status === 'pass' &&
        p.expected.end !== 'ending');
      const p = ps[0];
      if (!p){ t.ok(false, `real ${o}: no pathway`); continue; }
      const r = await run(p.id, {out: path.join(out, 'real', p.id.replace(/\//g, '_'))});
      t.ok(passed(r, p.id), `real ${o} (${p.id}): ${r.status} ${r.reason || ''}`);
      t.ok((r.forced || []).some(f => f.anchor === 'real' && f.game === 'war' && f.outcome === o) &&
        !(r.forced || []).some(f => f.game === 'war' && f.anchor === 'DoExplode'), `real ${o}: played, not forced`);
      t.eq(gotForced(r), wantForced(p), `real ${o}: the run's games are the inputs'`);
      if (r.vs_original) t.eq(r.vs_original, 'same', `real ${o}: the original's end save (forced there)`);
    }
    delete process.env.PLAY_WAR;
  }
  t.done();
})().catch(e => { console.error(e); process.exit(1); });
