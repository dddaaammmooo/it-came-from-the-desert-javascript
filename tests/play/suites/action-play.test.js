#!/usr/bin/env node
'use strict';
// tests/play/suites/action-play.test.js - every action game of the port played
// FOR REAL (no forced outcome) by scripted bots through the play API
// (tests/play/play.js): the stick and fire only, reading the game's state
// (G) to decide, as a player reads the screen.
//
//   node tests/play/suites/action-play.test.js            the test: SCENARIOS
//        (one family of pathways per game, every outcome); required ones
//        must be achieved for real and end like the original's run
//   node tests/play/suites/action-play.test.js --all [--games g,..] [--jobs N] [--out RUN] [--variants N] [--clocks N]
//        every pathway of kinds game + chicken (486) played for real
//   --clocks N (default 8): a pathway the bots fail on the harness clock is
//        retried on clocks 1..N-1 (Date.now + c minutes: wrandom.c seeds
//        the action games from the time of day, so another battlefield /
//        maze, as a player replaying would get); see NOW0 below
//   node tests/play/suites/action-play.test.js --ids ID,..|@FILE
//   node tests/play/suites/action-play.test.js --pathways   the ids (for
//        tests/play/sweep.js --ids @FILE: the same pathways FORCED)
//   node tests/play/suites/action-play.test.js --list       the scenarios
// ACTION_PLAY_DEBUG=1 logs the bots' decisions into each pathway's log.txt.
//
// A pathway is run as tests/play/pathways.js does (the ORIGINAL run's
// seed.ICFTD, the unsaved start fields, the entry trips, every non-game
// input through tests/play/drivers), except that each action game of the
// run is played by its bot toward the outcome the pathway names. The bots
// (one per game, below): knife, fire, bigant, chicken, war, maze, escape,
// flight. Each returns the outcome the game itself decided (read from the
// globals when the game ends / at OutcomeText). Variants (0..3) change the
// bots' choices; when the pathway's OWN game (its id) is achieved but an
// earlier/chained game the bots do not bring about is not, that other game
// is forced exactly as tests/emu/games.py did (Player.forceOutcome) and
// recorded (games[].mode 'forced'): the pathway's own game stays real.
//
// Compared, as pathways.js: (a) the end save with the ORIGINAL's end.ICFTD
// for the same pathway (the original forced the same outcome): equal but
// for the fields real play legitimately changes (PLAY_FIELDS: the ants
// really killed; after an emergency landing, the walk home's time), (b) the
// original's transcript must appear in the port's, (c) the story oracle.
// Status: pass | as-original | fail | not-achieved (the bots did not bring
// the outcome about: a gap of the bots, not of the port) | skip | error.
// forced (no own game, and a game of it forced: no real play to judge) |
// no-game (no action game in the pathway): reported, neither pass nor fail.
// Outputs only under build/webport/play/action-play/RUN/.
const fs = require('fs'), path = require('path');
const {fork} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');
const pathways = require('../pathways.js');
const drivers = require('../drivers/index.js').load();

const OUT = path.join(pathways.OUT_ROOT, 'action-play');
const DEBUG = !!process.env.ACTION_PLAY_DEBUG;

// ---- small helpers ----------------------------------------------------------
const DIRS = {up: 1, down: 2, left: 4, right: 8};
const s16 = v => (v << 16) >> 16;
class Fail extends Error { constructor(m){ super(m); this.name = 'Fail'; } }
class Skip extends Error { constructor(m){ super(m); this.name = 'Skip'; } }
class NotAchieved extends Error { constructor(m, got){ super(m); this.name = 'NotAchieved'; this.got = got; } }

// wrap C[name] (on top of play.js's wrapper) with before/after observers
function observe(p, name, before, after){
  const f = p.C[name];
  if (typeof f !== 'function') throw new Error('no C.' + name);
  const w = function(...a){
    if (before) before(a);
    const r = f.apply(this, a);
    if (r && typeof r.then === 'function') return r.then(v => { if (after) after(a, v); return v; });
    if (after) after(a, r);
    return r;
  };
  for (const k of Object.getOwnPropertyNames(f))
    if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(k))
      Object.defineProperty(w, k, Object.getOwnPropertyDescriptor(f, k));
  p.C[name] = w;
}


// ---- a pathway up to its action game -----------------------------------------
// The same start as tests/play/pathways.js run(): the ORIGINAL run's seed
// save (build/emutest, read in place) or tools/story's encoding, the
// unsaved start fields at the load requester, YES, the entry trips, then
// each input through the drivers - except action games, which are played
// for real by the bots below.
function origDir(id){
  const cov = (story.coverage().pathways || {})[id];
  return cov && cov.dir && fs.existsSync(cov.dir) ? cov.dir : null;
}
function origFile(id, f){
  const d = origDir(id);
  return d && fs.existsSync(path.join(d, f)) ? path.join(d, f) : null;
}
async function start(pw, opt = {}){
  const logLines = opt.logLines || [];
  const log = m => { logLines.push(`[${player ? player.frame : 0}] ${m}`); if (opt.verbose) console.log(m); };
  let player = null;
  player = await play.boot({log, answer: null, now: opt.now});
  const enc = story.seed(pw, player.template());
  const seedFile = origFile(pw.id, 'seed.ICFTD');
  const seed = seedFile && opt.seed !== 'encode' ? fs.readFileSync(seedFile) : enc.save;
  player.setSave(seed);
  player.setUnsaved(enc.unsaved);
  warSpy(player);
  observe(player, 'DrawDude', null, () => { if (player._onDude) player._onDude(); });
  // the walk home after an emergency landing: OutcomeText's TimePenalty
  observe(player, 'TimePenalty', a => { if (player._on('OutcomeText')) player.walkMinutesSeen = a[0]; });
  // the game's stick reads: a loop pass of whichever game runs
  player.reads = 0;
  observe(player, 'ReadJoystick', null, () => { player.reads++; });
  await player.yes();
  const route = [...(pw.precondition.route || [])];
  const ctx = {player, pathway: pw, inputs: pw.inputs || [], index: -1, route, gameNext: false, gameRun: null,
    Fail, Skip, log, notes: [], logLines, seedKind: seedFile && opt.seed !== 'encode' ? 'original' : 'encoded',
    note(m){ this.notes.push(m); log('note: ' + m); },
    async next(kinds){
      for (;;){
        const s = await player.advance([...kinds, 'map']);
        if (s.kind === 'map' && !kinds.includes('map')){
          if (route.length){ await ctx.trip(route.shift()); continue; }
          throw new Fail(`on the map, expected ${kinds.join('/')}`);
        }
        return s;
      }
    },
    async trip(loc){
      await player.mapReady();
      if (loc === 'save'){ await player.save(); return; }
      const r = await player.travel(loc, {arrive: !ctx.gameNext});
      if (r.message) log(`trip to ${loc}: ${r.message}`);
    },
  };
  if (pw.precondition.entry === 'map'){
    const first = route.length ? route.shift() : pw.precondition.CurrMapLoc;
    ctx.gameNext = !!(ctx.inputs[0] && ctx.inputs[0].decision === 'game');
    await ctx.trip(first);
  }
  return ctx;
}

// ---- driving a game frame by frame -------------------------------------------
// decide(frame) is called before every frame while the game's entry is on
// the stack; it sets the stick with p.inject. A text the game waits on
// inside the game (prompt) is pressed with the stick centred. Returns when
// the entry has returned, or when stop() says so.
async function drive(p, entry, decide, opt = {}){
  const max = opt.max || 120000, t0 = p.frame;
  let n = 0;
  while (!entry.gone && !(opt.stop && opt.stop())){
    // a game started inside this one (the nest's maze inside WGame): its
    // own bot takes over
    if (p._game() !== entry) break;
    const s = p.screen();
    if (s.waiting && s.prompt && !opt.noPress){
      p.inject({dirs: 0, fire: false});
      await p.step(2);
      await p.press({strict: false});
      continue;
    }
    if (p.frame - t0 > max) throw new NotAchieved(`${entry.game}: still playing after ${max} frames`, {game: entry.game});
    decide(n++);
    await p.step(1);
  }
  p.inject({dirs: 0, fire: false});
}

// ---- the knife fight (fight.js) ------------------------------------------------
// The stick: fire held + right SWIPE, + left FAKE, + down BLOCK, + up STAB;
// no fire: right/left DUCK, down BLOCK, up STAB. A STAB is dodged by a
// duck, a SWIPE by a block. To win: block the rival's swipes, duck his
// stabs, stab a blocking or idle rival, swipe a ducking one. To lose: let
// him cut (no input).
const K = {BOBBING: 0, DUCK_RIGHT: 1, BLOCK: 2, DUCK_LEFT: 3, STAB: 4, SWIPE: 5, FAKE: 6, HIT: 7, DEAD: 8, STANDBY: 9};
async function botKnife(p, goal, entry, v){
  const G = p.G;
  let still = 0, poke = 0;
  const decide = () => {
    if (goal === 'lost'){
      // let him cut; but Ice's bobbing never ends by itself (see the
      // finding in the report): when he only bobs, one stab wakes him
      still = G.rival_state === K.BOBBING ? still + 1 : 0;
      if (still > 300){ poke = 45; still = 0; }
      if (poke){ poke--; p.inject({dirs: DIRS.up, fire: true}); return; }
      p.inject({dirs: 0, fire: false}); return;
    }
    const r = G.rival_state;
    if (r === K.STAB) p.inject({dirs: DIRS.left, fire: false});
    else if (r === K.SWIPE) p.inject({dirs: DIRS.down, fire: false});
    else if (r === K.DUCK_LEFT || r === K.DUCK_RIGHT) p.inject({dirs: DIRS.right, fire: true});
    else p.inject({dirs: DIRS.up, fire: true});
  };
  await drive(p, entry, decide);
  return G.Success ? 'won' : 'lost';
}

// ---- the hand with momentum (bigant.js BigantMoveHand, fire.js FireMoveHand) ----
// Per game tick: a held axis adds 2 to the speed (cap 8), a centred one
// brakes by |v|/4+1; the hand then moves by the speed. axis() pushes
// toward the target and lets go when the braking distance reaches it.
function brakeDistance(v){
  let d = 0;
  while (v){ v -= v > 0 ? Math.trunc(v / 4) + 1 : Math.trunc(v / 4) - 1; d += v; }
  return d;
}
function axis(pos, vel, target, tol = 2){
  const rem = target - pos;
  if (Math.abs(rem) <= tol && Math.abs(vel) <= 2) return 0;
  const stop = brakeDistance(vel);
  if (rem > 0) return vel > 0 && stop >= rem - tol ? 0 : 1;
  if (rem < 0) return vel < 0 && stop <= rem + tol ? 0 : -1;
  return 0;
}
const stick = (x, y) => (x > 0 ? DIRS.right : x < 0 ? DIRS.left : 0) | (y > 0 ? DIRS.down : y < 0 ? DIRS.up : 0);

// ---- the fire (fire.js) -----------------------------------------------------------
// Water lands on a fire when thrown from x within 8 of the site and from
// 56..72 below it. Won: every fire out; lost: the sizes add up to 20.
// To win: steer under the biggest fire, hold fire while there; to lose:
// no input.
async function botFire(p, goal, entry, v){
  const G = p.G;
  const decide = () => {
    if (goal === 'lost' || !G.HandBrush){ p.inject({dirs: 0, fire: false}); return; }
    let best = -1;
    for (let i = 0; i < 8; i++)
      if (G.FireAlive[i] && (best < 0 || G.FireSize[i] > G.FireSize[best] ||
          (G.FireSize[i] === G.FireSize[best] && Math.abs(G.FireX[i] - G.HandX) < Math.abs(G.FireX[best] - G.HandX)))) best = i;
    if (best < 0){ p.inject({dirs: 0, fire: false}); return; }
    const tx = G.FireX[best], ty = G.FireY[best] + 64;
    const ax = axis(G.HandX, G.HandDX, tx, 3), ay = axis(G.HandY, G.HandDY, ty, 4);
    const on = Math.abs(G.HandX - tx) < 7 && Math.abs(G.HandY - ty) < 7;
    p.inject({dirs: stick(ax, ay), fire: on});
  };
  await drive(p, entry, decide);
  return G.Success ? 'won' : 'lost';
}

// ---- the giant ant (bigant.js) ------------------------------------------------------
// A shot is placed 27 left of and 58 above the hand's hot spot on a new
// press (FirePressed, joy.js's VBI) and tested against the antenna tips
// drawn the next tick (CheckAntennae). The tips are read where the game
// blits them (C.BlitDraw of AntennaTipWin[i]). Both antennae off: killed.
// lost: shots that miss (the ant charges on 699 in 1000 after shots);
// walked_away: no shot (AntVariant 1 walks off after its look).
function tipSpy(p){
  const G = p.G, spy = {tips: [], tick: 0, ticks: 0};
  let pending = [];
  // CheckAntennae is called directly (not through C); the hand's blit
  // (BigantMoveHand, the tick's last draw) closes a tick
  observe(p, 'BlitDraw', a => {
    if (G.HandBrush && G.HandBrush.Info && a[0] === G.HandBrush.Info.bitmap){
      spy.tips = pending; pending = []; spy.ticks++;
      return;
    }
    if (!G.AntennaTipWin) return;
    for (let i = 0; i < G.AntennaTipWin.length; i++){
      const t = G.AntennaTipWin[i];
      // CheckAntennae's blit of a live tip: 99 x 99, cookie cut
      if (t && t.Info && a[0] === t.Info.bitmap && a[6] === 99 && a[7] === 99)
        pending.push({i, x: a[4], y: a[5], w: t.Info.bitmap.BytesPerRow << 3, h: t.Info.bitmap.Rows});
    }
  });
  return spy;
}
async function botBigant(p, goal, entry, v){
  const G = p.G, spy = p._tipSpy || (p._tipSpy = tipSpy(p));
  let fireHeld = 0, lastShotTick = -99, shots = 0, prev = null, prevTick = -1, aim = null;
  const HAND = {left: 40, right: 300, top: 70, bottom: 160};
  const decide = () => {
    if (!G.HandBrush || G.game_state !== 1){ p.inject({dirs: 0, fire: false}); return; }
    if (fireHeld){ fireHeld--; p.inject({dirs: 0, fire: fireHeld > 1}); return; }
    if (goal === 'walked_away'){ p.inject({dirs: 0, fire: false}); return; }
    let tx, ty, shoot = false;
    const sx = G.HandX - 27, sy = G.HandY - 58;       // where a shot would land
    if (goal === 'lost'){
      // shots into the sky at the left, a few, early on (they miss)
      tx = HAND.left + 10; ty = HAND.top + 5;
      shoot = shots < 2 + (v % 3) && spy.ticks > 10 + 5 * v && Math.abs(G.HandX - tx) < 30;
    } else {
      // the tip nearest to the shot point, two ticks ahead (a shot is
      // placed the next tick and tested the one after)
      if (spy.ticks !== prevTick){
        const cur = spy.tips;
        let best = null, bd = 1e9;
        for (const t of cur){
          const old = prev && prev.find(o => o.i === t.i);
          const vx = old ? t.x - old.x : 0, vy = old ? t.y - old.y : 0;
          const q = {x: t.x + 2 * vx, y: t.y + 2 * vy, w: t.w, h: t.h, moving: vx || vy};
          const d = Math.abs(q.x + q.w / 2 - sx) + Math.abs(q.y + q.h / 2 - sy) + (q.moving ? 40 : 0);
          if (q.x + q.w / 2 < 14 || q.x + q.w / 2 > 272) continue;      // out of the hand's reach
          if (d < bd){ bd = d; best = q; }
        }
        prev = cur; prevTick = spy.ticks; aim = best;
      }
      if (!aim){ p.inject({dirs: 0, fire: false}); return; }
      tx = aim.x + (aim.w >> 1) + 27; ty = aim.y + (aim.h >> 1) + 58;
      shoot = sx > aim.x && sx < aim.x + aim.w - 1 && sy > aim.y && sy < aim.y + aim.h - 1;
    }
    tx = Math.max(HAND.left, Math.min(HAND.right, tx)); ty = Math.max(HAND.top, Math.min(HAND.bottom, ty));
    if (shoot && spy.ticks > lastShotTick + 2 && G.ShotsFired < G.ammo){
      lastShotTick = spy.ticks; shots++;
      fireHeld = 4;
      p.inject({dirs: 0, fire: true});
      return;
    }
    p.inject({dirs: stick(axis(G.HandX, G.HandDX, tx, 1), axis(G.HandY, G.HandDY, ty, 1)), fire: false});
  };
  await drive(p, entry, decide);
  return !G.Success ? 'lost' : G.AntWalkedAway ? 'walked_away' : 'killed';
}

// ---- the game of chicken (car.js) ----------------------------------------------
// Up once: the pedal sticks. Left slides the centre line (road_cx) right,
// right slides it left (centred: a random drift). Ice swerves when the
// line is inside hit_left..hit_right as his car reaches frame 1; fire
// (while the rod is between frames 3 and 17) swerves first; neither: the
// crash. ice_swerved: keep the line in the middle of the window; crash:
// keep it far outside; swerved: fire once the rod is under way.
async function botChicken(p, goal, entry, v){
  const G = p.G;
  let fired = 0;
  const decide = () => {
    let x = 0, fire = false;
    const cx = G.road_cx, lo = G.hit_left, hi = G.hit_right, mid = (lo + hi) >> 1;
    if (goal === 'ice_swerved'){
      const tol = Math.max(4, ((hi - lo) >> 2) - 5);
      if (cx < mid - tol) x = -1; else if (cx > mid + tol) x = 1;
      else x = (p.frame & 1) ? -1 : 1;           // tiny wiggle: no random drift
    } else if (goal === 'crash'){
      const target = Math.min(hi + 60 + 10 * v, 330);
      x = cx < target ? -1 : 1;
    } else if (goal === 'swerved'){
      if (!G.swerve && G.rod_frame > 2 && G.rod_frame < 15 - v && fired < 6){ fire = true; fired++; }
    }
    p.inject({dirs: DIRS.up | (x < 0 ? DIRS.left : x > 0 ? DIRS.right : 0), fire});
  };
  await drive(p, entry, decide);
  return G.IceSwerved ? 'ice_swerved' : G.swerve_time ? 'swerved' : 'crash';
}

// ---- the war game (wgamer.js, dude.js, ants.js, explode.js) ------------------------
// The hero walks 2 px a loop (the stick); fire pressed for one loop and let
// go throws a grenade (dynamite when they are gone) along the last stick
// direction (OldJDir): 15 loops of 4 px across / 3 px down, then the
// explosion, which kills an ant whose sprite box (39 x 29, 6 px margin) holds
// it two loops later. An ant within 16 x 14 of him kills him; his own
// explosion near him fries him (shelled); 960 px across or 600 down from the
// start strands him. The bot plays one decision per game loop (C.DrawDude):
//   won       kite: keep the nearest ant beyond reach, throw where an ant
//             will be when the explosion comes (its walk measured per loop)
//   killed    walk into the nearest ant
//   shelled   throw, then walk to where it lands
//   stranded  walk away (east, or west if blocked) and keep going
//   nest      walk to the nest's mouth once it opens
// Holding fire longer than 6 loops opens the weapon bar: never done here.
const JD = {R: 1, L: 2, D: 4, U: 8};
const DIR8 = [[1, 0, JD.R], [-1, 0, JD.L], [0, 1, JD.D], [0, -1, JD.U], [1, 1, JD.R | JD.D], [1, -1, JD.R | JD.U],
  [-1, 1, JD.L | JD.D], [-1, -1, JD.L | JD.U]];
const jdToDirs = jd => (jd & JD.R ? DIRS.right : 0) | (jd & JD.L ? DIRS.left : 0) | (jd & JD.D ? DIRS.down : 0) | (jd & JD.U ? DIRS.up : 0);
// the war map's obstacle byte at world pixel (x, y): wterrain.js worldTile +
// ObsDat, read only (CheckMapObs would set ObsTile)
function warObs(G, x, y){
  x &= 0xFFFF; y &= 0xFFFF;
  const a0 = G.TileScreens && G.TileScreens[G.ScreenMap[Math.floor(y / 200) * 60 + Math.floor(x / 320)]];
  const off = ((x % 320) >> 4) * 20 + Math.floor((y % 200) / 10);
  if (!a0 || off >= a0.length) return 4;
  return G.ObsDat[a0[off] >> 1];
}
// DrawDude's walk rule at the hero's feet (+3, +3): 0 clear, 1 slow, 2 blocked
// (until he first stands on clear ground, DudeStart, blocked is slow)
function warWalk(G, x, y){
  const d = warObs(G, x + 3, y + 3);
  if (G.DudeStart && d && ((d & 0x7F) === 4 || (d & 0x7F) === 1)) return 1;
  if (!d) return 0;
  const k = (d & 0x7F) << 24 >> 24;
  if (k === 4 || k === 1) return 2;
  return k > 2 ? 0 : 1;
}
// a path on a 4 px grid (8 directions) from (x0, y0) to the cell scored
// best by goal(x, y) (higher is better, null = not a goal), within r px
function warPath(G, x0, y0, r, goal, avoid){
  const S = 4, N = Math.floor(r / S) * 2 + 1, c0 = Math.floor(r / S);
  const prev = new Int32Array(N * N).fill(-1), seen = new Uint8Array(N * N);
  const q = [c0 * N + c0];
  seen[c0 * N + c0] = 1;
  let best = -1, bestScore = -Infinity;
  for (let qi = 0; qi < q.length; qi++){
    const id = q[qi], cx = id % N, cy = Math.floor(id / N);
    const x = x0 + (cx - c0) * S, y = y0 + (cy - c0) * S;
    const sc = goal(x, y);
    if (sc != null && sc > bestScore){ bestScore = sc; best = id; }
    for (const [ux, uy] of DIR8){
      const nx = cx + ux, ny = cy + uy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const nid = ny * N + nx;
      if (seen[nid]) continue;
      seen[nid] = 1;
      const wx = x0 + (nx - c0) * S, wy = y0 + (ny - c0) * S;
      if (warWalk(G, wx, wy) === 2 || warWalk(G, wx + 2, wy + 2) === 2) continue;
      if (avoid && avoid(wx, wy)) continue;
      prev[nid] = id;
      q.push(nid);
    }
  }
  if (best < 0) return null;
  const pts = [];
  for (let id = best; id >= 0 && id !== c0 * N + c0; id = prev[id])
    pts.push([x0 + (id % N - c0) * S, y0 + (Math.floor(id / N) - c0) * S]);
  return pts.reverse();
}
// an ant's walk over the next t loops (ants.js DoAntLogic: one step of 3
// px, 2 + 2 diagonally, when its wait runs out, then wait 2), toward its
// destination; long random pauses and collisions are not predicted
function antAt(a, t){
  let x = s16(a.x), y = s16(a.y), w = a.wait;
  const dx = a.dx & 0xFFFF, dy = a.dy & 0xFFFF;
  for (let k = 0; k < t; k++){
    if (w > 0){ w--; continue; }
    let d = 0;
    const ux = x & 0xFFFF, uy = y & 0xFFFF;
    if (dx > ux) d |= 1; else if (dx < ((ux - 3) & 0xFFFF)) d |= 2;
    if (dy > uy) d |= 4; else if (dy < ((uy - 3) & 0xFFFF)) d |= 8;
    const diag = (d & 3) && (d & 12);
    const st = diag ? 2 : 3;
    if (d & 1) x += st; if (d & 2) x -= st; if (d & 4) y += st; if (d & 8) y -= st;
    w = 2;
  }
  return [x, y];
}
async function botWar(p, goal, entry, v, r, ctx){
  const G = p.G;
  const st = {loop: 0, phase: null, throws: 0, path: null, pathAt: -99, hold: 0, log: []};
  const killed0 = G.TotalAntsKilled;
  // this battle's own result only (an earlier battle's, real or forced,
  // must not be read back as this one's)
  p.warOutcome = null;
  const live = () => {
    const out = [];
    for (let i = 0; i < G.MaxAnts; i++){
      const a = G.Ants[i];
      if (!a.active || a.wait < 0) continue;
      out.push(a);
    }
    return out;
  };
  // the ant box nearest to the hero's middle (16 x 14 kills), as a distance
  const reach = (a, x, y, t) => {
    const [ax, ay] = t ? antAt(a, t) : [s16(a.x), s16(a.y)];
    return Math.max(Math.abs(ax + 16 - x), Math.abs(ay + 16 - y) * 16 / 14);
  };
  const dirTo = (ex, ey, tol = 1) => jdToDirs((ex > tol ? JD.R : ex < -tol ? JD.L : 0) | (ey > tol ? JD.D : ey < -tol ? JD.U : 0));
  // walk a planned path (re-planned every 40 loops or when off it)
  const follow = (plan) => {
    const x = G.RealDudeX, y = G.RealDudeY;
    if (!st.path || st.loop - st.pathAt > 40 || !st.path.length){ st.path = plan(x, y); st.pathAt = st.loop; }
    if (!st.path || !st.path.length) return 0;
    while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 2 && Math.abs(st.path[0][1] - y) <= 2) st.path.shift();
    const [tx, ty] = st.path[Math.min(2, st.path.length - 1)];
    return dirTo(tx - x, ty - y);
  };
  // the safest way: the direction (or none) whose spot after 10 loops (20
  // px, every 2 px walkable) is farthest from every ant's predicted box;
  // a direction once taken is kept while it stays as good
  const open = (x, y, ux, uy, n) => {
    for (let k = 2; k <= n; k += 2) if (warWalk(G, x + ux * k, y + uy * k) === 2) return false;
    return true;
  };
  const flee = (list, homeBias) => {
    const x = G.RealDudeX, y = G.RealDudeY;
    let best = 0, bs = -Infinity;
    for (const [ux, uy, jd] of [[0, 0, 0], ...DIR8]){
      if (jd && !open(x, y, ux, uy, 24)) continue;
      const nx = x + ux * 20, ny = y + uy * 20;
      let m = 1e9;
      for (const a of list) m = Math.min(m, reach(a, nx, ny, 10));
      let sc = Math.min(m, 120) + (jd && jd === st.fleeDir ? 6 : 0);
      sc -= homeBias * Math.max(0, Math.max(Math.abs(G.StartDudeX - nx) / 960, Math.abs(G.StartDudeY - ny) / 600) - 0.4) * 400;
      if (sc > bs){ bs = sc; best = jd; }
    }
    st.fleeDir = best;
    return jdToDirs(best);
  };
  const decide = () => {
    st.loop++;
    // a battle with no ant in it (a flight on a quiet day): no ant can be
    // killed or kill him
    if (st.loop === 30 && !G.MaxAnts && (goal === 'won' || goal === 'killed'))
      throw new NotAchieved(`${entry.game}: no ants in this battle (MaxAnts 0): ${goal} cannot happen`, {game: entry.game});
    if (st.loop === 30 && goal === 'nest' && (Math.abs(G.NestX + 10 - G.StartDudeX) > 950 || Math.abs(G.NestY + 10 - G.StartDudeY) > 590))
      throw new NotAchieved(`${entry.game}: the nest (${G.NestX},${G.NestY}) is beyond where he strands (start ${G.StartDudeX},${G.StartDudeY}): nest cannot happen`, {game: entry.game});
    if (st.loop === 30 && goal === 'nest' && G.NoNest)
      throw new NotAchieved(`${entry.game}: no nest in this battle (NoNest)`, {game: entry.game});
    if (st.loop === 30 && goal === 'shelled' && !G.GrenadeCount && !G.DynaCount)
      throw new NotAchieved(`${entry.game}: nothing to throw (no grenades, no dynamite): shelled cannot happen`, {game: entry.game});
    const x = G.RealDudeX, y = G.RealDudeY;
    const list = live();
    let dirs = 0, fire = false, note = '';
    if (st.phase === 'release'){ st.phase = null; p.inject({dirs: 0, fire: false}); return; }
    let near = 1e9;
    for (const a of list) near = Math.min(near, reach(a, x, y, 0));
    if (goal === 'killed'){
      let best = null, bd = 1e9;
      for (const a of list){ const d = reach(a, x, y, 0); if (d < bd){ bd = d; best = a; } }
      if (best) dirs = dirTo(s16(best.x) + 16 - x, s16(best.y) + 16 - y, 3);
      p.inject({dirs, fire: false}); return;
    }
    if (goal === 'shelled'){
      // dynamite (the weapon bar: fire held until it opens, one push right,
      // let go), thrown up (or down), then walk after it: it goes off 45 px
      // away after 15 loops and burns for 7, and he walks 2 px a loop
      if (!st.dyna){
        if (G.RBarOn){
          if (G.RBarXNum !== 1){ p.inject({dirs: G.RBarDly === 0 && !st.pushed ? DIRS.right : 0, fire: true}); st.pushed = G.RBarDly === 0; return; }
          st.dyna = 1; p.inject({dirs: 0, fire: false}); return;
        }
        p.inject({dirs: 0, fire: true}); return;
      }
      if (st.dyna === 1){ if (!G.RBarOn && !G.AltJFlag) st.dyna = 2; p.inject({dirs: 0, fire: false}); return; }
      const way = v % 2 ? DIRS.down : DIRS.up;
      if (!st.throws && !G.ArmCount){ st.throws++; st.phase = 'release'; p.inject({dirs: way, fire: true}); return; }
      if (G.ArmCount || G.ExpOn) dirs = way;
      p.inject({dirs, fire: false}); return;
    }
    if (goal === 'stranded'){
      // the reachable point farthest from the start (in units of the
      // limit), away from the ants
      const ang = (v % 4) * Math.PI / 2;
      dirs = follow((x0, y0) => warPath(G, x0, y0, 360, (px, py) => {
        const fx = (px - G.StartDudeX) / 960, fy = (py - G.StartDudeY) / 600;
        return Math.max(Math.abs(fx), Math.abs(fy)) + 0.2 * (fx * Math.cos(ang) + fy * Math.sin(ang));
      }));
      if (near < 40) dirs = flee(list, 0);
      p.inject({dirs, fire: false}); return;
    }
    if (goal === 'nest'){
      const tx = G.NestX + 10, ty = G.NestY + 10;
      if (Math.abs(tx - x) <= 4 && Math.abs(ty - y) <= 4) dirs = dirTo(tx - x, ty - y, 0);
      else dirs = follow((x0, y0) => warPath(G, x0, y0, Math.min(1200, Math.max(Math.abs(tx - x0), Math.abs(ty - y0)) + 80),
        (px, py) => -(Math.abs(px - tx) + Math.abs(py - ty))));
      if (near < 36 + (v % 3) * 12) dirs = flee(list, 0);
      p.inject({dirs, fire: false}); return;
    }
    // ---- won: throws that meet ants, standing still while they fly ----
    // the air strikes (WGameFlag JETSON: once the Mayor has declared war,
    // EV_ANT_WAR, LoadJets gives four): the bar (fire held), the jets
    // item, the crosshair along the top edge (a column, flying down) or
    // the left edge (a row, flying right), fire, then fire held in bursts
    // of 5 (6 in a row would open the bar again as the strike ends, the
    // same frame DrawJets gives the stick back: a bar that never closes).
    // The three jets bomb every second frame at c - 32, c, c + 32; a bomb
    // kills an ant whose top left is within 39 before / 16 after it (29 /
    // 10 down), and him within 17 x 14 of it.
    if ((G.WGameFlag & 1) && (st.jet || (G.JetCount && !G.JetsOn && !G.RBarOn && !G.AltJFlag && !G.ArmCount && near > 60))){
      const sx = G.RealSXPos, sy = G.RealSYPos, hx = x - sx, hy = y - sy;
      if (!st.jet){
        // the strike that sweeps the most ants on screen, clear of him
        // (off the corners: there it would fly diagonally)
        let best = null;
        const scr = list.map(a => [s16(a.x) - sx, s16(a.y) - sy]).filter(([ax, ay]) => ax > -40 && ax < 330 && ay > -30 && ay < 210);
        for (let c = 19; c <= 290; c += 4){
          if (hx > c - 62 && hx < c + 62) continue;
          const n = scr.filter(([ax]) => ax > c - 71 && ax < c + 48).length;
          if (!best || n > best.n) best = {kind: 'col', c, n};
        }
        for (let c = 14; c <= 177; c += 4){
          if (hy > c - 58 && hy < c + 58) continue;
          const n = scr.filter(([, ay]) => ay > c - 61 && ay < c + 42).length;
          if (!best || n > best.n) best = {kind: 'row', c, n};
        }
        if (best && best.n >= 4){
          st.jet = Object.assign(best, {phase: 'open', f: 0});
          if (DEBUG && ctx) ctx.log(`war ${st.loop}: strike ${best.kind} ${best.c} on ${best.n} ants, hero ${hx},${hy}, jets left ${G.JetCount}`);
        }
      }
      const J = st.jet;
      if (J && J.phase === 'open'){
        if (!G.RBarOn){ p.inject({dirs: 0, fire: true}); return; }
        if (G.RBarXNum !== 2){ p.inject({dirs: DIRS.right, fire: true}); return; }
        J.phase = 'pick'; p.inject({dirs: 0, fire: false}); return;
      }
      if (J && J.phase === 'pick'){
        if (G.RBarOn){ p.inject({dirs: 0, fire: false}); return; }
        if (!G.JetsOn){ st.jet = null; p.inject({dirs: 0, fire: false}); return; }
        J.phase = 'aim';
      }
      if (J && J.phase === 'aim'){
        if (J.kind === 'col' && G.WCursX < J.c - 3){ p.inject({dirs: DIRS.right, fire: false}); return; }
        if (J.kind === 'row' && G.WCursY < J.c - 3){ p.inject({dirs: DIRS.down, fire: false}); return; }
        J.phase = 'go'; p.inject({dirs: 0, fire: true}); return;          // ChoseJetDir: the edge
      }
      if (J && J.phase === 'go'){
        if (!G.JetDirChosen){ p.inject({dirs: 0, fire: false}); return; }  // let go: they fly
        J.phase = 'fly';
      }
      if (J && J.phase === 'fly'){
        if (G.JetsOn){ J.f++; p.inject({dirs: 0, fire: J.f % 6 !== 0}); return; }
        if (DEBUG && ctx) ctx.log(`war ${st.loop}: strike over, kills ${G.TotalAntsKilled - killed0}`);
        st.jet = null; st.phase = 'release'; p.inject({dirs: 0, fire: false}); return;
      }
    }
    const still = st.loop - (st.moved || 0) > 1;
    if (!G.ArmCount && (G.GrenadeCount || G.DynaCount) && still){
      const dyna = !G.GrenadeCount || G.ArmType !== 1;
      let best = null;
      for (const [ux, uy, jd] of DIR8){
        if (warWalk(G, x + 2 * ux, y + 2 * uy) === 2) continue;
        const sx = x + 2 * ux, sy = y + 2 * uy;               // he steps once as he throws
        const lx = sx + 60 * ux, ly = sy + 45 * uy;           // where it goes off
        let hits = 0, margin = 0;
        for (const a of list){
          for (const t of dyna ? [18, 19] : [18]){
            const [ax, ay] = antAt(a, t);
            const ex = lx - ax, ey = ly - ay;
            if (ex > 6 && ex < 39 && ey > 6 && ey < 29){ hits++; margin += Math.min(ex - 6, 39 - ex, ey - 6, 29 - ey); break; }
          }
        }
        if (!hits) continue;
        // not where he stands (shelled): the explosion is 60 / 45 away
        let danger = 1e9;
        for (const a of list) danger = Math.min(danger, reach(a, sx, sy, 18));
        if (danger < 24) continue;
        const sc = hits * 100 + margin + (jd === G.OldJDir ? 5 : 0);
        if (!best || sc > best.sc) best = {jd, sc, hits};
      }
      if (best && (best.hits > 1 || best.sc >= 100 + 4 + (v % 3) * 2)){
        if (DEBUG && ctx) ctx.log(`war ${st.loop}: throw ${best.jd} hits ${best.hits} score ${best.sc}`);
        st.throws++;
        st.phase = 'release';
        p.inject({dirs: jdToDirs(best.jd), fire: true});
        return;
      }
    }
    st.hold = 0;
    // stand still while it is safe (the ants come to him, into throwing
    // range); get away when an ant will be close within 10 loops
    let soon = 1e9;
    for (const a of list) soon = Math.min(soon, reach(a, x, y, 10));
    const keep = 58 + (v % 3) * 6;
    if (soon < keep || near < keep){ dirs = flee(list, 0.5); note = 'flee'; }
    else if (!list.length || near > 220){
      // nothing near: drift back toward the start
      const hx = G.StartDudeX - x, hy = G.StartDudeY - y;
      if (Math.abs(hx) > 80 || Math.abs(hy) > 60) dirs = dirTo(hx, hy, 40);
    }
    if (!note) st.fleeDir = 0;
    if (dirs) st.moved = st.loop;
    if (DEBUG && ctx && st.loop % 4 === 0) ctx.log(`war ${st.loop}: dude ${x},${y} near ${near.toFixed(0)} soon ${soon.toFixed(0)} n ${list.length} dirs ${dirs} ${note} gren ${G.GrenadeCount} dyna ${G.DynaCount} kills ${G.TotalAntsKilled - killed0}`);
    p.inject({dirs, fire: false});
  };
  p._onDude = () => { if (!entry.gone) decide(); };
  try { await drive(p, entry, () => {}, {max: 200000}); } finally { p._onDude = null; }
  const o = p.warOutcome || {};
  if (ctx) ctx.log(`war: ${st.loop} loops, ${st.throws} throws, ${(o.flags || {}).TotalAntsKilled - killed0} ants killed, AntsHere ${G.AntsHere}, to drive ${G.AntsToDrive}`);
  return o.outcome || 'unknown';
}
// the war's result, read when OutcomeText starts (the flags it clears)
function warSpy(p){
  observe(p, 'OutcomeText', () => {
    const G = p.G;
    let o = 'unknown';
    if (G.NestFlag) o = 'nest';
    else if (G.DudeStranded) o = 'stranded';
    else if (G.DudeFried) o = 'shelled';
    else if (G.DeadInTank) o = 'tank';
    else if (G.DudeDead) o = 'killed';
    else if (G.DriveEmOff || G.AllAntsDead || G.Success) o = 'won';
    if (G.PlaneFlown || G.CrashPlane || G.GoodLanding || G.PlaneStranded){
      if (G.GoodLanding) o = 'landed';
      else if (G.CrashPlane) o = G.AtAirport ? 'crash_airport' : 'crash';
      else if (G.PlaneStranded) o = 'emergency';
    }
    p.warOutcome = {outcome: o, flags: {NestFlag: G.NestFlag, DudeStranded: G.DudeStranded, DudeFried: G.DudeFried,
      DeadInTank: G.DeadInTank, DudeDead: G.DudeDead, DriveEmOff: G.DriveEmOff, AllAntsDead: G.AllAntsDead, Success: G.Success,
      GoodLanding: G.GoodLanding, CrashPlane: G.CrashPlane, PlaneStranded: G.PlaneStranded, AtAirport: G.AtAirport,
      GetRecording: G.GetRecording, TotalAntsKilled: G.TotalAntsKilled}};
  });
}

// ---- the nest (maze.js UnderGame) ----------------------------------------------------
// The hero walks 4 px across / 3 down a pass; eight probes 3 px round him
// stop him at walls (wall_at: the tile sheet's pixel colour against
// wall_colours, read here the same way). Level 1's exit (within 8 px) leads
// down to level 2; within 64 px of level 2's exit the quake starts; back at
// level 2's entry he climbs out (escaped). After 2400 passes of quake the
// nest collapses (Success 1, KillDude 2: collapsed; an ant then: 0, 2). An
// ant within 8 px kills him (ant); standing in fire 5 passes burns him
// (fire). Fire held: the flame thrower (air) toward where he faces.
const MZ = {CW: 32, CH: 27, ROWS: 39, BORDER: 40};
function mazeWall(G, x, y){
  const col = Math.trunc(x / MZ.CW), row = Math.trunc(y / MZ.CH);
  const n = col * MZ.ROWS + row + MZ.BORDER;
  if (x < 0 || y < 0 || row >= MZ.ROWS || n >= G.TMap.length) return true;
  const off = G.TileOffs[G.TMap[n] >> 1] + Math.trunc((x % MZ.CW) / 8) + (y % MZ.CH) * G.STMapW;
  const i = off * 8 + (x % 8), pix = G.STPlanes[0].pix;
  const colour = i >= 0 && i < pix.length ? pix[i] & 31 : 0;
  return !!((1 << colour) & G.wall_colours);
}
// the tile sheet's colour at map pixel (x, y) when its cell shows tile t
function mazeColour(G, x, y, t){
  const off = G.TileOffs[t] + Math.trunc((x % MZ.CW) / 8) + (y % MZ.CH) * G.STMapW;
  const i = off * 8 + (x % 8), pix = G.STPlanes[0].pix;
  return i >= 0 && i < pix.length ? pix[i] & 31 : 0;
}
const mazeCell = (x, y) => Math.trunc(x / MZ.CW) * MZ.ROWS + Math.trunc(y / MZ.CH) + MZ.BORDER;
function mazeClear(G, x, y){
  for (let i = 0; i < 8; i++) if (mazeWall(G, x + G.probe_x[i], y + G.probe_y[i])) return false;
  return true;
}
// a path of hero positions (4 / 3 px lattice from where he stands) to the
// first position goal(x, y) accepts; null if none
function mazePath(G, x0, y0, goal, max = 400000, avoid = null){
  const key = (x, y) => (x & 0xFFFF) * 65536 + (y & 0xFFFF);
  const prev = new Map([[key(x0, y0), null]]);
  const q = [[x0, y0]];
  for (let qi = 0; qi < q.length && qi < max; qi++){
    const [x, y] = q[qi];
    if (goal(x, y)){
      const pts = [];
      for (let k = key(x, y), p = [x, y]; p; ){ pts.push(p); const pr = prev.get(key(p[0], p[1])); p = pr; }
      pts.reverse(); pts.shift();
      return pts;
    }
    for (const [ux, uy] of DIR8){
      const nx = x + 4 * ux, ny = y + 3 * uy, k = key(nx, ny);
      if (prev.has(k)) continue;
      if (!mazeClear(G, nx, ny) || (avoid && avoid(nx, ny))){ prev.set(k, undefined); continue; }
      prev.set(k, [x, y]);
      q.push([nx, ny]);
    }
  }
  return null;
}
async function botMaze(p, goal, entry, v, r, ctx){
  const G = p.G;
  const st = {path: null, level: -1, plannedAt: -1e9, n: 0, quakeSeen: 0};
  const target = () => {
    const m = G.maze_num, ex = G.exit_x[m], ey = G.exit_y[m];
    if (G.MazeLevel < 2) return (x, y) => Math.abs(x - ex) <= 6 && Math.abs(y - ey) <= 6;
    if (!G.QuakeTime) return (x, y) => Math.abs(x - ex) <= 56 && Math.abs(y - ey) <= 56;
    if (goal === 'escaped') return (x, y) => Math.abs(x - G.entry_x[m]) <= 3 && Math.abs(y - (G.entry_y[m] + 10)) <= 3;
    return null;                                       // wait for the collapse
  };
  const decide = () => {
    st.n++;
    if (G.hero_state !== 0 || G.FadeInDelay){ p.inject({dirs: 0, fire: false}); return; }
    if (goal === 'ant'){ p.inject({dirs: 0, fire: false}); return; }
    // a variant starts late (stands still at the entry, 0/35/60/90 passes,
    // +120 a round beyond 4): the ants hatch at other times on the way, so
    // the retries are other races, not the same one again (v 0 as before)
    if (st.n <= [0, 35, 60, 90][v % 4] + 120 * (v >> 2)){ p.inject({dirs: 0, fire: false}); return; }
    const x = G.hero_x, y = G.hero_y;
    // collapse_then_ant: once the quake is on, no ant is burned; when the
    // nest comes down (CollapseTime), walk into the nearest
    const spare = goal === 'collapse_then_ant' && G.QuakeTime;
    if (spare && G.CollapseTime){
      let t = null, td = 1e9;
      for (let i = 0; i < 8; i++){
        if (G.ant_state[i] < 2 || G.ant_state[i] > 6) continue;
        const d = Math.abs(G.ant_x[i] - x) + Math.abs(G.ant_y[i] - y);
        if (d < td){ td = d; t = i; }
      }
      if (t !== null){
        const ax = G.ant_x[t] - x, ay = G.ant_y[t] - y;
        p.inject({dirs: jdToDirs((ax > 2 ? JD.R : ax < -2 ? JD.L : 0) | (ay > 2 ? JD.D : ay < -2 ? JD.U : 0)), fire: false});
        return;
      }
    }
    // flame an ant that comes close (not when an ant is wanted)
    let near = null, nd = 1e9;
    for (let i = 0; i < 8; i++){
      if (G.ant_state[i] < 2 || G.ant_state[i] > 3) continue;
      const d = Math.max(Math.abs(G.ant_x[i] - x), Math.abs(G.ant_y[i] - y));
      if (d < nd){ nd = d; near = i; }
    }
    if (DEBUG && ctx && (st.n % 8 === 0 || nd < 50)) ctx.log(`maze ${st.n}: hero ${x},${y} face ${G.HeroFacing} power ${G.FlamePower} held ${G.fire_held} ants ${[0,1,2,3,4,5,6,7].filter(i => G.ant_state[i]).map(i => `${i}:${G.ant_state[i]}@${G.ant_x[i] - x},${G.ant_y[i] - y}`).join(' ')}`);
    // burning ants (hit, burning, ash) still kill at a touch: keep off them
    let hot = null, hd = 1e9;
    for (let i = 0; i < 8; i++){
      if (G.ant_state[i] < 2 || G.ant_state[i] > 6) continue;
      const d = Math.max(Math.abs(G.ant_x[i] - x), Math.abs(G.ant_y[i] - y));
      if (d < hd){ hd = d; hot = i; }
    }
    if (hot !== null && hd < (spare ? 30 : 15)){
      let best = 0, bd = -1;
      for (const [ux, uy, jd] of DIR8){
        const nx = x + 4 * ux, ny = y + 3 * uy;
        if (!mazeClear(G, nx, ny)) continue;
        const d = Math.max(Math.abs(G.ant_x[hot] - nx), Math.abs(G.ant_y[hot] - ny));
        if (d > bd){ bd = d; best = jdToDirs(jd); }
      }
      st.path = null;
      p.inject({dirs: best, fire: false});
      return;
    }
    if (near !== null && nd < 64 && G.air > 0 && !spare){
      // the facing toward it (0 up, 4 right, 8 down, 12 left; 8 sectors)
      const ax = G.ant_x[near] - x, ay = G.ant_y[near] - y;
      const f = (Math.round(Math.atan2(ax, -ay) / (Math.PI / 4)) * 2 + 16) % 16;
      const fj = jdToDirs((G.dir_dx[f >> 1] > 0 ? JD.R : G.dir_dx[f >> 1] < 0 ? JD.L : 0) | (G.dir_dy[f >> 1] > 0 ? JD.D : G.dir_dy[f >> 1] < 0 ? JD.U : 0));
      // backing off: the clear step that leaves the most room
      const back = () => {
        let best = 0, bd = -1;
        for (const [ux, uy, jd] of DIR8){
          const nx = x + 4 * ux, ny = y + 3 * uy;
          if (!mazeClear(G, nx, ny)) continue;
          const d = Math.max(Math.abs(G.ant_x[near] - nx), Math.abs(G.ant_y[near] - ny));
          if (d > bd){ bd = d; best = jdToDirs(jd); }
        }
        return best;
      };
      st.path = null;
      // how far the ant is off the way he faces (in sixteenths of a turn)
      const off = Math.min((f - G.HeroFacing + 16) % 16, (G.HeroFacing - f + 16) % 16);
      const facing = G.HeroFacing === f || (off <= 1 && G.FlamePower);
      // the flame needs 4 passes of fire to burn (FlamePower > 3), and
      // reaches 24-32 px ahead: fire once it is within 46, else wait for it
      if (nd < 16) p.inject({dirs: back(), fire: false});               // too close for the flame
      else if (facing) p.inject({dirs: 0, fire: nd < 46 && G.air > 0}); // burn it as it comes
      else if (!G.FlamePower) p.inject({dirs: fj, fire: false});        // turn at once (not firing)
      else if (nd > 40) p.inject({dirs: fj, fire: true});               // turn while firing
      else p.inject({dirs: back(), fire: false});
      return;
    }
    if (goal === 'fire'){
      // set a burnable cell alight (fire held 9 passes with the nozzle's
      // tip in it: ignite) and stand in it while it burns (FireCount: the
      // pixel under him a fire colour 5 passes running)
      const burn = [...G.burnable].filter(Boolean);
      const fireAt = (px, py) => {
        const n = mazeCell(px, py), t = G.TMap[n] >> 1, k = G.burn_a.indexOf(t) >= 0 ? G.burn_a.indexOf(t) : G.burn_b.indexOf(t);
        if (k < 0 || !G.BurnState.some((b, i) => b && G.BurnCell[i] === n)) return false;
        return [G.burn_a[k], G.burn_b[k]].every(tt => (1 << mazeColour(G, px, py, tt)) & G.FireColours);
      };
      const step = () => {
        while (st.path && st.path.length && Math.abs(st.path[0][0] - x) <= 1 && Math.abs(st.path[0][1] - y) <= 1) st.path.shift();
        if (!st.path || !st.path.length) return 0;
        const [qx, qy] = st.path[0];
        return jdToDirs((qx > x ? JD.R : qx < x ? JD.L : 0) | (qy > y ? JD.D : qy < y ? JD.U : 0));
      };
      if (G.BurnState.some(b => b)){
        if (fireAt(x, y)){ st.path = null; p.inject({dirs: 0, fire: false}); return; }
        if (!st.into || st.n - st.into > 30){
          st.into = st.n;
          st.path = mazePath(G, x, y, (px, py) => fireAt(px, py), 30000);
        }
        p.inject({dirs: step(), fire: false}); return;
      }
      st.into = 0;
      // a place from which the tip, facing f, is in a burnable cell
      const tipIn = (px, py, f) => burn.includes(G.TMap[mazeCell(px + G.nozzle_x[f], py + G.nozzle_y[f])] >> 1);
      const ff = [4, 12, 8, 0];
      const fNow = ff.find(f => f === G.HeroFacing && tipIn(x, y, f));
      if (fNow !== undefined){ st.path = null; p.inject({dirs: 0, fire: true}); return; }
      if (!st.path || !st.path.length || st.n - st.plannedAt > 200){
        st.plannedAt = st.n;
        st.path = mazePath(G, x, y, (px, py) => ff.some(f => tipIn(px, py, f)), 200000);
        st.face = null;
      }
      if (st.path && st.path.length){ p.inject({dirs: step(), fire: false}); return; }
      // there: face the way whose tip is in it (a push turns him at once)
      const f = ff.find(f => tipIn(x, y, f));
      if (f !== undefined && G.HeroFacing !== f){
        p.inject({dirs: jdToDirs({4: JD.R, 12: JD.L, 8: JD.D, 0: JD.U}[f]), fire: false}); return;
      }
      p.inject({dirs: 0, fire: false}); st.path = null; return;
    }
    if (G.MazeLevel !== st.level){ st.level = G.MazeLevel; st.path = null; }
    const tg = target();
    if (!tg){ p.inject({dirs: 0, fire: false}); return; }
    if (G.QuakeTime && !st.quakeSeen){ st.quakeSeen = 1; st.path = null; }
    if (!st.path || !st.path.length || st.n - st.plannedAt > 120 ||
        Math.abs(st.path[0][0] - x) > 8 || Math.abs(st.path[0][1] - y) > 6){
      const avoid = (ax, ay) => {
        for (let i = 0; i < 8; i++)
          if (G.ant_state[i] >= 4 && G.ant_state[i] <= 6 && Math.abs(G.ant_x[i] - ax) < 14 && Math.abs(G.ant_y[i] - ay) < 14) return true;
        return false;
      };
      st.path = mazePath(G, x, y, tg, 400000, avoid) || mazePath(G, x, y, tg);
      st.plannedAt = st.n;
      if (ctx) ctx.log(`maze: level ${G.MazeLevel} quake ${G.QuakeTime} at ${x},${y}: path ${st.path ? st.path.length : 'none'}`);
    }
    if (!st.path || !st.path.length){ p.inject({dirs: 0, fire: false}); return; }
    while (st.path.length && Math.abs(st.path[0][0] - x) <= 1 && Math.abs(st.path[0][1] - y) <= 1) st.path.shift();
    if (!st.path.length){ p.inject({dirs: 0, fire: false}); return; }
    const [tx, ty] = st.path[0];
    p.inject({dirs: jdToDirs((tx > x ? JD.R : tx < x ? JD.L : 0) | (ty > y ? JD.D : ty < y ? JD.U : 0)), fire: false});
  };
  // one decision a pass: the pass reads the stick once (C.ReadJoystick in
  // UnderGame's loop); deciding every frame is the same input held
  await drive(p, entry, decide, {max: 400000});
  if (ctx) ctx.log(`maze: over, Success ${G.Success} KillDude ${G.KillDude} level ${G.MazeLevel} quake ${G.QuakeTime} air ${G.air}`);
  const out = {'1,0': 'escaped', '1,2': 'collapsed', '0,2': 'collapse_then_ant', '0,1': 'fire', '0,0': 'ant'}[`${G.Success},${G.KillDude}`];
  return out || `Success ${G.Success} KillDude ${G.KillDude}`;
}

// ---- the hospital escape (hosp.js HospGame) -------------------------------------------
// He wakes in a bed on floor 2: fire gets him up. He walks 3 px across /
// 2 down a pass; WallPush keeps him off pixels in the wall pens (eight
// probes 5 / 4 px round him on the drawn view), read here from the floor's
// tiles the way BlitBackTiles draws them (a door's rectangle opens when he
// comes near: passable). Floor 2's stairs (y 200..240, x 428..456) lead to
// floor 1, whose bottom (y > 440, past the desk nurses) is the way out
// (escaped). Leaving his room sounds the alarm; staff within 24 px add up
// (orderly 1, doctor 2, nurse 3): 2 or more for 32 passes and they jab
// him (caught).
const HOSP_WALL_MASK = 0xFFFF83FF | 0;
function hospPen(G, x, y){
  const cx = x + 48, cy = y + 40;
  if (cx < 0 || cy < 0) return 0;
  const n = Math.floor(cx / 48) * G.TMapH + Math.floor(cy / 40);
  if (n >= G.TMap.length) return 0;
  const off = G.TileOffs[G.TMap[n] >> 1] + (cy % 40) * G.STMapW;
  const i = off * 8 + (cx % 48), pix = G.STPlanes[0].pix;
  return i >= 0 && i < pix.length ? pix[i] & 31 : 0;
}
// a door's shape (DrawDoors blits it, the door swung open, while he is
// near it) over the tiles: planned as if open
function hospDoorPen(G, x, y){
  for (let i = 0; i < G.door_count[G.CurrFloor]; i++){
    const k = G.DoorKind[i], b = G.DoorShapes[k];
    if (k === 5 || !b) continue;                             // the lift's door
    if (i < 3 && G.hero_state === 1) continue;               // SLOWDOORS: not opened rolling
    const dx = x - G.DoorX[i], dy = y - G.DoorY[i];
    if (dx < 0 || dy < 0 || dx >= b.w || dy >= b.h) continue;
    const j = dy * b.w + dx;
    if (b.mask ? b.mask[j] : b.pix[j]) return b.pix[j] & 31;
  }
  return -1;
}
function hospClear(G, x, y){
  const r = G.hero_state === 1 ? 5 : 4;                      // WallPush's distance: 5 in the chair
  for (let d = 0; d < 8; d++){
    const px = x + (r + 1) * G.chase_px[d], py = y + r * G.chase_py[d];
    let pen = hospDoorPen(G, px, py);
    if (pen < 0) pen = hospPen(G, px, py);
    if ((1 << pen) & HOSP_WALL_MASK) return false;
  }
  return true;
}
function hospPath(G, x0, y0, goal, avoid, max = 300000){
  const key = (x, y) => (x & 0xFFFF) * 65536 + (y & 0xFFFF);
  const prev = new Map([[key(x0, y0), null]]);
  const q = [[x0, y0]];
  for (let qi = 0; qi < q.length && qi < max; qi++){
    const [x, y] = q[qi];
    if (goal(x, y)){
      const pts = [];
      for (let pt = [x, y]; pt; pt = prev.get(key(pt[0], pt[1]))) pts.push(pt);
      pts.reverse(); pts.shift();
      return pts;
    }
    for (const [ux, uy] of DIR8){
      const nx = x + 3 * ux, ny = y + 2 * uy, k = key(nx, ny);
      if (prev.has(k)) continue;
      if (!hospClear(G, nx, ny) || (avoid && avoid(nx, ny))){ prev.set(k, undefined); continue; }
      prev.set(k, [x, y]);
      q.push([nx, ny]);
    }
  }
  return null;
}
// Dijkstra on the same lattice (aligned on where he stands) over the whole
// floor (TMapW x TMapH tiles of 48 x 40), with the walls cached per floor
// and alignment and a cost per position from cost(x, y) (Infinity: not)
function hospPlan(G, x0, y0, goal, cost, cache, score = null){
  const W = Math.ceil((G.TMap.length / G.TMapH) * 48 / 3) + 2, H = Math.ceil(G.TMapH * 40 / 2) + 2;
  const ax = ((x0 % 3) + 3) % 3, ay = ((y0 % 2) + 2) % 2;
  const ck = `${G.CurrFloor}:${ax}:${ay}:${G.hero_state === 1 ? 'roll' : 'walk'}`;
  const walls = cache[ck] || (cache[ck] = new Uint8Array(W * H));
  const gx0 = (x0 - ax) / 3, gy0 = (y0 - ay) / 2;
  const N = W * H, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  // the staff's cost, once per plan: up close 400, near 60, within 48 10,
  // round where they go 15, in line with a strolling one (3 tiles) 3
  const pen = new Float32Array(N);
  const area = (cx, cy, r, v) => {
    const gxa = Math.max(0, Math.floor((cx - r - ax) / 3)), gxb = Math.min(W - 1, Math.ceil((cx + r - ax) / 3));
    const gya = Math.max(0, Math.floor((cy - r - ay) / 2)), gyb = Math.min(H - 1, Math.ceil((cy + r - ay) / 2));
    for (let gy = gya; gy <= gyb; gy++) for (let gx = gxa; gx <= gxb; gx++){
      const x = gx * 3 + ax, y = gy * 2 + ay;
      if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) < r) pen[gy * W + gx] += v;
    }
  };
  for (const m of cost.staff || []){
    area(m.x, m.y, 16, 330); area(m.x, m.y, 30, 50); area(m.x, m.y, 48, 10); area(m.gx, m.gy, 30, 15);
    if (m.stroll){
      const tx = Math.floor(m.x / 48), ty = Math.floor(m.y / 40);
      area(tx * 48 + 24, ty * 40 + 20, 0, 0);
      for (let gy = 0; gy < H; gy++) for (let gx = 0; gx < W; gx++){
        const x = gx * 3 + ax, y = gy * 2 + ay, cx = Math.floor(x / 48), cy = Math.floor(y / 40);
        if ((cy === ty && Math.abs(cx - tx) <= 3) || (cx === tx && Math.abs(cy - ty) <= 3)) pen[gy * W + gx] += 3;
      }
    }
  }
  const heap = [];
  const push = (d, id) => { heap.push([d, id]); let i = heap.length - 1; while (i){ const j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length){ heap[0] = last; let i = 0; for (;;){ const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
  if (gx0 < 0 || gy0 < 0 || gx0 >= W || gy0 >= H) return null;
  const s0 = gy0 * W + gx0;
  dist[s0] = 0; push(0, s0);
  const back = id => {
    const pts = [];
    for (let k = id; k !== s0 && k >= 0; k = prev[k]){ const kx = k % W; pts.push([kx * 3 + ax, ((k - kx) / W) * 2 + ay]); }
    return pts.reverse();
  };
  let best = -1, bestScore = Infinity;
  while (heap.length){
    const [d, id] = pop();
    if (d > dist[id]) continue;
    const gx = id % W, gy = (id - gx) / W, x = gx * 3 + ax, y = gy * 2 + ay;
    if (goal(x, y)) return back(id);
    if (score){ const sc = score(x, y); if (sc < bestScore){ bestScore = sc; best = id; } }
    for (const [ux, uy] of DIR8){
      const nx = gx + ux, ny = gy + uy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nid = ny * W + nx;
      if (!walls[nid]) walls[nid] = hospClear(G, nx * 3 + ax, ny * 2 + ay) && (!(ux || uy) || hospClear(G, gx * 3 + ax + 2 * ux, gy * 2 + ay + uy)) ? 1 : 2;
      if (walls[nid] === 2) continue;
      if (cost.block(nx * 3 + ax, ny * 2 + ay)) continue;
      const c = pen[nid];
      const nd = d + (ux && uy ? 1.2 : 1) + c;
      if (nd < dist[nid]){ dist[nid] = nd; prev[nid] = id; push(nd, nid); }
    }
  }
  return best >= 0 ? Object.assign(back(best), {partial: true}) : null;
}
async function botEscape(p, goal, entry, v, r, ctx){
  const G = p.G;
  const st = {n: 0, path: null, plannedAt: -1e9, floor: -1, up: 0};
  const STAIRS = {y0: 200, y1: 240, mid: 0x1AC, lx0: 0x180, lx1: 0x1C8}, EXIT_Y = 0x1B8;
  const decide = () => {
    // one decision a pass (the pass reads the stick once)
    if (p.reads === st.reads) return;
    st.reads = p.reads;
    st.n++;
    const x = G.hero_x, y = G.hero_y;
    if (G.FadeInDelay || G.NewFloor !== G.CurrFloor){ p.inject({dirs: 0, fire: false}); return; }
    // out of bed (or from under/behind whatever he hid in): a press
    if ([2, 3, 6].includes(G.hero_state)){ st.up++; p.inject({dirs: 0, fire: st.up % 4 < 2}); return; }
    if (G.hero_state !== 0 && G.hero_state !== 1){ p.inject({dirs: 0, fire: false}); return; }
    let goalFn;
    if (goal === 'caught'){
      // to the nearest member of the staff, and stay with them
      let best = null, bd = 1e9;
      for (let i = 0; i < 12; i++){
        if (!G.MedX[i]) continue;
        const d = Math.abs(G.MedX[i] - x) + Math.abs(G.MedY[i] - y);
        if (d < bd){ bd = d; best = i; }
      }
      if (best === null){ p.inject({dirs: 0, fire: false}); return; }
      const mx = G.MedX[best], my = G.MedY[best];
      if (bd < 10){ p.inject({dirs: 0, fire: false}); return; }
      goalFn = (px, py) => Math.abs(px - mx) < 6 && Math.abs(py - my) < 6;
    } else if (G.CurrFloor === 2 && G.hero_state === 0 && G.WheelX[0] > 0 && !st.noChair && (v % 2 === 0)){
      // the wheelchair first: rolling (4 / 3 px a pass) outruns the staff (2)
      const wx = G.WheelX[0], wy = G.WheelY[0];
      goalFn = (px, py) => Math.abs(px - wx) <= 9 && Math.abs(py - wy) <= 9;
      if (st.chairSince === undefined) st.chairSince = st.n;
      if (st.n - st.chairSince > 400) st.noChair = 1;
    } else if (G.CurrFloor === 2) goalFn = (px, py) => py > STAIRS.y0 + 4 && py < STAIRS.y1 - 4 && px > STAIRS.mid + 4 && px < STAIRS.lx1 - 4;
    else {
      // floor 1: the way out is between the desk nurses (x 328, 384); with
      // the alarm on, they chase whoever comes past the desk line (y 400):
      // wait above it in the middle, then go straight down
      const mid = (0x148 + 0x180) >> 1, stageY = 0x190 - 6;
      if (!st.dash && Math.abs(x - mid) <= 3 && Math.abs(y - stageY) <= 3){ st.dash = 1; st.path = null; }
      if (st.dash) goalFn = (px, py) => py > EXIT_Y + 2;
      else goalFn = (px, py) => Math.abs(px - mid) <= 2 && Math.abs(py - stageY) <= 2;
    }
    // staff to keep away from (not when caught is wanted); floor 1's way
    // up (stairs, lift) is not taken
    const avoid = (px, py) => {
      if (G.CurrFloor === 1 && ((py > STAIRS.y0 && py < STAIRS.y1 && px > STAIRS.lx0 && px < STAIRS.mid) ||
          (px > STAIRS.lx0 && px < STAIRS.lx1 && py >= 0x118 && py < 0x140))) return true;
      if (goal === 'caught' || st.dash) return false;
      for (let i = 0; i < 12; i++)
        if (G.MedX[i] && Math.abs(G.MedX[i] - px) < 26 && Math.abs(G.MedY[i] - py) < 26 && !(Math.abs(G.MedX[i] - x) < 26 && Math.abs(G.MedY[i] - y) < 26)) return true;
      return false;
    };
    if (G.CurrFloor !== st.floor || G.hero_state !== st.state){ st.floor = G.CurrFloor; st.state = G.hero_state; st.path = null; st.plannedAt = -1e9; }
    // the cost of a place: the way up on floor 1 is never taken; staff
    // close by (or where they are going) cost, the more the closer; so
    // does being in line with a strolling one (that is how they spot him)
    const cost = {
      block: (px, py) => {
        if (G.CurrFloor === 1 && ((py > STAIRS.y0 && py < STAIRS.y1 && px > STAIRS.lx0 && px < STAIRS.mid) ||
            (px > STAIRS.lx0 && px < STAIRS.lx1 && py >= 0x118 && py < 0x140))) return true;
        // floor 1: the desk's side (x 240..432, y >= 400) only for the dash
        return goal !== 'caught' && !st.dash && G.CurrFloor === 1 && px >= 0xF0 && px <= 0x1B0 && py >= 0x190;
      },
      staff: goal === 'caught' || st.dash ? [] : [...Array(12).keys()].filter(i => G.MedX[i])
        .map(i => ({x: G.MedX[i], y: G.MedY[i], gx: G.MedGoalX[i], gy: G.MedGoalY[i], stroll: G.MedState[i] === 0})),
    };
    // keep the way taken (re-planning as the staff move makes him dither)
    // unless its next steps come close to someone, or he is off it
    const threatened = st.path && st.path.slice(0, 12).some(([qx, qy]) => cost.staff.some(m => Math.max(Math.abs(m.x - qx), Math.abs(m.y - qy)) < 26));
    if (st.n - st.plannedAt > (goal === 'caught' ? 20 : 60) || (threatened && st.n - st.plannedAt > 3) || (st.path && st.path.length &&
        (Math.abs(st.path[0][0] - x) > 6 || Math.abs(st.path[0][1] - y) > 4)) || (st.path && !st.path.length) || (!st.path && st.n - st.plannedAt > 10)){
      // rolling, the doors next to the stairs do not open: as close as he
      // can roll, then off the chair (fire) and on foot
      const sc = G.hero_state === 1 && G.CurrFloor === 2 ? (px, py) => Math.abs(px - 442) + Math.abs(py - 220) : null;
      st.path = hospPlan(G, x, y, goalFn, cost, st.cache || (st.cache = {}), sc);
      // floor 1: the stage above the desk line is reached only from the
      // west, along the desk's side: if the side rule leaves no way, plan without it
      if (!st.path && goal !== 'caught' && G.CurrFloor === 1 && !st.dash)
        st.path = hospPlan(G, x, y, goalFn, Object.assign({}, cost, {block: (px, py) => (py > STAIRS.y0 && py < STAIRS.y1 && px > STAIRS.lx0 && px < STAIRS.mid) || (px > STAIRS.lx0 && px < STAIRS.lx1 && py >= 0x118 && py < 0x140)}), st.cache, sc);
      st.plannedAt = st.n;
      if (DEBUG && ctx) ctx.log(`hosp ${st.n}: floor ${G.CurrFloor} state ${G.hero_state} hero ${x},${y} next ${st.path && st.path[0]} alarm ${G.Alarm} caught ${G.CaughtTime} near ${G.MedsNear} dash ${st.dash} path ${st.path ? st.path.length + " " + JSON.stringify(st.path.filter((q, i) => i % 6 === 0)) : "none"}`);
    }
    if (!st.path){ p.inject({dirs: 0, fire: false}); return; }
    while (st.path.length && Math.abs(st.path[0][0] - x) <= 1 && Math.abs(st.path[0][1] - y) <= 1) st.path.shift();
    if (!st.path.length){
      // the end of a partial way in the chair: get off it
      if (st.path.partial && G.hero_state === 1){ st.off = (st.off || 0) + 1; p.inject({dirs: 0, fire: st.off % 4 < 2}); return; }
      p.inject({dirs: 0, fire: false}); return;
    }
    const [tx, ty] = st.path[0];
    const dirs = jdToDirs((tx > x ? JD.R : tx < x ? JD.L : 0) | (ty > y ? JD.D : ty < y ? JD.U : 0));
    if (DEBUG && ctx && st.lastPos === `${x},${y}` && dirs) ctx.log(`hosp ${st.n}: stuck at ${x},${y} dirs ${dirs} WJX ${G.WJX} WJY ${G.WJY} push ${G.PushX},${G.PushY} slow ${G.DoorSlow} speed ${G.HeroSpeedX},${G.HeroSpeedY} caughtT ${G.CaughtTime} room ${G.HeroRoom} probes ${[...Array(8).keys()].map(d => { const px = x + G.WJX * 3 + 5 * G.chase_px[d], py = y + G.WJY * 2 + 4 * G.chase_py[d]; const D = G.DPlanes; return hospPen(G, px, py) + '/' + (D.pix[(py - G.cam_y) * D.w + px - G.cam_x] & 31); }).join(' ')} meds ${[...Array(12).keys()].filter(i => Math.abs(G.MedX[i] - x) < 30 && Math.abs(G.MedY[i] - y) < 30).map(i => `${i}:${G.MedX[i] - x},${G.MedY[i] - y}`).join(' ')}`);
    st.lastPos = `${x},${y}`;
    p.inject({dirs, fire: false});
  };
  await drive(p, entry, decide, {max: 60000});
  if (ctx) ctx.log(`hosp: over, Success ${G.Success} maze_over ${G.maze_over} floor ${G.CurrFloor} hero ${G.hero_x},${G.hero_y}`);
  return G.Success ? 'escaped' : 'caught';
}

// ---- the flight (WGame(6): plane.js, on foot as the war) ----------------------------
// On foot (won/killed/shelled/stranded) it is the war's bot. The plane is
// parked by the hangar: walking into it boards it. Up opens the throttle
// (after 16 passes a step of speed; above 4 it climbs), down closes it,
// left/right turn the heading one step per new push; a fire release at
// rest gets out: at the airport after the throttle was ever opened, a good
// landing (landed; GetRecording: ants were on screen, the second half);
// out of fuel elsewhere, stranded (emergency). Low (ShadOff <= 5) and at
// speed >= 2, a wall or block under the plane wrecks it: in the airport's
// box crash_airport, else crash. Fuel burns with altitude (189 units).
const AIRPORT = {x1: 11210, x2: 11850, y1: 5190, y2: 5990};
const atAirport = (x, y) => x > AIRPORT.x1 && x < AIRPORT.x2 && y > AIRPORT.y1 && y < AIRPORT.y2;
// the plane's terrain rule (wterrain.js CheckPObs): 2 wrecks it (a wall or
// a block, at speed), 1 rough (slows it on the ground), 0 clear
function planeTerrain(G, x, y){
  const d = warObs(G, x, y);
  if (!d) return 0;
  const k = (d & 0x7F) << 24 >> 24;
  if (k === 4 || k === 1) return 2;
  return k > 2 ? 0 : 1;
}
// the heading (0..7, DirTab order: right, right-down, down, ...) nearest to (dx, dy)
const headingTo = (dx, dy) => ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
const HEAD = h => { const d = [1, 5, 4, 6, 2, 10, 8, 9][h]; return [d & 1 ? 1 : d & 2 ? -1 : 0, d & 4 ? 1 : d & 8 ? -1 : 0]; };
// the plane's four terrain probes (plane.js PXTab1-4 / PYTab1-4 by its
// sprite, PlaneOff) for heading h, from its corner
const PLANE_OFF = [2, 4, 1, 5, 3, 7, 0, 6];
function planeProbes(G, h){
  const o = PLANE_OFF[h];
  return [[G.PXTab1[o], G.PYTab1[o]], [G.PXTab2[o], G.PYTab2[o]], [G.PXTab3[o], G.PYTab3[o]], [G.PXTab4[o], G.PYTab4[o]]];
}
// along heading h from the plane's corner (x, y): the clear run (px)
// before its probes meet a wreck, where, and the first rough
function planeRun(G, x, y, h, max = 1600){
  const [ux, uy] = HEAD(h), pr = planeProbes(G, h);
  let rough = 0;
  for (let k = 0; k < max; k += 2){
    for (const [dx, dy] of pr){
      const tx = x + ux * k + dx, ty = y + uy * k + dy;
      const t = planeTerrain(G, tx, ty);
      if (t === 2) return {run: k, wx: tx, wy: ty, rough};
      if (t === 1 && !rough) rough = k || 1;
    }
  }
  return {run: max, wx: null, wy: null, rough};
}
// a taxi path for the plane (its corner at (x, y); 30 x 23 px clear of
// wrecks), 4 px grid, 8 directions, to the cell goal() scores best
function planePath(G, x0, y0, r, goal){
  const S = 4, N = Math.floor(r / S) * 2 + 1, c0 = Math.floor(r / S);
  const prev = new Int32Array(N * N).fill(-1), seen = new Uint8Array(N * N);
  const probes = [...Array(8).keys()].map(h => planeProbes(G, h));
  const free = (x, y, h) => probes[h].every(([dx, dy]) => planeTerrain(G, x + dx, y + dy) !== 2);
  const q = [c0 * N + c0];
  seen[c0 * N + c0] = 1;
  let best = -1, bs = -Infinity;
  for (let qi = 0; qi < q.length; qi++){
    const id = q[qi], cx = id % N, cy = Math.floor(id / N), x = x0 + (cx - c0) * S, y = y0 + (cy - c0) * S;
    const sc = goal(x, y);
    if (sc != null && sc > bs){ bs = sc; best = id; }
    for (const [ux, uy] of DIR8){
      const nx = cx + ux, ny = cy + uy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const nid = ny * N + nx;
      if (seen[nid]) continue;
      seen[nid] = 1;
      if (!free(x0 + (nx - c0) * S, y0 + (ny - c0) * S, headingTo(ux, uy))) continue;
      prev[nid] = id; q.push(nid);
    }
  }
  if (best < 0) return null;
  const pts = [];
  for (let id = best; id >= 0 && id !== c0 * N + c0; id = prev[id]) pts.push([x0 + (id % N - c0) * S, y0 + (Math.floor(id / N) - c0) * S]);
  return pts.reverse();
}
async function botFlight(p, goal, entry, v, r, ctx){
  const G = p.G;
  if (['won', 'killed', 'shelled', 'stranded'].includes(goal)) return botWar(p, goal, entry, v, r, ctx);
  const st = {loop: 0, phase: 'walk', tap: 0, out: 0, turnAt: 0};
  p.warOutcome = null; p.walkMinutesSeen = null;       // this flight's own result only
  const log = m => { if (ctx) ctx.log(`flight ${st.loop}: ${m}`); };
  const turnStep = want => {
    const d = (want - G.PDirCnt + 8) % 8;
    if (!d) return 0;
    st.tap++;
    return st.tap % 2 ? (d <= 4 ? DIRS.right : DIRS.left) : 0;
  };
  const decide = () => {
    st.loop++;
    const x = G.RealDudeX, y = G.RealDudeY;
    if (!G.PlaneFlag){
      if (st.phase !== 'walk'){ p.inject({dirs: 0, fire: false}); return; }
      const px = G.WaitPX * 16 + G.WaitPXX + 11, py = G.WaitPY * 10 + G.WaitPYY + 11;
      const ex = px - x, ey = py - y;
      p.inject({dirs: jdToDirs((ex > 2 ? JD.R : ex < -2 ? JD.L : 0) | (ey > 2 ? JD.D : ey < -2 ? JD.U : 0)), fire: false});
      return;
    }
    const moving = G.PlaneMove, speed = Math.max(G.SXSpeed, G.SYSpeed), alt = G.ShadOff;
    if (`${x},${y}` !== st.pos){ st.pos = `${x},${y}`; st.posAt = st.loop; }
    else if (st.loop - st.posAt > 400 && st.phase !== 'out') throw new NotAchieved(`flight: the plane has not moved for 400 passes (${st.phase} at ${x},${y})`, {game: 'flight'});
    if (DEBUG && st.loop % 5 === 0) log(`${st.phase} at ${x},${y} heading ${G.PDirCnt} speed ${G.SXSpeed},${G.SYSpeed} alt ${alt} crash ${G.CrashPlane} fuel ${G.PFuel} ahead ${planeRun(G, x, y, G.PDirCnt, 200).run}`);
    // the recording needs ants in view (ants.c sets GetRecording while their
    // hum plays): on a day with none (MaxAnts 0) it cannot happen
    if (st.loop === 30 && goal === 'landed' && r && r.next === 'recording' && !G.MaxAnts)
      throw new NotAchieved(`flight: no ants on this day (MaxAnts 0, DDay ${G.DDay}): recording cannot happen`, {game: 'flight'});
    if (st.phase === 'walk' && !st.seated){ st.seated = st.loop; }
    if (st.phase === 'walk' && st.loop - st.seated < 3){ p.inject({dirs: 0, fire: false}); return; }   // RealDude follows the VBI
    if (st.phase === 'walk'){
      // a runway: a place and heading with a clear run (no wreck, no rough)
      // of 400 px (the take-off roll; for a crash at the airport: a wreck
      // inside the box after a run of 40 px or more), the nearest by taxi
      // the run each goal needs (take-off ~250 px, up to 3 and down again
      // ~60, the roll out ~250): landed 800 clear (it may stop outside the
      // box: it then taxis back in); a crash: the wreck 330..520 px ahead,
      // in the airport's box or outside it; emergency 400 (then up high)
      const ok = q => {
        if (q.rough) return false;
        if (goal === 'emergency') return q.run >= 400;
        return q.run >= 800;
      };
      const cand = [];
      for (let yy = y - 300; yy <= y + 300; yy += 12) for (let xx = x - 300; xx <= x + 300; xx += 12) for (let h = 0; h < 8; h++){
        const q = planeRun(G, xx, yy, h, goal === 'emergency' ? 400 : 800);
        if (!ok(q)) continue;
        // a lead-in of 40 px behind it, clear, so it arrives on the heading
        const [ux, uy] = HEAD(h), lx = xx - ux * 40, ly = yy - uy * 40;
        if (planeRun(G, lx, ly, h, 40).run < 40) continue;
        if (st.bad && st.bad.has(`${lx},${ly},${h}`)) continue;
        cand.push({x: lx, y: ly, sx: xx, sy: yy, h, run: q.run, wx: q.wx, wy: q.wy});
      }
      const key = (a, b) => `${a},${b}`, cset = new Map();
      for (const c of cand){ const k = key(x + Math.round((c.x - x) / 12) * 12, y + Math.round((c.y - y) / 12) * 12); if (!cset.has(k)) cset.set(k, c); }
      const path = planePath(G, x, y, 320, (px, py) => {
        const c = cset.get(key(x + Math.round((px - x) / 12) * 12, y + Math.round((py - y) / 12) * 12));
        return c && Math.abs(px - c.x) < 4 && Math.abs(py - c.y) < 4 ? -Math.abs(px - x) - Math.abs(py - y) : null;
      });
      const end = path && path.length ? path[path.length - 1] : [x, y];
      const c = cset.get(key(x + Math.round((end[0] - x) / 12) * 12, y + Math.round((end[1] - y) / 12) * 12)) || cand[v % Math.max(1, cand.length)];
      if (!c){ log('no runway'); st.phase = 'stuck'; p.inject({dirs: 0, fire: false}); return; }
      st.h = c.h; st.cx = c.x; st.cy = c.y; st.path = path || []; st.phase = st.path.length ? 'roll' : 'turn';
      log(`seated at ${x},${y}; runway at ${c.x},${c.y} heading ${c.h} run ${c.run}${c.wx !== undefined && c.wx !== null ? ' wreck ' + c.wx + ',' + c.wy : ''}; taxi ${st.path.length} steps`);
    }
    if ((st.phase === 'roll' || st.phase === 'turn') && st.loop - st.posAt > 60){
      // bumped into something: plan again from here, another runway
      (st.bad = st.bad || new Set()).add(`${st.cx},${st.cy},${st.h}`);
      st.phase = 'walk'; st.seated = st.loop - 3; st.posAt = st.loop;
    }
    if (st.phase === 'roll'){
      // taxi at speed 1 along the path, the heading toward a point ahead
      while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 3 && Math.abs(st.path[0][1] - y) <= 3) st.path.shift();
      const [tx, ty] = st.path[Math.min(3, st.path.length - 1)];
      if (st.path.length <= 1 && Math.abs(tx - x) <= 4 && Math.abs(ty - y) <= 4){ st.phase = 'turn'; }
      else {
        const t = turnStep(headingTo(tx - x, ty - y));
        p.inject({dirs: t | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return;
      }
    }
    if (st.phase === 'turn'){
      // on the lead-in: turn to the runway's heading while creeping (a turn
      // needs it to move)
      if (G.PDirCnt === st.h) st.phase = 'takeoff';
      else { p.inject({dirs: turnStep(st.h) | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return; }
    }
    if (st.phase === 'taxi'){
      // speed 2..4 on the ground (no climb) into the wreck
      p.inject({dirs: speed < 3 ? DIRS.up : speed > 3 ? DIRS.down : 0, fire: false}); return;
    }
    if (st.phase === 'takeoff'){
      // up until it has flown (higher than 2); emergency: up high
      const want = goal === 'emergency' ? 24 : 3;
      if (alt >= want){ st.phase = goal === 'emergency' ? 'cruise' : goal === 'landed' ? 'land' : 'skim'; st.t0 = st.loop; log(`up at ${alt}, speed ${speed}, at ${x},${y}`); }
      else { p.inject({dirs: DIRS.up, fire: false}); return; }
    }
    if (st.phase === 'land'){
      // down straight ahead (a crash: into the wreck at the end of the run)
      if (!moving && !speed && alt <= 1){
        log(`down at ${x},${y} (airport ${atAirport(x, y)})`);
        st.phase = goal === 'landed' && !atAirport(x, y) ? 'home' : goal === 'landed' ? 'out' : 'walk';
        if (st.phase === 'walk'){ st.seated = st.loop - 3; st.posAt = st.loop; }     // no wreck: again
        st.path = null;
      } else { p.inject({dirs: DIRS.down, fire: false}); return; }
    }
    if (st.phase === 'skim'){
      // a crash: hold it low (4: the terrain probes work up to 5) and fast,
      // toward the airport's middle (crash_airport) or away from it (crash);
      // the first wall or block under it wrecks it
      const cx = (AIRPORT.x1 + AIRPORT.x2) / 2 + (v % 2 ? 120 : -120), cy = (AIRPORT.y1 + AIRPORT.y2) / 2;
      const h = goal === 'crash_airport' ? headingTo(cx - x, cy - y) : headingTo(x - cx, y - cy);
      let dirs = turnStep(h);
      if (alt < 4) dirs |= DIRS.up;
      else if (alt > 4) dirs |= DIRS.down;
      if (!moving && !speed){ st.phase = 'walk'; st.seated = st.loop - 3; st.posAt = st.loop; }
      p.inject({dirs, fire: false}); return;
    }
    if (st.phase === 'home'){
      // landed outside the airport's box: taxi back in (speed 1), stop
      if (atAirport(x, y) && Math.abs(x - (AIRPORT.x1 + AIRPORT.x2) / 2) < 260 && Math.abs(y - (AIRPORT.y1 + AIRPORT.y2) / 2) < 330){
        if (!moving && !speed){ st.phase = 'out'; }
        else { p.inject({dirs: DIRS.down, fire: false}); return; }
      } else {
        if (!st.path) st.path = planePath(G, x, y, 600, (px, py) => -(Math.abs(px - 11530) + Math.abs(py - 5590))) || [];
        while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 3 && Math.abs(st.path[0][1] - y) <= 3) st.path.shift();
        const [tx, ty] = st.path.length ? st.path[Math.min(3, st.path.length - 1)] : [11530, 5590];
        p.inject({dirs: turnStep(headingTo(tx - x, ty - y)) | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return;
      }
    }
    if (st.phase === 'cruise'){
      // emergency: circle high, away from the airport, until the fuel is
      // gone; it comes down by itself (PlaneCrash); out at rest
      if (!G.PFuel || G.PlaneCrash){
        if (!moving && !speed && alt <= 1){ st.phase = 'out'; log(`down without fuel at ${x},${y}`); }
        else { p.inject({dirs: 0, fire: false}); return; }
      } else if (G.PFuel < 25){
        // the last of the fuel: straight along the longest clear way
        if (st.final === undefined){
          const runs = [...Array(8).keys()].map(h => Object.assign({h}, planeRun(G, x, y, h, 1200)));
          st.final = runs.sort((a, b) => b.run - a.run)[0].h;
          log(`fuel ${G.PFuel}: final heading ${st.final} (run ${runs[0].run}) at ${x},${y}`);
        }
        p.inject({dirs: turnStep(st.final), fire: false}); return;
      } else {
        let dirs = speed < 10 ? DIRS.up : 0;
        if (st.loop - st.t0 > 40 && st.loop - st.turnAt > 90 + 30 * (v % 3)){ st.turnAt = st.loop; st.turning = 2; }
        if (st.turning){ st.turning--; if (st.turning === 1) dirs |= v % 2 ? DIRS.left : DIRS.right; }
        p.inject({dirs, fire: false}); return;
      }
    }
    if (st.phase === 'out'){ st.out++; p.inject({dirs: 0, fire: st.out % 6 < 3}); return; }
    p.inject({dirs: 0, fire: false});
  };
  p._onDude = () => { if (!entry.gone && !G.PlaneFlag) decide(); };
  observeOnce(p, 'PlaneShadow', () => { if (p._onPlane) p._onPlane(); });
  p._onPlane = () => { if (!entry.gone) decide(); };
  try { await drive(p, entry, () => {}, {max: 300000}); } finally { p._onDude = null; p._onPlane = null; }
  const o = p.warOutcome || {};
  const f = o.flags || {};
  if (ctx) ctx.log(`flight: ${st.loop} loops, outcome ${o.outcome}, fuel ${G.PFuel}, GetRecording ${f.GetRecording}, walk ${p.walkMinutesSeen}, phase ${st.phase}`);
  if (o.outcome === 'landed') return {outcome: 'landed', next: f.GetRecording ? 'recording' : 'no_recording'};
  if (o.outcome === 'emergency') return {outcome: 'emergency', next: p.walkMinutesSeen != null ? String(p.walkMinutesSeen) : null};
  return o.outcome || 'unknown';
}
// wrap C[name] once per player (a call before it)
function observeOnce(p, name, before){
  p._once = p._once || {};
  if (p._once[name]) return;
  p._once[name] = true;
  observe(p, name, before, null);
}

// ---- idle / placeholder bots (replaced below where a real strategy exists) ----
async function botIdle(p, goal, entry){
  await drive(p, entry, () => p.inject({dirs: 0, fire: false}));
  return null;
}

// ---- the games, their entries and how an outcome is read ---------------------
const ENTRY = {bigant: 'BigAntGame', war: 'WGame', flight: 'WGame', maze: 'UnderGame', knife: 'KnifeFight',
  fire: 'FireGame', escape: 'HospGame', chicken: 'ChickenRun'};
const BOTS = {knife: botKnife, fire: botFire, bigant: botBigant, chicken: botChicken, war: botWar, maze: botMaze, escape: botEscape, flight: botFlight};
// fields of the save that real play may legitimately change against a
// forced run of the same outcome (the forced run killed no ants)
const PLAY_FIELDS = {war: ['TotalAntsKilled'], flight: ['TotalAntsKilled'], maze: ['TotalAntsKilled']};

// the game entry of `game` on the stack (WGame is 'war' or 'flight')
function gameEntry(p, game){
  for (let i = p.stack.length - 1; i >= 0; i--){
    const e = p.stack[i];
    if (e.game === game && !e.gone) return e;
  }
  return null;
}
// press through what comes before the game until its entry is on the stack;
// null when a chained game does not come (the shell has the screen)
async function waitGame(p, game, chained){
  const t0 = p.frame;
  let mapSince = null;
  for (;;){
    const e = gameEntry(p, game);
    if (e) return e;
    const s = p.screen();
    if (s.waiting){
      if (play.TEXT_KINDS.has(s.kind) || s.prompt){
        p.gameLines.push(...(s.lines || []).filter(Boolean));
        await p.press();
        continue;
      }
      if (chained && play.SHELL.has(s.kind)) return null;
      if (['menu', 'look', 'wells', 'phone', 'sleep', 'requester', 'sitmap'].includes(s.kind))
        throw new Fail(`a menu came up instead of the game ${game}: ${play.describe(s)}`);
      if (s.kind === 'map'){
        if (mapSince === null) mapSince = p.frame;
        else if (p.frame - mapSince > 2000) throw new Fail(`the map came up instead of the game ${game}: ${play.describe(s)}`);
      } else mapSince = null;
    }
    if (p.ended() && p._on('CheckWinLose')) return null;
    if (p.frame - t0 > 40000) throw new Fail(`the game ${game} did not start`);
    await p.step(1);
  }
}
// after the games: their texts pressed until the shell has the screen (as
// Player.forceOutcome's tail)
async function settle(p, played = []){
  const t0 = p.frame;
  for (;;){
    // another game starts with no shell screen in between (a battle after
    // a giant ant that walked away in the Mine Tunnel): the next input's
    const g = p._game();
    if (g && !played.includes(g)) return null;
    const s = p.screen();
    if (s.waiting && play.SHELL.has(s.kind)) return s;
    if (p.ended() && p._on('CheckWinLose')) return s;
    if (s.waiting && (s.prompt || s.kind === 'message')){
      p.gameLines.push(...(s.lines || []).filter(Boolean));
      await p.press();
      continue;
    }
    if (p.frame - t0 > 60000) throw new Fail('the game did not hand back');
    await p.step(1);
  }
}
// One run of games that follow each other without the shell (gameRun):
// each played for real by its bot toward its outcome, or forced (opt.force:
// the games forced as tests/emu/games.py did, documented in the result).
async function realRun(ctx, run, opt, k0){
  const p = ctx.player, played = [];
  for (let i = 0; i < run.length; i++){
    const r = run[i];
    const key = `${k0}:${i}`;
    const rec = {key, game: r.game, wanted: r.outcome, next: r.next, achieved: null, mode: 'real', frames: 0,
      primary: key === ctx.primary};
    ctx.games.push(rec);
    if ((opt.force || []).includes(key) || !BOTS[r.game]){
      rec.mode = 'forced';
      rec.why = BOTS[r.game] ? 'forced on request' : 'no bot for this game';
      const rest = [];
      await p.forceOutcome(r.game, r.outcome, {next: r.next});
      rec.achieved = p.forced.length && p.forced[p.forced.length - 1].game === r.game ? r.outcome : 'not reached';
      if (rec.achieved === 'not reached') throw new Fail(`the game ${r.game} (forced ${r.outcome}) was not reached`);
      continue;
    }
    const e = await waitGame(p, r.game, i > 0);
    if (e) played.push(e);
    // a game the pathway plays that never came: never a pass
    if (!e){ rec.achieved = 'not reached'; ctx.log(`game: ${r.game} not reached`); throw new Fail(`the game ${r.game} was not reached`); }
    const f0 = p.frame;
    ctx.log(`game: ${r.game} starts, playing for ${r.outcome}${r.next ? '+' + r.next : ''} (variant ${opt.variant || 0}${opt.clock ? `, clock ${opt.clock}` : ''})`);
    // flight/emergency + its walk: the landing is played for real; the walk
    // home's minutes (WPenalty: where it came down) are set at its
    // TimePenalty to the decision's, as tests/emu/games.py set D1 there
    // (Player.walkMinutes); the minutes it would have taken are recorded
    const walkSet = r.game === 'flight' && r.outcome === 'emergency' && r.next != null && /^-?\d+$/.test(String(r.next));
    if (walkSet) p.walkMinutes = +r.next;
    const got = await BOTS[r.game](p, r.outcome, e, opt.variant || 0, r, ctx);
    if (walkSet){
      if (p.walkMinutes == null && got && typeof got === 'object'){ rec.walkSet = {from: got.next, to: String(r.next)}; got.next = String(r.next); }
      p.walkMinutes = null;
    }
    rec.frames = p.frame - f0;
    if (got && typeof got === 'object'){ rec.achieved = got.outcome; rec.achievedNext = got.next; }
    else rec.achieved = got;
    ctx.log(`game: ${r.game} ended: ${rec.achieved}${rec.achievedNext != null ? '+' + rec.achievedNext : ''} in ${rec.frames} frames`);
    // the walk home's minutes after an emergency landing are where the
    // plane came down: recorded (time fields then may differ), not required
    const walk = r.next != null && /^-?\d+$/.test(String(r.next));
    if (walk && rec.achievedNext != null && String(rec.achievedNext) !== String(r.next)) rec.walkDiffers = true;
    if (rec.achieved !== r.outcome || (r.next != null && !walk && rec.achievedNext != null && String(rec.achievedNext) !== String(r.next)))
      throw new NotAchieved(`${r.game}: played for ${r.outcome}${r.next ? '+' + r.next : ''}, got ${rec.achieved}${rec.achievedNext != null ? '+' + rec.achievedNext : ''}`, rec);
  }
  await settle(p, played);
}

// ---- one pathway, its games played for real ----------------------------------
// Like tests/play/pathways.js run(), with the action games played by the
// bots. The end save is compared with the ORIGINAL's end.ICFTD for the
// same pathway (the original forced the same outcome): equal but for the
// fields real play changes (PLAY_FIELDS); the original's transcript must
// appear in the port's; the oracle as in pathways.js.
async function attempt(pw, opt){
  const logLines = [];
  const t0 = Date.now();
  const res = {id: pw.id, kind: pw.kind, variant: opt.variant || 0, clock: opt.clock || 0, force: opt.force || [], status: null, reason: ''};
  let ctx = null;
  try {
    ctx = await start(pw, {logLines, seed: opt.seed, verbose: opt.verbose, now: opt.now});
    ctx.games = [];
    ctx.primary = primaryKey(pw);
    const p = ctx.player, inputs = ctx.inputs;
    for (let k = 0; k < inputs.length; k++){
      const inp = inputs[k];
      ctx.index = k;
      if (inp.decision === 'game'){
        const gr = play.gameRun(inputs, k);
        if (!gr.run.length) continue;
        const k0 = k;
        k = gr.next - 1;
        ctx.gameNext = false;
        await realRun(ctx, gr.run, opt, k0);
        continue;
      }
      const nxt = inputs[k + 1];
      ctx.gameNext = !!(nxt && nxt.decision === 'game');
      ctx.log(`input ${k}: ${JSON.stringify(inp).slice(0, 160)}`);
      await drivers.handler(inp)(ctx, inp);
    }
    res.games = ctx.games;
    if (pw.expected.end === 'ending'){
      const r = await p.ending();
      res.ending = r;
      let want = pw.expected.ending;
      if (want == null) want = ((pw.expected.effects.unsaved || {}).WinLoseFlag || [0, null])[1];
      res.oracle = r.flag === want ? [] : [`WinLoseFlag ${r.flag}, expected ${want}`];
      // the ending's text as well (pathways.js endCheck)
      if (r.flag >= 1 && r.flag <= 3){
        const full = play.norm(endingTexts()[r.flag - 1]), seen = play.norm(r.text || '');
        if (!(seen.includes(full.slice(0, 20)) || (seen.length >= 16 && full.includes(seen))))
          res.oracle.push(`ending text ${JSON.stringify(full.slice(0, 30))} not seen (last: ${JSON.stringify(seen.slice(0, 60))})`);
      }
      res.vs_original = 'n/a (an ending)';
    } else {
      for (;;){
        // a real outcome that put the story somewhere else than the forced
        // one did (the walk home after an emergency landing takes its own
        // time): a home menu on the way is left through its map item, noted
        const s = await p.advance(['map', 'menu']);
        if (s.kind === 'menu'){
          const i = s.items.findIndex(t => /^go to (the )?map$/i.test(t.trim()));
          if (i < 0 || !ctx.games.some(g => g.walkDiffers)) throw new Fail(`on a menu ${JSON.stringify(s.items)}, expected the map`);
          ctx.note(`after the real game: ${JSON.stringify(s.items)} on the way to the map (taken: ${s.items[i]})`);
          await p.choose(i);
          continue;
        }
        if (ctx.route.length){ await ctx.trip(ctx.route.shift()); continue; }
        break;
      }
      await p.mapReady();
      const end = await p.save({snapshot: PEEKABLE});
      if (!end) throw new Fail('the game wrote no save');
      res.end = end;
      const cmp = story.compare(pw, end, {unsaved: p.saveSnapshot, transcript: p.transcript, game_lines: p.gameLines,
        printed: p.printed});
      res.oracle = [...cmp.bad, ...cmp.text.map(t => 'text: ' + t)];
      const origEnd = origFile(pw.id, 'end.ICFTD');
      if (origEnd){
        const d = story.diff(end, fs.readFileSync(origEnd));
        const allowed = new Set(ctx.games.filter(g => g.mode === 'real').flatMap(g => PLAY_FIELDS[g.game] || []));
        if (ctx.games.some(g => g.walkDiffers)) for (const k of ['DDay', 'DHour', 'game_minutes', 'Fatigue', 'TiredState']) allowed.add(k);
        // TotalAntsKilled may only grow by real kills (the forced run killed
        // none): fewer than the original's is a difference
        const killsDown = x => { const m = /^TotalAntsKilled: port (-?\d+), original (-?\d+)/.exec(x); return m && +m[1] < +m[2]; };
        res.play_diffs = d.diffs.filter(x => allowed.has(x.split(':')[0]) && !killsDown(x));
        res.vs_original_diffs = d.diffs.filter(x => !allowed.has(x.split(':')[0]) || killsDown(x));
        res.vs_original = res.vs_original_diffs.length ? 'differs' : 'same';
      } else res.vs_original = 'n/a (no original end save)';
    }
    const cov = (story.coverage().pathways || {})[pw.id];
    const origRes = origFile(pw.id, 'result.json');
    if (origRes && cov && cov.status === 'pass'){
      const o = JSON.parse(fs.readFileSync(origRes, 'utf8'));
      res.transcript_vs_original = pathways.compareTranscripts(o.transcript, p.transcript, pw.expected.end !== 'ending');
    }
    const walk = ctx.games.find(g => g.walkDiffers);
    if (walk && (res.vs_original === 'differs' || (res.transcript_vs_original || []).length)){
      // the emergency landing came down elsewhere than the forced run's
      // 60-minute walk: the story goes on from another hour - not
      // comparable with the original (diverged, not a failure)
      res.status = 'diverged';
      res.reason = `walk home ${walk.achievedNext} min (forced run: ${walk.next}); ` +
        (res.vs_original === 'differs' ? 'vs original: ' + res.vs_original_diffs.join('; ') : 'transcript: ' + res.transcript_vs_original.slice(0, 2).join(' | '));
    } else if (res.vs_original === 'differs'){ res.status = 'fail'; res.reason = 'vs original: ' + res.vs_original_diffs.join('; '); }
    else if ((res.transcript_vs_original || []).length){ res.status = 'fail'; res.reason = 'transcript: original screen not seen: ' + res.transcript_vs_original.slice(0, 3).join(' | '); }
    else if (res.oracle.length){ res.status = res.vs_original === 'same' ? 'as-original' : 'fail'; res.reason = res.oracle.join('; '); }
    else res.status = 'pass';
    // a pathway whose own game never comes (bigant no_ants / no_giant_ant):
    // a pass counts as real play only if every game of it was played for
    // real; with a forced game it is 'forced', with no game 'no-game'
    if (OK.has(res.status) && !ctx.games.some(g => g.primary)){
      if (!ctx.games.length){ res.status = 'no-game'; res.reason = 'no action game in this pathway (nothing played)'; }
      else if (ctx.games.some(g => g.mode !== 'real')){
        res.status = 'forced';
        res.reason = 'passed only with forced games: ' + ctx.games.filter(g => g.mode !== 'real').map(g => `${g.game}/${g.wanted}`).join(', ');
      }
    }
  } catch (x){
    if (x instanceof NotAchieved){ res.status = 'not-achieved'; res.reason = x.message; }
    else if (x instanceof Skip){ res.status = 'skip'; res.reason = x.message; }
    else if (x instanceof Fail || x instanceof play.PlayError){ res.status = 'fail'; res.reason = `${x.name}: ${x.message}`; res.traceback = x.stack; }
    else if (x instanceof play.Ended){
      res.status = pw.expected.end === 'ending' ? 'fail' : 'fail';
      res.reason = `the game ended (WinLoseFlag ${x.flag}), expected ${pw.expected.end}`;
    } else { res.status = 'error'; res.reason = `harness: ${x.name}: ${x.message}`; res.traceback = x.stack; }
  }
  if (ctx){
    res.games = ctx.games;
    res.frames = ctx.player.frame;
    res.forced = ctx.player.forced;
    res.notes = ctx.notes;
    res.transcript = ctx.player.transcript;
    res.game_lines = ctx.player.gameLines;
  }
  res.seconds = Math.round((Date.now() - t0) / 100) / 10;
  res.log = logLines;
  return res;
}
// ending.c's EndingTexts, read from the source (as pathways.js does)
let ENDINGS = null;
function endingTexts(){
  if (!ENDINGS){
    const src = fs.readFileSync(path.join(story.ROOT, 'src', 'c', 'ending.c'), 'latin1');
    let body = src.slice(src.indexOf('char *EndingTexts[3]'));
    body = body.slice(0, body.indexOf('};'));
    ENDINGS = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  }
  return ENDINGS;
}
const PEEKABLE = ['WinLoseFlag', 'BulletinShown', 'NextBulletinHour', 'FlightTaken', 'StreetBattle', 'ShowdownFight',
  'FightLevel', 'MayorAlert', 'WEvidence', 'UniversalFlag', 'section_index', 'LabBattleWon', 'BattleDone'];

// The pathway's own game (its id names the game and the outcome): the
// last game input with that game and outcome, as "<input>:<index in its
// run>". The other games of the pathway only bring the story there.
function primaryKey(pw){
  const inputs = pw.inputs || [];
  let key = null;
  for (let k = 0; k < inputs.length; k++){
    if (inputs[k].decision !== 'game') continue;
    const gr = play.gameRun(inputs, k);
    const game = pw.game || pw.kind;
    gr.run.forEach((r, i) => { if (r.game === game && String(r.outcome) === String(pw.outcome).split('+')[0]) key = `${k}:${i}`; });
    k = gr.next - 1;
  }
  return key;
}

// The player's wall clock: wrandom.c seeds the action games from DateStamp
// and the beam/CIA time of day (game_harness.js: Date.now, fixed so a run
// repeats). Clock 0 is the harness default; clock c plays the same pathway
// c minutes later in the day, i.e. on another random battlefield / maze,
// as a player replaying would. Only the bots' tries use it; the end save
// is compared with the original's as for clock 0 (PLAY_FIELDS aside).
const NOW0 = 562000000000, CLOCK_STEP = 60000;
// Every variant of the bots, on every clock, until the outcomes come. A game other than the
// pathway's own that the bots do not bring about is then forced (as
// tests/emu/games.py did; recorded in games[].mode), so the pathway's own
// game is still played for real.
async function playPathway(id, opt = {}){
  const pw = story.byId(id);
  const why = pathways.skipReason(pw);
  const out = path.join(opt.out || path.join(OUT, 'single'), pathways.dirName(id));
  fs.mkdirSync(out, {recursive: true});
  let res = null;
  const tries = [];
  if (why) res = {id, kind: pw.kind, status: 'skip', reason: why};
  else {
    const variants = opt.variants || 4, clocks = opt.clocks || 8;
    let force = opt.force || [];
    for (let round = 0; round < 4; round++){
      let best = null;
      for (let c = 0; c < clocks && (!best || best.status === 'not-achieved'); c++)
        for (let v = 0; v < variants; v++){
          const r = await attempt(pw, Object.assign({}, opt, {variant: v, force, clock: c, now: NOW0 + c * CLOCK_STEP}));
          tries.push({variant: v, clock: c, force, status: r.status, reason: r.reason});
          best = r;
          if (r.status !== 'not-achieved') break;
        }
      res = best;
      if (res.status !== 'not-achieved' || opt.fallback === false) break;
      const failed = (res.games || []).find(g => g.mode === 'real' && g.achieved !== g.wanted && !g.primary);
      if (!failed || force.includes(failed.key)) break;
      force = [...force, failed.key];
    }
  }
  res.tries = tries;
  const cov = (story.coverage().pathways || {})[id];
  res.original = cov ? {status: cov.status, reason: (cov.reason || '').slice(0, 200)} : null;
  if (res.end){ fs.writeFileSync(path.join(out, 'end.ICFTD'), res.end); delete res.end; }
  fs.writeFileSync(path.join(out, 'log.txt'), (res.log || []).join('\n') + '\n');
  delete res.log;
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(res, null, 1));
  res.dir = out;
  return res;
}

// ---- the suite -----------------------------------------------------------------------
// The scenarios of the default run: every game, every outcome the bots bring
// about, on a family of pathways where the original passed. `need` marks the
// outcomes that must come (a failure otherwise); the others are played and
// reported, and a miss is a gap of the bots, not of the port.
const SCENARIOS = [
  ['game/knife/10-27A/1/0/won', 1], ['game/knife/10-27A/1/0/lost', 1],
  ['game/fire/12-24A/3/0/won', 1], ['game/fire/12-24A/3/0/lost', 1], ['game/fire/15-24A/7/0/won', 1], ['game/fire/15-24A/7/0/lost', 1],
  ['game/bigant/10-1A/0/0/killed', 1], ['game/bigant/10-1A/0/0/lost', 1], ['game/bigant/10-1A/0/0/walked_away', 1],
  ['chicken/0/crash', 1], ['chicken/0/ice_swerved', 1], ['chicken/0/swerved', 1],
  ['chicken/5/crash', 1], ['chicken/5/ice_swerved', 1], ['chicken/5/swerved', 1],
  ['game/war/14-1A/0/0/won', 1], ['game/war/14-1A/0/0/killed', 1], ['game/war/14-1A/0/0/shelled', 1], ['game/war/14-1A/0/0/stranded', 1],
  // 1-1A won (DDay 0): all 40 ants of Mine 1 must die (AntsToDrive 0):
  // 47 throws and the four air strikes (EV_ANT_WAR is set); 3 of the 32 tries win
  ['game/war/13-1A/0/0/won', 0], ['game/war/1-1A/0/0/won', 0], ['game/war/2-1A/0/0/nest', 1],
  ['game/maze/2-12A/0/0/escaped', 1], ['game/maze/2-12A/0/0/collapsed', 0], ['game/maze/2-12A/0/0/fire', 0], ['game/maze/2-12A/0/0/ant', 0],
  ['game/maze/1-35A/0/0/collapse_then_ant', 0],
  // the maze family where the original's run passed for every outcome (its
  // end save / transcript to compare with); the 2-12A / 1-35A ones above
  // have no original result (the emulator run failed): oracle only
  ['game/maze/6-22A/0/0/escaped', 1], ['game/maze/6-22A/0/0/collapsed', 1], ['game/maze/6-22A/0/0/fire', 1],
  ['game/maze/6-22A/0/0/ant', 1], ['game/maze/6-22A/0/0/collapse_then_ant', 1],
  ['game/escape/*30/4/0/caught', 1], ['game/escape/*30/4/0/escaped', 0],
  ['game/flight/9-21A/0/0/landed+no_recording', 1], ['game/flight/9-21A/0/0/stranded', 1], ['game/flight/9-21A/0/0/emergency', 0],
  ['game/flight/9-21A/0/0/crash', 1], ['game/flight/9-21A/0/0/crash_airport', 1],
  // (no 9-21A landed+recording: DDay 8 has no ants (game.c AntMapData[8] ""),
  //  so ants.c never sets GetRecording; the original's pass was games.py
  //  poking GetRecording=1. Recording is played for real by *21/0/2 below.)
  ['game/flight/*21/0/2/landed+recording', 1], ['game/knife/*39/1/0/lost', 0], ['game/knife/*39/1/0/won', 1],
];
// every pathway of the suite's kinds (the action games, the chicken runs)
const ALL = () => story.load().pathways.filter(p => p.kind === 'game' || p.kind === 'chicken').map(p => p.id);

function args(argv){
  const a = {_: []};
  for (let i = 0; i < argv.length; i++){
    if (argv[i].startsWith('--')){
      const k = argv[i].slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
    } else a._.push(argv[i]);
  }
  return a;
}
const OK = new Set(['pass', 'as-original']);
async function sweepIds(ids, a){
  const run = a.out || (a.all ? 'all' : 'suite');
  const dir = path.join(OUT, run);
  fs.mkdirSync(path.join(dir, 'pathways'), {recursive: true});
  const jobs = Math.max(1, Math.min(47, +(a.jobs || process.env.PLAY_JOBS || 40), ids.length));
  const timeout = (+(a.timeout || 1500)) * 1000;
  const queue = ids.slice(), results = [];
  const t0 = Date.now();
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(__filename, ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => { results.push({id: cur, status: 'timeout', reason: `no result in ${timeout / 1000}s`}); cur = null; w.kill('SIGKILL'); }, timeout);
        w.send({id: cur, out: path.join(dir, 'pathways'), variants: +(a.variants || 4), clocks: +(a.clocks || 8), seed: a.seed});
      };
      w.on('message', m => {
        if (m.ready) return give();
        if (cur && m.id === cur){
          results.push(m);
          if (!a.quiet) console.log(`[${results.length}/${ids.length}] ${m.status.padEnd(12)} ${m.id}  ${(m.games || []).map(g => `${g.game}:${g.mode[0]}:${g.achieved}`).join(' ')}  ${(m.reason || '').slice(0, 100)}`);
          give();
        }
      });
      w.on('exit', () => { clearTimeout(timer); live--; if (cur){ results.push({id: cur, status: 'error', reason: 'the worker died'}); cur = null; } spawn(); });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  // per game and wanted outcome of the pathway's own game: played for real
  // and achieved / compared equal with the original
  const by = {};
  for (const r of results){
    const pw = story.byId(r.id), k = `${pw.game || 'chicken'}/${pw.outcome}`;
    const b = by[k] = by[k] || {pathways: 0, achieved: 0, ok: 0, not_achieved: 0, diverged: 0, forced: 0, fail: 0, skip: 0, other: 0};
    b.pathways++;
    const own = (r.games || []).find(g => g.primary);
    // achieved: the outcome and its second half (landed+recording...)
    if (own && own.mode === 'real' && own.achieved === own.wanted &&
        (own.next == null || own.achievedNext == null || /^-?\d+$/.test(String(own.next)) || String(own.achievedNext) === String(own.next))) b.achieved++;
    if (OK.has(r.status)) b.ok++;
    else if (r.status === 'not-achieved') b.not_achieved++;
    else if (r.status === 'diverged') b.diverged++;
    else if (r.status === 'forced' || r.status === 'no-game') b.forced++;
    else if (r.status === 'fail') b.fail++;
    else if (r.status === 'skip') b.skip++;
    else b.other++;
  }
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;
  // forced / no-game: no real play to judge (reported, neither pass nor fail)
  const fails = results.filter(r => !OK.has(r.status) && !['not-achieved', 'skip', 'diverged', 'forced', 'no-game'].includes(r.status));
  const summary = {run, pathways: ids.length, seconds: Math.round((Date.now() - t0) / 1000), counts, by_outcome: by,
    failures: fails.map(r => ({id: r.id, status: r.status, reason: r.reason})),
    not_achieved: results.filter(r => r.status === 'not-achieved').map(r => ({id: r.id, reason: r.reason}))};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  const txt = [`action-play ${run}: ${ids.length} pathways in ${summary.seconds}s`, 'counts ' + JSON.stringify(counts), '',
    'outcome (own game)          pathways  achieved-real  ok(pass/as-original)  not-achieved  diverged  forced/no-game  fail  skip',
    ...Object.entries(by).sort().map(([k, b]) => `${k.padEnd(28)}${String(b.pathways).padStart(8)}${String(b.achieved).padStart(15)}${String(b.ok).padStart(22)}${String(b.not_achieved).padStart(14)}${String(b.diverged).padStart(10)}${String(b.forced).padStart(16)}${String(b.fail + b.other).padStart(6)}${String(b.skip).padStart(6)}`),
    '', 'failures:', ...fails.map(r => `  ${r.status} ${r.id}: ${String(r.reason).slice(0, 200)}`)];
  fs.writeFileSync(path.join(dir, 'summary.txt'), txt.join('\n') + '\n');
  console.log(txt.join('\n'));
  return {results, summary, dir};
}

function worker(){
  process.on('message', async m => {
    let r;
    try { r = await playPathway(m.id, {out: m.out, variants: m.variants, clocks: m.clocks, seed: m.seed}); }
    catch (x){ r = {id: m.id, status: 'error', reason: 'harness: ' + x.message}; }
    const {transcript, game_lines, traceback, ...small} = r;
    process.send(small);
  });
  process.send({ready: true});
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.worker) return worker();
  if (a.pathways){ for (const id of ALL()) console.log(id); process.exit(0); }
  if (a.list){ for (const [id, need] of SCENARIOS) console.log(id, need ? 'required' : 'best-effort'); process.exit(0); }
  if (a.all || a.ids || a._.length){
    let ids = a.all ? ALL() : a.ids ? (String(a.ids).startsWith('@') ? fs.readFileSync(String(a.ids).slice(1), 'utf8').split('\n').map(x => x.trim()).filter(Boolean) : String(a.ids).split(',')) : a._;
    if (a.games){ const gs = new Set(String(a.games).split(',')); ids = ids.filter(id => gs.has(story.byId(id).game || 'chicken')); }
    const {summary} = await sweepIds(ids, a);
    process.exit(summary.failures.length ? 1 : 0);
  }
  // the test: the scenarios
  const {tester} = require('../../os.harness.js');
  const t = tester('action-play');
  const {results} = await sweepIds(SCENARIOS.map(s => s[0]), Object.assign({quiet: true}, a, {out: a.out || 'suite'}));
  const gaps = [];
  for (const [id, need] of SCENARIOS){
    const r = results.find(x => x.id === id) || {status: 'missing', reason: ''};
    const own = (r.games || []).find(g => g.primary) || {};
    const real = own.mode === 'real' && own.achieved === own.wanted;
    // judged against the ORIGINAL's run: its end save compared equal, or
    // (an ending) its transcript found in the port's
    const vsOrig = r.vs_original === 'same' || (r.vs_original === 'n/a (an ending)' && Array.isArray(r.transcript_vs_original));
    if (need){
      t.ok(OK.has(r.status) && real && vsOrig, `${id}: played for real, ${own.achieved || '-'}; ${r.status}${vsOrig ? '' : ' (not compared with the original)'} ${String(r.reason || '').slice(0, 160)}`);
    } else if (['not-achieved', 'diverged', 'skip'].includes(r.status)) gaps.push(`${id}: ${r.status} ${String(r.reason || '').slice(0, 120)}`);
    // best-effort: a miss of the bots is a gap, but an outcome reached that
    // does not end as it should is a failure
    else t.ok(OK.has(r.status) && real, `${id} (best-effort): ${r.status} ${String(r.reason || '').slice(0, 160)}`);
  }
  for (const g of gaps) console.log('gap (best-effort, not achieved by the bots):', g);
  t.done();
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });

module.exports = {SCENARIOS, ALL, sweepIds, planeRun, planeTerrain, warObs, hospPen, hospClear, mazeClear, mazeWall, mazePath, playPathway, attempt, BOTS, ENTRY, botFire, botBigant, axis, drive, botKnife, start, origFile, observe, Fail, Skip, NotAchieved, DIRS, s16, OUT};
