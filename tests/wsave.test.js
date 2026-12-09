'use strict';
require('./esm.js');
// node tests/wsave.test.js - wsave.js: the save-file layout (two raw blocks,
// 120 + 12324 bytes, original offsets), encode/decode round trip, AmPm and
// pointer rules, short-file semantics, SaveGame -> LoadGame through the
// localStorage, and TownBulletin's rules.
const assert = require('assert');
const ctx = require('./storyb_harness.js')(['runtime/engine/assets.js', 'src/vars.js', 'src/game.js', 'src/archive.js', 'src/diskreq.js', 'src/wsave.js']);
const { G, C, os } = ctx;
const codec = C.SaveGame.codec;
const cstr = require('vm').runInContext('cstr', ctx);

const pk = (p, i) => ctx.s8(p.buf[p.off + i]);              // (signed char) p[i]
const po = (p, i, v) => { p.buf[p.off + i] = v & 0xFF; };    // p[i] = v

(async () => {
  // ---- layout ----
  const [b1, b2] = codec.blocks();
  assert.strictEqual(b1.size, 120);
  assert.strictEqual(b2.size, 12324);
  for (const b of [b1, b2]){
    let end = 0;
    for (const v of b.vars){
      const n = v.dims.reduce((a, c) => a * c, 1) * v.et.size;
      // in order, no overlap, gaps only for even alignment
      assert(v.off >= end, v.name + ' overlaps');
      assert(v.off - end <= 1, v.name + ' leaves a gap of ' + (v.off - end));
      end = v.off + n;
    }
    assert(b.size - end <= 1, 'block end');
  }
  const byName = n => b2.vars.find(v => v.name === n);
  assert.strictEqual(codec.structType('DesertLoc', require('vm').runInContext('VARS_STRUCTS', ctx)).size, 14);
  assert.strictEqual(byName('Ants').et.size, 22);
  assert.strictEqual(byName('LocTable').off, 0x269E6 - 0x2686C);
  assert.strictEqual(byName('IceBeaten').off, 0x2988E - 0x2686C);
  assert.strictEqual(b1.vars.find(v => v.name === 'PlaceOutdoors').off, 0x44);

  // ---- encoding of a few known values ----
  G.DDay = 9; G.DHour = 15; G.game_minutes = 42; G.AmPm = 'p.m.'; G.Hour12 = 3;
  let img1 = codec.encode(0), img2 = codec.encode(1);
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  assert.deepStrictEqual([be16(img1, 0), be16(img1, 2), be16(img1, 4)], [0, 0, 4]);   // SaveStart
  assert.strictEqual(be16(img1, 6), 9);
  assert.strictEqual(be16(img1, 0x0A), 15);
  assert.deepStrictEqual(Array.from(img1.subarray(0x1E, 0x1E + 8)), [4, 4, 4, 3, 3, 2, 1, 0]);   // HourDim
  assert.strictEqual(img1[0x37 + 6], 0xFF);    // PhonePlaces[6] = -1
  assert.strictEqual(be16(img2, 4), 3);         // Hour12 at $26870
  const amOff = 0x26872 - 0x2686C;
  assert.strictEqual((be16(img2, amOff) << 16 | be16(img2, amOff + 2)) >>> 0, codec.AMPM_PM);

  // ---- round trip: change the state, encode, scramble, decode ----
  G.Events[0] = 1; G.Events[220] = -1; G.Events[255] = 7;
  G.LocTable[3][17].visitFlag = 0x80000001; G.LocTable[14][38].scenario = 25; G.LocTable[0][0].fileOffset = 123456;
  G.AMenAtLoc[34][2] = 17; G.destroyed[5] = 1; G.ant_stock[3] = 77;
  G.MapX = -250; G.CursorY = 150; G.CurrMapLoc = 30;
  G.Ants[99].x = 640; G.Ants[99].wait = -1; G.Ants[0].framedir = -1;
  G.DayCMap[31] = 0xFFF; G.EvidenceGiven[15] = 2; G.TotalAntsKilled = 321;
  G.DefaultBInfo.branchNum = -3; G.DefaultBInfo.scen = 9;
  G.CallsHeard[31] = 1234; G.PeopleNames[9][0] = 0x41;
  G.Fatigue = 23; G.DreamState = 1; G.IceBeaten = 1;
  G.LastMessage = cstr('hello');                // a pointer: kept
  G.cur_menu = 0;                               // NULL: restored as NULL
  img1 = codec.encode(0); img2 = codec.encode(1);
  const snap = JSON.stringify([G.Events, G.LocTable, G.AMenAtLoc, G.destroyed, G.Ants, G.DayCMap, G.DefaultBInfo,
    G.CallsHeard, G.PeopleNames].map(x => JSON.stringify(x)));
  const scalars = ['DDay', 'DHour', 'game_minutes', 'Hour12', 'MapX', 'CursorY', 'CurrMapLoc', 'TotalAntsKilled',
    'Fatigue', 'DreamState', 'IceBeaten'];
  const before = scalars.map(n => G[n]);
  // scramble
  G.Events.fill(0); G.LocTable[3][17].visitFlag = 0; G.LocTable[14][38].scenario = 0; G.LocTable[0][0].fileOffset = 0;
  G.AMenAtLoc[34][2] = 0; G.destroyed[5] = 0; G.Ants[99].x = 0; G.Ants[99].wait = 0; G.Ants[0].framedir = 0;
  G.DayCMap[31] = 0; G.DefaultBInfo.branchNum = 0; G.DefaultBInfo.scen = 0; G.CallsHeard[31] = 0; G.PeopleNames[9][0] = 0;
  for (const n of scalars) G[n] = 0;
  const msg = G.LastMessage; G.cur_menu = { stale: true }; G.AmPm = 'a.m.';
  const rows = G.AMenAtLoc;
  codec.decode(0, img1); codec.decode(1, img2);
  assert.deepStrictEqual(scalars.map(n => G[n]), before);
  assert.strictEqual(JSON.stringify([G.Events, G.LocTable, G.AMenAtLoc, G.destroyed, G.Ants, G.DayCMap, G.DefaultBInfo,
    G.CallsHeard, G.PeopleNames].map(x => JSON.stringify(x))), snap);
  assert.strictEqual(G.AMenAtLoc, rows);         // typed rows decoded in place
  assert(G.AMenAtLoc[0] instanceof ctx.Int8Array || ArrayBuffer.isView(G.AMenAtLoc[0]));
  assert.strictEqual(G.LastMessage, msg);
  assert.strictEqual(G.cur_menu, 0);
  assert.strictEqual(ctx.jstr(G.AmPm), 'p.m.');
  assert.strictEqual(G.LocTable[3][17].visitFlag, 0x80000001);
  // identical bytes after a second encode
  assert.deepStrictEqual(Array.from(codec.encode(1)), Array.from(img2));

  // ---- AmPm from a real Amiga save (relocated address): from DHour ----
  const dv = new DataView(img2.buffer);
  dv.setUint32(amOff, 0x00C254C7);
  G.DHour = 15; codec.decode(1, img2); assert.strictEqual(ctx.jstr(G.AmPm), 'p.m.');
  G.DHour = 2; codec.decode(1, img2); assert.strictEqual(ctx.jstr(G.AmPm), 'a.m.');

  // ---- LoadGame / SaveGame through localStorage ----
  const store = new Map();
  ctx.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); } };
  const KEY = 'icftd.save.ICFTD';                 // E.assets' DSAVE:ICFTD
  const file = () => Uint8Array.from(atob(store.get(KEY)), c => c.charCodeAt(0));
  let joy = [];                                  // [JoyTrig, WJY] per ReadJoystick
  C.ReadJoystick = () => { const s = joy.length ? joy.shift() : [1, 0]; G.JoyTrig = s[0]; G.WJY = s[1]; };
  C.OpenRequester = C.CloseRequester = C.PrintCentred = () => {};
  let running = true;
  (async () => { while (running){ await ctx.E.clock.step(1); await new Promise(r => setImmediate(r)); } })();

  G.DDay = 9; G.DHour = 9; G.Fatigue = 3;
  joy = [[0, 0], [0, -1], [1, -1], [0, 0]];       // YES, but nothing saved yet
  assert.strictEqual(await C.LoadGame(), 1);      // CheckFile created ICFTD as one NUL byte
  assert.strictEqual(file().length, 1);
  assert.deepStrictEqual([G.DDay, G.DHour, G.Fatigue], [9, 9, 3]);
  G.DDay = 4; G.DHour = 20; G.Fatigue = 11;
  const pos0 = ctx.E.clock.pos;
  joy = [[1, 0], [0, 0], [0, -1], [0, -1], [1, -1], [1, -1], [0, 0]];   // release, up (YES), press, release
  assert.strictEqual(await C.SaveGame(), 0);
  assert(ctx.E.clock.pos - pos0 >= (50000 + 20000) * 58 / 142102);   // the two delay loops slip the clock
  assert.strictEqual(file().length, 12444);
  assert.deepStrictEqual(Array.from(file()), Array.from(codec.encode(0)).concat(Array.from(codec.encode(1))));
  G.DDay = 14; G.DHour = 9; G.Fatigue = 0;
  joy = [[0, 0], [0, 1], [1, 1], [0, 0]];        // down (NO)
  assert.strictEqual(await C.LoadGame(), 0);
  assert.deepStrictEqual([G.DDay, G.DHour, G.Fatigue], [14, 9, 0]);
  joy = [[0, 0], [0, -1], [1, -1], [0, 0]];       // YES
  assert.strictEqual(await C.LoadGame(), 1);
  assert.deepStrictEqual([G.DDay, G.DHour, G.Fatigue], [4, 20, 11]);
  // a one-byte ICFTD (what the original's CheckFile created): only SaveStart's first byte read
  store.set(KEY, btoa('\0'));
  G.DDay = 7;
  joy = [[0, 0], [0, -1], [1, -1], [0, 0]];
  assert.strictEqual(await C.LoadGame(), 1);
  assert.strictEqual(G.DDay, 7);
  // NO on the save requester writes nothing
  store.clear();
  joy = [[1, 0], [0, 0], [0, 1], [1, 1], [0, 0]];
  assert.strictEqual(await C.SaveGame(), 1);
  assert.strictEqual(store.size, 0);
  running = false;

  // ---- TownBulletin ----
  const shown = [];
  C.MapMessage = t => { shown.push(t); };
  const col3 = () => pk(G.AntsAtLocs[0], 3);
  G.WinLoseFlag = 0; G.BulletinShown = 0; G.DDay = 1; G.DHour = 10;
  await C.TownBulletin(0); assert.strictEqual(shown.length, 0);          // not the last day
  G.DDay = 0; G.DHour = 4; await C.TownBulletin(0); assert.strictEqual(shown.length, 0);
  G.DHour = 17; await C.TownBulletin(0); assert.deepStrictEqual([shown.length, G.WinLoseFlag], [0, 0]);   // 17:00 exactly: nothing
  G.DHour = 6; await C.TownBulletin(0);
  assert.deepStrictEqual([shown.length, G.BulletinShown, G.NextBulletinHour], [1, 1, 11]);
  G.DHour = 10; await C.TownBulletin(0); assert.strictEqual(shown.length, 1);
  G.DHour = 11; po(G.AntsAtLocs[0], 3, 0); await C.TownBulletin(0);
  assert.deepStrictEqual([shown.length, G.NextBulletinHour, col3(), G.WinLoseFlag], [2, 16, 50, 0]);
  G.DHour = 16; await C.TownBulletin(0);
  assert.strictEqual(G.WinLoseFlag, 3);                                  // ants still downtown
  G.WinLoseFlag = 0; G.BulletinShown = 0; G.DHour = 18; await C.TownBulletin(0);
  assert.strictEqual(G.WinLoseFlag, 3);                                  // first map visit too late

  console.log('wsave.test.js: all passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
