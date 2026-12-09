// src/wsave.js - port of src/c/wsave.c: saving and loading the game, and
// the bulletin of the last day (CODE $101DE-$106AC).
//
// LoadGame / SaveGame: the two YES/NO requesters (AskYesNo) and the save
// file ICFTD on DSAVE:. TownBulletin: on June 15th the "Giant ants attack
// downtown" bulletin every 5 hours, and the loss of the town when the
// downtown ant column is not wiped out in time (called every map frame).
//
// THE SAVE FILE keeps the original format: a raw dump of game.c's DATA
// $21E18-$21E90 (120 bytes) followed by vars.c's $2686C-$29890 (12324
// bytes), big-endian, 12444 bytes. In the port memory is not a byte image,
// so WSaveCodec (in the unit) lays the G.* variables out at their original
// offsets: block 1 from the table GAME_SAVE_LAYOUT (game.c's declarations,
// addresses from config/link/names.tsv), block 2 from vars.js's
// VARS_LAYOUT / VARS_STRUCTS. Padding bytes are 0, as in the Amiga's BSS.
// Reading follows the original exactly in effect: the bytes read overwrite
// the image of the current state, so a short file (CheckRead creates a
// missing ICFTD as one NUL byte) changes only what it covers.
//
// Pointers cannot be saved. A pointer is written as 0 when NULL, as its
// value when it is a number, else as the token
// 0x00C00000. On loading, a saved NULL sets the pointer to 0; any other
// value keeps the port's current pointer - except AmPm (clock.c), whose
// targets are the literals "p.m." $054C2 / "a.m." $054C7: those addresses
// are written and recognised; any other non-NULL AmPm (a save from a real
// Amiga holds relocated addresses) is set from DHour as AdvanceClock does.
//
// Engine v2, where the file lives: as in the original, LoadGame / SaveGame
// call diskreq's CheckRead / CheckWrite for DSAVE:. Those make it the
// current directory, and CheckFile creates a missing ICFTD as one NUL byte.
// ICFTD is then opened with arc_open (archive.js, which goes to
// E.assets.open), Read / Write are E.assets.read / write, and arc_close
// stores the file. E.assets keeps DSAVE: files in localStorage under
// "icftd.save.<NAME>" (base64). The DSAVE: disk is always in, so YES with
// no save resumes the fresh game on the map (one-byte ICFTD read), as the
// original did with an empty DSAVE: disk. A stored value that does not
// decode reads as no file. The game's own YES/NO requesters are kept.
//
// Busy-wait loops: the counted delay loops (20000 and 50000 turns, 58
// 68000 cycles each: ADDQ.L/CMPI.L on d16(A5), BLT.S, at 2 * 3546895 Hz,
// 142102 cycles a frame) charge their CPU time with E.clock.spend (8.16
// and 20.41 frames); the polling loops on the joystick (ReadJoystick) wait
// one frame per turn while nothing changes (input changes once a frame).
//
// @sync: TownBulletin is not (MapMessage); none of the functions are.
import { C, E, G, cstr, defineUnit, jstr, pchar, s16 } from "../runtime/core.js";
import { VARS_LAYOUT, VARS_STRUCTS } from "./vars.js";

defineUnit('wsave', () => {
  const WSaveCodec = (() => {
    const BLOCK1_START = 0x21E18, BLOCK1_END = 0x21E90;
    const BLOCK2_START = 0x2686C, BLOCK2_END = 0x29890;
    const NONNULL_PTR = 0x00C00000;
    const AMPM_PM = 0x054C2, AMPM_AM = 0x054C7;   // clock.c's "p.m.", "a.m."

    // game.c's DATA SaveStart .. SaveEnd: [name, address, C type]
    const GAME_SAVE_LAYOUT = [
      ['SaveStart', 0x21E18, 'int [3]'],
      ['DDay', 0x21E1E, 'int'],
      ['unused_21E20', 0x21E20, 'int'],
      ['DHour', 0x21E22, 'int'],
      ['game_minutes', 0x21E24, 'int'],
      ['PauseClock', 0x21E26, 'int'],
      ['GamePaused', 0x21E28, 'int'],
      ['last_location', 0x21E2A, 'int'],
      ['AutoLoc', 0x21E2C, 'int'],
      ['index_reset', 0x21E2E, 'int'],
      ['TiredState', 0x21E30, 'int'],
      ['scene_redraw', 0x21E32, 'int'],
      ['intro_skip', 0x21E34, 'int'],
      ['HourDim', 0x21E36, 'unsigned char [25]'],
      ['PhonePlaces', 0x21E4F, 'char [7]'],
      ['ants_seen', 0x21E56, 'int'],
      ['keep_display', 0x21E58, 'int'],
      ['unused_21E5A', 0x21E5A, 'int'],
      ['PlaceOutdoors', 0x21E5C, 'char [42]'],
      ['last_day', 0x21E86, 'int'],
      ['FuelBatches', 0x21E88, 'int'],
      ['TWinBrush', 0x21E8A, 'long'],       // a struct Brush * kept in a long
      ['TWinUp', 0x21E8E, 'int'],
    ];

    // scalar C types: [size, signed]
    const SCALARS = {
      'char': [1, true], 'unsigned char': [1, false],
      'short': [2, true], 'unsigned short': [2, false],
      'int': [2, true], 'unsigned': [2, false], 'unsigned int': [2, false],
      'long': [4, true], 'unsigned long': [4, false],
    };

    // "struct DesertLoc [15][39]", "unsigned char *[5]", "int (*)()[16]" ->
    // {base, ptr, dims}
    function parseType(t){
      const dims = [];
      t = String(t).replace(/\[(\d+)\]/g, (_, n) => { dims.push(+n); return ''; });
      const ptr = t.includes('*');
      const base = t.replace(/\(\s*\*\s*\)\s*\(\s*\)/, '').replace(/\*/g, '').replace(/\s+/g, ' ').trim();
      return {base, ptr, dims};
    }

    // element type -> {kind: 'ptr'|'scalar'|'struct', size, align, ...}
    const structCache = {};
    function elemType(base, ptr, structs){
      if (ptr) return {kind: 'ptr', size: 4, align: 2};
      if (SCALARS[base]){ const [size, signed] = SCALARS[base]; return {kind: 'scalar', size, signed, align: size > 1 ? 2 : 1}; }
      const m = /^struct (\w+)$/.exec(base);
      if (!m || !structs || !structs[m[1]]) throw new Error('wsave: unknown type ' + base);
      return structType(m[1], structs);
    }
    // Aztec 68000 layout: fields of 2 bytes and more on even offsets, size even
    function structType(name, structs){
      if (structCache[name]) return structCache[name];
      const fields = [];
      let off = 0;
      for (const [fname, ftype, isPtr, fdims] of structs[name]){
        const et = elemType(String(ftype).trim(), isPtr, structs);
        if (et.align === 2 && (off & 1)) off++;
        const count = fdims.reduce((a, b) => a * b, 1);
        fields.push({name: fname, off, et, dims: fdims});
        off += et.size * count;
      }
      if (off & 1) off++;
      return (structCache[name] = {kind: 'struct', name, fields, size: off, align: 2});
    }

    // [{name, off (in block), et, dims}] for the variables of [start, end)
    function buildLayout(table, start, end, structs){
      const out = [];
      for (const [name, addr, type] of table){
        if (addr < start || addr >= end) continue;
        const {base, ptr, dims} = parseType(type);
        const et = elemType(base, ptr, structs);
        const count = dims.reduce((a, b) => a * b, 1);
        if (addr - start + et.size * count > end - start) throw new Error('wsave: ' + name + ' runs past the block');
        out.push({name, off: addr - start, et, dims});
      }
      return out;
    }

    // ---- values <-> bytes ----
    function encodePtr(v, name){
      if (!v) return 0;
      if (name === 'AmPm' && typeof v !== 'number'){
        const s = typeof v === 'string' ? v : jstr(v);
        if (s === 'p.m.') return AMPM_PM;
        if (s === 'a.m.') return AMPM_AM;
      }
      if (typeof v === 'number') return v >>> 0;
      return NONNULL_PTR;
    }
    function decodePtr(raw, cur, name){
      if (!raw) return 0;
      if (name === 'AmPm'){
        if (raw === AMPM_PM) return 'p.m.';
        if (raw === AMPM_AM) return 'a.m.';
        return (G.DHour >= 12 && G.DHour < 24) ? 'p.m.' : 'a.m.';
      }
      return cur;
    }
    function putScalar(dv, off, et, v){
      v = typeof v === 'number' ? v : (v ? 1 : 0);   // booleans, stray objects
      if (et.size === 1) dv.setUint8(off, v & 0xFF);
      else if (et.size === 2) dv.setUint16(off, v & 0xFFFF);
      else dv.setUint32(off, v >>> 0);
    }
    function getScalar(dv, off, et){
      if (et.size === 1) return et.signed ? dv.getInt8(off) : dv.getUint8(off);
      if (et.size === 2) return et.signed ? dv.getInt16(off) : dv.getUint16(off);
      return et.signed ? dv.getInt32(off) : dv.getUint32(off);
    }

    // one element (scalar, pointer or struct) at off; get/set: its JS slot
    function encodeElem(dv, off, et, v, name){
      if (et.kind === 'ptr') dv.setUint32(off, encodePtr(v, name));
      else if (et.kind === 'scalar'){
        // a long holding a pointer (TWinBrush, BackBrush ...) is a pointer here
        if (v && typeof v === 'object') dv.setUint32(off, NONNULL_PTR);
        else putScalar(dv, off, et, v || 0);
      } else {
        const obj = v || {};
        for (const f of et.fields) encodeArray(dv, off + f.off, f.et, f.dims, obj[f.name], name + '.' + f.name);
      }
    }
    function decodeElem(dv, off, et, cur, name){
      if (et.kind === 'ptr') return decodePtr(dv.getUint32(off), cur, name);
      if (et.kind === 'scalar'){
        if (cur && typeof cur === 'object' && !ArrayBuffer.isView(cur)){
          const raw = dv.getUint32(off);
          return raw ? cur : 0;
        }
        return getScalar(dv, off, et);
      }
      const obj = (cur && typeof cur === 'object') ? cur : {};
      for (const f of et.fields){
        const r = decodeArray(dv, off + f.off, f.et, f.dims, obj[f.name], name + '.' + f.name);
        obj[f.name] = r;
      }
      return obj;
    }
    // a variable or field with dims (possibly none): JS arrays, typed arrays,
    // nested arrays / subarray rows all index the same way
    function encodeArray(dv, off, et, dims, v, name){
      if (!dims.length){ encodeElem(dv, off, et, v, name); return; }
      const [n, ...rest] = dims;
      const stride = et.size * rest.reduce((a, b) => a * b, 1);
      for (let i = 0; i < n; i++)
        encodeArray(dv, off + i * stride, et, rest,
          typeof v === 'string' ? (i < v.length ? v.charCodeAt(i) : 0) : v ? v[i] : 0, name);
    }
    function decodeArray(dv, off, et, dims, cur, name){
      if (!dims.length) return decodeElem(dv, off, et, cur, name);
      const [n, ...rest] = dims;
      const stride = et.size * rest.reduce((a, b) => a * b, 1);
      const arr = cur && typeof cur === 'object' ? cur : new Array(n).fill(0);
      for (let i = 0; i < n; i++){
        const r = decodeArray(dv, off + i * stride, et, rest, arr[i], name);
        if (rest.length && arr[i] && typeof arr[i] === 'object') continue;   // rows decoded in place
        arr[i] = r;
      }
      return arr;
    }

    // ---- the two blocks ----
    let layouts = null;
    function blocks(){
      if (!layouts){
        const structs = typeof VARS_STRUCTS !== 'undefined' ? VARS_STRUCTS : {};
        layouts = [
          {size: BLOCK1_END - BLOCK1_START, vars: buildLayout(GAME_SAVE_LAYOUT, BLOCK1_START, BLOCK1_END, structs)},
          {size: BLOCK2_END - BLOCK2_START, vars: buildLayout(VARS_LAYOUT, BLOCK2_START, BLOCK2_END, structs)},
        ];
      }
      return layouts;
    }
    // the bytes of block b for the current G
    function encode(b){
      const L = blocks()[b];
      const bytes = new Uint8Array(L.size), dv = new DataView(bytes.buffer);
      for (const v of L.vars) encodeArray(dv, v.off, v.et, v.dims, G[v.name], v.name);
      return bytes;
    }
    // set G from the bytes of block b
    function decode(b, bytes){
      const L = blocks()[b];
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const v of L.vars) G[v.name] = decodeArray(dv, v.off, v.et, v.dims, G[v.name], v.name);
    }

    // human-readable plain JSON snapshot of all saved G.* variables
    function toPlain(v) {
      if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
      if (ArrayBuffer.isView(v)) return Array.from(v);
      if (v.buf instanceof Uint8Array && typeof v.off === 'number') return jstr(v);
      if (Array.isArray(v)) return v.map(toPlain);
      if (typeof v === 'object') {
        const o = {};
        for (const k of Object.keys(v)) o[k] = toPlain(v[k]);
        return o;
      }
      return 0;
    }
    function applyPlain(cur, v) {
      if (v === undefined) return cur;
      if (cur && ArrayBuffer.isView(cur) && Array.isArray(v)) {
        cur.set(v.slice(0, cur.length));
        return cur;
      }
      if (cur && cur.buf instanceof Uint8Array && typeof cur.off === 'number' && typeof v === 'string') {
        const b = cur.buf, o = cur.off, n = Math.min(v.length, b.length - o - 1);
        for (let i = 0; i < n; i++) b[o + i] = v.charCodeAt(i) & 0xFF;
        if (o + n < b.length) b[o + n] = 0;
        return cur;
      }
      if (Array.isArray(cur) && Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) cur[i] = applyPlain(cur[i], v[i]);
        return cur;
      }
      if (cur && typeof cur === 'object' && v && typeof v === 'object') {
        for (const k of Object.keys(v)) cur[k] = applyPlain(cur[k], v[k]);
        return cur;
      }
      return v;
    }
    function toJSON() {
      const state = {};
      for (const L of blocks()) {
        for (const v of L.vars) state[v.name] = toPlain(G[v.name]);
      }
      return state;
    }
    function fromJSON(state) {
      if (!state || typeof state !== 'object') return;
      for (const L of blocks()) {
        for (const v of L.vars) {
          if (v.name in state) G[v.name] = applyPlain(G[v.name], state[v.name]);
        }
      }
    }

    return {encode, decode, toJSON, fromJSON, blocks, parseType, structType, buildLayout, GAME_SAVE_LAYOUT,
            BLOCK1_START, BLOCK1_END, BLOCK2_START, BLOCK2_END, AMPM_AM, AMPM_PM, NONNULL_PTR};
  })();
  const MODE_OLDFILE = 1005, MODE_NEWFILE = 1006;   /* dos.library Open() modes */
  const PEN_DIM = 0, PEN_LIT = 4;
  const JOY_UP = -1, JOY_DOWN = 1;
  const LINE_1 = 95, LINE_2 = 105, LINE_3 = 115, LINE_YES = 145, LINE_NO = 155;
  const TOWN_LOST = 3;
  const LAST_DAY = 0, DOWNTOWN_COLUMN = 3, DOWNTOWN_REFILL = 50;
  const BULLETIN_FROM = 5, BULLETIN_UNTIL = 17, BULLETIN_EVERY = 5;
  // the counted delay loops, as frames of 68000 time (see header)
  const LOOP_CYCLES = 58, CYCLES_PER_FRAME = 142102;
  const DEBOUNCE_LOOPS = 20000, SAVE_PAUSE_LOOPS = 50000;

  /* D_23C66, D_23C6A, D_23C6C */
  G.SaveName = cstr('ICFTD');
  G.BulletinShown = 0;
  G.BulletinText = cstr('Bulletin: Giant ants attack downtown Lizard Breath... inhabitants make last stand.');
  /* D_2A53E (BSS) */
  G.NextBulletinHour = 0;

  function delayLoop(turns){
    E.clock.spend(turns * LOOP_CYCLES / CYCLES_PER_FRAME);
  }

  /* $101E4: YES (up) / NO (down) under a requester; returns PEN_LIT for YES. */
  async function AskYesNo(){
    let yes_pen, no_pen, FlameDir;

    yes_pen = PEN_DIM;
    no_pen = PEN_LIT;
    FlameDir = 100;
    /* wait for the button that opened the requester to be released */
    while (G.JoyTrig){
      await C.ReadJoystick();
      if (G.JoyTrig) await E.clock.nextFrame();
    }
    /* for (n = 0; n < DEBOUNCE_LOOPS; n++); */
    delayLoop(DEBOUNCE_LOOPS);
    G.JoyTrig = 0;
    while (!G.JoyTrig){
      await C.ReadJoystick();
      if (G.WJY === JOY_UP){
        yes_pen = PEN_LIT;
        no_pen = PEN_DIM;
      }
      if (G.WJY === JOY_DOWN){
        yes_pen = PEN_DIM;
        no_pen = PEN_LIT;
      }
      if (FlameDir !== G.WJY){
        await C.PrintCentred(cstr('YES'), LINE_YES, yes_pen);
        await C.PrintCentred(cstr('NO'), LINE_NO, no_pen);
      }
      FlameDir = G.WJY;
      if (!G.JoyTrig) await E.clock.nextFrame();
    }
    /* wait for release */
    while (G.JoyTrig){
      await C.ReadJoystick();
      if (G.JoyTrig) await E.clock.nextFrame();
    }
    return yes_pen;
  }

  /* $1029E (JT_049): offer to go on with the saved game. 1: loaded. */
  async function LoadGame(){
    if (G._pendingLoadSlot && G._applySaveSlot) {
      const slot = G._pendingLoadSlot;
      G._pendingLoadSlot = 0;
      return G._applySaveSlot(slot) ? 1 : 0;
    }
    let fh, mem, yes;

    await C.OpenRequester();
    await C.PrintCentred(cstr('Lizard Breath has been awaiting your return.'), LINE_1, PEN_LIT);
    await C.PrintCentred(cstr("If you want to load a saved game, select 'YES'."), LINE_2, PEN_LIT);
    await C.PrintCentred(cstr("If you want to start a new game, select 'NO'."), LINE_3, PEN_LIT);
    yes = await AskYesNo();
    await C.CloseRequester();
    if (!yes)
      return 0;
    /* DSAVE: becomes the current directory; ICFTD is created (one NUL) if missing */
    if (!(await C.CheckRead(cstr('DSAVE:'), G.SaveName, 0)))
      return 0;
    if ((fh = C.arc_open(G.SaveName, MODE_OLDFILE))) {
      /* block 1: game.c's DATA, SaveStart up to (not incl.) SaveEnd;
         Read overwrites only the bytes it gets */
      mem = WSaveCodec.encode(0);
      E.assets.read(fh, mem, mem.length);
      WSaveCodec.decode(0, mem);
      /* block 2: vars.c's game state, flags_start to flags_end */
      mem = WSaveCodec.encode(1);
      E.assets.read(fh, mem, mem.length);
      WSaveCodec.decode(1, mem);
      C.arc_close(fh);
    }
    return 1;
  }

  /* $1042A (JT_050): the "save game" requester. 1: nothing saved. */
  async function SaveGame(){
    let fh, mem, yes;

    /* for (len = 0; len < SAVE_PAUSE_LOOPS; len++); */
    delayLoop(SAVE_PAUSE_LOOPS);
    await C.OpenRequester();
    await C.PrintCentred(cstr('Is something more important than saving'), LINE_1, PEN_LIT);
    await C.PrintCentred(cstr("mankind from annihilation? If so, select 'YES'."), LINE_2, PEN_LIT);
    await C.PrintCentred(cstr("If you pushed save game by mistake, choose 'NO'."), LINE_3, PEN_LIT);
    G.JoyTrig = 1;
    yes = await AskYesNo();
    await C.CloseRequester();
    if (!yes)
      return 1;
    /* a DSAVE: disk that can be written; it becomes the current directory */
    if (!(await C.CheckWrite(cstr('DSAVE:'), G.SaveName)))
      return 1;
    /* MODE_NEWFILE: create ICFTD, or empty the old one, and write */
    if ((fh = C.arc_open(G.SaveName, MODE_NEWFILE))) {
      /* block 1: game.c's DATA, SaveStart up to (not incl.) SaveEnd */
      mem = WSaveCodec.encode(0);
      E.assets.write(fh, mem, mem.length);
      /* block 2: vars.c's game state, flags_start to flags_end */
      mem = WSaveCodec.encode(1);
      E.assets.write(fh, mem, mem.length);
      C.arc_close(fh);
    }
    return 0;
  }

  /* $1061C (JT_051): the siege of the town on the last day (every map frame). */
  async function TownBulletin(win){
    if (G.DDay === LAST_DAY){
      if (!G.BulletinShown){
        if (G.DHour > BULLETIN_UNTIL)
          G.WinLoseFlag = TOWN_LOST;
        if (G.DHour >= BULLETIN_FROM && G.DHour < BULLETIN_UNTIL){
          await C.MapMessage(G.BulletinText, win);
          G.BulletinShown = s16(G.BulletinShown + 1);
          G.NextBulletinHour = s16(G.DHour + BULLETIN_EVERY);
        }
      } else if (G.NextBulletinHour <= G.DHour){
        /* a wave is due; AntsAtLocs[0] is today's list */
        if (!pchar(G.AntsAtLocs[LAST_DAY], DOWNTOWN_COLUMN)){
          await C.MapMessage(G.BulletinText, win);
          G.NextBulletinHour = s16(G.DHour + BULLETIN_EVERY);
          G.AntsAtLocs[LAST_DAY].buf[G.AntsAtLocs[LAST_DAY].off + DOWNTOWN_COLUMN] = DOWNTOWN_REFILL;
        } else
          G.WinLoseFlag = TOWN_LOST;
      }
    }
  }

  // the codec, for tests and browser save/load: C.SaveGame.codec and G._wsaveCodec
  G._wsaveCodec = WSaveCodec;
  Object.defineProperty(SaveGame, 'codec', {value: WSaveCodec});
  return { AskYesNo, LoadGame, SaveGame, TownBulletin };
});
