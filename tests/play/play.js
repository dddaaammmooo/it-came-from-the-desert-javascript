'use strict';
// tests/play/play.js - an automated player for the JS port, headless.
//
// A Player runs the whole game (tests/game_harness.js: every unit of
// runtime/ORDER.txt in one vm context, Date.now fixed, no mouse adapter)
// and plays it the way a person does: through E.input (the stick and the
// fire button) only. It reads what the game shows from the game's own
// globals (G) and from spies on the C functions that draw text and wait
// for input; there is no OCR. Everything is frame-exact and deterministic:
// the same save and the same calls give the same run.
//
//   const play = require('./play.js');
//   const p = await play.boot({save: buf});   // or {} for a new game
//   await p.choose('Ask Geez About Donkey');  // presses through text first
//   await p.travel(31);                       // the town map, by the stick
//   await p.save();                           // the save sign, YES
//   const fields = p.decodeSave();            // tools/story state.decode
//   p.close();
//
// Every call is documented where it is defined below; the driver
// contract (tests/play/drivers) is in drivers/index.js.
//
// HOW THE SCREEN IS READ. Every loop of the game that waits for the
// player makes a "poll" each pass, and the poll says what is shown:
//   menu, look, wells   E.input.declare('menu', {sel, count, empty|skip})
//                       from DoMenu / LookMenu; the items are the
//                       C.PrintPara labels of that pass
//   map, sitmap         E.input.declare('map', ...) from MapTick; the
//                       location box is read from C.DPrintCentred
//   phone               E.input.declare('phone', {x, y, speed})
//   narration           a C.FlipAniDisplay after C.PrintPara(page, 0)
//                       with no declaration in the pass (DoThought)
//   mapmessage          a C.FlipAniDisplay inside TownMap/SitMap while
//                       G.text_top < 200 (MapMessage's loop)
//   sleep               C.DPrintCentred('Sleep for n hours.') in Sleeper
//   requester           C.ReadJoystick inside LoadGame/SaveGame once YES
//                       and NO are drawn (AskYesNo)
//   status              C.AnimateUntilClick (dialogue) or C.WaitButton
//                       (phone lines, other texts) on top of the stack
//   game:<name>         C.ReadJoystick inside an action game; its texts
//                       (WaitButton, show_story) are game:<name> with
//                       prompt: true
//   ending              C.WaitButton under CheckWinLose (the ending text)
// A screen is "waiting" while its loop keeps polling (a poll in the last
// STALE frames) and no press has been taken by it. A press is "taken"
// when the waiting loop tests the button and finds it down (the loop
// reads it), observed through an accessor on G.FireDown that only counts
// the game's own reads (not the vertical-blank tasks'), or when a
// ReadJoystick loop (requesters) reads JoyTrig. So a press can never be
// lost or doubled, and every action knows when the game has acted on it.
//
// THE CLOCK (as tests/emu froze it). The original harness patched
// ClockVBIServer's "addq.w #1,TickCount(a4)" into "addq.w #1,$CE34(a4)":
// TickCount stayed 0, the never-used long unused_2688A counted the frames
// (its high word), and AdvanceClock never ran from the vertical blank;
// only the game's own TimePenalty / trips moved the time. Here E.clock.every
// is wrapped before the game starts, and the task named ClockVBIServer
// (registered by StartClockVBI after the load requester and after every
// save) runs with TickCount reset to 0 before and after it, so TickCount
// never reaches TicksPerMinute; unused_2688A gets the patched add. Every
// other part of the server (PollJoystick, the pause line) runs unchanged.
// boot({freeze: false}) leaves the clock running.
//
// SAVES. The port keeps DSAVE:ICFTD in localStorage under E.assets' key
// 'icftd.save.ICFTD' (wsave.js goes through CheckRead / arc_open; the
// older 'icftd:DSAVE:ICFTD' is no longer read). The vm context has no
// localStorage, so the Player gives it a Map-backed one and puts a start
// save under both keys; readSave() returns the key the game wrote.
//
// GAME STATE WRITES. A Player never writes G to make a choice. The only
// writes are: (1) the unsaved start fields of a pathway, at the load
// requester (boot({unsaved}); tests/emu poked the same names there), (2)
// forceOutcome(), which writes the outcome globals at the same program
// point tests/emu/games.py stopped the emulator at (see GAMES below), and
// (3) the clock freeze above.
const H = require('../game_harness.js');
const story = require('./story.js');

const SAVE_KEYS = ['icftd.save.ICFTD', 'icftd:DSAVE:ICFTD'];   // [0]: the game's key (E.assets' DSAVE:ICFTD)
const STALE = 40;               // frames a loop's last poll stays current
const PEN_LIT = 4, HIGHLIGHT = 8, MAP_PEN = 27;
const LOOK_FIRST = 34;          // Main Street North; LookMenu's here = CurrMapLoc - 34
const NUMLOCS = 39;
const CURSOR_LEFT = 25, CURSOR_TOP = 25;
const ARROW_TOP = 0x97, ARROW_BOTTOM = 0xCE, ARROW_ROW = 8;
const MENU_DONE = 4;
const DIRS = {up: 1, down: 2, left: 4, right: 8};
const SETTLE = 3;               // games.py: loop passes before an outcome is forced

// the entries kept on the context stack (wrapped C functions)
const ENTRIES = ['PlayOpening', 'LoadGame', 'SaveGame', 'TownMap', 'SitMap', 'MapMessage', 'NobodyHere',
  'TownBulletin', 'PhoneCall', 'Sleeper', 'WakeUp', 'WaitButton', 'AnimateUntilClick', 'MessageWait',
  'WTextBox', 'show_story', 'VisitLocation', 'VisitWells', 'DoThought', 'DoDilog', 'DoMenu', 'LookMenu',
  'WGame', 'UnderGame', 'BigAntGame', 'KnifeFight', 'FireGame', 'HospGame', 'TryChicken', 'ChickenRun',
  'OutcomeText', 'Outcome', 'CheckWinLose', 'PauseGame'];
const GAME_ENTRIES = {WGame: 'war', UnderGame: 'maze', BigAntGame: 'bigant', KnifeFight: 'knife',
  FireGame: 'fire', HospGame: 'escape', ChickenRun: 'chicken'};
const WAR_FLIGHT = 6;           // WGame(6): the plane flight
// screens a press goes through on the way to something else
const TEXT_KINDS = new Set(['narration', 'status', 'mapmessage', 'message']);
// the shell's screens (the game has handed back)
const SHELL = new Set(['menu', 'look', 'wells', 'narration', 'status', 'map', 'mapmessage', 'requester',
  'phone', 'sleep', 'sitmap']);

// ---- the forced outcomes (tests/emu/games.py) -----------------------------
// Each game: its entry (the context), the anchor (the call in its frame
// loop right before the loop's end test - where games.py's breakpoint
// was), and the globals written there. The SETTLE-th anchor hit counts
// (games.py: the breakpoint's third hit); a hit counts only when the loop
// has read the stick (C.ReadJoystick) since the previous one, so calls
// before the loop do not count.
//   bigant   BigAntFrame, BigantMoveHand's C.BlitDraw of the hand (its
//            last call before "if (G.ant_done)"; games.py $07CDE)
//   war,     WGame, C.DoExplode (after it only the plane/jets are drawn
//   flight   before "while (!G.GameOver)"; games.py $10A62)
//   maze     UnderGame, C.ReleaseChannels (then waitBlit and the
//            maze_over test; games.py $0C112)
//   knife    KnifeFightFrame, C.ReleaseChannels (then "if (G.FightOver)";
//            games.py $0AA3A)
//   fire     FireTick, C.UpdateDrawList (then CmdDLE and "if
//            (G.ant_done)"; games.py $0B742)
//   escape   HospGame, E.clock.waitBlit (the pass's end; games.py $1829C)
//   chicken  ChickenRun, C.draw_rod (the loop's last call; games.py $1BB2A)
const WAR_FLAGS = ['GameOver', 'Success', 'DudeDead', 'DudeFried', 'DeadInTank', 'DudeStranded', 'CrashPlane',
  'GoodLanding', 'PlaneStranded', 'PlaneFlown', 'AtAirport', 'NestFlag', 'DriveEmOff', 'AllAntsDead'];
const WAR = {
  won: {DriveEmOff: 1, Success: 1}, killed: {DudeDead: 1}, shelled: {DudeFried: 1}, tank: {DeadInTank: 1},
  stranded: {DudeStranded: 1}, nest: {NestFlag: 1, Success: 1},
  landed: {GoodLanding: 1, Success: 1, PlaneFlown: 1}, crash: {CrashPlane: 1, PlaneFlown: 1},
  crash_airport: {CrashPlane: 1, PlaneFlown: 1, AtAirport: 1}, emergency: {PlaneStranded: 1, PlaneFlown: 1},
};
const MAZE = {escaped: [1, 0], collapsed: [1, 2], collapse_then_ant: [0, 2], fire: [0, 1], ant: [0, 0]};
const HERO_DEAD = 8, ESCAPED = 8, CAUGHT = 100;

function warPoke(outcome, next, flight){
  if (!WAR[outcome]) throw new PlayError(`no war/flight outcome ${outcome}`);
  return G => {
    const v = {};
    for (const k of WAR_FLAGS) v[k] = 0;
    Object.assign(v, WAR[outcome], {GameOver: 1});
    if (outcome === 'landed') v.GetRecording = next === 'recording' ? 1 : 0;
    for (const k in v) G[k] = v[k];
    // won (not a flight): what ants.c does when the column is driven off,
    // which the forced end skips (games.py _drive_off_column): today's
    // strength of every group whose route place is here becomes 0
    if (outcome === 'won' && !flight){
      const d = G.DDay, route = G.AntMapData[d], alive = G.AntsAtLocs[d];
      for (let i = 0; route.buf[route.off + i]; i++)
        if (route.buf[route.off + i] - 1 === G.CurrMapLoc) alive.buf[alive.off + i] = 0;
    }
    return v;
  };
}
const GAMES = {
  bigant: {entry: 'BigAntGame', anchor: 'BlitDraw', tick: true,
    match: (G, a) => G.HandBrush && G.HandBrush.Info && a[0] === G.HandBrush.Info.bitmap,
    poke: o => { const [s, w] = {killed: [1, 0], walked_away: [1, 1], lost: [0, 0]}[o] || [];
      if (s === undefined) throw new PlayError(`no bigant outcome ${o}`);
      return G => { G.ant_done = 1; G.Success = s; G.AntWalkedAway = w; return {ant_done: 1, Success: s, AntWalkedAway: w}; }; }},
  war: {entry: 'WGame', anchor: 'DoExplode', poke: (o, n) => warPoke(o, n, false)},
  flight: {entry: 'WGame', anchor: 'DoExplode', poke: (o, n) => warPoke(o, n, true)},
  maze: {entry: 'UnderGame', anchor: 'ReleaseChannels',
    poke: o => { const m = MAZE[o]; if (!m) throw new PlayError(`no maze outcome ${o}`);
      return G => { G.maze_over = 8; G.Success = m[0]; G.KillDude = m[1]; G.GaveUp = 0;
        return {maze_over: 8, Success: m[0], KillDude: m[1], GaveUp: 0}; }; }},
  knife: {entry: 'KnifeFight', anchor: 'ReleaseChannels', tick: true,
    poke: o => G => { G.FightOver = 1; G.HeroState = o === 'lost' ? HERO_DEAD : 0; return {FightOver: 1, HeroState: G.HeroState}; }},
  fire: {entry: 'FireGame', anchor: 'UpdateDrawList', tick: true,
    poke: o => G => { G.ant_done = 1; G.EndDelay = 0; G.Success = o === 'won' ? 1 : 0; return {ant_done: 1, EndDelay: 0, Success: G.Success}; }},
  escape: {entry: 'HospGame', anchor: 'waitBlit',
    poke: o => G => { if (o === 'escaped'){ G.maze_over = ESCAPED; G.Success = 1; } else { G.maze_over = CAUGHT; G.Success = 0; }
      return {maze_over: G.maze_over, Success: G.Success}; }},
  chicken: {entry: 'ChickenRun', anchor: 'draw_rod',
    poke: o => { const v = {ice_swerved: [1, 0], swerved: [0, 1], crash: [0, 0]}[o];
      if (!v) throw new PlayError(`no chicken outcome ${o}`);
      return G => { G.run_done = 1; G.swerve = 0; G.IceSwerved = v[0]; G.swerve_time = v[1];
        return {run_done: 1, swerve: 0, IceSwerved: v[0], swerve_time: v[1]}; }; }},
};
// tests/emu/games.py is_second_half / game_run
function isSecondHalf(game, outcome){
  outcome = String(outcome);
  return game === 'flight' && (outcome === 'recording' || outcome === 'no_recording' || /^-?\d+$/.test(outcome));
}
function gameRun(inputs, i){
  const run = [];
  while (i < inputs.length && inputs[i].decision === 'game'){
    const g = inputs[i].game, o = String(inputs[i].outcome);
    let next = null;
    if (i + 1 < inputs.length && inputs[i + 1].decision === 'game' && isSecondHalf(inputs[i + 1].game, inputs[i + 1].outcome)){
      next = String(inputs[i + 1].outcome);
      i++;
    }
    run.push({game: g, outcome: o, next});
    i++;
    if (!((g === 'bigant' && o === 'killed') || (g === 'war' && o === 'nest'))) break;
  }
  return {run, next: i};
}

// ---- text -----------------------------------------------------------------
// tests/emu/pathways.norm: the font's twin glyphs folded (l -> I, O -> 0),
// spaces collapsed, '?' and spaces trimmed, upper case
function norm(t){
  t = String(t || '').replace(/l/g, 'I').replace(/O/g, '0').split(/\s+/).filter(Boolean).join(' ');
  return t.replace(/^[? ]+|[? ]+$/g, '').toUpperCase();
}
// a label a test names against one the game prints: case and spacing aside
const same = (a, b) => String(a).toLowerCase().split(/\s+/).join(' ').trim() === String(b).toLowerCase().split(/\s+/).join(' ').trim();
const s16 = v => (v << 16) >> 16;
const cdiv = (a, b) => Math.trunc(a / b);

class PlayError extends Error {
  constructor(msg, screen){ super(msg); this.name = 'PlayError'; this.screen = screen; }
}
class GameError extends PlayError { constructor(m, s){ super(m, s); this.name = 'GameError'; } }
class Ended extends Error {
  constructor(flag){ super('the game ended (WinLoseFlag ' + flag + ')'); this.name = 'Ended'; this.flag = flag; }
}

function describe(s){
  if (!s) return 'nothing';
  const parts = [s.kind + (s.waiting ? '' : ' (busy)')];
  if (s.what) parts.push(s.what);
  if (s.items) parts.push(JSON.stringify(s.items) + ' sel ' + s.selected);
  else if (s.lines && s.lines.length) parts.push(JSON.stringify(s.lines.join(' / ').slice(0, 90)));
  if (s.kind === 'map' || s.kind === 'sitmap') parts.push('place ' + s.place);
  if (s.last) parts.push('last ' + s.last);
  return parts.join(' ');
}

class Player {
  constructor(opt = {}){
    this.opt = opt;
    this.log = opt.log || (() => {});
    const g = this.g = H({mouse: false, main: false, now: opt.now});
    this.E = g.E; this.G = g.G; this.C = g.C;
    this.jstr = g.run('jstr');
    this.error = null;
    this.stack = [];
    this.seq = 0;
    this.consumedSeq = 0;
    this.last = null;           // the last poll
    this.pass = [];             // PrintPara calls since the last flip / declaration
    this.declared = false;      // a declaration since the last flip
    this.box = {};              // the map's location box (DPrintCentred)
    this.lastPrint = '';        // the last C.ScreenPrint / MessageWait text
    this.transcript = [];
    this.printed = [];          // every text the game printed (for the strict text check)
    this.gameLines = [];        // texts clicked through around a forced game
    this.forced = [];
    this.hooks = [];            // armed forced outcomes
    this.steer = null;          // a closed-loop stick, called on each declaration
    this.pressing = false;
    this.pressSeen = false;
    this.vbi = null;            // ClockVBIServer's frame task while installed
    this.tick = 0;              // inside a ViewRunStrip tick
    this.walkMinutes = null;    // flight/emergency: WPenalty's minutes
    this.lastKey = null;
    this.saves = 0;             // saves made through save()
    this.postSaveTrips = [];    // see save()
    this.inTask = 0;            // inside an E.clock.every task (the VBI servers)
    this._observeFire();
    this._storage();
    if (opt.save) this.setSave(opt.save);
    this._freeze(opt.freeze !== false);
    this._wrap();
  }

  // ---- set-up -------------------------------------------------------------
  _storage(){
    const store = this.store = new Map();
    this.g.ctx.localStorage = {
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); },
      clear: () => store.clear(),
      key: i => [...store.keys()][i] || null,
      get length(){ return store.size; },
    };
    this.saveAtBoot = {};
  }
  // A pathway's start fields that are not in the save (WinLoseFlag,
  // section_index, ...), written at the load requester, where tests/emu
  // poked them: LoadGame decodes only its two blocks over G, so they stay.
  // This is seeding a start state, not playing.
  setUnsaved(fields){
    for (const [k, v] of Object.entries(fields || {})){
      if (!(k in this.G)) throw new PlayError(`unknown unsaved field ${k}`);
      if (!this._find('LoadGame')) throw new PlayError('unsaved fields are set at the load requester');
      this.G[k] = s16(v);
    }
  }
  // the save LoadGame will read (any time before YES)
  setSave(buf){
    const b64 = Buffer.from(buf).toString('base64');
    for (const k of SAVE_KEYS){ this.store.set(k, b64); this.saveAtBoot[k] = b64; }
  }
  // A press is taken when the game's own code reads G.FireDown and gets
  // 1 (the waiting loop's test). G.FireDown becomes an accessor that only
  // observes: the value the game writes is the value it reads; reads made
  // by the vertical-blank tasks (PollJoystick's latch) do not count.
  _observeFire(){
    const {G} = this, self = this;
    let v = G.FireDown || 0;
    Object.defineProperty(G, 'FireDown', {configurable: true, enumerable: true,
      get(){ if (v && self.pressing && !self.inTask && !self.pressSeen) self._taken(); return v; },
      set(x){ v = x; }});
  }
  _taken(){
    this.pressSeen = true;
    this.consumedSeq = this.seq;
    const top = this._top();
    if (top && (top.name === 'WaitButton' || top.name === 'AnimateUntilClick')) top.consumed = true;
  }
  _freeze(on){
    const {E, G} = this, self = this;
    const every = E.clock.every.bind(E.clock), stop = E.clock.stopEvery.bind(E.clock);
    const task = fn => function(k){ self.inTask++; try { return fn(k); } finally { self.inTask--; } };
    E.clock.every = (fn, pri) => {
      if (fn && fn.name === 'ClockVBIServer'){
        const f = on ? function(k){
          G.TickCount = 0;              // the patched code never counted it
          try { return fn(k); } finally {
            G.TickCount = 0;
            // "addq.w #1,$CE34(a4)": the high word of the long unused_2688A
            if (!G.GamePaused) G.unused_2688A = (G.unused_2688A + 0x10000) | 0;
          }
        } : fn;
        return (self.vbi = every(task(f), pri));
      }
      return every(task(fn), pri);
    };
    E.clock.stopEvery = t => { if (t === self.vbi) self.vbi = null; return stop(t); };
  }
  _str(t){ return typeof t === 'string' ? t : this.jstr(t); }

  _wrap(){
    const {C, E, G} = this, self = this;
    this.codec = C.SaveGame.codec;
    const wrapFn = (name, before, after, entry) => {
      const f = C[name];
      if (typeof f !== 'function') return;
      const w = function(...a){
        let e = null;
        if (entry) e = self._push(name, a);
        if (before) before(a);
        const done = r => { if (after) after(a, r); if (e) self._pop(e); return r; };
        let r;
        try { r = f.apply(this, a); } catch (x) { if (e) self._pop(e); throw x; }
        if (r && typeof r.then === 'function')
          return r.then(done, x => { if (e) self._pop(e); throw x; });
        return done(r);
      };
      for (const k of Object.getOwnPropertyNames(f))
        if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(k))
          Object.defineProperty(w, k, Object.getOwnPropertyDescriptor(f, k));
      C[name] = w;
    };
    const spies = {
      PrintPara: [a => { const t = self._str(a[0]); self.pass.push({t, pen: a[1]}); self._printed(t); }],
      ScreenPrint: [a => {
        const t = self._str(a[0]);
        self.lastPrint = t; self._printed(t);
        const top = self._top();
        if (top && top.name === 'show_story') top.printed = true;
      }],
      MessageWait: [a => { self.lastPrint = self._str(a[0]); self._printed(self.lastPrint); }],
      PrintCentred: [a => self._centred(self._str(a[0]), a[1], a[2])],
      DPrintCentred: [a => self._dcentred(self._str(a[0]))],
      SplitPages: [a => { self.lastSplit = self._str(a[0]); }],
      FlipAniDisplay: [a => self._flip()],
      ReadJoystick: [null, () => self._read()],
      TimePenalty: [a => {
        // flight/emergency: the walk's minutes, as games.py set D1 at WPenalty
        if (self.walkMinutes != null && self._on('OutcomeText')){
          self.log(`game: walk minutes ${a[0]} -> ${self.walkMinutes}`);
          a[0] = s16(self.walkMinutes); self.walkMinutes = null;
        }
      }],
      ViewRunStrip: [a => {
        const tick = a[1];
        if (typeof tick === 'function') a[1] = async function(...t){
          self.tick++;
          try { return await tick.apply(this, t); } finally { self.tick--; }
        };
      }],
    };
    for (const name of ['BlitDraw', 'DoExplode', 'ReleaseChannels', 'UpdateDrawList', 'draw_rod'])
      (spies[name] = spies[name] || [null, null])[1] = a => self._anchor(name, a);
    for (const name of new Set([...ENTRIES, ...Object.keys(spies)])){
      const s = spies[name] || [];
      wrapFn(name, s[0], s[1], ENTRIES.includes(name));
    }
    const waitBlit = E.clock.waitBlit;
    E.clock.waitBlit = function(...a){ const r = waitBlit.apply(this, a); self._anchor('waitBlit', a); return r; };
    E.input.onDeclare = (mode, data) => self._declare(mode, data);
  }

  // start the program (C.main) and run to the load requester
  async _start(){
    const {C} = this;
    C.main(1, ['dshell']).catch(e => {
      if (!(e && e.constructor && e.constructor.name === 'GameExit')) this.error = e;
    });
  }

  // ---- the context stack ----------------------------------------------------
  _push(name, args){
    const e = {name, args, frame: this.E.clock.frame, consumed: false};
    if (name === 'LoadGame' || name === 'SaveGame'){ e.lines = []; e.yes = null; e.no = null; }
    if (GAME_ENTRIES[name]) e.game = name === 'WGame' && args[0] === WAR_FLIGHT ? 'flight' : GAME_ENTRIES[name];
    this.stack.push(e);
    for (const h of this.hooks) if (!h.fired && !h.dropped && h.def.entry === name && !h.entry){
      h.entry = e; h.reads = 0; h.hits = 0; h.lastRead = -1;
    }
    return e;
  }
  _pop(e){
    const i = this.stack.lastIndexOf(e);
    if (i >= 0) this.stack.splice(i, 1);
    e.gone = true;
  }
  _top(){ return this.stack[this.stack.length - 1] || null; }
  _on(name){ return this.stack.some(e => e.name === name); }
  _find(...names){
    for (let i = this.stack.length - 1; i >= 0; i--) if (names.includes(this.stack[i].name)) return this.stack[i];
    return null;
  }
  _game(){
    for (let i = this.stack.length - 1; i >= 0; i--) if (this.stack[i].game) return this.stack[i];
    return null;
  }
  // the game's name for a text wait (OutcomeText and the chicken story run
  // inside WGame / TryChicken)
  _gameName(){
    const e = this._game();
    if (e) return e.game;
    if (this._on('TryChicken')) return 'chicken';
    return null;
  }

  // ---- polls ------------------------------------------------------------------
  _poll(kind, fields, owner, trig){
    const {G} = this;
    this.seq++;
    // a ReadJoystick loop (the requesters, the chicken run's story) takes
    // a press when its read gives JoyTrig
    if (trig && this.pressing && !this.pressSeen && G.JoyTrig){
      this.pressSeen = true;
      this.consumedSeq = this.seq;
      if (owner && typeof owner === 'object') owner.consumed = true;
    }
    this.last = Object.assign({kind, frame: this.E.clock.frame, seq: this.seq, owner}, fields);
  }
  _printed(t){ if (t && this.printed[this.printed.length - 1] !== t) this.printed.push(t); }
  _declare(mode, data){
    const {G} = this;
    if (this.steer) this.steer(mode, data);
    if (mode === 'menu'){
      const items = this.pass.map(p => p.t), pens = this.pass.map(p => p.pen);
      this.pass = [];
      this.declared = true;
      let kind = 'menu', selected = null;
      if (data.skip !== undefined){
        kind = 'look';
        selected = data.sel === data.skip ? null : data.sel - (data.sel > data.skip ? 1 : 0);
      } else {
        if (this._on('VisitWells')) kind = 'wells';
        if (!data.empty[data.sel]){
          selected = 0;
          for (let i = 0; i < data.sel; i++) if (!data.empty[i]) selected++;
        }
      }
      this.lastMenu = {data: {sel: data.sel, count: data.count, empty: data.empty && data.empty.slice(), skip: data.skip},
        items, pens, frame: this.E.clock.frame};
      this._poll(kind, {items, pens, selected, lines: items, data: this.lastMenu.data,
        noWait: data.skip === undefined && data.count === 1,
        variant: kind === 'menu' && items.includes('Answer the Door') ? 'door' : undefined}, 'loop');
    } else if (mode === 'map'){
      this.declared = true;
      // the location box DrawLocBox printed in the tick that just ended (it
      // prints after the declaration, and a tick may span frames)
      this.boxDone = this.box;
      this.box = {};
      const owner = this._find('TownMap', 'SitMap');
      this.mapData = data;
      this._poll(G.ant_mode ? 'sitmap' : 'map', {data}, owner || 'loop');
    } else if (mode === 'phone'){
      this.declared = true;
      this._poll('phone', {data, number: cdiv(data.y - ARROW_TOP, ARROW_ROW)}, 'loop');
    }
  }
  _flip(){
    const pass = this.pass;
    this.pass = [];
    if (this.declared){ this.declared = false; return; }
    const {G} = this;
    const map = this._find('TownMap', 'SitMap');
    if (map && G.text_top < 200 && !this._game()){
      this._poll('mapmessage', {message: this.lastPrint, lines: [this.lastPrint]}, map);
    } else if (pass.length && pass.every(p => p.pen === 0)){
      const t = pass.map(p => p.t).join(' ');
      this._poll('narration', {lines: [t], text: t}, 'loop');
    }
  }
  _centred(t, y, pen){
    const e = this._find('LoadGame', 'SaveGame');
    if (!e) return;
    if (t === 'YES' && y === 145) e.yes = pen;
    else if (t === 'NO' && y === 155) e.no = pen;
    else e.lines.push(t);
  }
  _dcentred(t){
    if (this._on('Sleeper') && t.startsWith('Sleep for')){
      this._poll('sleep', {lines: [t], hours: this.G.SleepHours}, 'loop');
      if (this.steer) this.steer('sleep', {hours: this.G.SleepHours, text: t});
      return;
    }
    if (this._find('TownMap', 'SitMap')){
      if (t.startsWith('June ')) this.box.date = t;
      else if (t.startsWith('ETA:')) this.box.eta = t;
      else if (/^A:\d/.test(t)) this.box.army = t;
      else this.box.name = t;
    }
  }
  _read(){
    const {G} = this, top = this._top();
    for (const h of this.hooks) if (h.entry && !h.entry.gone && !h.fired) h.reads++;
    if (!top) return;
    if ((top.name === 'LoadGame' || top.name === 'SaveGame') && top.yes !== null && top.no !== null){
      if (top.consumed) return;
      const selected = top.yes === PEN_LIT ? 'YES' : 'NO';
      this._poll('requester', {what: top.name === 'LoadGame' ? 'load' : 'save', selected,
        lines: [...top.lines.slice(-3), selected]}, top, true);
    } else if (top.name === 'show_story'){
      if (top.printed && !top.consumed)
        this._poll('game:chicken', {prompt: true, lines: [this.lastPrint], text: this.lastPrint, game: 'chicken'}, top, true);
    } else {
      const g = this._game();
      if (g) this._poll('game:' + g.game, {game: g.game, lines: []}, g, true);
    }
  }
  // the frame-waits (they read FireDown every frame), after each frame
  _framePoll(){
    const {G} = this, top = this._top();
    if (!top || top.consumed) return;
    if (top.name !== 'WaitButton' && top.name !== 'AnimateUntilClick') return;
    const text = this.lastPrint;
    let kind = 'status', extra = {};
    if (top.name === 'WaitButton'){
      const game = this._gameName();
      if (this._on('CheckWinLose')) kind = 'ending';
      else if (game){ kind = 'game:' + game; extra = {prompt: true, game}; }
      else if (this._on('PhoneCall')) kind = 'status';
      else if (this._on('MessageWait')) kind = 'message';
    }
    this._poll(kind, Object.assign({lines: [text], text}, extra), top);
  }

  // ---- the screen -------------------------------------------------------------
  // What is shown now: {kind, waiting, lines, items, selected, place, date,
  // eta, message, what, prompt, data, frame}. kind 'busy' while no loop
  // waits for the player (loading, animations, a choice being carried out).
  screen(){
    const {G, E} = this, l = this.last;
    if (this._on('PauseGame')) return {kind: 'paused', waiting: true, lines: [this.lastPrint]};
    const busy = {kind: 'busy', waiting: false, last: l ? l.kind : null, frame: E.clock.frame};
    if (!l) return busy;
    const owner = l.owner && typeof l.owner === 'object' ? l.owner : null;
    if (l.noWait || l.seq <= this.consumedSeq || E.clock.frame - l.frame > STALE || (owner && (owner.gone || owner.consumed)))
      return busy;
    // the map waits only while its own loop runs (not inside a message,
    // the bulletin or the chicken run that a tick started)
    if ((l.kind === 'map' || l.kind === 'sitmap') && ((owner && this._top() !== owner) || G.text_top < 200)) return busy;
    const s = Object.assign({}, l, {waiting: true});
    delete s.owner; delete s.seq;
    if (s.kind === 'map' || s.kind === 'sitmap'){
      s.place = G.MapTarget < NUMLOCS ? this._str(G.MapLocs[G.MapTarget].name) : null;
      const box = this.box.name ? this.box : (this.boxDone || this.box);
      s.date = box.date || null;
      s.eta = box.eta || null;
      s.message = null;
      s.lines = box.name ? [box.name, s.date, s.kind === 'map' ? s.eta : box.army] : [];
      s.still = !!(l.data && !l.data.sdx && !l.data.sdy);
    }
    if (s.kind === 'mapmessage') s.place = G.MapTarget < NUMLOCS ? this._str(G.MapLocs[G.MapTarget].name) : null;
    return s;
  }
  // the transcript entry of a screen (tests/emu result.json's schema, plus
  // frame and variant); kinds as the original's: look/wells -> menu,
  // mapmessage -> map_message, game texts -> gametext
  _record(s){
    if (!s.waiting) return;
    if ((s.kind === 'map' || s.kind === 'sitmap') && !s.still) return;
    if (s.kind.startsWith('game:') && !s.prompt) return;
    let kind = s.kind, variant = s.variant;
    if (kind === 'look' || kind === 'wells'){ variant = kind; kind = 'menu'; }
    else if (kind === 'mapmessage') kind = 'map_message';
    else if (kind.startsWith('game:')){ variant = s.game; kind = 'gametext'; }
    const t = {kind, lines: s.lines || [], items: s.items || null, selected: s.selected === undefined ? null : s.selected,
      place: s.place || null, date: s.date || null, message: s.kind === 'mapmessage' ? s.message : null,
      what: s.what || null, frame: s.frame};
    if (variant) t.variant = variant;
    const key = JSON.stringify([kind, t.lines, t.items, t.selected, t.place, s.eta || null, t.message, t.what]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.transcript.push(t);
    if (this.opt.onScreen) this.opt.onScreen(t, this);
  }

  // ---- time -------------------------------------------------------------------
  get frame(){ return this.E.clock.frame; }
  async step(n = 1){
    for (let i = 0; i < n; i++){
      await this.E.clock.step(1);
      if (this.error) throw this.error;
      this._framePoll();
      this._record(this.screen());
    }
  }
  // the game's clock in minutes of the day (Run.clock)
  clock(){ return this.G.DHour * 60 + this.G.game_minutes; }
  ended(){ const f = this.G.WinLoseFlag; return f >= 1 && f <= 3 ? f : 0; }

  // Run until a screen of kinds (an array, a kind, or '*' for any) waits
  // for the player. opt: max (frames, default 30000), pred(screen),
  // allowEnd (else Ended is thrown when WinLoseFlag becomes 1..3),
  // stuck (frames another waiting screen may sit there: default 600; then
  // the player is waiting for something it is not going to give - error).
  async waitFor(kinds, opt = {}){
    const want = kinds === '*' ? null : [].concat(kinds);
    const max = opt.max || 30000, stuck = opt.stuck || 600;
    const t0 = this.frame;
    let other = null, otherSince = 0, lastSeq = this.seq, quiet = t0;
    for (;;){
      const s = this.screen();
      if (s.waiting && (!want || want.includes(s.kind) || (want.includes('game') && s.kind.startsWith('game:')))
          && (!opt.pred || opt.pred(s))) return s;
      if (!opt.allowEnd && this.ended()) throw new Ended(this.ended());
      if (s.waiting){
        const key = s.kind + '|' + (s.lines || []).join('/');
        if (key !== other){ other = key; otherSince = this.frame; }
        else if (this.frame - otherSince > stuck && !s.kind.startsWith('game:'))
          throw new PlayError(`waiting for ${want ? want.join('/') : 'a screen'}, but the game waits on ${describe(s)}`, s);
      } else other = null;
      if (this.seq !== lastSeq){ lastSeq = this.seq; quiet = this.frame; }
      if (this.frame - quiet > (opt.hang || 12000))
        throw new PlayError(`hang: no screen for ${this.frame - quiet} frames (last ${describe(this.last)})`, this.last);
      if (this.frame - t0 >= max)
        throw new PlayError(`no ${want ? want.join('/') : 'screen'} within ${max} frames; screen ${describe(s)}`, s);
      await this.step(1);
    }
  }

  // ---- input ------------------------------------------------------------------
  inject(o){ this.E.input.inject(o); }
  // a raw Amiga key code (E.input.keys/events; bit 7 = release). The game
  // reads no keys (inhand.c walks mouse events only); kept for tests of
  // the input layer.
  async key(code, frames = 2){ this.inject({key: code}); await this.step(frames); this.inject({key: code | 0x80}); await this.step(1); }
  // hold the stick (dirs: bits 1 up 2 down 4 left 8 right, or names) for n frames
  async hold(dirs, n, fire = false){
    if (typeof dirs === 'string') dirs = dirs.split('+').reduce((a, d) => a | DIRS[d], 0);
    this.inject({dirs, fire});
    await this.step(n);
    this.inject({dirs: 0, fire: false});
  }
  // A click: hold fire until the waiting loop has taken it, then let go
  // (and wait for the game to see the release). Returns the screen that
  // was pressed. opt.max: frames to wait for the game to take it (60).
  async press(opt = {}){
    const {G} = this, before = this.screen();
    this.pressing = true; this.pressSeen = false;
    this.inject({fire: true});
    let n = 0;
    try {
      while (!this.pressSeen && n < (opt.max || 60)){ await this.step(1); n++; }
      if (this.pressSeen) await this.step(opt.extra === undefined ? 3 : opt.extra);
    } finally {
      this.inject({fire: false});
      this.pressing = false;
    }
    for (let m = 0; m < 30; m++){
      await this.step(1);
      if (!this.vbi || !G.FireDown) break;
    }
    if (!this.pressSeen && opt.strict !== false)
      throw new PlayError(`fire not taken: the screen stayed ${describe(before)}`, before);
    return before;
  }
  // press through narration pages, dialogue lines, map messages and
  // waiting texts until a screen of kinds; returns it
  async advance(kinds, opt = {}){
    const want = [].concat(kinds);
    // an action game that runs by itself (the nightmare's giant ant) is
    // not waited on: it ends on its own
    const pred = s => !(s.kind.startsWith('game:') && !s.prompt && !want.includes('game') && !want.includes(s.kind));
    for (let k = 0; k < (opt.limit || 80); k++){
      const s = await this.waitFor('*', Object.assign({}, opt, {pred: x => pred(x) && (!opt.pred || opt.pred(x))}));
      if (want.includes(s.kind) || (want.includes('game') && s.kind.startsWith('game:') && !s.prompt)) return s;
      if (TEXT_KINDS.has(s.kind) || s.prompt){
        this.log(`press through ${describe(s)}`);
        await this.press();
        continue;
      }
      throw new PlayError(`expected ${want.join('/')}, the game shows ${describe(s)}`, s);
    }
    throw new PlayError(`still no ${want.join('/')} after ${opt.limit || 80} presses`);
  }
  // one page of narration / one line of dialogue / one waiting text
  async next(){
    const s = await this.waitFor('*');
    if (!(TEXT_KINDS.has(s.kind) || s.prompt || s.kind === 'ending'))
      throw new PlayError(`next(): no text waits, the game shows ${describe(s)}`, s);
    await this.press();
    return s;
  }

  // ---- requesters -----------------------------------------------------------------
  async answer(yes){
    const s = await this.waitFor('requester');
    const want = yes ? 'YES' : 'NO';
    const e = this._find('LoadGame', 'SaveGame');
    if (s.selected !== want){
      this.inject({dirs: yes ? DIRS.up : DIRS.down});
      for (let n = 0; n < 300 && ((e.yes === PEN_LIT) !== yes); n++) await this.step(1);
      this.inject({dirs: 0});
      if ((e.yes === PEN_LIT) !== yes) throw new PlayError(`could not light ${want}`, s);
      await this.waitFor('requester', {pred: x => x.selected === want, max: 50});
    }
    return this.press();
  }
  yes(){ return this.answer(true); }
  no(){ return this.answer(false); }

  // ---- menus ------------------------------------------------------------------------
  // the raw DoMenu/LookMenu index of the drawn item at position pos
  rawIndex(s, pos){
    const d = s.data;
    if (s.kind === 'look') return pos + (pos >= d.skip ? 1 : 0);
    for (let i = 0, n = 0; i < d.count; i++) if (!d.empty[i]){ if (n === pos) return i; n++; }
    return -1;
  }
  // Steer the menu selection to raw index `raw` with the stick: in each
  // pass's declaration the stick is pushed toward it or centred (DoMenu
  // and LookMenu move one slot per pass by the stick read after the
  // pass). Returns the number of passes the stick was pushed.
  async steerMenu(raw, opt = {}){
    let steps = 0, ok = 0, passes = 0;
    const count = (this.lastMenu && this.lastMenu.data.count) || 6;
    const decide = d => {
      if (d.sel === raw){ this.inject({dirs: 0}); ok++; }
      else { this.inject({dirs: d.sel < raw ? DIRS.down : DIRS.up}); steps++; ok = 0; }
    };
    if (this.lastMenu) decide(this.lastMenu.data);
    this.steer = (mode, d) => { if (mode === 'menu'){ passes++; decide(d); } };
    try {
      while (ok < 1){
        if (passes > 6 * count + 6) throw new PlayError(`could not select ${raw} (sel ${this.lastMenu.data.sel})`);
        await this.step(1);
        if (this.screen().kind === 'busy' && this.frame - this.lastMenu.frame > STALE)
          throw new PlayError(`the menu went away while steering to ${raw}`);
      }
    } finally { this.steer = null; this.inject({dirs: 0}); }
    return steps;
  }
  // Choose a menu item by its drawn position (0 = top) or its text. Presses
  // through text first. Returns {position, raw, steps}.
  async choose(target, opt = {}){
    const s = await this.advance(opt.kinds || ['menu', 'look', 'wells'], opt);
    let pos = target;
    if (typeof target === 'string'){
      pos = s.items.findIndex(t => same(t, target));
      if (pos < 0) throw new PlayError(`no item ${JSON.stringify(target)} in ${JSON.stringify(s.items)}`, s);
    }
    if (!(pos >= 0 && pos < s.items.length)) throw new PlayError(`no item ${pos} in ${JSON.stringify(s.items)}`, s);
    const raw = this.rawIndex(s, pos);
    const steps = await this.steerMenu(raw);
    await this.press();
    if (s.kind !== 'look' && this.G.menu_choice !== raw)
      throw new PlayError(`menu_choice ${this.G.menu_choice}, not ${raw}`, s);
    this.log(`chose ${JSON.stringify(s.items[pos])} (${pos}, raw ${raw}, ${steps} pushes)`);
    return {position: pos, raw, steps, items: s.items};
  }
  // Main Street's look menu: 0..3 / 'north'..'east' / 'map', or a label
  async look(dir){
    const names = ['Look North', 'Look South', 'Look West', 'Look East', 'Go to Map'];
    const idx = {north: 0, south: 1, west: 2, east: 3, map: 4};
    let label = dir;
    if (typeof dir === 'number') label = names[dir];
    else if (idx[String(dir).toLowerCase()] !== undefined) label = names[idx[String(dir).toLowerCase()]];
    return this.choose(label, {kinds: ['look']});
  }

  // ---- the town map --------------------------------------------------------------------
  placeIndex(loc){
    if (typeof loc === 'number') return loc;
    const i = this.G.MapLocs.findIndex(L => same(this._str(L.name), loc));
    if (i < 0) throw new PlayError(`no place ${loc}`);
    return i;
  }
  // the place MapTick finds under map point (mx, my): the first whose
  // rectangle holds it (map.c), or NUMLOCS
  locAt(mx, my){
    const L = this.G.MapLocs;
    for (let i = 0; i < NUMLOCS; i++) if (mx >= L[i].x && mx <= L[i].x1 && my >= L[i].y && my <= L[i].y1) return i;
    return NUMLOCS;
  }
  arrowPoint(){ const G = this.G; return [s16(-G.MapX + G.CursorX - 17), s16(-G.MapY + G.CursorY - 18)]; }
  // the map, its waiting messages clicked away (recorded as map_message)
  async mapReady(opt = {}){
    for (let k = 0; k < 12; k++){
      const s = await this.advance(['map', 'mapmessage', 'sitmap'], opt);
      if (s.kind !== 'mapmessage') return s;
      this.log(`map message: ${s.message}`);
      await this.press();
    }
    throw new PlayError('map messages do not stop');
  }
  // Drive the arrow onto place loc (index or name) with the stick and
  // press fire: the trip. The aim is the centre of the place's rectangle
  // (or, when an earlier rectangle holds the centre, a point of its own,
  // as recipes.travel). Closed loop per map tick: MapTick adds 1 to the
  // speed each tick an axis is held and stops it when let go.
  // Returns {took, message}: took = the map ended (the place is visited),
  // message = a map message that came up instead ("Sorry, ... closed").
  // opt.arrive: also wait for the next waiting screen (default true).
  async travel(loc, opt = {}){
    const {G} = this;
    loc = this.placeIndex(loc);
    await this.mapReady();
    const L = G.MapLocs[loc];
    let tx = (L.x + L.x1) >> 1, ty = (L.y + L.y1) >> 1;
    if (this.locAt(tx, ty) !== loc){
      const pts = [];
      for (let y = L.y; y <= L.y1; y++) for (let x = L.x; x <= L.x1; x++) if (this.locAt(x, y) === loc) pts.push([x, y]);
      if (!pts.length) throw new PlayError(`${this._str(L.name)} cannot be pointed at`);
      [tx, ty] = pts[pts.length >> 1];
    }
    const axis = (rem, sp, pos, neg) => {
      if (!rem) return 0;
      const dir = rem > 0 ? 1 : -1;
      if (sp * dir < 0) return 0;                       // moving away: let go first
      if (Math.abs(sp) + 1 <= Math.abs(rem) || !sp) return dir > 0 ? pos : neg;
      return 0;
    };
    let done = false, ticks = 0;
    const decide = d => {
      ticks++;
      const [mx, my] = this.arrowPoint();
      if (this.locAt(mx, my) === loc){
        this.inject({dirs: 0});
        if (!d.sdx && !d.sdy) done = true;
        return;
      }
      this.inject({dirs: axis(tx - mx, d.sdx, DIRS.right, DIRS.left) | axis(ty - my, d.sdy, DIRS.down, DIRS.up)});
    };
    this.steer = (mode, d) => { if (mode === 'map') decide(d); };
    const t0 = this.frame, map0 = this._find('TownMap');
    try {
      while (!done){
        this._mapAlive(map0, opt, `steering to ${this._str(L.name)}`);
        if (await this._mapMessage()) continue;
        if (this.frame - t0 > 3000) throw new PlayError(`could not steer to ${this._str(L.name)} (${tx},${ty}); arrow at ${this.arrowPoint()}`);
        await this.step(1);
      }
    } finally { this.steer = null; this.inject({dirs: 0}); }
    const map = this._find('TownMap'), clock = this.clock();
    this.log(`travel to ${loc} ${this._str(L.name)}: ${this.frame - t0} frames`);
    await this.press();
    // the trip is taken when the map ends, a map message comes up (closed,
    // destroyed, no entry, the chicken run's) or the clock moves (MapTick
    // charges a minute for any trip)
    let res = null;
    for (let n = 0; n < 600 && !res; n++){
      const s = this.screen();
      if (!map || map.gone) res = {took: true};
      else if (s.waiting && s.kind === 'mapmessage') res = {took: false, message: s.message};
      else if (this.clock() !== clock) res = {took: true, clock: true};
      else await this.step(1);
    }
    if (!res) throw new PlayError(`the map did not take the trip to ${loc}`);
    if (opt.arrive !== false && !res.message) res.screen = await this.waitFor('*', {allowEnd: opt.allowEnd});
    return res;
  }
  // while the stick steers on the map: the game ended (WinLoseFlag: the
  // map loop leaves at once), or the map itself went away
  _mapAlive(map, opt, what){
    if (!opt.allowEnd && this.ended()) throw new Ended(this.ended());
    if (map && map.gone)
      throw new PlayError(`the map ended while ${what} (the game went on to ${describe(this.screen())}; CurrMapLoc ${this.G.CurrMapLoc})`);
  }
  // a map message that came up while steering (the tick that showed the
  // map went on to one): click it away, the stick centred
  async _mapMessage(){
    const s = this.screen();
    if (!(s.waiting && s.kind === 'mapmessage')) return false;
    this.inject({dirs: 0});
    this.log(`map message: ${s.message}`);
    await this.press();
    return true;
  }
  // The save sign: the arrow up and left into the corner (the map scrolls
  // to its edge; MapTick saves when CursorX - MapX <= 59 and CursorY - MapY
  // <= 40), fire, YES, and back to the map. Returns the file written.
  async save(opt = {}){
    const {G} = this;
    await this.mapReady();
    let done = false;
    const onSign = () => G.CursorX - G.MapX <= 59 && G.CursorY - G.MapY <= 40;
    this.steer = (mode, d) => {
      if (mode !== 'map') return;
      const [mx, my] = this.arrowPoint();
      if (onSign() && this.locAt(mx, my) === NUMLOCS && G.MapX === 0 && G.MapY === 0 &&
          G.CursorX === CURSOR_LEFT && G.CursorY === CURSOR_TOP){
        this.inject({dirs: 0});
        if (!d.sdx && !d.sdy) done = true;
      } else this.inject({dirs: DIRS.up | DIRS.left});
    };
    const t0 = this.frame, map0 = this._find('TownMap');
    try {
      while (!done){
        this._mapAlive(map0, opt, 'steering to the save sign');
        if (await this._mapMessage()) continue;
        if (this.frame - t0 > 1500) throw new PlayError('could not reach the save sign');
        await this.step(1);
      }
    } finally { this.steer = null; this.inject({dirs: 0}); }
    const before = {};
    for (const k of SAVE_KEYS) before[k] = this.store.get(k);
    await this.press();
    await this.waitFor('requester', {pred: s => s.what === 'save', max: 2000});
    await this.answer(opt.yes !== false);
    this.savedFrom = before;
    if (opt.wait !== false){
      await this.waitFor(['map', 'mapmessage'], {max: 20000, allowEnd: opt.allowEnd});
      // globals as they are when the map is back (opt.snapshot: names)
      this.saveSnapshot = {};
      for (const k of opt.snapshot || []) if (k in this.G) this.saveSnapshot[k] = this.G[k];
      // the map is back: does it stay? (a trip taken by itself right after
      // the save is a finding: see postSaveTrip)
      const map = this._find('TownMap'), loc = this.G.CurrMapLoc;
      for (let n = 0; n < 8 && map && !map.gone; n++) await this.step(1);
      if (map && map.gone){
        this.postSaveTrip = `the map ended by itself ${this.frame - map.frame} frames after the save (a trip to ${loc})`;
        this.postSaveTrips.push(this.postSaveTrip);
        this.log('finding: ' + this.postSaveTrip);
      }
      this.saves++;
    }
    return this.readSave(before);
  }
  // The save file the game wrote (Buffer), or null: the key whose value
  // changed (since `before`, else since boot)
  readSave(before){
    before = before || this.saveAtBoot;
    for (const k of SAVE_KEYS){
      const v = this.store.get(k);
      if (v !== undefined && v !== before[k]) return Buffer.from(v, 'base64');
    }
    return null;
  }
  decodeSave(buf){
    buf = buf || this.readSave();
    if (!buf) throw new PlayError('no save written');
    return story.decode(buf);
  }
  // the two saved blocks as LoadGame would overwrite them now (at the
  // load requester: a new game's state; tests/emu's template)
  template(){
    const a = this.codec.encode(0), b = this.codec.encode(1);
    return Buffer.concat([Buffer.from(a), Buffer.from(b)]);
  }

  // ---- the other screens --------------------------------------------------------------
  // The phone book: the arrow onto number n (0..6) and fire; the call's
  // lines then wait as status screens (advance() presses through them).
  async dial(n){
    const s = await this.advance(['phone']);
    const lo = ARROW_TOP + ARROW_ROW * n, hi = Math.min(lo + ARROW_ROW - 1, ARROW_BOTTOM);
    let done = false, last = 0;
    const decide = d => {
      const y = d.y;
      if (y >= lo && y <= hi){ this.inject({dirs: 0}); last = 0; if (!d.speed) done = true; return; }
      const dir = y < lo ? DIRS.down : DIRS.up, room = y < lo ? hi - y : y - lo;
      const nextMove = d.speed ? Math.min(d.speed + 1, 8) : 1;
      if ((last && last !== dir) || (d.speed && nextMove > room)){ this.inject({dirs: 0}); last = 0; }
      else { this.inject({dirs: dir}); last = dir; }
    };
    decide(s.data);
    this.steer = (mode, d) => { if (mode === 'phone') decide(d); };
    const t0 = this.frame;
    try {
      while (!done){
        if (this.frame - t0 > 2000) throw new PlayError(`could not put the phone arrow on ${n}`);
        await this.step(1);
      }
    } finally { this.steer = null; this.inject({dirs: 0}); }
    const y = this.last.data.y;
    await this.press();
    return {number: cdiv(y - ARROW_TOP, ARROW_ROW), y};
  }
  // The sleep chooser: hours with the stick (right/left, one hour a pass), fire.
  async sleepHours(h){
    await this.advance(['sleep']);
    let done = false, frames = 0;
    const decide = cur => {
      if (cur === h){ this.inject({dirs: 0}); done = true; }
      else { this.inject({dirs: cur < h ? DIRS.right : DIRS.left}); done = false; frames++; }
    };
    decide(this.G.SleepHours);
    this.steer = (mode, d) => { if (mode === 'sleep') decide(d.hours); };
    const t0 = this.frame;
    try {
      while (!(done && this.G.SleepHours === h && this.last.kind === 'sleep' && this.last.hours === h)){
        if (this.frame - t0 > 3000) throw new PlayError(`could not set ${h} hours`);
        await this.step(1);
      }
    } finally { this.steer = null; this.inject({dirs: 0}); }
    const text = this.last.lines[0];
    await this.press();
    return {hours: this.G.SleepHours, text, pushes: frames};
  }
  // The situation map: no deployment; DONE (fire held + left until the
  // selection is DONE), let go, press (map.c ArmyOverlay)
  async sitmapDone(){
    const {G} = this;
    await this.advance(['sitmap']);
    let phase = 0;
    this.steer = (mode) => {
      if (mode !== 'map' || phase) return;
      if (G.ant_sel !== MENU_DONE) this.inject({fire: true, dirs: DIRS.left});
      else { this.inject({fire: false, dirs: 0}); phase = 1; }
    };
    const t0 = this.frame;
    try {
      while (!(phase && G.ArmyDoneState === 1)){
        if (this.frame - t0 > 2000) throw new PlayError('could not select DONE on the situation map');
        await this.step(1);
      }
    } finally { this.steer = null; this.inject({dirs: 0, fire: false}); }
    const sit = this._find('SitMap');
    await this.press();
    for (let n = 0; n < 600 && sit && !sit.gone; n++) await this.step(1);
    if (sit && !sit.gone) throw new PlayError('the situation map did not end');
  }

  // ---- action games -----------------------------------------------------------------------
  // Force the outcome of the action game that is about to start (call it
  // right after the choice or trip that starts it), the way
  // tests/emu/games.py force_game did; see GAMES above. opt.next: the
  // second half of a flight ('recording' / 'no_recording', or the walk
  // minutes of an emergency landing); opt.then: [{game, outcome, next}]
  // games that follow without the shell in between (a killed giant ant's
  // battle, the nest's maze). Lines shown before the game are pressed
  // through (gameLines); after the outcome, the game's texts are pressed
  // through until the shell has the screen. Returns that screen.
  async forceOutcome(game, outcome, opt = {}){
    const run = [{game, outcome: String(outcome), next: opt.next == null ? null : String(opt.next)}].concat(opt.then || []);
    this.hooks = run.map((r, i) => {
      const def = GAMES[r.game];
      if (!def) throw new PlayError(`no such game ${r.game}`);
      const h = {i, game: r.game, outcome: r.outcome, next: r.next, def, poke: def.poke(r.outcome, r.next),
        fired: false, dropped: false, entry: null, armed: this.frame};
      // armed while the game already runs: count from now
      const e = this._find(def.entry);
      if (e && !e.gone) Object.assign(h, {entry: e, reads: 0, hits: 0, lastRead: -1});
      return h;
    });
    for (const h of this.hooks) if (h.game === 'flight' && h.outcome === 'emergency' && h.next != null)
      h.walk = parseInt(h.next, 10);
    let mapSince = null;
    const t0 = this.frame;
    for (;;){
      const pending = this.hooks.filter(h => !h.fired && !h.dropped);
      const s = this.screen();
      if (!pending.length){
        if (s.waiting && SHELL.has(s.kind)) break;
        // another game starts with no shell screen in between (a battle
        // after a giant ant that walked away at the Mine Tunnel): hand it
        // to the next decision, which forces it from where it is
        const g = this._game();
        if (g && !this.hooks.some(h => h.entry === g)){ this.log(`game: ${g.game} starts next`); break; }
        if (s.waiting && (s.prompt || s.kind === 'message')){
          this.gameLines.push(...(s.lines || []).filter(Boolean));
          await this.press();
          continue;
        }
        if (this.frame - t0 > 60000) throw new GameError('the game did not hand back', s);
        if (this.ended() && this._on('CheckWinLose')) break;
        await this.step(1);
        continue;
      }
      const h = pending[0], chained = h.i > 0;
      if (!h.entry && s.waiting){
        if (TEXT_KINDS.has(s.kind) || s.prompt){
          this.log(`game: line before the game: ${describe(s)}`);
          this.gameLines.push(...(s.lines || []).filter(Boolean));
          await this.press();
          continue;
        }
        if (chained && SHELL.has(s.kind)){
          // no game after all (a killed ant in the Mine Tunnel has no battle)
          for (const x of pending){ x.dropped = true; this.log(`game: ${x.game}/${x.outcome} not reached: ${describe(s)}`); }
          continue;
        }
        if (['menu', 'look', 'wells', 'phone', 'sleep', 'requester', 'sitmap'].includes(s.kind))
          throw new GameError(`a menu came up instead of the game: ${describe(s)}`, s);
        if (s.kind === 'map'){
          if (mapSince === null) mapSince = this.frame;
          else if (this.frame - mapSince > 2000) throw new GameError(`the map came up instead of the game: ${describe(s)}`, s);
        } else mapSince = null;
      }
      if (this.frame - h.armed > 20000) throw new GameError(`the game's loop was not reached (${h.game})`, s);
      await this.step(1);
    }
    this.hooks = [];
    return this.screen();
  }
  _anchor(name, args){
    for (const h of this.hooks){
      if (h.fired || h.dropped || !h.entry || h.entry.gone || h.def.anchor !== name) continue;
      if (h.def.tick && !this.tick) continue;
      if (h.def.match && !h.def.match(this.G, args)) continue;
      if (h.reads === h.lastRead) continue;     // no stick read since the last hit: not a loop pass
      h.lastRead = h.reads;
      h.hits++;
      if (h.hits < SETTLE) continue;
      const v = h.poke(this.G);
      h.fired = true;
      if (h.walk != null) this.walkMinutes = h.walk;
      const rec = {game: h.game, outcome: h.outcome, next: h.next, pass: h.hits, anchor: name, frame: this.frame, set: v};
      this.forced.push(rec);
      this.log(`game: forced ${h.game}/${h.outcome} at pass ${h.hits} (${name})`);
    }
  }

  // ---- the end ------------------------------------------------------------------------------
  // tests/emu pathways.check_ending: WinLoseFlag, then the ending's text.
  // Returns {flag, text} (text: what MessageWait printed), pressing
  // narration and dialogue on the way.
  async ending(opt = {}){
    const max = opt.max || 9000;
    const t0 = this.frame;
    while (!this.G.WinLoseFlag && this.frame - t0 < max){
      const s = this.screen();
      if (s.waiting && TEXT_KINDS.has(s.kind)) await this.press();
      else await this.step(1);
    }
    const flag = this.G.WinLoseFlag;
    if (!(flag >= 1 && flag <= 3)) return {flag, text: null};
    const s = await this.waitFor('ending', {allowEnd: true, max: 20000});
    return {flag, text: s.text};
  }

  close(){
    // stop the program's waits from keeping node alive: nothing is pending
    // outside the clock, so dropping the references is enough
    this.closed = true;
  }
}

// Boot the game and answer the load requester. opt:
//   save      Buffer: the save LoadGame reads (YES); none: a new game (NO)
//   unsaved   {name: value}: globals outside the save, set at the load
//             requester (a pathway's seed; tests/emu poked them there)
//   answer    'yes' | 'no' | null (stay at the requester)
//   freeze    false: the real-time clock runs (default: frozen)
//   log, onScreen(entry, player)
async function boot(opt = {}){
  const p = new Player(opt);
  await p._start();
  await p.waitFor('requester', {max: 10000});
  p.template0 = p.template();
  if (opt.beforeAnswer) await opt.beforeAnswer(p);
  p.setUnsaved(opt.unsaved);
  const ans = opt.answer === undefined ? (opt.save || p.store.has(SAVE_KEYS[0]) ? 'yes' : 'no') : opt.answer;
  if (ans) await p.answer(ans === 'yes');
  return p;
}

module.exports = {boot, Player, PlayError, GameError, Ended, norm, same, describe, gameRun, isSecondHalf,
  GAMES, SHELL, TEXT_KINDS, SAVE_KEYS, DIRS};
