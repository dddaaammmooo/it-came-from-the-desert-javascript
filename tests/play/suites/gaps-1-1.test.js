#!/usr/bin/env node
'use strict';
// tests/play/suites/gaps-1-1.test.js - coverage gaps closed by real play
// (the play API, tests/play/play.js; the bots' plumbing of
// tests/play/suites/action-play.test.js: start, attempt, drive).
//
//   node tests/play/suites/gaps-1-1.test.js [--parts escape,flight,emergency,coverage] [--jobs N]
//   node tests/play/suites/gaps-1-1.test.js --one ID [--bot escape|flight-killed|...] [--variant V] [--clock C] [--debug]
//
// Parts:
//  escape    - the hospital escape played to 'escaped' (F-160) by a planning
//              bot (below): ward -> stairs (floor 2 -> 1, the palette fade)
//              -> past the desk nurses -> out; asserts maze_over 8,
//              Success 1, AutoLoc 0, UniversalFlag 0 and the end save equal
//              to the original's end.ICFTD; sub-checks in the same run:
//              CurrFloor changed, FadeDown faded every colour to black, the
//              wheelchair left with FindWheelSpot (PushX/PushY), the other
//              patient (OBJ_PATIENT2) screams (PlayScream2: E.audio voice 3
//              at period 190).
//  flight    - the flight's ground battle after a good landing: 'killed'
//              (F-126: out of the plane, stand still) and 'won' (F-129:
//              grenades until the ants are driven off) on a day with ants.
//  emergency - the emergency landing's walk home (F-125): a model of
//              wgamer.c's WPenalty against the clock after the walk, Tire
//              and AntBattle once an hour, the midnight rules; one landing
//              near the field compared byte for byte with the original.
//  coverage  - V8 block coverage over the sweep + suites + unit tests +
//              driver self-tests (NODE_V8_COVERAGE), build/webport/play/round5/uncalled.json.
//
// Outputs only under build/webport/play/gaps-1-1/ and build/webport/play/round5/.
const fs = require('fs'), path = require('path');
const {fork, spawn} = require('child_process');
const AP = require('./action-play.test.js');
const play = require('../play.js');
const story = require('../story.js');
const pathways = require('../pathways.js');

const OUT = path.join(pathways.OUT_ROOT, 'gaps-1-1');
const DIRS = AP.DIRS;
let DEBUG = !!process.env.GAPS_DEBUG;

// wrap C[name] with before/after observers (AP.observe), once per player
function spy(p, name, before, after){
  p._gapSpies = p._gapSpies || {};
  if (p._gapSpies[name]) return;
  p._gapSpies[name] = true;
  AP.observe(p, name, before, after);
}

// =====================================================================
// The hospital escape (hosp.js). What decides it (read in hosp.c):
// - he walks 3 px across / 2 down a pass (in the wheelchair 4 / 3), the
//   staff 2 / 2; CheckCaught counts CaughtTime while DoorChase or
//   MedsNear >= 2 (within 24 px: orderly 1, doctor 2, nurse 3), and at 20
//   he cannot move (outside a room), at 33 he is caught;
// - leaving a room sounds the alarm; a strolling one in line with him
//   (same tile row / column, between it and its goal) chases;
// - floor 2's stairs down: 200 < y < 240, 428 < x < 456 (CheckFloor), the
//   door to them (door 0, a slow door: not opened in the chair);
// - floor 1: out below y 440 between the desk nurses (x 328, 384), who
//   chase whoever is at x 240..432, y >= 400 once the alarm is on.
// The bot plans over the floor's walls (AP.hospClear: the tiles' wall pens
// round him as WallPush probes them, doors open), Dijkstra on his own
// step lattice, with a cost round each member of the staff by how much it
// adds to MedsNear, re-planned every few passes as they move.
// =====================================================================
const HOSP = {STAIRS_Y0: 200, STAIRS_Y1: 240, STAIRS_MID: 0x1AC, LIFT_X0: 0x180, LIFT_X1: 0x1C8, LIFT_Y0: 0x118, LIFT_Y1: 0x140,
  EXIT_Y: 0x1B8, DESK_X0: 0xF0, DESK_X1: 0x1B0, DESK_Y: 0x190};
const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
function hospGridPlan(G, x0, y0, goal, costAt, block, cache){
  const W = Math.ceil((G.TMap.length / G.TMapH) * 48 / 3) + 2, H = Math.ceil(G.TMapH * 40 / 2) + 2;
  const ax = ((x0 % 3) + 3) % 3, ay = ((y0 % 2) + 2) % 2;
  const ck = `${G.CurrFloor}:${ax}:${ay}:${G.hero_state === 1 ? 'roll' : 'walk'}`;
  const walls = cache[ck] || (cache[ck] = new Uint8Array(W * H));
  const gx0 = (x0 - ax) / 3, gy0 = (y0 - ay) / 2;
  if (gx0 < 0 || gy0 < 0 || gx0 >= W || gy0 >= H) return null;
  const N = W * H, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
  const heap = [];
  const push = (d, id) => { heap.push([d, id]); let i = heap.length - 1; while (i){ const j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length){ heap[0] = last; let i = 0; for (;;){ const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
  const s0 = gy0 * W + gx0;
  dist[s0] = 0; push(0, s0);
  while (heap.length){
    const [d, id] = pop();
    if (d > dist[id]) continue;
    const gx = id % W, gy = (id - gx) / W, x = gx * 3 + ax, y = gy * 2 + ay;
    if (id !== s0 && goal(x, y)){
      const pts = [];
      for (let k = id; k !== s0 && k >= 0; k = prev[k]){ const kx = k % W; pts.push([kx * 3 + ax, ((k - kx) / W) * 2 + ay]); }
      return pts.reverse();
    }
    for (const [ux, uy] of D8){
      const nx = gx + ux, ny = gy + uy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nid = ny * W + nx, px = nx * 3 + ax, py = ny * 2 + ay;
      if (!walls[nid]) walls[nid] = AP.hospClear(G, px, py) ? 1 : 2;
      if (walls[nid] === 2) continue;
      if (ux && uy && !AP.hospClear(G, gx * 3 + ax + 3 * ux, gy * 2 + ay)) continue;
      if (block && block(px, py)) continue;
      const nd = d + (ux && uy ? 1.05 : 1) + costAt(px, py);
      if (nd < dist[nid]){ dist[nid] = nd; prev[nid] = id; push(nd, nid); }
    }
  }
  return null;
}
// what one member of the staff adds to MedsNear
const medWeight = t => t + 1;
// a seeded PRNG (mulberry32): the bot's choices are a function of its seed
function rng32(seed){
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
}
// geodesic distance (passes) on his step lattice to a goal region, the
// staff ignored: the search's measure of progress
function hospField(G, goal, cache, key){
  if (cache[key]) return cache[key];
  const W = Math.ceil((G.TMap.length / G.TMapH) * 48 / 3) + 2, H = Math.ceil(G.TMapH * 40 / 2) + 2;
  const d = new Float32Array(W * H).fill(Infinity), q = [];
  const clear = new Int8Array(W * H).fill(-1);
  const ok = id => { if (clear[id] < 0){ const gx = id % W, gy = (id - gx) / W; clear[id] = AP.hospClear(G, gx * 3, gy * 2) ? 1 : 0; } return clear[id]; };
  for (let id = 0; id < W * H; id++){ const gx = id % W, gy = (id - gx) / W; if (goal(gx * 3, gy * 2) && ok(id)){ d[id] = 0; q.push(id); } }
  for (let qi = 0; qi < q.length; qi++){
    const id = q[qi], gx = id % W, gy = (id - gx) / W;
    for (const [ux, uy] of D8){
      const nx = gx + ux, ny = gy + uy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nid = ny * W + nx;
      if (d[nid] !== Infinity || !ok(nid)) continue;
      d[nid] = d[id] + 1; q.push(nid);
    }
  }
  const f = (x, y) => {
    let best = Infinity;
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [0, -1], [-1, -1], [1, -1], [-1, 1]]){
      const gx = Math.round(x / 3) + ox, gy = Math.round(y / 2) + oy;
      if (gx >= 0 && gy >= 0 && gx < W && gy < H) best = Math.min(best, d[gy * W + gx]);
    }
    return best;
  };
  cache[key] = f;
  return f;
}
// The escape: a policy (planner + seeded random choices) whose run can be
// replayed. p._escPlan = {prefix: [input codes a pass], seed, need: {patient2,
// chair}}: the first prefix.length passes take the recorded inputs, then the
// policy plays; every pass's input and progress are recorded
// (p.escapeChecks.record / .timeline) so a search (escapeSearch) can go on
// from the best point of the best run. Inputs only, through the stick.
const ESC_EXIT = {x: 356, y: 0x1B8};
let ESC_PLAN = null;
async function botEscape(p, goal, entry, v, r, ctx){
  if (goal !== 'escaped') return AP.BOTS_ORIG.escape(p, goal, entry, v, r, ctx);
  const G = p.G, H = HOSP;
  const plan = ESC_PLAN || {prefix: [], seed: 1 + v, need: {}};
  const need = plan.need || {};
  const rand = rng32(plan.seed);
  const st = {n: 0, path: null, plannedAt: -1e9, cache: {}, fields: {}, floorSeen: [G.CurrFloor], fadeSteps: 0, fadeBlack: null,
    chairOff: null, scream2: 0, up: 0, record: [], timeline: [], waitUntil: 0, noise: null, noiseAt: -1e9, lured: 0,
    awayTarget: null, awayUntil: 0, chairOnFloor: 0, events: []};
  p.escapeChecks = st;
  const log = m => { if (ctx && DEBUG) ctx.log(`esc ${st.n}: ${m}`); };
  // sub-check spies: FindWheelSpot (leaving the chair), PlayScream2, and
  // the audio voice it starts
  spy(p, 'FindWheelSpot', null, () => {
    const c = p.escapeChecks;
    c.findWheel = {PushX: G.PushX, PushY: G.PushY, hero: [G.hero_x, G.hero_y], frame: p.frame};
    if (G.PushX && !c.chairOff) c.chairOff = c.findWheel;
  });
  spy(p, 'PlayScream2', () => { const c = p.escapeChecks; c.scream2++; c.scream2Frame = p.frame; });
  if (!p._gapAudio){
    p._gapAudio = true;
    const a = p.E.audio, start = a.start;
    a.start = function(vc, h, bytes, period, vol){ (p._gapVoices = p._gapVoices || []).push({v: vc, period, vol, frame: p.frame}); return start.apply(this, arguments); };
  }
  // random choices of this seed
  const prm = {
    chair: need.chair ? true : rand() < 0.5,
    costNear: 40 + rand() * 80, costLine: 2 + rand() * 12, costChase: 4 + rand() * 30, noiseAmp: rand() * 6,
    waitP: rand() * 0.04, lureSide: rand() < 0.7 ? 'right' : 'left', awayPasses: 40 + Math.floor(rand() * 260),
    exitClear: 70 + rand() * 120,
  };
  st.prm = prm;
  const stairsGoal = (px, py) => py > H.STAIRS_Y0 + 6 && py < H.STAIRS_Y1 - 6 && px > H.STAIRS_MID + 5 && px < H.LIFT_X1 - 5;
  const exitGoal = (px, py) => py > H.EXIT_Y + 2;
  const p2i = () => [...Array(G.FurnCount[G.CurrFloor]).keys()].find(i => G.FurnKind[i] === 1);
  const p2Goal = () => {
    const i = p2i(); if (i === undefined) return null;
    const fx = G.FurnX[i], fy = G.FurnY[i], fw = G.FurnW[1], fh = G.FurnH[1];
    return (px, py) => px > fx - 3 && px < fx + fw + 3 && py > fy - 7 && py < fy + fh + 7;
  };
  // progress: stages done, then the way left to the stage's goal
  const progress = () => {
    const x = G.hero_x, y = G.hero_y;
    if (G.Success) return 100;
    if (G.CurrFloor === 2 || G.NewFloor === 1 && G.CurrFloor === 2){
      let sc = 0;
      if (need.patient2){
        if (!st.scream2){ const g = p2Goal(); return g ? 1 - Math.min(1, hospField(G, g, st.fields, 'p2')(x, y) / 600) : 0; }
        sc += 1;
      }
      if (need.chair){
        if (!st.chairOff){
          if (G.hero_state === 1) sc += 1;
          else { const wx = G.WheelX[0], wy = G.WheelY[0]; return sc + 1 - Math.min(1, (Math.abs(wx - x) / 3 + Math.abs(wy - y) / 2) / 600); }
          return sc + 1 - Math.min(1, hospField(G, (px, py) => Math.abs(px - 410) <= 6 && py >= 170 && py <= 188, st.fields, 'roll2')(x, y) / 600);
        }
        sc += 2;
      }
      if (G.NewFloor === 1) return sc + 3;
      return sc + 2 - Math.min(1, hospField(G, stairsGoal, st.fields, 'stairs2')(x, y) / 600);
    }
    if (G.CurrFloor === 1){
      if (st.exiting) return 12 + 1 - Math.min(1, hospField(G, exitGoal, st.fields, 'exit1')(x, y) / 600);
      if (st.lured) return 11 + 0.5 * Math.min(1, (st.n - st.lured) / 150);
      const lx = prm.lureSide === 'right' ? 430 : 242;
      return 10 + 0.5 * (1 - Math.min(1, hospField(G, (px, py) => Math.abs(px - lx) <= 3 && py >= 404 && py <= 416, st.fields, 'lure' + lx)(x, y) / 600));
    }
    return 0;
  };
  const code = (dirs, fire) => dirs | (fire ? 16 : 0);
  const out = (dirs, fire) => { p.inject({dirs, fire}); st.record.push(code(dirs, fire)); };
  const decide = () => {
    if (p.reads === st.reads) return;
    st.reads = p.reads;
    const n = st.n++;
    // the record of the last pass's progress and danger
    st.timeline.push([Math.round(progress() * 1000) / 1000, G.CaughtTime]);
    const x = G.hero_x, y = G.hero_y;
    if (st.floorSeen[st.floorSeen.length - 1] !== G.CurrFloor){
      st.floorSeen.push(G.CurrFloor);
      const pal = [...G.hosp_copper.palette].slice(0, 32);
      st.fadeBlack = pal.every(c => !c);
      st.floorPass = n;
      st.path = null;
      st.events.push(`floor ${G.CurrFloor} at pass ${n} after ${st.fadeSteps} fade passes (black ${st.fadeBlack}) hero ${x},${y}`);
    }
    if (G.NewFloor !== G.CurrFloor) st.fadeSteps++;
    if (G.CurrFloor === 1 && !st.lured && (G.MedState[0] !== 5 || G.MedState[1] !== 5)){ st.lured = n; st.events.push(`nurses chasing at pass ${n}`); }
    if (n < plan.prefix.length){ const c = plan.prefix[n]; p.inject({dirs: c & 15, fire: !!(c & 16)}); st.record.push(c); return; }
    if (G.NewFloor !== G.CurrFloor || G.FadeInDelay){ out(0, false); return; }
    if ([2, 3, 6].includes(G.hero_state)){ st.up++; out(0, st.up % 4 < 2); return; }
    if (G.hero_state !== 0 && G.hero_state !== 1){ out(0, false); return; }
    // a random pause
    if (n < st.waitUntil){ out(0, false); return; }
    if (rand() < prm.waitP){ st.waitUntil = n + 2 + Math.floor(rand() * 20); out(0, false); return; }
    let goalFn, block = null, fireAt = null, phase;
    const floor = G.CurrFloor;
    const liftBlock = (px, py) => px > H.LIFT_X0 && px < H.LIFT_X1 && py >= H.LIFT_Y0 - 4 && py < H.LIFT_Y1;
    if (floor === 2){
      const g2 = p2Goal();
      if (need.patient2 && !st.scream2 && g2 && G.hero_state === 0){ goalFn = g2; fireAt = g2; phase = 'patient2'; }
      else if (prm.chair && G.hero_state === 0 && G.WheelX[0] > 0 && !st.chairOff){
        const wx = G.WheelX[0], wy = G.WheelY[0];
        goalFn = (px, py) => Math.abs(px - wx) <= 10 && Math.abs(py - wy) < 10; phase = 'chair';
      } else if (G.hero_state === 1){ goalFn = (px, py) => Math.abs(px - 410) <= 4 && py >= 172 && py <= 186; phase = 'roll'; }
      else { goalFn = stairsGoal; phase = 'stairs'; }
      block = liftBlock;
    } else {
      const zone = (px, py) => px >= H.DESK_X0 && px <= H.DESK_X1 && py >= H.DESK_Y;
      const upStairs = (px, py) => py > H.STAIRS_Y0 - 4 && py < H.STAIRS_Y1 + 4 && px > H.LIFT_X0 - 4 && px < H.STAIRS_MID + 4;
      // nurses still at the desk: step into the desk's zone at its edge
      // (they chase from then on: NurseCall is never set), then away,
      // then to the exit once they are far from it
      const nursesNear = () => [0, 1].some(i => Math.abs(G.MedX[i] - ESC_EXIT.x) < prm.exitClear && Math.abs(G.MedY[i] - ESC_EXIT.y) < prm.exitClear);
      const chasers = () => [...Array(12).keys()].some(i => G.MedX[i] && G.MedState[i] >= 3 && i > 1 &&
        Math.abs(G.MedX[i] - x) < 90 && Math.abs(G.MedY[i] - y) < 90);
      if (!st.lured && chasers() && !(st.awayTarget && n <= st.awayUntil && st.preLure)){
        st.preLure = 1; st.awayTarget = null;
      }
      if (!st.lured && !(st.preLure && st.awayTarget && n <= st.awayUntil)){
        st.preLure = 0;
        const lx = prm.lureSide === 'right' ? 430 : 242;
        goalFn = (px, py) => Math.abs(px - lx) <= 2 && py >= 404 && py <= 416;
        block = (px, py) => upStairs(px, py) || liftBlock(px, py) || (zone(px, py) && !(Math.abs(px - lx) <= 4));
        phase = 'lure';
      } else if (st.preLure || (!st.exiting && (n - st.lured < prm.awayPasses || nursesNear()))){
        if (!st.awayTarget || n > st.awayUntil){
          const pts = [[600, 60], [600, 180], [164, 60], [164, 180], [600, 300], [164, 300], [360, 180], [500, 180], [250, 180]];
          const pt = pts[Math.floor(rand() * pts.length)];
          st.awayTarget = pt; st.awayUntil = n + 60 + Math.floor(rand() * 120);
        }
        const [ax, ay] = st.awayTarget;
        goalFn = (px, py) => Math.abs(px - ax) <= 6 && Math.abs(py - ay) <= 6;
        block = (px, py) => upStairs(px, py) || liftBlock(px, py) || zone(px, py);
        phase = 'away';
        if (goalFn(x, y)){ out(0, false); return; }
      } else {
        if (!st.exiting){ st.exiting = n; st.events.push(`to the exit at pass ${n}, nurses at ${G.MedX[0]},${G.MedY[0]} ${G.MedX[1]},${G.MedY[1]}`); }
        goalFn = exitGoal;
        block = (px, py) => upStairs(px, py) || liftBlock(px, py);
        phase = 'exit';
      }
    }
    st.phase = phase;
    // the staff's cost (as in botEscape's notes above), with this seed's weights
    const staff = [];
    for (let i = 0; i < 12; i++) if (G.MedX[i]) staff.push({x: G.MedX[i], y: G.MedY[i], w: medWeight(G.MedType[i]), s: G.MedState[i],
      tx: Math.trunc(G.MedGoalX[i] / 48), ty: Math.trunc(G.MedGoalY[i] / 40), cx: Math.trunc(G.MedX[i] / 48), cy: Math.trunc(G.MedY[i] / 40)});
    if (!st.noise || n - st.noiseAt > 80){ st.noise = Array.from({length: 400}, () => rand() * prm.noiseAmp); st.noiseAt = n; }
    const costAt = (px, py) => {
      let c = st.noise[(Math.trunc(px / 48) * 20 + Math.trunc(py / 40)) % 400], near = 0;
      const hx = Math.trunc(px / 48), hy = Math.trunc(py / 40);
      for (const m of staff){
        if (phase === 'exit' && m.w === 3 && false) continue;
        const d = Math.max(Math.abs(m.x - px), Math.abs(m.y - py));
        if (d < 30){ near += m.w; c += m.w >= 2 ? prm.costNear : prm.costNear / 10; }
        else if (d < 50) c += m.w >= 2 ? prm.costNear / 8 : prm.costNear / 60;
        if (m.s >= 3 && d < 70) c += m.w >= 2 ? prm.costChase : prm.costChase / 3;
        if (m.s === 0 && ((m.cy === hy && ((m.cx <= hx && hx <= m.tx) || (m.cx >= hx && hx >= m.tx))) ||
            (m.cx === hx && ((m.cy <= hy && hy <= m.ty) || (m.cy >= hy && hy >= m.ty))))) c += m.w >= 2 ? prm.costLine : prm.costLine / 3;
      }
      if (near >= 2) c += 200;
      return c;
    };
    if (G.hero_state === 1 && phase === 'roll' && goalFn(x, y)){
      st.off = (st.off || 0) + 1;
      out(0, st.off % 4 < 2);
      return;
    }
    if (fireAt && fireAt(x, y)){ st.f2 = (st.f2 || 0) + 1; out(0, st.f2 % 4 < 2); return; }
    const stale = !st.path || !st.path.length || n - st.plannedAt > 4 ||
      Math.abs(st.path[0][0] - x) > 4 || Math.abs(st.path[0][1] - y) > 3 || st.planPhase !== phase;
    if (stale){
      st.path = hospGridPlan(G, x, y, goalFn, costAt, block, st.cache);
      st.plannedAt = n; st.planPhase = phase;
    }
    if (n % 10 === 0) log(`${phase} f${floor} hero ${x},${y} st ${G.hero_state} caught ${G.CaughtTime} near ${G.MedsNear} prog ${progress().toFixed(3)} len ${st.path && st.path.length} staff ${staff.filter(m => Math.abs(m.x - x) < 80 && Math.abs(m.y - y) < 80).map(m => `${m.x},${m.y}:${m.w}:${m.s}`).join(' ')}`);
    if (!st.path || !st.path.length){ out(0, false); return; }
    while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 1 && Math.abs(st.path[0][1] - y) <= 1) st.path.shift();
    const [tx, ty] = st.path[0];
    out((tx > x ? DIRS.right : tx < x ? DIRS.left : 0) | (ty > y ? DIRS.down : ty < y ? DIRS.up : 0), false);
  };
  await AP.drive(p, entry, decide, {max: 120000});
  if (st.chairOff) st.chairOff.WheelX = G.WheelX[0];
  st.result = {Success: G.Success, maze_over: G.maze_over, CurrFloor: G.CurrFloor, passes: st.n};
  log(`over: ${JSON.stringify(st.result)} floors ${st.floorSeen} events ${st.events.join('; ')}`);
  return G.Success ? 'escaped' : 'caught';
}

// =====================================================================
// The flight's ground battle (WGame(6): plane.js; on foot ants.js as the
// war). The ants of a flight day are ~2000 px from the airport, past the
// 960 x 600 box he may walk in from where he started (DudeStranded): he
// must fly there. The bot walks into the parked plane (WaitingPlane),
// taxis to a clear run, takes off (up: speed, then height), lays one puff
// of smoke on the way (DoSmoke, fire above tree top), flies toward the
// ants, comes down (down: SlowDownPlane) on a stretch with no wall or
// block, and at rest lets go of fire: PDudeOut with fuel left (no
// stranding, no landing at the airport) - on foot where it stopped, which
// is now where his box starts. Then the war bot (action-play's botWar)
// plays the battle: 'killed' (he stands still, then walks to them),
// 'won' (grenades and dynamite until DriveEmOff / AllAntsDead).
// =====================================================================
const JD = {R: 1, L: 2, D: 4, U: 8};
const DIR8J = [[1, 0, JD.R], [-1, 0, JD.L], [0, 1, JD.D], [0, -1, JD.U], [1, 1, JD.R | JD.D], [1, -1, JD.R | JD.U], [-1, 1, JD.L | JD.D], [-1, -1, JD.L | JD.U]];
const jdToDirs = jd => (jd & JD.R ? DIRS.right : 0) | (jd & JD.L ? DIRS.left : 0) | (jd & JD.D ? DIRS.down : 0) | (jd & JD.U ? DIRS.up : 0);
const headingTo = (dx, dy) => ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
const HEAD = h => { const d = [1, 5, 4, 6, 2, 10, 8, 9][h]; return [d & 1 ? 1 : d & 2 ? -1 : 0, d & 4 ? 1 : d & 8 ? -1 : 0]; };
const PLANE_OFF = [2, 4, 1, 5, 3, 7, 0, 6];
function planeProbes(G, h){
  const o = PLANE_OFF[h];
  return [[G.PXTab1[o], G.PYTab1[o]], [G.PXTab2[o], G.PYTab2[o]], [G.PXTab3[o], G.PYTab3[o]], [G.PXTab4[o], G.PYTab4[o]]];
}
function planePath(G, x0, y0, r, goal, strict = false){
  const S = 4, N = Math.floor(r / S) * 2 + 1, c0 = Math.floor(r / S);
  const prev = new Int32Array(N * N).fill(-1), seen = new Uint8Array(N * N);
  const probes = [...Array(8).keys()].map(h => planeProbes(G, h));
  // strict: no wall under the probes of any heading (it may face any way
  // while it turns), within 2 px
  const all = [].concat(...probes);
  const free = strict
    ? (x, y) => all.every(([dx, dy]) => AP.planeTerrain(G, x + dx, y + dy) !== 2 && AP.planeTerrain(G, x + dx + 2, y + dy + 2) !== 2 && AP.planeTerrain(G, x + dx - 2, y + dy - 2) !== 2)
    : (x, y, h) => probes[h].every(([dx, dy]) => AP.planeTerrain(G, x + dx, y + dy) !== 2);
  const q = [c0 * N + c0];
  seen[c0 * N + c0] = 1;
  let best = -1, bs = -Infinity;
  for (let qi = 0; qi < q.length; qi++){
    const id = q[qi], cx = id % N, cy = Math.floor(id / N), x = x0 + (cx - c0) * S, y = y0 + (cy - c0) * S;
    const sc = goal(x, y);
    if (sc != null && sc > bs){ bs = sc; best = id; }
    for (const [ux, uy] of DIR8J){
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
// nothing under any of the plane's probes (any heading): it can stop here
function clearSpot(G, x, y){
  for (let h = 0; h < 8; h += 2) for (const [dx, dy] of planeProbes(G, h)) if (AP.planeTerrain(G, x + dx, y + dy) !== 0) return false;
  return true;
}
// stopping distance (px along each moving axis) from speed s holding down:
// a step of speed every ~16 passes
const stopDist = s => 8 * s * (s + 1) + 40;
// the variants that fly to the ants (the others taxi)
const FLY = [1, 3];   // (killed only: a won after a real flight cannot count its kills)
async function botFlightGround(p, goal, entry, v, r, ctx){
  const G = p.G;
  if (!['killed', 'won'].includes(goal)) return AP.BOTS_ORIG.flight(p, goal, entry, v, r, ctx);
  const st = {loop: 0, phase: 'walk', tap: 0, out: 0, puffs: 0, events: [], seen: {}, taxi: goal === 'won' || !FLY.includes(v)};
  p.flightChecks = st;
  const log = m => { if (ctx) ctx.log(`flightG ${st.loop}: ${m}`); };
  const ev = m => { st.events.push(`${st.loop}: ${m}`); log(m); };
  // calls the ground battle needs to see (wrapped C entries)
  for (const n of ['SpeedUpPlane', 'SlowDownPlane', 'PDudeOut', 'DoSmoke', 'WaitingPlane', 'TurnOnRBar'])
    if (typeof p.C[n] === 'function') spy(p, n, () => { st.seen[n] = (st.seen[n] || 0) + 1; });
  spy(p, 'PDudeOut', null, () => { st.out1 = {x: G.RealDudeX, y: G.RealDudeY, fuel: G.PFuel, AtAirport: G.AtAirport, GameOver: G.GameOver,
    StartDudeX: G.StartDudeX, StartDudeY: G.StartDudeY, PlaneStranded: G.PlaneStranded, GoodLanding: G.GoodLanding}; });
  const turnStep = want => {
    const d = (want - G.PDirCnt + 8) % 8;
    if (!d) return 0;
    st.tap++;
    return st.tap % 2 ? (d <= 4 ? DIRS.right : DIRS.left) : 0;
  };
  // where to come down: by the live ants (their middle), on the side
  // toward the airport
  const target = () => {
    const live = [];
    for (let i = 0; i < G.MaxAnts; i++){ const a = G.Ants[i]; if (a.active && a.wait >= 0) live.push([AP.s16(a.x), AP.s16(a.y)]); }
    if (!live.length) return null;
    const cx = live.reduce((s, a) => s + a[0], 0) / live.length, cy = live.reduce((s, a) => s + a[1], 0) / live.length;
    return [cx, cy - (goal === 'won' ? 160 : 60)];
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
    else if (st.loop - st.posAt > 400 && !['out', 'land'].includes(st.phase)) throw new AP.NotAchieved(`flight: the plane has not moved for 400 passes (${st.phase} at ${x},${y})`, {game: 'flight'});
    if (DEBUG && st.loop % 10 === 0) log(`${st.phase} at ${x},${y} heading ${G.PDirCnt} speed ${G.SXSpeed},${G.SYSpeed} alt ${alt} fuel ${G.PFuel} crash ${G.CrashPlane}`);
    if (st.phase === 'walk' && !st.seated){ st.seated = st.loop; ev(`in the plane at ${x},${y}`); }
    if (st.phase === 'walk' && st.loop - st.seated < 3){ p.inject({dirs: 0, fire: false}); return; }
    // taxiing (never higher than the ground: speed 1, so it neither climbs
    // nor wrecks on a wall) along a path clear of walls and blocks to the
    // ants: no flight (PlaneFlown stays 0, Flights as the original's)
    if (st.phase === 'walk' && st.taxi){
      const t = target();
      if (!t){ ev('no live ants'); st.phase = 'land'; }
      else {
        const [tx, ty] = t, R = Math.min(2800, Math.max(Math.abs(tx - x), Math.abs(ty - y)) + 200);
        const t0 = Date.now();
        st.path = planePath(G, x, y, R, (px, py) => clearSpot(G, px, py) ? -(Math.abs(px - tx) + Math.abs(py - ty)) : null, true) || [];
        ev(`taxi path ${st.path.length} steps to ${st.path.length ? st.path[st.path.length - 1] : '-'} (target ${tx | 0},${ty | 0}, ${Date.now() - t0} ms)`);
        st.phase = 'taxi';
      }
    }
    if (st.phase === 'taxi'){
      // stuck against something: turn (a turn needs it moving: up held,
      // a turn press every second pass) to the longest clear run, then
      // plan again from there
      if (st.loop - st.posAt > 24 && !st.unstick){
        const runs = [...Array(8).keys()].map(h => ({h, run: AP.planeRun(G, x, y, h, 200).run})).sort((a, b) => b.run - a.run);
        st.unstick = {h: runs[0].h, until: st.loop + 200};
        ev(`stuck at ${x},${y} heading ${G.PDirCnt}: turning to ${runs[0].h} (run ${runs[0].run}); probes ${G.PX1.map(q => `${q.x},${q.y}:${p.C.CheckObs(q.x, q.y)}`).join(' ')} planner ${planeProbes(G, G.PDirCnt).map(([dx, dy]) => AP.planeTerrain(G, x + dx, y + dy)).join(',')} Dude ${G.DudeX},${G.DudeY} RS ${G.RealSXPos},${G.RealSYPos} off ${G.PlaneOff} speed ${G.SXSpeed}`);
      }
      if (st.unstick){
        if (G.PDirCnt === st.unstick.h && st.loop - st.posAt < 3){ st.unstick = null; st.phase = 'walk'; st.seated = st.loop - 3; p.inject({dirs: 0, fire: false}); return; }
        else if (st.loop > st.unstick.until){ st.unstick = null; }
        else { const d = (st.unstick.h - G.PDirCnt + 8) % 8; p.inject({dirs: DIRS.up | (st.loop % 2 && d ? (d <= 4 ? DIRS.right : DIRS.left) : 0), fire: false}); return; }
      }
      while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 2 && Math.abs(st.path[0][1] - y) <= 2) st.path.shift();
      if (st.path.length <= 1 && !st.unstick){ st.phase = 'land'; ev(`taxied to ${x},${y}`); }
      else if (st.phase === 'taxi'){
        const [tx, ty] = st.path[Math.min(1, st.path.length - 1)];
        p.inject({dirs: turnStep(headingTo(tx - x, ty - y)) | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return;
      }
    }
    if (st.phase === 'walk'){
      // a take-off run: 400 px with no wreck and no rough, a 40 px lead-in
      const cand = [];
      for (let yy = y - 300; yy <= y + 300; yy += 12) for (let xx = x - 300; xx <= x + 300; xx += 12) for (let h = 0; h < 8; h++){
        const q = AP.planeRun(G, xx, yy, h, 400);
        if (q.rough || q.run < 400) continue;
        const [ux, uy] = HEAD(h), lx = xx - ux * 40, ly = yy - uy * 40;
        if (AP.planeRun(G, lx, ly, h, 40).run < 40) continue;
        if (st.bad && st.bad.has(`${lx},${ly},${h}`)) continue;
        cand.push({x: lx, y: ly, h});
      }
      const key = (a, b) => `${a},${b}`, cset = new Map();
      for (const c of cand){ const k = key(x + Math.round((c.x - x) / 12) * 12, y + Math.round((c.y - y) / 12) * 12); if (!cset.has(k)) cset.set(k, c); }
      const path = planePath(G, x, y, 320, (px, py) => {
        const c = cset.get(key(x + Math.round((px - x) / 12) * 12, y + Math.round((py - y) / 12) * 12));
        return c && Math.abs(px - c.x) < 4 && Math.abs(py - c.y) < 4 ? -Math.abs(px - x) - Math.abs(py - y) : null;
      });
      const end = path && path.length ? path[path.length - 1] : [x, y];
      const c = cset.get(key(x + Math.round((end[0] - x) / 12) * 12, y + Math.round((end[1] - y) / 12) * 12)) || cand[v % Math.max(1, cand.length)];
      if (!c){ ev('no runway'); st.phase = 'stuck'; p.inject({dirs: 0, fire: false}); return; }
      st.h = c.h; st.cx = c.x; st.cy = c.y; st.path = path || []; st.phase = st.path.length ? 'roll' : 'turn';
    }
    if ((st.phase === 'roll' || st.phase === 'turn') && st.loop - st.posAt > 60){
      (st.bad = st.bad || new Set()).add(`${st.cx},${st.cy},${st.h}`);
      st.phase = 'walk'; st.seated = st.loop - 3; st.posAt = st.loop;
    }
    if (st.phase === 'roll'){
      while (st.path.length > 1 && Math.abs(st.path[0][0] - x) <= 3 && Math.abs(st.path[0][1] - y) <= 3) st.path.shift();
      const [tx, ty] = st.path[Math.min(3, st.path.length - 1)];
      if (st.path.length <= 1 && Math.abs(tx - x) <= 4 && Math.abs(ty - y) <= 4) st.phase = 'turn';
      else { p.inject({dirs: turnStep(headingTo(tx - x, ty - y)) | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return; }
    }
    if (st.phase === 'turn'){
      if (G.PDirCnt === st.h) st.phase = 'takeoff';
      else { p.inject({dirs: turnStep(st.h) | (speed < 1 ? DIRS.up : speed > 1 ? DIRS.down : 0), fire: false}); return; }
    }
    if (st.phase === 'takeoff'){
      if (alt >= 12){ st.phase = 'cruise'; ev(`up at ${alt}, speed ${speed}, at ${x},${y}`); }
      else { p.inject({dirs: DIRS.up, fire: false}); return; }
    }
    if (st.phase === 'cruise'){
      const t = target();
      if (!t){ ev('no live ants'); st.phase = 'land'; }
      else {
        const [tx, ty] = t;
        const h = headingTo(tx - x, ty - y);
        let dirs = turnStep(h);
        // height 12..20 at speed 5..7
        if (alt < 20 && speed < 7) dirs |= DIRS.up;
        // one puff of smoke (DoSmoke) on the way, away from the ants
        let fire = false;
        if (!st.puffed && alt > 6 && G.PuffCount && Math.hypot(tx - x, ty - y) > 900){ st.puffT = (st.puffT || 0) + 1; fire = st.puffT <= 2; if (st.puffT > 4){ st.puffed = 1; ev(`smoke at ${x},${y}`); } }
        const d = Math.max(Math.abs(tx - x), Math.abs(ty - y));
        // down when it would stop by the target, over a stretch it can roll on
        if (d < stopDist(speed) + 30){
          const q = AP.planeRun(G, x, y, G.PDirCnt, stopDist(speed) + 60);
          if (q.run >= stopDist(speed) || alt > 5 + 6 * speed){ st.phase = 'land'; ev(`down from ${x},${y} speed ${speed} alt ${alt} (run ${q.run}) target ${tx | 0},${ty | 0}`); }
          else if (d < 60){ st.circle = (st.circle || 0) + 1; dirs = st.circle % 40 < 2 ? DIRS.right : 0; }
        }
        p.inject({dirs, fire}); return;
      }
    }
    if (st.phase === 'land'){
      if (!moving && !speed){ st.phase = 'out'; ev(`at rest at ${x},${y} alt ${alt} fuel ${G.PFuel}`); }
      else if (alt <= 2 && speed <= 1 && !clearSpot(G, x, y)){
        // rough ground keeps it crawling (CheckPObs: speed 1 at height 2 or
        // less) and it never stops there: crawl to ground with nothing under
        // any probe, then down
        if (!st.cpath || st.loop - st.cpathAt > 60){ st.cpath = planePath(G, x, y, 200, (px, py) => clearSpot(G, px, py) ? -(Math.abs(px - x) + Math.abs(py - y)) : null) || []; st.cpathAt = st.loop; }
        while (st.cpath.length > 1 && Math.abs(st.cpath[0][0] - x) <= 2 && Math.abs(st.cpath[0][1] - y) <= 2) st.cpath.shift();
        const [tx, ty] = st.cpath.length ? st.cpath[Math.min(1, st.cpath.length - 1)] : [x, y];
        p.inject({dirs: turnStep(headingTo(tx - x, ty - y)), fire: false}); return;
      }
      else { p.inject({dirs: DIRS.down, fire: false}); return; }
    }
    if (st.phase === 'out'){ st.out++; p.inject({dirs: 0, fire: st.out % 6 < 3}); return; }
    p.inject({dirs: 0, fire: false});
  };
  p._onDude = () => { if (!entry.gone && !G.PlaneFlag && st.phase === 'walk') decide(); };
  spy(p, 'PlaneShadow', () => { if (p._onPlane) p._onPlane(); });
  p._onPlane = () => { if (!entry.gone) decide(); };
  // the plane part: until he is out of it (on foot, the plane parked)
  try {
    await AP.drive(p, entry, () => {}, {max: 200000, stop: () => st.phase === 'out' && !G.PlaneFlag});
  } finally { p._onDude = null; p._onPlane = null; }
  if (entry.gone){ log('the game ended in the plane'); return (p.warOutcome || {}).outcome || 'unknown'; }
  ev(`on foot at ${G.RealDudeX},${G.RealDudeY}, start ${G.StartDudeX},${G.StartDudeY}, out ${JSON.stringify(st.out1)}`);
  st.footAt = p.frame;
  // killed: stand still a while first (the ants come to him)
  if (goal === 'killed'){
    let still = 0;
    p._onDude = () => { still++; p.inject({dirs: 0, fire: false}); };
    try { await AP.drive(p, entry, () => {}, {max: 60000, stop: () => still > 600 || G.DudeDead}); } finally { p._onDude = null; }
    st.stoodStill = still;
    ev(`stood still ${still} loops, DudeDead ${G.DudeDead}`);
    if (entry.gone) return (p.warOutcome || {}).outcome || 'unknown';
  }
  if (goal === 'won') return groundWon(p, entry, v, ctx, st);
  if (goal === 'won-warbot'){
    // within 160 x 100 of him an ant follows him (ants.js AntCheckDude):
    // walk toward them until some follow, then the war bot (stand, throw
    // into them as they come, keep away)
    const s16 = AP.s16;
    let n = 0;
    p._onDude = () => {
      n++;
      const x = G.RealDudeX, y = G.RealDudeY;
      let best = null, bd = 1e9, follow = 0;
      for (let i = 0; i < G.MaxAnts; i++){ const a = G.Ants[i]; if (!a.active || a.wait < 0) continue; if (a.follow) follow++; const d = Math.abs(s16(a.x) + 16 - x) + Math.abs(s16(a.y) + 16 - y); if (d < bd){ bd = d; best = a; } }
      st.approach = {n, follow, bd};
      if (!best || follow >= 3 || bd < 110){ p.inject({dirs: 0, fire: false}); return; }
      const ex = s16(best.x) + 16 - x, ey = s16(best.y) + 16 - y;
      let jd = (ex > 2 ? JD.R : ex < -2 ? JD.L : 0) | (ey > 2 ? JD.D : ey < -2 ? JD.U : 0);
      for (const [ux, uy, j] of DIR8J) if (j === jd && warWalk(G, x + ux * 4, y + uy * 4) === 2) jd = 0;
      p.inject({dirs: jdToDirs(jd), fire: false});
    };
    try { await AP.drive(p, entry, () => {}, {max: 20000, stop: () => st.approach && (st.approach.follow >= 3 || st.approach.bd < 110)}); } finally { p._onDude = null; }
    ev(`won: approached (${JSON.stringify(st.approach)}), the war bot plays on`);
  }
  return AP.BOTS_ORIG.war(p, goal, entry, v, r, ctx);
}
// an ant's walk over the next t loops (as action-play's antAt)
function antAt(a, t){
  const s16 = AP.s16;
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
function warWalk(G, x, y){
  const d = AP.warObs(G, x + 3, y + 3);
  if (G.DudeStart && d && ((d & 0x7F) === 4 || (d & 0x7F) === 1)) return 1;
  if (!d) return 0;
  const k = (d & 0x7F) << 24 >> 24;
  if (k === 4 || k === 1) return 2;
  return k > 2 ? 0 : 1;
}
// 'won' on foot by the ants (the war bot waits for ants to come, and
// these mill round their spot ~200 px off): walk to throwing range,
// throw a grenade / dynamite whose blast (60 / 45 px off in the throw's
// direction, after ~18 loops) meets an ant's predicted box, get away from
// one about to reach him. Every kill counts down the group's number
// (ants.js KillAnt; not after a real flight: PlaneFlown) to DriveEmOff /
// AllAntsDead.
async function groundWon(p, entry, v, ctx, fst){
  const G = p.G, s16 = AP.s16;
  const plan = ESC_PLAN || {prefix: [], seed: 7 + v};
  const rand = rng32(plan.seed);
  const prm = {approach: 100 + rand() * 50, keep: 44 + rand() * 30, f: 0.4 + rand() * 0.5, any: rand() * 0.1, wander: rand() * 0.05, box: 600 + rand() * 200};
  const st = {loop: 0, throws: 0, phase: null, kills0: G.TotalAntsKilled, record: [], timeline: [], prm};
  fst.won = st;
  // the record the search replays (one input a DrawDude call)
  fst.record = st.record; fst.timeline = st.timeline;
  const toKill = () => { const t = G.AntsAtLocs[G.DDay]; return t.buf[t.off + G.AntsLoc]; };
  const need0 = toKill();
  fst.events.push(`won: ${need0} to kill (AntsLoc ${G.AntsLoc}, AntsToDrive ${G.AntsToDrive}), grenades ${G.GrenadeCount} dynamite ${G.DynaCount}`);
  const live = () => { const out = []; for (let i = 0; i < G.MaxAnts; i++){ const a = G.Ants[i]; if (a.active && a.wait >= 0) out.push(a); } return out; };
  const reach = (a, x, y, t) => { const [ax, ay] = t ? antAt(a, t) : [s16(a.x), s16(a.y)]; return Math.max(Math.abs(ax + 16 - x), Math.abs(ay + 16 - y) * 16 / 14); };
  const out = (dirs, fire) => { p.inject({dirs, fire}); st.record.push(dirs | (fire ? 16 : 0)); };
  const policy = () => {
    const x = G.RealDudeX, y = G.RealDudeY, list = live();
    if (st.phase === 'release'){ st.phase = null; out(0, false); return; }
    let near = 1e9, nearest = null, follow = 0;
    for (const a of list){ const d = reach(a, x, y, 0); if (d < near){ near = d; nearest = a; } if (a.follow) follow++; }
    const still = st.loop - (st.moved || 0) > 1;
    if (!G.ArmCount && (G.GrenadeCount || G.DynaCount) && still){
      const dyna = !G.GrenadeCount || G.ArmType !== 1;
      let best = null;
      for (const [ux, uy, jd] of DIR8J){
        if (warWalk(G, x + 2 * ux, y + 2 * uy) === 2) continue;
        const sx = x + 2 * ux, sy = y + 2 * uy, lx = sx + 60 * ux, ly = sy + 45 * uy;
        let hits = 0, margin = 0;
        for (const a of list){
          for (const t of dyna ? [18, 19] : [18]){
            const [ax, ay] = antAt(a, t), ex = lx - ax, ey = ly - ay;
            if (ex > 6 && ex < 39 && ey > 6 && ey < 29){ hits++; margin += Math.min(ex - 6, 39 - ex, ey - 6, 29 - ey); break; }
          }
        }
        if (!hits) continue;
        let danger = 1e9;
        for (const a of list) danger = Math.min(danger, reach(a, sx, sy, 18));
        if (danger < 24) continue;
        const sc = hits * 100 + margin;
        if (!best || sc > best.sc) best = {jd, sc, hits};
      }
      const ammo = G.GrenadeCount + G.DynaCount, need = toKill();
      const want = need > ammo * prm.f ? 2 : 1;
      if (best && ((best.hits >= want && best.sc >= 100 * want + 4) || (best.hits >= 1 && rand() < prm.any))){
        st.throws++; st.phase = 'release';
        out(jdToDirs(best.jd), true); return;
      }
    }
    let soon = 1e9;
    for (const a of list) soon = Math.min(soon, reach(a, x, y, 10));
    let dirs = 0;
    const inBox = (px, py) => Math.abs(px - G.StartDudeX) < prm.box && Math.abs(py - G.StartDudeY) < prm.box * 0.6;
    if (soon < prm.keep || near < prm.keep){
      let bs = -Infinity;
      for (const [ux, uy, jd] of DIR8J){
        let ok = true;
        for (let k = 2; k <= 24; k += 2) if (warWalk(G, x + ux * k, y + uy * k) === 2){ ok = false; break; }
        if (!ok) continue;
        let m = 1e9;
        for (const a of list) m = Math.min(m, reach(a, x + ux * 20, y + uy * 20, 10));
        if (!inBox(x + ux * 20, y + uy * 20)) m -= 300;
        m += rand() * 4;
        if (m > bs){ bs = m; dirs = jdToDirs(jd); }
      }
    } else if (nearest && (follow < 2 ? near > prm.approach - 40 : near > prm.approach) && !G.ArmCount){
      const [ax, ay] = antAt(nearest, 10);
      const ex = ax + 16 - x, ey = ay + 16 - y;
      let jd = (ex > 2 ? JD.R : ex < -2 ? JD.L : 0) | (ey > 2 ? JD.D : ey < -2 ? JD.U : 0);
      for (const [ux, uy, j] of DIR8J) if (j === jd && (warWalk(G, x + ux * 4, y + uy * 4) === 2 || !inBox(x + ux * 8, y + uy * 8))) jd = 0;
      dirs = jdToDirs(jd);
    } else if (rand() < prm.wander){
      const [ux, uy, jd] = DIR8J[Math.floor(rand() * 8)];
      if (warWalk(G, x + ux * 4, y + uy * 4) !== 2 && inBox(x + ux * 8, y + uy * 8)) dirs = jdToDirs(jd);
    }
    if (dirs) st.moved = st.loop;
    if (DEBUG && st.loop % 20 === 0) ctx.log(`won ${st.loop}: dude ${x},${y} near ${near | 0} follow ${follow} n ${list.length} gren ${G.GrenadeCount} dyna ${G.DynaCount} kills ${G.TotalAntsKilled - st.kills0} to kill ${toKill()}`);
    out(dirs, false);
  };
  const decide = () => {
    const n = st.loop++;
    let danger = G.DudeDead ? 1 : 0;
    for (const a of live()) if (reach(a, G.RealDudeX, G.RealDudeY, 0) < 22) danger = 1;
    st.timeline.push([need0 - toKill() + (G.DriveEmOff || G.AllAntsDead ? 100 : 0), danger]);
    if (n < plan.prefix.length){ const c = plan.prefix[n]; p.inject({dirs: c & 15, fire: !!(c & 16)}); st.record.push(c); if (c & 16) st.phase = 'release'; else st.phase = null; return; }
    policy();
  };
  p._onDude = () => { if (!entry.gone) decide(); };
  try { await AP.drive(p, entry, () => {}, {max: 300000}); } finally { p._onDude = null; }
  const o = p.warOutcome || {};
  fst.events.push(`won: ${st.throws} throws, ${G.TotalAntsKilled - st.kills0} kills, outcome ${o.outcome}`);
  return o.outcome || 'unknown';
}

// =====================================================================
// running one pathway with the bots here (in this process)
// =====================================================================
AP.BOTS_ORIG = AP.BOTS_ORIG || Object.assign({}, AP.BOTS);
const MY_BOTS = {escape: botEscape, flight: botFlightGround};
async function runOne(id, opt = {}){
  const pw = story.byId(id);
  const saved = {};
  for (const [k, b] of Object.entries(opt.bots || MY_BOTS)){ saved[k] = AP.BOTS[k]; AP.BOTS[k] = b; }
  let res;
  try {
    let player = null;
    const bots = opt.bots || MY_BOTS;
    for (const [k, b] of Object.entries(bots)) AP.BOTS[k] = async function(p, ...rest){ player = p; return b(p, ...rest); };
    res = await AP.attempt(pw, {variant: opt.variant || 0, clock: opt.clock || 0, now: 562000000000 + (opt.clock || 0) * 60000, force: opt.force || []});
    if (player){ res.escapeChecks = player.escapeChecks; res.flightChecks = player.flightChecks; res.voices = (player._gapVoices || []).filter(v => v.period === 190); res.extra = player._gapExtra; }
  } finally { Object.assign(AP.BOTS, saved); }
  return res;
}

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

// children: one pathway run each (a fresh process, a fresh game context)
function runChildren(tasks, jobs, onResult){
  const res = new Array(tasks.length);
  let next = 0, live = 0;
  return new Promise(resolve => {
    const go = () => {
      if (next >= tasks.length){ if (!live) resolve(res); return; }
      const k = next++, t = tasks[k]; live++;
      const w = fork(__filename, ['--child'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let got = false;
      w.on('message', m => { got = true; res[k] = m; if (onResult) onResult(m, t); });
      w.on('exit', () => { live--; if (!got) res[k] = {status: 'error', reason: 'the child died', task: t}; go(); });
      w.send(t);
    };
    for (let i = 0; i < Math.max(1, jobs); i++) go();
  });
}
function child(){
  process.on('message', async t => {
    DEBUG = !!t.debug;
    ESC_PLAN = t.plan || null;
    let m;
    try {
      const r = await runOne(t.id, t);
      const c = r.escapeChecks || r.flightChecks || {};
      m = {id: t.id, variant: t.variant, clock: t.clock, status: r.status, reason: r.reason, vs: r.vs_original, diffs: r.vs_original_diffs,
        transcript_vs_original: r.transcript_vs_original, oracle: r.oracle, games: r.games, frames: r.frames, extra: r.extra,
        record: c.record, timeline: c.timeline, checks: r.flightChecks ? flightSummary(r.flightChecks) : c.record ? {events: c.events, fadeBlack: c.fadeBlack, fadeSteps: c.fadeSteps, floorSeen: c.floorSeen,
          chairOff: c.chairOff, scream2: c.scream2, scream2Frame: c.scream2Frame, result: c.result, prm: c.prm} : null,
        voices: r.voices, log: t.keepLog ? r.log : undefined};
      if (t.logDir){ fs.mkdirSync(t.logDir, {recursive: true}); fs.writeFileSync(path.join(t.logDir, 'log.txt'), (r.log || []).join('\n') + '\n'); }
    } catch (x){ m = {id: t.id, status: 'error', reason: x.stack}; }
    process.send(m, () => process.exit(0));
  });
}
// The escape search: runs of the policy from the best point found so far
// (a prefix of its recorded inputs, replayed: the game is deterministic)
// with new seeds, kept when they get further while not cornered
// (CaughtTime 0), until one escapes. Every run is real play: the inputs of
// the run that escapes are the stick and fire of a whole game.
// the best progress at a pass after which he was not cornered for the
// next SAFE passes (a peak from which he was doomed does not count)
const SAFE = 40;
function safePeak(tl, won){
  tl = tl || [];
  let best = -1, at = 0;
  const caughtAhead = new Int32Array(tl.length + 1);
  for (let i = tl.length - 1; i >= 0; i--) caughtAhead[i] = (tl[i][1] > 0 ? 1 : 0) + caughtAhead[i + 1];
  for (let i = 0; i < tl.length; i++){
    const end = Math.min(tl.length, i + SAFE);
    if (!won && i + SAFE > tl.length) break;
    if (caughtAhead[i] - caughtAhead[end] === 0 && tl[i][0] > best){ best = tl[i][0]; at = i; }
  }
  return {score: best, at};
}
function flightSummary(f){
  return {events: f.events, seen: f.seen, out1: f.out1, stoodStill: f.stoodStill, won: f.won ? {throws: f.won.throws, prm: f.won.prm} : null};
}
async function escapeSearch(id, opt = {}){
  const rounds = opt.rounds || 40, width = opt.width || 32, jobs = opt.jobs || 32, need = opt.need || {};
  const R = rng32(opt.seed || 12345);
  let pop = [];          // the best runs (distinct peaks), parents of the next round
  const history = [];
  for (let round = 0; round < rounds; round++){
    const tasks = [];
    for (let i = 0; i < width; i++){
      let prefix = [];
      if (pop.length){
        const par = pop[Math.min(pop.length - 1, Math.floor(Math.pow(R(), 2) * pop.length))];
        const back = Math.floor(R() * (opt.backoff || 200));
        prefix = par.record.slice(0, Math.max(0, par.peak.at - back));
      }
      tasks.push({id, variant: 0, clock: opt.clock || 0, plan: {prefix, seed: 1 + Math.floor(R() * 1e9), need}, debug: false});
    }
    const res = await runChildren(tasks, jobs);
    let won = null;
    for (let i = 0; i < res.length; i++){
      const m = res[i];
      if (!m || !m.timeline) continue;
      m.plan = tasks[i].plan;
      m.peak = safePeak(m.timeline, false);
      if (m.games && m.games.some(g => g.primary && g.achieved === g.wanted)){ if (!won) won = m; }
      pop.push({record: m.record, peak: m.peak, checks: m.checks, plan: m.plan});
    }
    pop.sort((a, b) => b.peak.score - a.peak.score);
    const seen = new Set();
    pop = pop.filter(q => { const k = q.peak.score.toFixed(3); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, opt.keep || 6);
    const best = pop[0];
    history.push({round, best: best && best.peak, statuses: res.map(m => m && m.status).join(',').slice(0, 200)});
    if (opt.log) opt.log(`round ${round}: best progress ${best ? best.peak.score.toFixed(3) + ' at pass ' + best.peak.at : '-'}${won ? ' - escaped' : ''} (pop ${pop.map(q => q.peak.score.toFixed(2)).join(' ')})`);
    if (won) return {won, history, rounds: round + 1};
  }
  const best = pop[0];
  return {won: null, best, history, rounds};
}

async function main(){
  const a = args(process.argv.slice(2));
  if (a.debug) DEBUG = true;
  if (a.child) return child();
  if (a.esearch){
    const need = {patient2: !!a.patient2, chair: !!a.chair};
    const r = await escapeSearch(a.esearch, {rounds: +(a.rounds || 40), width: +(a.width || 32), jobs: +(a.jobs || 32), need, clock: +(a.clock || 0), log: console.log});
    const w = r.won;
    console.log(w ? JSON.stringify({status: w.status, reason: w.reason, vs: w.vs, diffs: w.diffs, checks: w.checks, passes: w.record.length}) : 'not escaped');
    if (!w && r.best){ fs.mkdirSync(OUT, {recursive: true}); fs.writeFileSync(path.join(OUT, 'escape-best.json'), JSON.stringify({id: a.esearch, need, plan: Object.assign({}, r.best.plan, {prefix: r.best.record.slice(0, r.best.peak.at)}), peak: r.best.peak, checks: r.best.checks})); }
    if (w){ fs.mkdirSync(OUT, {recursive: true}); fs.writeFileSync(path.join(OUT, 'escape-found.json'), JSON.stringify({id: a.esearch, need, clock: +(a.clock || 0), plan: {prefix: w.record, seed: 1, need}}, null, 0)); }
    process.exit(0);
  }
  if (a.one){
    if (a.plan){ const f = JSON.parse(fs.readFileSync(a.plan, 'utf8')); ESC_PLAN = Object.assign({}, f.plan, a.seed ? {seed: +a.seed} : {}); }
    const r = await runOne(a.one, {variant: +(a.variant || 0), clock: +(a.clock || 0)});
    const dir = path.join(OUT, 'one', pathways.dirName(a.one));
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(dir, 'log.txt'), (r.log || []).join('\n') + '\n');
    console.log(JSON.stringify({status: r.status, reason: r.reason, games: r.games, vs: r.vs_original, diffs: r.vs_original_diffs}).slice(0, 2000));
    process.exit(0);
  }
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
module.exports = {botEscape, hospGridPlan, runOne};
