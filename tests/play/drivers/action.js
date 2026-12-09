'use strict';
// tests/play/drivers/action.js - the action games of the pathway kinds
// game/bigant, game/maze, game/escape, game/knife, game/fire and chicken:
// a driver (handles game:bigant, game:maze, game:escape, game:knife,
// game:fire, game:chicken; a run that starts with a war game is
// drivers/war.js's) and a test suite (run this file with node).
//
// Two ways to take an action game's outcome:
//
//  force (default; PLAY_ACTION unset or 'force'): Player.forceOutcome, the
//    outcome globals written at the program point tests/emu/games.py
//    stopped the emulator at, as the original's reference runs did. Then
//    the driver checks that every game of the run was taken in its own
//    loop (p.forced; Fail if the input's game never ran) and notes a
//    chained game the port did not start.
//
//  real (PLAY_ACTION=real): the games of the run that have a strategy for
//    their outcome (REAL below) are PLAYED with the stick and fire only -
//    nothing writes G; a strategy reads positions and timers to steer, as
//    a player watches the screen - and the others are forced as above. The
//    outcome the game reached (RESULT: the globals its caller reads) must
//    be the pathway's (else Fail 'real play: ...'); the run then goes on
//    like a forced one, so its end save must be the same.
//    PLAY_ACTION=real-only: Skip the pathways where nothing is played.
//    Strategies (every one checked against the original's end save):
//      bigant  walked_away: wait (no shot: the ant walks off); killed: the
//              hand steered onto each antenna tip (C.BlitDraw observed for
//              the tips' rectangles), a press per shot; lost: misses into
//              a corner, then wait (a fired shot makes the leaving ant
//              charge when Range(1000) > 300 - which plan of misses does it
//              depends on the random numbers: LOST_SHOTS, re-tuned by the
//              suite when it stops working)
//      knife   won: duck his stab, block his swipe, else swipe (stab when he
//              blocks); lost: one press (ends the standoff), then stand
//      fire    won: water on the biggest fire from within reach; lost: wait
//      chicken pedal down, then ice_swerved: keep the centre line in the
//              hit window; swerved: fire while Ice is far; crash: steer off
//      escape  caught: out of bed, walk up to the nearest doctor or nurse
//      maze    ant: wait; fire: burn the cell ahead, walk into the fire
//    Not played (forced, see the report / gaps): escape escaped (escapeOut
//    below gets to floor 1 but does not evade the staff yet), maze escaped,
//    collapsed, collapse_then_ant (no maze navigation), knife lost against
//    Ice at the drive-in (NOT_PLAYABLE), and the maze after a war game
//    (drivers/war.js forces those runs).
//    Knobs: ACTION_DEBUG=1 (state in the run's log), ACTION_SHOT=DIR (a PNG
//    of the screen every 100 frames of the escape, DIR under build/),
//    ACTION_MAX (frames a game may run), ACTION_LOST_SHOTS (a LOST_SHOTS
//    plan), PLAY_ACTION=probe [ACTION_PROBE=strategy] (play the pathway's
//    own game with that strategy, or idle, whatever the outcome).
//
// Suite: node tests/play/drivers/action.js [--jobs J] [--out RUN] [--mode force|real|both] [--ids LIST]
//   sweeps every pathway of the six kinds (tests/play/sweep.js) forced,
//   then real-only, and checks: forced, every pathway the original passed
//   is pass/as-original (the others are listed as notes); real, every
//   played pathway passes and its end save equals the forced run's
//   (story.diff, field by field; an end save in only one of the two is a
//   problem). Also: every selected pathway has a result in each sweep;
//   forced, every outcome of the six games is taken in its loop somewhere
//   and a skip/error/timeout is a problem whatever the original did; real,
//   a pass with nothing played for real (another driver forced the run) is
//   not counted as played; a re-tuned LOST_SHOTS plan is still a problem
//   until the table has it. Exit 1 on a problem. Results under
//   build/webport/play/<RUN>-force, <RUN>-real (default RUN 'action').
const play = require('../play.js');

const MODE = () => process.env.PLAY_ACTION || 'force';
const OWN = ['bigant', 'maze', 'escape', 'knife', 'fire', 'chicken'];
const {SHELL, TEXT_KINDS} = play;

// ---- real play ------------------------------------------------------------------
// Each strategy: {frame(p, st) -> {dirs, fire}} called once per frame
// while the game's entry is on the stack (st: per-game state object).
const idle = {frame: () => ({dirs: 0, fire: false})};

// How the game reports its outcome once its entry is gone (the globals
// its caller reads; read-only here).
const RESULT = {
  bigant: G => G.Success ? (G.AntWalkedAway ? 'walked_away' : 'killed') : 'lost',
  knife: G => G.HeroState === 8 ? 'lost' : 'won',
  fire: G => G.Success ? 'won' : 'lost',
  escape: G => G.maze_over === 100 ? 'caught' : G.maze_over === 8 ? 'escaped' : 'maze_over ' + G.maze_over,
  maze: G => ({'1,0': 'escaped', '1,2': 'collapsed', '0,2': 'collapse_then_ant', '0,1': 'fire', '0,0': 'ant'})[[G.Success ? 1 : 0, G.KillDude].join()] || `Success ${G.Success} KillDude ${G.KillDude}`,
  chicken: G => G.IceSwerved ? 'ice_swerved' : G.swerve_time ? 'swerved' : 'crash',
};

// ---- a screenshot (debugging a strategy; outputs under build/ only) ----
function shot(p, file){
  const zlib = require('zlib'), fs = require('fs'), path = require('path');
  const {W, H} = p.E.screen, fr = p.E.screen.frame;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++){
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++){
      const c = fr[y * W + x], o = y * (W * 3 + 1) + 1 + x * 3;
      raw[o] = c & 255; raw[o + 1] = (c >> 8) & 255; raw[o + 2] = (c >> 16) & 255;
    }
  }
  const crcT = []; for (let n = 0; n < 256; n++){ let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 2;
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// ---- steering helpers ----
const UP = 1, DOWN = 2, LEFT = 4, RIGHT = 8;
const tdiv = (a, b) => Math.trunc(a / b);
// the hands of the giant ant and of the fire (bigant.c BigantMoveHand,
// fire.c FireMoveHand): pushed, the speed grows by 2 a frame (cap 8);
// released, it brakes by |v|/4+1 a frame. One axis: -1, 0, +1 so that the
// hand comes to rest on target (the distance it still covers when
// released is subtracted first).
function axis(pos, vel, target, tol = 1){
  let v = vel, d = 0;
  while (v){ v -= v > 0 ? tdiv(v, 4) + 1 : tdiv(v, 4) - 1; d += v; }
  const rest = target - (pos + d);
  return rest > tol ? 1 : rest < -tol ? -1 : 0;
}
const stick = (x, y) => (x > 0 ? RIGHT : x < 0 ? LEFT : 0) | (y > 0 ? DOWN : y < 0 ? UP : 0);

// observe C.BlitDraw (the antenna tips the giant ant's CheckAntennae draws
// this frame; their rectangles are what a bullet must hit). Observe only.
function watchTips(p){
  if (p._actionTips) return p._actionTips;
  const w = p._actionTips = {tips: [], frame: -1};
  const {C, G} = p, f = C.BlitDraw;
  const wrapped = function(...a){
    const tw = G.AntennaTipWin || [];
    for (let k = 0; k < tw.length; k++){
      const t = tw[k];
      if (t && t.Info && a[0] === t.Info.bitmap && a[6] === 99 && a[7] === 99){
        if (w.frame !== p.frame){ w.frame = p.frame; w.tips = []; }
        w.tips.push({k, x: a[4], y: a[5], w: t.Info.bitmap.BytesPerRow << 3, h: t.Info.bitmap.Rows});
      }
    }
    return f.apply(this, a);
  };
  for (const k of Object.getOwnPropertyNames(f))
    if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(k))
      Object.defineProperty(wrapped, k, Object.getOwnPropertyDescriptor(f, k));
  C.BlitDraw = wrapped;
  return w;
}

// bigant: shoot both antenna tips off. A shot lands at (HandX-27,
// HandY-58) (FirePistol) and is tested against the tips drawn in the next
// frame; one shot per new press (FirePressed), so fire is pulsed.
const BIGANT_SHOT = [27, 58];
const bigantKill = {
  max: 60000,
  frame(p, st){
    const G = p.G, w = watchTips(p);
    st.n = (st.n || 0) + 1;
    if (process.env.ACTION_DEBUG && st.n % 25 === 1) p.log(`bigant n ${st.n} hand ${G.HandX},${G.HandY} tips ${JSON.stringify(w.tips)}@${w.frame} now ${p.frame} d ${G.HandDX},${G.HandDY} alive ${G.AntennaAlive} shots ${G.ShotsFired}`);
    if (!G.HandBrush) return {};
    const tips = w.frame >= p.frame - 8 ? w.tips : [];
    if (!tips.length){
      // no tip in sight: park the hand in the middle
      return {dirs: stick(axis(G.HandX, G.HandDX, 160, 4), axis(G.HandY, G.HandDY, 115, 4))};
    }
    // the tip on screen nearest to where the shot would land
    const sx0 = G.HandX - BIGANT_SHOT[0], sy0 = G.HandY - BIGANT_SHOT[1];
    const on = tips.filter(t => t.x > -8 && t.x + 8 < 320 && t.y >= 0 && t.y + t.h < 200);
    if (!on.length) return {dirs: stick(axis(G.HandX, G.HandDX, 160, 4), axis(G.HandY, G.HandDY, 115, 4))};
    const dist = t => Math.abs(t.x + (t.w >> 1) - sx0) + Math.abs(t.y + (t.h >> 1) - sy0);
    const t = on.reduce((a, b) => dist(b) < dist(a) ? b : a);
    const tx = t.x + (t.w >> 1) + BIGANT_SHOT[0], ty = t.y + (t.h >> 1) + BIGANT_SHOT[1];
    const dirs = stick(axis(G.HandX, G.HandDX, tx, 1), axis(G.HandY, G.HandDY, ty, 1));
    const sx = G.HandX - BIGANT_SHOT[0], sy = G.HandY - BIGANT_SHOT[1];
    const inside = sx >= t.x + 1 && sx < t.x + t.w - 1 && sy >= t.y + 1 && sy < t.y + t.h - 1;
    // pulse: down for 2 frames, up for 2
    let fire = false;
    if (st.pulse > 0){ st.pulse--; fire = st.pulse >= 2; }
    else if (inside && Math.abs(G.HandDX) <= 2 && Math.abs(G.HandDY) <= 2){ st.pulse = 3; fire = true; }
    return {dirs, fire};
  },
};
// bigant lost: shots that miss (fired into the top-left corner, one per
// press), then wait. With a shot fired, the leaving ant charges when
// Range(1000) > 300 (bigant.c WALK_OFF), else it walks away; each shot
// stirs the random numbers (FirePistol's rng(1)), so the number of misses
// decides which - or, where the random numbers do not depend on them, the
// moment the last round goes (ShotsFired == ammo makes the ant lose
// patience, which moves the decision). LOST_SHOTS: per pathway, a count
// or {shots, at: the frame of the game to start firing} that makes the
// ant charge (found by trying; default 1 shot at frame 20).
const LOST_SHOTS = {
  'game/bigant/7-20A/0/0/lost': 2, 'game/bigant/14-1A/0/0/lost': 2, 'game/bigant/6-1A/0/0/lost': {shots: 10, at: 50},
};
const bigantMiss = {
  max: 60000,
  frame(p, st){
    const G = p.G;
    const plan = process.env.ACTION_LOST_SHOTS ? JSON.parse(process.env.ACTION_LOST_SHOTS) : LOST_SHOTS[st.id] || 1;
    const want = typeof plan === 'number' ? plan : plan.shots, from = typeof plan === 'number' ? 20 : plan.at;
    if (process.env.ACTION_DEBUG && ((st.dn = (st.dn || 0) + 1) % 40 === 1)) p.log(`lost n ${st.dn} hand ${G.HandBrush ? 1 : 0} shots ${G.ShotsFired} ammo ${G.ammo} presses ${st.presses} fp ${G.FirePressed} action ${G.AntAction} state ${G.ant_state && G.ant_state[0]} pat ${G.AntPatience}`);
    if (!G.HandBrush) return {};
    st.n = (st.n || 0) + 1;
    if (st.n < from || (st.presses || 0) >= want) return {dirs: UP | LEFT};
    // presses, not shots: with no rounds left (ammo, two less per kill)
    // a press still stirs the random numbers
    const fire = (st.n & 7) < 3;
    if (fire && (st.n & 7) === 0) st.presses = (st.presses || 0) + 1;
    return {dirs: UP | LEFT, fire};
  },
};

// fire: water on the biggest fire. A splash thrown at (HandX, HandY)
// douses a fire at site s when HandX is within FireX[s] +- 8 and HandY
// within FireY[s] + 56..72 (fire.c ThrowWater); fire held throws every
// frame a splash slot is free.
const FIRE_X = [130, 265, 70, 270, 100, 90, 170, 200], FIRE_Y = [135, 120, 160, 170, 160, 150, 175, 165];
const fireWin = {
  max: 60000,
  frame(p){
    const G = p.G;
    if (!G.HandBrush) return {};
    let best = -1;
    for (let s = 0; s < 8; s++)
      if (G.FireAlive[s] && (best < 0 || G.FireSize[s] > G.FireSize[best] ||
          (G.FireSize[s] === G.FireSize[best] && Math.abs(FIRE_X[s] - G.HandX) < Math.abs(FIRE_X[best] - G.HandX)))) best = s;
    if (best < 0) return {};
    const tx = FIRE_X[best], ty = FIRE_Y[best] + 64;
    const dirs = stick(axis(G.HandX, G.HandDX, tx, 2), axis(G.HandY, G.HandDY, ty, 2));
    const fire = Math.abs(G.HandX - tx) < 7 && Math.abs(G.HandY - ty) < 7;
    return {dirs, fire};
  },
};

// knife: duck the opponent's stab, block his swipe, otherwise swipe (stab
// when he blocks). fight.c: a duck dodges a stab, only a block stops a
// swipe; the opponent parries only what he sees when he picks a move.
const K = {BOBBING: 0, DUCK_RIGHT: 1, BLOCK: 2, DUCK_LEFT: 3, STAB: 4, SWIPE: 5, FAKE: 6, HIT: 7, DEAD: 8, STANDBY: 9};
const knifeWin = {
  max: 60000,
  frame(p){
    const G = p.G, r = G.rival_state;
    if (r === K.STAB) return {dirs: LEFT};
    if (r === K.SWIPE) return {dirs: DOWN};
    if (r === K.BLOCK) return {dirs: UP, fire: true};
    return {dirs: RIGHT, fire: true};
  },
};

// chicken (car.c): push forward once (the pedal sticks), then
//   ice_swerved: keep the centre line road_cx inside hit_left..hit_right
//                (stick left moves it right, right moves it left; centred
//                the truck drifts at random)
//   swerved:     fire while Ice is still far (rod_frame 3..17)
//   crash:       steer away from the middle and hold on
const chicken = kind => ({
  max: 20000,
  frame(p, st){
    const G = p.G;
    st.n = (st.n || 0) + 1;
    if (process.env.ACTION_DEBUG && st.n % 50 === 1) p.log(`chicken n ${st.n} speed ${G.speed} rod ${G.rod_frame} cx ${G.road_cx} run_done ${G.run_done}`);
    if (!G.speed) return {dirs: UP};
    const mid = (G.hit_left + G.hit_right) >> 1;
    if (kind === 'ice_swerved'){
      const cx = G.road_cx;
      return {dirs: cx < mid - 10 ? LEFT : cx > mid + 10 ? RIGHT : 0};
    }
    if (kind === 'swerved') return {fire: G.rod_frame > 2 && G.rod_frame < 12 && !G.swerve};
    return {dirs: G.road_cx > 40 ? RIGHT : 0};
  },
});

// maze fire: the flame thrower held still sets the cell under its nozzle
// alight when it burns (maze.c FlameThrower, ignite); then walk into it
// and stay: more than HAZARD_FRAMES frames on fire colours is KILL_FIRE.
// Tried towards each direction in turn.
const MAZE_DIRS = [RIGHT, DOWN, LEFT, UP];
const mazeFire = {
  max: 20000,
  frame(p, st){
    const G = p.G;
    st.n = (st.n || 0) + 1;
    const d = MAZE_DIRS[(st.k || 0) % 4];
    const t = st.n - (st.t0 || 0);
    if (t < 3) return {dirs: d};                // face d
    if (t < 50) return {fire: true};            // burn the cell ahead
    if (t < 50 + (st.walk || 60)) return {dirs: d};
    st.k = (st.k || 0) + 1; st.t0 = st.n;
    return {};
  },
};

// escape caught (hosp.c): get out of bed (fire), then walk up to the
// nearest doctor or nurse and stay by them: CheckCaught ends the escape
// when the staff near him (MedsNear >= 2) for more than CAUGHTTIME frames.
const H_INBED = 2, H_MEDS = 12;
const escapeCaught = {
  max: 60000,
  frame(p, st){
    const G = p.G;
    st.n = (st.n || 0) + 1;
    if (G.hero_state === H_INBED) return {fire: (st.n & 7) < 3};
    let best = null, bd = 1e9;
    for (let i = 0; i < H_MEDS; i++){
      if (!G.MedType || G.MedType[i] < 1) continue;     // orderlies count 1 only
      const d = Math.abs(G.MedX[i] - G.hero_x) + Math.abs(G.MedY[i] - G.hero_y);
      if (d < bd){ bd = d; best = i; }
    }
    if (best === null) return {};
    const dx = G.MedX[best] - G.hero_x, dy = G.MedY[best] - G.hero_y;
    return {dirs: stick(Math.abs(dx) > 3 ? dx : 0, Math.abs(dy) > 3 ? dy : 0)};
  },
};

// escape escaped (hosp.c): out of bed, out of the room the way the staff
// come in (the room's route PathX/PathY, backwards), along the corridor
// network (CellX/CellY tiles of 48 x 40, CellLinks) to the stairs, down
// the right half of the stairs (floor 2 -> 1: STAIRS_Y0..Y1, STAIRS_MID..
// LIFT_X1), and on floor 1 along the corridors to the way out at the
// bottom (hero_y > EXIT_Y). Walls slide him; the route is replanned on
// each floor from where he stands.
const HOSP = {TILEW: 48, TILEH: 40, STAIRS_DOWN: [442, 222], EXIT_Y: 0x1B8, CELLS: 12, ROOMS: 23};
function hospPlan(G, goal, pre = []){
  const cx = i => G.CellX[i] * HOSP.TILEW + (HOSP.TILEW >> 1), cy = i => G.CellY[i] * HOSP.TILEH + (HOSP.TILEH >> 1);
  const ncell = G.InterCount ? G.InterCount[G.CurrFloor] : HOSP.CELLS;
  const pts = pre.slice();
  let x = pre.length ? pre[pre.length - 1][0] : G.hero_x, y = pre.length ? pre[pre.length - 1][1] : G.hero_y;
  // the room he is in: its route backwards (the first point is outside)
  for (let r = 0; r < HOSP.ROOMS; r++){
    if (pre.length || !(x >= G.RoomX0[r] && x < G.RoomX1[r] && y >= G.RoomY0[r] && y < G.RoomY1[r])) continue;
    const route = [];
    for (let j = 0; j < 12 && G.PathX[r][j]; j++) route.push([G.PathX[r][j], G.PathY[r][j]]);
    // from the route point nearest to him back to the start
    let k = 0, bd = 1e9;
    route.forEach((q, j) => { const d = Math.abs(q[0] - x) + Math.abs(q[1] - y); if (d < bd){ bd = d; k = j; } });
    for (let j = k; j >= 0; j--) pts.push(route[j]);
    if (pts.length){ x = pts[pts.length - 1][0]; y = pts[pts.length - 1][1]; }
    break;
  }
  const near = (px, py) => { let b = 0, bd = 1e9;
    for (let i = 0; i < ncell; i++){ const d = Math.abs(cx(i) - px) + Math.abs(cy(i) - py); if (d < bd){ bd = d; b = i; } }
    return b; };
  const a = near(x, y), z = near(goal[0][0], goal[0][1]);
  // breadth first over the links
  const prev = new Array(ncell).fill(-2); prev[a] = -1;
  const q = [a];
  while (q.length){ const c = q.shift(); if (c === z) break;
    for (let j = 0; j < 3; j++){ const n = G.CellLinks[c][j]; if (n >= 0 && n < ncell && prev[n] === -2){ prev[n] = c; q.push(n); } } }
  const path = [];
  for (let c = z; c >= 0; c = prev[c]) path.unshift(c);
  for (const c of path) pts.push([cx(c), cy(c)]);
  for (const g of goal) pts.push(g);
  // no detour past a point further on along the same corridor: a, b, c on
  // one line with c between a and b -> a, c
  const between = (a, b, c) => (a[1] === b[1] && b[1] === c[1] && (c[0] - a[0]) * (c[0] - b[0]) <= 0) ||
    (a[0] === b[0] && b[0] === c[0] && (c[1] - a[1]) * (c[1] - b[1]) <= 0);
  for (let i = 1; i + 1 < pts.length; i++)
    if (between(pts[i - 1], pts[i], pts[i + 1])){ pts.splice(i, 1); i = Math.max(0, i - 2); }
  return pts;
}
const escapeOut = {
  max: 60000,
  frame(p, st){
    const G = p.G;
    st.n = (st.n || 0) + 1;
    if (G.hero_state === H_INBED) return {fire: (st.n & 7) < 3};
    if (st.floor !== G.CurrFloor || !st.pts){
      st.floor = G.CurrFloor;
      if (G.CurrFloor === 2){
        // to the corridor above the stairs, then onto their right half
        // the stairs room is open at the top over its left half on
        // floor 2 (over the right half on floor 1), and the rail between
        // the halves ends at the bottom: down the left half, round the
        // rail's end, up into the right half
        st.pts = hospPlan(G, [[408, 180], [408, 215], [410, 262], [442, 262], [442, 225]]);
      } else {
        // floor 1: the way out is at the bottom past the nurses' desk
        // (the GUARD nurses stand either side of it): the lowest cell
        // nearest to them, then straight down
        const n = G.InterCount ? G.InterCount[G.CurrFloor] : HOSP.CELLS;
        const guards = [];
        for (let i = 0; i < H_MEDS; i++) if (G.MedState[i] === 5) guards.push(G.MedX[i]);
        const deskX = guards.length ? guards.reduce((a, b) => a + b) / guards.length : 360;
        let low = 0;
        for (let i = 1; i < n; i++)
          if (G.CellY[i] > G.CellY[low] || (G.CellY[i] === G.CellY[low] &&
              Math.abs(G.CellX[i] * HOSP.TILEW + 24 - deskX) < Math.abs(G.CellX[low] * HOSP.TILEW + 24 - deskX))) low = i;
        const lx = G.CellX[low] * HOSP.TILEW + 24, ly = G.CellY[low] * HOSP.TILEH + 20;
        // off the stairs (up the right half to the door over it) first
        const pre = G.hero_x >= 384 && G.hero_x < 456 && G.hero_y >= 190 && G.hero_y < 280 ? [[442, 225], [442, 180]] : [];
        st.pts = process.env.ACTION_F1 ? pre.concat(JSON.parse(process.env.ACTION_F1)) : hospPlan(G, [[lx, ly], [lx, HOSP.EXIT_Y + 40]], pre);
      }
      st.i = 0; st.stuck = 0;
      p.log(`escape: floor ${G.CurrFloor} from ${G.hero_x},${G.hero_y}: ${JSON.stringify(st.pts)}`);
      if (process.env.ACTION_DEBUG){
        const A = (k, n) => Array.from({length: n}, (_, i) => G[k][i]);
        p.log(`escape: cells ${JSON.stringify(A('CellX', 12))} ${JSON.stringify(A('CellY', 12))} links ${JSON.stringify(A('CellLinks', 12).map(l => Array.from(l)))}`);
        p.log(`escape: meds ${JSON.stringify(A('MedX', 12))} ${JSON.stringify(A('MedY', 12))} type ${JSON.stringify(A('MedType', 12))} state ${JSON.stringify(A('MedState', 12))} wheel ${G.WheelX[0]},${G.WheelY[0]}`);
        p.log(`escape: furn ${JSON.stringify(A('FurnKind', 22))} ${JSON.stringify(A('FurnX', 22))} ${JSON.stringify(A('FurnY', 22))}`);
        p.log(`escape: rooms ${JSON.stringify(Array.from({length: 23}, (_, i) => [G.RoomX0[i], G.RoomY0[i], G.RoomX1[i], G.RoomY1[i], G.RoomDoor[i]]))}`);
      }
    }
    if (G.NewFloor !== G.CurrFloor) return {};
    // the staff: keep away from anyone within reach (two or more weigh
    // enough to corner him, CheckCaught), backing off the way he came
    let mi = -1, md = 1e9;
    for (let i = 0; i < H_MEDS; i++){
      const d = Math.max(Math.abs(G.MedX[i] - G.hero_x), Math.abs(G.MedY[i] - G.hero_y));
      if (d < md){ md = d; mi = i; }
    }
    if (mi >= 0 && md < (+process.env.ACTION_AVOID || 40) && st.i > 0){
      // ahead of him on the way: back off towards the last point passed;
      // behind him: go on
      const t = st.pts[st.i], b = st.pts[st.i - 1];
      const wx = t[0] - G.hero_x, wy = t[1] - G.hero_y, ax = G.MedX[mi] - G.hero_x, ay = G.MedY[mi] - G.hero_y;
      if (wx * ax + wy * ay > 0){
        const bx = b[0] - G.hero_x, by = b[1] - G.hero_y;
        return {dirs: stick(Math.abs(bx) > 2 ? bx : -Math.sign(ax), Math.abs(by) > 2 ? by : -Math.sign(ay))};
      }
    }
    const t = st.pts[Math.min(st.i, st.pts.length - 1)];
    const dx = t[0] - G.hero_x, dy = t[1] - G.hero_y;
    if (Math.abs(dx) <= 3 && Math.abs(dy) <= 3 && st.i < st.pts.length - 1){ st.i++; st.stuck = 0; }
    if (st.lx === G.hero_x && st.ly === G.hero_y) st.stuck++; else st.stuck = 0;
    st.lx = G.hero_x; st.ly = G.hero_y;
    if (process.env.ACTION_SHOT && st.n % 100 === 0)
      shot(p, `${process.env.ACTION_SHOT}/escape-${String(st.n).padStart(5, '0')}-f${G.CurrFloor}-${G.hero_x}-${G.hero_y}-cam${G.cam_x}-${G.cam_y}.png`);
    if (process.env.ACTION_DEBUG && st.n % 50 === 0) p.log(`escape n ${st.n} hero ${G.hero_x},${G.hero_y} floor ${G.CurrFloor} target ${st.i} ${t} state ${G.hero_state} caught ${G.CaughtTime}`);
    return {dirs: stick(Math.abs(dx) > 2 ? dx : 0, Math.abs(dy) > 2 ? dy : 0)};
  },
};
const hospDump = {
  max: 400,
  frame(p, st){
    const G = p.G;
    st.n = (st.n || 0) + 1;
    if (st.n === 5){
      const A = (k, n) => Array.from({length: n}, (_, i) => G[k][i]);
      const nc = 12;
      p.log('HOSP floor ' + G.CurrFloor + ' hero ' + G.hero_x + ',' + G.hero_y + ' state ' + G.hero_state + ' room ' + G.HeroRoom + ' cell ' + G.HeroCell);
      p.log('cells ' + JSON.stringify(A('CellX', nc)) + ' ' + JSON.stringify(A('CellY', nc)) + ' links ' + JSON.stringify(Array.from({length: nc}, (_, i) => [0,1,2].map(j => G.CellLinks[i][j]))));
      p.log('rooms ' + JSON.stringify(Array.from({length: 23}, (_, i) => [G.RoomX0[i], G.RoomY0[i], G.RoomX1[i], G.RoomY1[i], G.RoomDoor[i], A2(G.PathX[i]), A2(G.PathY[i])])));
      function A2(a){ return Array.from({length: 12}, (_, j) => a[j]); }
      p.log('counts ' + JSON.stringify([G.InterCount, G.room_count, G.door_count].map(x => x && Array.from(x))));
    }
    return {};
  },
};
// knife lost: fire once (ends the opening standoff: the drive-in's Ice
// waits for it), then stand still and take the blows
const knifeLose = {
  max: 60000,
  frame(p, st){
    st.n = (st.n || 0) + 1;
    if (process.env.ACTION_DEBUG && (st.n < 120 || st.n % 100 === 1)) p.log(`knife n ${st.n} rr ${p.G.RivalRoutine} rs ${p.G.RivalStep} kind ${p.G.RivalKind} hero ${p.G.HeroState} rival ${p.G.rival_state} standoff ${p.G.StandoffTimer} level ${p.G.FightLevel} over ${p.G.FightOver} hh ${p.G.hero_health} rh ${p.G.rival_health}`);
    return {fire: st.n > 30 && st.n < 34};
  },
};

// the game is decided (the loop is running out): no more input
const DECIDED = {
  bigant: G => G.ant_done, fire: G => G.ant_done, chicken: G => G.run_done, maze: G => G.maze_over,
  escape: G => G.maze_over, knife: G => G.FightOver || G.rival_state === K.DEAD || G.HeroState === K.DEAD,
};

const REAL = {
  bigant: {walked_away: idle, killed: bigantKill, lost: bigantMiss},
  knife: {lost: knifeLose, won: knifeWin},
  fire: {lost: idle, won: fireWin},
  maze: {ant: idle, fire: mazeFire},
  escape: {caught: escapeCaught, escaped_try: escapeOut, dump: hospDump},
  chicken: {crash: chicken('crash'), swerved: chicken('swerved'), ice_swerved: chicken('ice_swerved')},
};

// outcomes play cannot reach in the port (the reason is a finding; the
// outcome stays forced): (game, outcome, G) -> reason | null
const NOT_PLAYABLE = (r, G) => r.game === 'knife' && r.outcome === 'lost' && G.CurrMapLoc === 38
  ? "Ice (the drive-in showdown, FightLevel 2) never attacks after his first scripted BOBBING: his bobbing strip loops " +
    "(DLE CurrLine 3,5,3,... never NumLines-1), so MoveRival never picks another move; an idle hero bleeds to 0 but is " +
    "never hit again, and only a hit kills" : null;
function realStrategy(r, ctx){
  const mode = MODE();
  if (ctx && ctx.player && NOT_PLAYABLE(r, ctx.player.G)) return null;
  if (mode === 'probe')        // what idling gives (exploration), for the game the pathway is about
    return ctx && ctx.pathway && (ctx.pathway.game || ctx.pathway.kind) === r.game
      ? (process.env.ACTION_PROBE ? REAL[r.game][process.env.ACTION_PROBE] : idle) : null;
  if (mode !== 'real' && mode !== 'real-only') return null;
  return (REAL[r.game] || {})[r.outcome] || null;
}

// Play one game of the run for real: press the lines before it, run the
// strategy every frame while its entry is on the stack, press its texts
// after it until the shell has the screen or the next game starts.
async function playReal(ctx, r, strat, last){
  const p = ctx.player, entryName = play.GAMES[r.game].entry;
  const t0 = p.frame, st = {id: ctx.pathway && ctx.pathway.id};
  let entry = null;
  for (;;){
    if (!entry){
      const e = p._find(entryName);
      if (e && !e.gone) entry = e;
    }
    const s = p.screen();
    if (entry && entry.gone){
      p.inject({dirs: 0, fire: false});
      break;
    }
    if (!entry){
      if (s.waiting && (TEXT_KINDS.has(s.kind) || s.prompt)){
        p.gameLines.push(...(s.lines || []).filter(Boolean));
        await p.press();
        continue;
      }
      if (s.waiting && SHELL.has(s.kind) && s.kind !== 'map' && s.kind !== 'mapmessage')
        throw new ctx.Fail(`real play: ${r.game} did not start, the game shows ${play.describe(s)}`);
      if (p.frame - t0 > 20000) throw new ctx.Fail(`real play: ${r.game} did not start in 20000 frames`);
      await p.step(1);
      continue;
    }
    if (s.waiting && s.prompt){            // a text inside the game
      p.gameLines.push(...(s.lines || []).filter(Boolean));
      await p.press();
      continue;
    }
    if (process.env.ACTION_DEBUG && (st._i = (st._i || 0) + 1) % 100 === 1) ctx.log(`real ${r.game}: screen ${play.describe(s)} stack ${p.stack.map(e => e.name).join('>')}`);
    // decided: let go of everything, so that no press or push carries over
    // into what follows in the same frame (the town map takes a trip on a
    // held button)
    const inp = DECIDED[r.game] && DECIDED[r.game](p.G) ? {} : strat.frame(p, st) || {};
    p.inject({dirs: inp.dirs || 0, fire: !!inp.fire});
    if (p.frame - t0 > (strat.max || +process.env.ACTION_MAX || 60000)) throw new ctx.Fail(`real play: ${r.game} still running after ${p.frame - t0} frames`);
    await p.step(1);
  }
  const got = RESULT[r.game](p.G);
  p.forced.push({game: r.game, outcome: r.outcome, real: true, result: got, frames: p.frame - t0, frame: p.frame});
  ctx.log(`real play: ${r.game} -> ${got} in ${p.frame - t0} frames`);
  if (got !== r.outcome && MODE() !== 'probe') throw new ctx.Fail(`real play: ${r.game} ended ${got}, the pathway wants ${r.outcome}`);
  if (!last) return;
  // the game's texts after it, until the shell (or a game no hook takes)
  const t1 = p.frame;
  for (;;){
    const s = p.screen();
    if (s.waiting && SHELL.has(s.kind)) return;
    if (p.ended()) return;
    // another game starts with no shell screen in between (the battle
    // after a giant ant at the Mine Tunnel): the next decision's
    const g = p._game();
    if (g && g !== entry && !g.gone && g.frame >= entry.frame){ ctx.log(`real play: ${g.game} starts next`); return; }
    if (s.waiting && (s.prompt || s.kind === 'message')){
      p.gameLines.push(...(s.lines || []).filter(Boolean));
      await p.press();
      continue;
    }
    if (p.frame - t1 > 60000) throw new ctx.Fail(`real play: ${r.game} did not hand back`);
    await p.step(1);
  }
}

// ---- the handler ------------------------------------------------------------------
async function action(ctx, inp){
  const p = ctx.player, mode = MODE();
  const run = ctx.gameRun || [{game: inp.game, outcome: String(inp.outcome), next: null}];
  const n0 = p.forced.length;
  // the games with a real strategy played, the others forced
  if (mode === 'real-only' && !run.some(r => realStrategy(r, ctx)))
    throw new ctx.Skip(`no real strategy for ${run.map(r => r.game + '/' + r.outcome).join(', ')}`);
  for (let i = 0; i < run.length;){
    const strat = realStrategy(run[i], ctx);
    if (strat){ await playReal(ctx, run[i], strat, i === run.length - 1); i++; continue; }
    let j = i;
    while (j < run.length && !realStrategy(run[j], ctx)) j++;
    const [first, ...then] = run.slice(i, j);
    await p.forceOutcome(first.game, first.outcome, {next: first.next, then});
    i = j;
  }
  // every game of the run must have been taken in its own loop; a chained
  // one may legitimately not come (a killed ant in the Mine Tunnel has no
  // battle): a note, the end save shows what happened
  const got = p.forced.slice(n0);
  run.forEach((r, i) => {
    const hit = got.find(f => f.game === r.game && f.outcome === r.outcome);
    if (hit) return;
    if (i === 0) throw new ctx.Fail(`${r.game}/${r.outcome}: the game's loop was not reached`);
    ctx.note(`${r.game}/${r.outcome} not reached (the game went back to the shell after ${run[i - 1].game})`);
  });
}

const handles = {};
for (const g of OWN) handles['game:' + g] = action;

module.exports = {family: 'action', shot, handles, REAL, RESULT, realStrategy, playReal};

// ---- the suite ------------------------------------------------------------------
const KINDS_IDS = ['game/bigant/*', 'game/maze/*', 'game/escape/*', 'game/knife/*', 'game/fire/*', 'chicken/*'];

function suite(){
  const fs = require('fs'), path = require('path'), {spawnSync} = require('child_process');
  const story = require('../story.js');
  const {OUT_ROOT} = require('../pathways.js');
  const argv = process.argv.slice(2), opt = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--'))
    opt[argv[i].slice(2)] = i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  const run = opt.out || 'action', jobs = String(opt.jobs || 24), mode = opt.mode || 'both';
  const ids = opt.ids || KINDS_IDS.join(',');
  const sweep = path.join(__dirname, '..', 'sweep.js');
  const doSweep = (name, env) => {
    console.log(`== ${name}: PLAY_ACTION=${env}`);
    const r = spawnSync(process.execPath, [sweep, '--out', name, '--ids', ids, '--jobs', jobs, '--quiet',
      '--timeout', String(opt.timeout || 300)], {env: Object.assign({}, process.env, {PLAY_ACTION: env}), stdio: 'inherit'});
    if (r.status) throw new Error(`sweep ${name} exited ${r.status}`);
    return JSON.parse(fs.readFileSync(path.join(OUT_ROOT, name, 'results.json'), 'utf8')).results;
  };
  const bad = [], notes = [];
  const ok = r => r.status === 'pass' || r.status === 'as-original';
  // every selected pathway must come back from each sweep (none lost)
  const want = (() => {
    const sel = String(ids).split(','), exact = new Set(sel.filter(i => !i.endsWith('*')));
    const pre = sel.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    return story.load().pathways.filter(p => exact.has(p.id) || pre.some(x => p.id.startsWith(x))).map(p => p.id);
  })();
  const complete = (name, rs) => {
    const got = new Set(rs.map(r => r.id)), lost = want.filter(i => !got.has(i));
    if (!want.length) bad.push(`${name}: no pathway selected`);
    if (lost.length) bad.push(`${name}: ${lost.length} pathways have no result: ${lost.slice(0, 5).join(' ')}`);
  };
  // a pass counts only when every input of the six games the pathway has
  // was taken in that game's own loop with that outcome (forced, or played
  // and ended so): a run another driver took (war.js before a maze) must
  // not pass with the pathway's own game never run
  const ownTaken = (name, rs) => {
    for (const r of rs){
      if (!ok(r)) continue;
      for (const i of story.byId(r.id).inputs || []){
        if (i.decision !== 'game' || !OWN.includes(i.game)) continue;
        const o = String(i.outcome);
        if (!(r.forced || []).some(f => f.game === i.game && f.outcome === o && (!f.real || f.result === o)))
          bad.push(`${name} ${r.id}: passed but ${i.game}/${o} was never taken in its loop (${(r.forced || []).map(f => f.game + '/' + (f.real ? 'real ' + f.result : f.outcome)).join(', ') || 'nothing'})`);
      }
    }
  };
  // passes where the ORIGINAL run failed: judged by the oracle alone (no
  // end save of the original's to agree with) - listed, never silent
  const passedWhereOriginalFailed = (name, rs) => {
    const l = rs.filter(r => ok(r) && r.original && r.original.status !== 'pass');
    if (l.length) console.log(`${name}: ${l.length} pass where the original run did not (judged by the oracle only; see notes)`);
    for (const r of l) notes.push(`${name} ${r.id}: pass (${r.vs_original}) where the original was ${r.original.status}: ${String(r.original.reason).slice(0, 120)}`);
  };
  let forced = null, real = null;
  if (mode === 'both' || mode === 'force'){
    forced = doSweep(run + '-force', 'force');
    complete('force', forced);
    for (const r of forced){
      if (ok(r)) continue;
      // the original failed too, with no end save to compare: a finding
      // to look at, not a regression of this run - but only a 'fail' (the
      // port ran the pathway to its end); a skip, error or timeout never
      // ran it, whatever the original did
      const soft = r.status === 'fail' && !(r.original && r.original.status === 'pass');
      const tag = soft ? 'fail (original ' + (r.original ? r.original.status : 'none') + ')' : 'FAIL';
      (soft ? notes : bad).push(`force ${r.id}: ${tag}: ${r.status}: ${String(r.reason).slice(0, 200)}`);
    }
    // every outcome of every game of the six kinds taken in its own loop
    // in at least one pathway (the forced record names it)
    const outcomes = new Set(), seen = new Set();
    for (const p of story.load().pathways) if (want.includes(p.id))
      for (const i of p.inputs || []) if (i.decision === 'game' && OWN.includes(i.game)) outcomes.add(i.game + '/' + i.outcome);
    for (const r of forced) if (ok(r)) for (const f of r.forced || []) seen.add(f.game + '/' + f.outcome);
    for (const o of outcomes) if (!seen.has(o)) bad.push(`force: outcome ${o} was never taken in its game's loop`);
    console.log(`forced: ${[...outcomes].filter(o => seen.has(o)).length}/${outcomes.size} outcomes of the six games taken in their loops`);
    // every game of the pathway taken in its own loop (forced or real)
    for (const r of forced) if (ok(r) && !(r.forced || []).length && /\/(killed|lost|walked_away|won|nest|escaped|caught|crash|swerved|ice_swerved|ant|fire|collapsed|collapse_then_ant)$/.test(r.id))
      notes.push(`force ${r.id}: no game was forced (the input's game did not run)`);
    ownTaken('force', forced);
    passedWhereOriginalFailed('force', forced);
  }
  if (mode === 'both' || mode === 'real'){
    real = doSweep(run + '-real', 'real-only');
    complete('real', real);
    const byId = {};
    for (const r of forced || []) byId[r.id] = r;
    let played = 0, same = 0, unplayed = 0, ownPlayed = 0;
    const ownOf = id => id.startsWith('chicken/') ? 'chicken' : id.split('/')[1];
    for (const r of real){
      if (r.status === 'skip' && /no real strategy/.test(r.reason)) continue;
      // nothing played for real (another driver - war.js - took the run,
      // forced): a pass here proves nothing about play; not counted
      const reals = (r.forced || []).filter(f => f.real);
      if (ok(r) && !reals.length){
        unplayed++;
        const own = (story.byId(r.id).inputs || []).find(i => i.decision === 'game' && i.game === ownOf(r.id));
        if (own && (REAL[own.game] || {})[String(own.outcome)])
          notes.push(`real ${r.id}: ${own.game}/${own.outcome} has a strategy but was forced (${(r.forced || []).map(f => f.game + '/' + f.outcome).join(', ')})`);
        continue;
      }
      played++;
      if (reals.some(f => f.game === ownOf(r.id))) ownPlayed++;
      if (!ok(r)){ bad.push(`real ${r.id}: ${r.status}: ${String(r.reason).slice(0, 200)}`); continue; }
      const f = byId[r.id];
      if (!f) continue;               // --mode real: no forced run to compare with
      const re = path.join(r.dir, 'end.ICFTD'), fe = path.join(f.dir, 'end.ICFTD');
      if (fs.existsSync(re) !== fs.existsSync(fe))
        bad.push(`real ${r.id}: an end save in only one of the real (${fs.existsSync(re)}) and forced (${fs.existsSync(fe)}) runs`);
      else if (fs.existsSync(re)){
        const d = story.diff(fs.readFileSync(re), fs.readFileSync(fe));
        if (d.diffs.length) bad.push(`real ${r.id}: end save differs from the forced run's: ${d.diffs.join('; ').slice(0, 200)}`);
        else same++;
      }
    }
    if (!forced) notes.push('real: no forced run in this mode, end saves not compared with it');
    ownTaken('real', real);
    console.log(`real play: ${played} pathways played (at least one game for real; ${ownPlayed} their own game), ` +
      `${same} with the forced run's end save; ${unplayed} passed with nothing played for real (not counted)`);
    // a giant ant that walked away where the pathway wants it to charge:
    // the plan of misses (LOST_SHOTS) needs tuning for this port's random
    // numbers: try others, report the one that works
    for (let i = bad.length - 1; i >= 0; i--){
      const m = /^real (\S+): fail: real play: bigant ended walked_away, the pathway wants lost/.exec(bad[i]);
      if (!m) continue;
      const plans = [1, 2, 3, 4].concat([30, 50, 70, 90, 110, 130, 150, 170, 190, 210].map(at => ({shots: 12, at})));
      const pw = path.join(__dirname, '..', 'pathways.js');
      let found = null;
      for (const plan of plans){
        const out = path.join(OUT_ROOT, run + '-tune', m[1].replace(/\//g, '_'));
        const r = spawnSync(process.execPath, [pw, 'run', m[1], '--out', out, '--quiet'],
          {env: Object.assign({}, process.env, {PLAY_ACTION: 'real', ACTION_LOST_SHOTS: JSON.stringify(plan)}), encoding: 'utf8'});
        try { if (JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8')).status === 'pass'){ found = plan; break; } } catch (e) {}
      }
      // still a problem: the driver as it stands fails this pathway until
      // LOST_SHOTS has the plan
      if (found) bad[i] += ` (tuned: LOST_SHOTS ${JSON.stringify(found)} makes the ant charge - update the table)`;
    }
  }
  const count = rs => rs && rs.reduce((c, r) => (c[r.status] = (c[r.status] || 0) + 1, c), {});
  console.log('forced:', JSON.stringify(count(forced)), ' real:', JSON.stringify(count(real)));
  for (const n of notes) console.log('note: ' + n);
  for (const b of bad) console.log('BAD: ' + b);
  console.log(bad.length ? `${bad.length} problems` : 'ok');
  process.exit(bad.length ? 1 : 0);
}

module.exports.suite = suite;
if (require.main === module) suite();
