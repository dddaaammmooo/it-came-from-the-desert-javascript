'use strict';
require('./esm.js');
// tests/storyA_harness.js - a small local stub harness for the storyA units
// (game, script, locmenu, locdata, scene, phone, people, flags, items,
// evidence). Loads runtime/core.js and those units into a vm context,
// stubs the c.lib/dos calls and every other owner's function they call,
// and provides a test-only desert.dat reader (CreateLocTable /
// LoadLocation, following src/c/dbload.c) over the real file in
// original/files. Nothing here is part of the port.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');            // webport/
const {ORACLE: ICFTD} = require('./paths.js');
const DISK_B = path.join(ICFTD, 'original/files/B');
const UNITS = ['game', 'script', 'locmenu', 'locdata', 'scene', 'phone',
               'people', 'flags', 'items', 'evidence'];   // ORDER.txt order

function load(opts = {}){
  const ctx = vm.createContext({console, Math, Object, Array, Uint8Array, Int8Array,
                                Int16Array, Error, String, Number, Promise, JSON});
  const run = f => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, {filename: f});
  run(path.join(ROOT, 'runtime/core.js'));
  // the engine's assets (ENGINE.md): files by their original names
  ctx.E = {gfx: {charging: true}, clock: {spent: 0, spend(n){ this.spent += n; }, nextFrame(){ return Promise.resolve(); }},
           assets: {file(name){
    const f = path.join(DISK_B, name.replace(/^[^:]*:/, '').toLowerCase());
    return fs.existsSync(f) ? new Uint8Array(fs.readFileSync(f)) : null;
  }}};
  for (const u of UNITS) run(path.join(ROOT, 'src', u + '.js'));
  // expose the script-scope consts
  vm.runInContext('this.__ = {G, C, os, startUnits, s8, s16, u16, cstr, jstr, pchar, cbuf};', ctx);
  const {G, C, os} = ctx.__;
  // test shorthands over runtime/core.js's string helpers
  const SA = {cstr: ctx.__.cstr, js: p => p ? ctx.__.jstr(p) : null, at: ctx.__.pchar, alloc: ctx.__.cbuf};

  // ---- c.lib (test versions; os/clib.js provides the real ones) ----
  const at = (p, i) => p.buf[p.off + i] | 0;
  os.strlen = p => { let n = 0; while (at(p, n)) n++; return n; };
  os.strcmp = (a, b) => {
    for (let i = 0; ; i++) {
      const x = ctx.__.s8(at(a, i)), y = ctx.__.s8(at(b, i));
      if (x != y) return x - y;
      if (!x) return 0;
    }
  };
  os.atoi = p => {
    let i = 0, n = 0, neg = 0;
    while (at(p, i) == 0x20 || at(p, i) == 9) i++;
    if (at(p, i) == 0x2D) { neg = 1; i++; } else if (at(p, i) == 0x2B) i++;
    while (at(p, i) >= 0x30 && at(p, i) <= 0x39) n = n * 10 + at(p, i++) - 0x30;
    return ctx.__.s16(neg ? -n : n);
  };
  os.strcpy = (d, s) => { let i = 0; do { d.buf[d.off + i] = at(s, i); } while (at(s, i++)); return d; };
  os.strcat = (d, s) => { os.strcpy({buf: d.buf, off: d.off + os.strlen(d)}, s); return d; };
  os.sprintf = (d, fmt, ...args) => {
    const f = SA.js(fmt);
    let out = '', k = 0;
    for (let i = 0; i < f.length; i++) {
      if (f[i] != '%') { out += f[i]; continue; }
      let spec = '';
      while (!/[sd]/.test(f[++i])) spec += f[i];
      const a = args[k++];
      if (f[i] == 's') out += SA.js(a);
      else { let s = String(a); const w = parseInt(spec || '0', 10);
             while (s.length < w) s = (spec[0] == '0' ? '0' : ' ') + s; out += s; }
    }
    for (let i = 0; i < out.length; i++) d.buf[d.off + i] = out.charCodeAt(i);
    d.buf[d.off + out.length] = 0;
    return out.length;
  };
  os.FindTask = () => ({pr_WindowPtr: 0});
  os.FreeMem = () => {};
  os.AllocMem = n => ({buf: new Uint8Array(n), off: 0, size: n});
  os.LoadView = () => {};
  // dos on a host file handle {data, pos}
  os.Seek = (fh, off, mode) => { const old = fh.pos;
    fh.pos = mode == -1 ? off : mode == 1 ? fh.data.length + off : fh.pos + off; return old; };
  os.Read = (fh, p, n) => { p.buf.set(fh.data.subarray(fh.pos, fh.pos + n), p.off); fh.pos += n; return n; };

  // ---- the commons of vars.js the storyA units use ----
  Object.assign(G, {
    Events: new Uint8Array(256), Exclusives: new Array(20).fill(0),
    CallsHeard: new Int16Array(32), NextHeard: 0,
    PeopleMoves: new Array(10).fill(0), PeopleNames: new Array(10).fill(0),
    EvidenceGiven: new Array(16).fill(0), EvidenceSeen: new Array(5).fill(0),
    LocTable: Array.from({length: 15}, () => Array.from({length: 39},
      () => ({fileOffset: 0, visitFlag: 0, uVisitFlag: 0, scenario: 0, evidence: 0}))),
    UnivLocs: 0, FirstScene: 0, NumScenes: 0, DefaultBInfo: {branchNum: -1, day: 0, loc: 0, scen: 0},
    CurrMapLoc: 23, DayOver: 0, FireDown: 0, JoyX: 0, JoyY: 0, CurrBackGround: 0,
    SonixBase: {tb_Score: 0}, BackName: 0, NumPeople: 0, NewPeople: 0,
  });

  // ---- the test desert.dat reader (CreateLocTable / LoadLocation) ----
  const DAT = fs.readFileSync(path.join(DISK_B, 'desert.dat'));
  const db = desertReader(DAT, G, C, SA);

  // ---- every other owner's function: a recording stub ----
  const calls = [];
  const stubs = {
    CreateLocTable: async (name, scen) => db.CreateLocTable(scen),
    LoadLocation: async (name, pos) => db.LoadLocation(pos),
    FreeLocation: async () => { G.FirstScene = 0; },
    ClearLocTable: () => {}, CheckRead: () => 1,
    Range: n => Math.floor(rng() * n),
    WaitRelease: () => { G.FireDown = 0; },
    WaitButton: () => { G.FireDown = 0; },
    AnimateUntilClick: () => { G.FireDown = 0; },
    FlipAniDisplay: () => { frame(); },
    UpdateDrawList: () => 0,
    SplitPages: () => 1, NextPage: p => p, ParaHeight: () => 8,
    ScreenPrint: t => { printed.push(SA.js(t)); }, PrintPara: t => { printed.push(SA.js(t)); },
    ViewRunStrip: async (movie, tick) => { await tick({HeadDLE: {}}); },
    LoadMovE: name => ({move: SA.js(name)}), FindStrip: () => 0, FindDLE: () => ({Timer: 0}),
    FindBrush: name => ({brush: SA.js(name)}), NewBrush: name => ({brush: SA.js(name)}),
    AnimsLoadBrush: () => 1, UtilLoadBrush: name => ({brush: SA.js(name)}),
    arc_open: name => { const f = path.join(DISK_B, SA.js(name).toLowerCase());
                        return fs.existsSync(f) ? {data: fs.readFileSync(f), pos: 0} : 0; },
    AntsAtLoc: () => 1, ReadIFFSample: () => ({sample: 1}),
    KnifeFight: () => { G.Success = 1; }, FireGame: () => { G.Success = 1; },
    HospGame: () => { G.Success = 1; }, BigAntGame: () => { G.Success = 1; },
    WGame: () => { G.Success = 1; },
  };
  const noop = ['ResetArmy', 'reset_chicken', 'InitRandom', 'AllocSilence', 'ResetMusic',
    'InitMap', 'InitScreenMap', 'PickMazes', 'InitSleep', 'OpenAniDisplay', 'open_font',
    'PlayOpening', 'LoadGame', 'StartClockVBI', 'CheckWinLose', 'TownMap', 'UnloadSong',
    'StopClockVBI', 'SaveGame', 'CloseAniDisplay', 'close_font', 'FreeNewDos', 'FreeSilence',
    'shutdown', 'chicken_aftermath', 'FadeInView', 'FadeOutScene', 'FreeAllBrushes',
    'PlayNewSong', 'DonkeyBray', 'FreeDonkey', 'Command', 'WakeUp', 'Sleeper', 'SitMap',
    'SetDayCMap', 'TimePenalty', 'Rest', 'ReadyObjects', 'FreeBrushMask', 'LocationMusic',
    'OpenNewDos', 'FreeAllStrips', 'ClearReqScreen', 'MapMessage', 'PlaySample',
    'StopAllSound', 'arc_close'];
  for (const n of noop) stubs[n] = () => 0;
  // the "player": fire after a few frames, the stick at random
  let seed = opts.seed || 1, frames = 0;
  const rng = () => (seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF) / 0x80000000;
  const printed = [];
  function frame(){
    if (++frames > (opts.maxFrames || 20000)) throw new Error('frame budget exceeded');
    G.JoyY = opts.player ? opts.player.joy(rng) : 0;
    G.FireDown = opts.player ? opts.player.fire(rng) : 1;
  }

  // startUnits only defines what is not stubbed
  ctx.__.startUnits();
  const SYNC = ['Range'];   // @sync in their units: called without await
  for (const [n, f] of Object.entries(stubs))
    ctx.__.C[n] = SYNC.includes(n) ? (...a) => { calls.push(n); return f(...a); } : async (...a) => {
      calls.push(n);
      if (calls.length > (opts.maxCalls || 2000000)) throw new Error('call budget exceeded');
      return f(...a);
    };
  return {ctx, G, C: ctx.__.C, os, SA, db, calls, printed, get frames(){ return frames; }};
}

// desert.dat, read as src/c/dbload.c's CreateLocTable and LoadLocation do
function desertReader(D, G, C, SA){
  let pos = 0;
  const b = () => D[pos++];
  const sb = () => (D[pos++] << 24) >> 24;
  const w = () => { const v = D.readUInt16BE(pos); pos += 2; return v; };
  const str = () => { const n = w(); const s = D.subarray(pos, pos + n); pos += n;
                      const p = SA.alloc(n + 1); p.buf.set(s); return p; };
  const skipBInfo = first => { if (first == 0xFE) pos += 3; else if (first == 0xFD) str(); };
  function binfo(){
    const bi = {branchNum: sb(), day: 0, loc: 0, scen: 0};
    if (bi.branchNum == -2) { bi.day = sb(); bi.loc = sb(); bi.scen = sb(); }
    if (bi.branchNum == -3) { const name = str(); bi.day = C.FindULoc(name);
                              bi.loc = (parseInt(SA.js(name), 10) - 1) << 24 >> 24; }
    return bi;
  }
  function skipRecord(){
    let ns = w();
    while (ns--) {
      b();
      if (D[pos] > 100) { const n = b() - 100; for (let i = 0; i < n; i++) str(); }
      let nb = w(), t = b();
      while (nb--) { if (t == 0x64) { str(); str(); str(); } else str(); t = b(); }
      if (D[pos] == 0xFC) pos += 2;
      let nm = w();
      while (nm--) { str(); skipBInfo(b()); b(); }
      pos += 3; let ne = b();
      while (ne--) { b(); skipBInfo(b()); }
    }
    skipBInfo(b());
  }
  return {
    records: [],
    CreateLocTable(scen){
      scen -= 0x41;
      pos = 0;
      let n = w(), last = null;
      G.UnivLocs = 0;
      this.records = [];
      while (n--) {
        const name = SA.js(str());
        this.records.push({name, offset: pos});
        if (name[0] == '*') {
          const node = {name: SA.cstr(name.slice(1)), fileOffset: pos, nextULoc: 0};
          if (!G.UnivLocs) G.UnivLocs = node; else last.nextULoc = node;
          last = node;
        } else {
          const m = /^(\d*)-(\d*)([A-Z]?)/.exec(name);
          const day = (parseInt(m[1], 10) || 0) - 1, loc = (parseInt(m[2], 10) || 0) - 1;
          const rs = m[3].charCodeAt(0) - 0x41;
          if (day >= 0 && loc >= 0 && day < 15 && loc < 39 && rs == scen) {
            G.LocTable[day][loc].fileOffset = pos;
            G.LocTable[day][loc].scenario = rs;
          }
        }
        skipRecord();
      }
    },
    LoadLocation(at){
      if (!at) return;
      pos = at;
      let count = w(), scene = null;
      G.FirstScene = 0;
      G.NumScenes = count;
      while (count--) {
        const s = {sceneNum: 0, numBranches: 0, firstBranch: {branchPtr: 0, branchType: 0},
                   menu: {pad: 0, numresp: 0, firstItem: 0}, nextScene: 0,
                   cast: [0, 0, 0, 0].map(() => SA.alloc(4)), backGround: 0, pad: 0,
                   startHour: 0, endHour: 0, eventToSet: 0, numEvents: 0, firstEvent: 0};
        if (!G.FirstScene) G.FirstScene = s; else scene.nextScene = s;
        scene = s;
        s.sceneNum = sb();
        let ncast = sb();
        if (ncast > 100) {
          ncast -= 100;
          for (let i = 0; i < ncast; i++) { const t = str(); s.cast[i].buf.set(t.buf.subarray(0, 4)); }
          sb();
        }
        s.numBranches = sb();
        s.firstBranch.branchType = b();
        let n = s.numBranches, br = s.firstBranch;
        while (n > 0) {
          if (br.branchType == 0x64) {
            const d = {moveName: str(), speaker: SA.alloc(8), speakText: null,
                       nextBranch: {branchPtr: 0, branchType: 0}};
            const sp = str(); d.speaker.buf.set(sp.buf.subarray(0, 8));
            d.speakText = str();
            br.branchPtr = d; br = d.nextBranch;
          } else {
            const t = {text: str(), nextBranch: {branchPtr: 0, branchType: 0}};
            br.branchPtr = t; br = t.nextBranch;
          }
          br.branchType = b();
          n--;
        }
        let marker = sb();
        if (marker == -4) { s.backGround = sb(); marker = sb(); }
        s.menu.numresp = sb();
        let item = null;
        for (let i = 0; i < s.menu.numresp; i++) {
          const it = {text: str(), bInfo: null, nextItem: 0, eventToSet: 0};
          it.bInfo = binfo(); it.eventToSet = b();
          if (i) item.nextItem = it; else s.menu.firstItem = it;
          item = it;
        }
        s.startHour = sb(); s.endHour = sb();
        s.eventToSet = b(); s.numEvents = b();
        let last = null;
        for (let i = 0; i < s.numEvents; i++) {
          const ev = {event: b(), pad: 0, bInfo: binfo(), nextEvent: 0};
          if (last) last.nextEvent = ev; else s.firstEvent = ev;
          last = ev;
        }
      }
      G.DefaultBInfo = binfo();
    },
  };
}

module.exports = {load, DISK_B, ICFTD};
