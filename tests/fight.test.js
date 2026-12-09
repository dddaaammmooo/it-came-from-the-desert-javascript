'use strict';
require('./esm.js');
// node tests/fight.test.js - fight.js state machines with stubbed MovE/sound.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');
const ctx = vm.createContext({ console, Math, Int16Array, Int32Array, Int8Array, Array, Object, String, Promise });
for (const f of ['runtime/core.js', 'runtime/engine/clock.js', 'runtime/engine/gfx.js', 'src/fight.js'])
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
vm.runInContext('startUnits(); this.G = G; this.C = C; this.os = os;', ctx);
const { G, C, os } = ctx;
vm.runInContext(`E.audio = { set(v, o){ (E.audio.sets ||= []).push([v, o]); } };   // stub: needs an AudioContext
  this.E = E;`, ctx);
const { E } = ctx;
const realSpend = E.clock.spend, spent = [];
E.clock.spend = f => { spent.push(f); realSpend(f); };      // spy on the real clock

// stubs: strips are {name, NumLines}; the draw list is a map name -> DLE
const strips = {}, drawn = new Map(), log = [];
const strip = n => strips[n] || (strips[n] = { name: n, NumLines: 8 });
C.FindStrip = n => strip(n);
C.FindBrush = n => ({ name: n });
C.FindDLE = (head, s, inc) => drawn.get(s) || 0;
C.CommandObj = (op, s, inc, x, y, d) => { if (op === 1 && s && !drawn.has(s)) drawn.set(s, { CurrLine: 0 }); };
C.Command = (op, s, inc) => { if (op === 2) drawn.delete(s); };
C.CommandXYZ = () => {};
C.StartSample = (d, p, l, ch, v) => log.push(d);
let ranges = [];
C.Range = n => ranges.shift() ?? 0;
let rngv = 1;
C.rng = n => rngv;
G.AniRastPort = {}; G.OffBitMap = E.gfx.bitmap(320, 200);
G.snd_data = ['hurt1', 'hurt2', 'stab1', 'stab2', 'woosh'];

(async () => {
  const BOBBING = 0, DUCK_RIGHT = 1, BLOCK = 2, DUCK_LEFT = 3, STAB = 4, SWIPE = 5, FAKE = 6, HIT = 7, DEAD = 8, STANDBY = 9;
  // table shapes
  assert.strictEqual(G.hero_names.length, 16);
  assert.strictEqual(G.rival_moves[3][2].length, 16);
  assert.strictEqual(G.rival_moves[0][0][12], 255);

  // first frame sets up
  G.game_state = 0; G.RivalKind = 0; G.CmdDLE = null;
  C.ReadJoystick = () => {}; C.ReleaseChannels = () => {}; C.UpdateDrawList = () => {};
  G.WJX = 0; G.WJY = 0; G.JoyTrig = 0;
  const root = { HeadDLE: null };
  assert.strictEqual(await C.KnifeFightFrame(root, 0, 0, 0), 0);
  assert.strictEqual(G.hero_health, 118);
  assert.strictEqual(G.rival_state, STANDBY);
  assert.strictEqual(G.rival_y, 84);
  assert.strictEqual(G.StandoffTimer, 59);
  // the bars in the real back buffer: pen 21, x 101..217 inclusive
  const px = (x, y) => G.OffBitMap.pix[y * 320 + x];
  assert.deepStrictEqual([px(100, 190), px(101, 190), px(217, 194), px(218, 194), px(101, 189), px(101, 195)], [0, 21, 21, 0, 0, 0]);
  assert.deepStrictEqual([px(101, 6), px(217, 10), px(218, 10), px(101, 11)], [21, 21, 0, 0]);
  assert.strictEqual(spent[0], 2.67);       // the frame charged FIGHT_FRAME_COST first
  assert.strictEqual(spent.length, 3);      // then E.gfx charged its two fills

  // stick mapping
  const map = [[0, -1, 0, STAB], [0, 1, 0, BLOCK], [1, 0, 0, DUCK_RIGHT], [-1, 0, 0, DUCK_LEFT],
    [1, 0, 1, SWIPE], [-1, 0, 1, FAKE], [1, -1, 1, STAB], [0, 0, 0, BOBBING]];
  for (const [x, y, t, want] of map) {
    G.HeroState = BOBBING; G.WJX = x; G.WJY = y; G.JoyTrig = t;
    await C.FightMoveHero();
    assert.strictEqual(G.HeroState, want, `stick ${x},${y},${t}`);
  }
  // fire during the standoff releases the opponent
  G.StandoffTimer = 30; G.JoyTrig = 1; G.WJX = 0; G.WJY = 0;
  await C.FightMoveHero();
  assert.strictEqual(G.StandoffTimer, 1);
  // HIT is not interrupted by the stick
  G.HeroState = HIT; G.WJY = -1; await C.FightMoveHero();
  assert.strictEqual(G.HeroState, HIT);

  // MoveRival: standoff end -> first scripted move (level 0 routine 0: STAB)
  G.HeroState = BOBBING; G.StandoffTimer = 1; G.FightLevel = 0; G.RivalRoutine = 0; G.RivalStep = 0;
  G.rival_state = STANDBY;
  await C.MoveRival();
  assert.strictEqual(G.rival_state, STAB);
  assert.strictEqual(G.RivalStep, 1);
  // mid-move: no change
  drawn.get(G.rival_seq[STAB]).CurrLine = 3;
  await C.MoveRival();
  assert.strictEqual(G.rival_state, STAB);
  // parries: hero stabbing -> duck right; hero swiping -> block; feint -> duck left
  for (const [h, want] of [[STAB, DUCK_RIGHT], [SWIPE, BLOCK], [FAKE, DUCK_LEFT], [DEAD, BOBBING]]) {
    drawn.get(G.rival_seq[G.rival_state]).CurrLine = 7;
    G.HeroState = h;
    await C.MoveRival();
    assert.strictEqual(G.rival_state, want);
  }
  // script end: routine chosen by Range
  G.HeroState = BOBBING; G.RivalStep = 11; G.RivalRoutine = 0;
  drawn.get(G.rival_seq[G.rival_state]).CurrLine = 7;
  ranges = [2];
  await C.MoveRival();
  assert.strictEqual(G.rival_state, BOBBING);
  assert.deepStrictEqual([G.RivalRoutine, G.RivalStep], [2, 0]);

  // CheckHits: opponent's stab on line 5 hits a bobbing hero, misses a ducking one
  const setup = (h, r, hl, rl) => {
    drawn.clear(); G.HeroState = h; G.rival_state = r;
    drawn.set(G.hero_seq[h], { CurrLine: hl }); drawn.set(G.rival_seq[r], { CurrLine: rl });
    log.length = 0; G.hero_damage = 0; G.rival_damage = 0;
  };
  setup(BOBBING, STAB, 0, 5); await C.CheckHits();
  assert.deepStrictEqual([G.HeroState, G.hero_damage, log[0]], [HIT, 3, 'stab1']);
  setup(DUCK_LEFT, STAB, 0, 5); await C.CheckHits();
  assert.deepStrictEqual([G.HeroState, G.hero_damage, log[0]], [DUCK_LEFT, 0, 'woosh']);
  setup(BLOCK, SWIPE, 0, 2); await C.CheckHits();
  assert.deepStrictEqual([G.hero_damage, log[0]], [0, 'woosh']);
  setup(DUCK_RIGHT, SWIPE, 0, 2); await C.CheckHits();
  assert.deepStrictEqual([G.HeroState, G.hero_damage, log[0]], [HIT, 1, 'hurt1']);
  // hero's swipe on line 2 vs a blocking / bobbing rival
  setup(SWIPE, BLOCK, 2, 0); await C.CheckHits();
  assert.deepStrictEqual([G.rival_state, log[0]], [BLOCK, 'woosh']);
  setup(SWIPE, BOBBING, 2, 0); await C.CheckHits();
  assert.deepStrictEqual([G.rival_state, G.rival_damage, log[0]], [HIT, 1, 'hurt2']);
  // a FAKE reaches line 5 but does nothing
  setup(FAKE, BOBBING, 5, 0); await C.CheckHits();
  assert.deepStrictEqual([G.rival_state, log.length], [BOBBING, 0]);
  // both strike in the same frame: the opponent's lands first, hero's is lost
  setup(STAB, STAB, 5, 5); await C.CheckHits();
  assert.deepStrictEqual([G.HeroState, G.rival_state, G.hero_damage, G.rival_damage], [HIT, STAB, 3, 0]);
  // an empty bar: the blow kills
  setup(BOBBING, STAB, 0, 5); G.hero_health = 0; await C.CheckHits();
  assert.strictEqual(G.HeroState, DEAD);

  // bleeding: one stab, hero loses a point every 136 frames, rival every 68
  G.hero_damage = 3; G.rival_damage = 3; G.HeroDrain = 1; G.RivalDrain = 1;
  G.hero_health = 100; G.rival_health = 100;
  await C.BleedAndDrawHealth();
  assert.deepStrictEqual([G.hero_health, G.HeroDrain, G.rival_health, G.RivalDrain], [99, 136, 99, 68]);
  for (let i = 0; i < 136; i++) await C.BleedAndDrawHealth();
  assert.deepStrictEqual([G.hero_health, G.rival_health], [98, 97]);
  G.hero_damage = 25; G.HeroDrain = 1; await C.BleedAndDrawHealth();
  assert.strictEqual(G.HeroDrain, 1);       // floor of 1

  // the frame returns 1 with Success when a death animation is over
  G.game_state = 1; drawn.clear(); G.HeroState = BOBBING; G.rival_state = DEAD; G.FightOver = 0;
  G.StandoffTimer = 0; G.WJX = G.WJY = G.JoyTrig = 0;
  drawn.set(G.hero_seq[BOBBING], { CurrLine: 0 }); drawn.set(G.rival_seq[DEAD], { CurrLine: 7 });
  assert.strictEqual(await C.KnifeFightFrame(root, 0, 0, 0), 1);
  assert.strictEqual(G.Success, 1);

  console.log('fight.test.js: all passed');
})().catch(e => { console.error(e); process.exit(1); });
