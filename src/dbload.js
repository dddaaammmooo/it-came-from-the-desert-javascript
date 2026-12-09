// src/dbload.js - port of src/c/dbload.c (CODE $009F2-$0169A): the
// desert.dat scene database. CreateLocTable reads the whole file and notes
// where each record starts (LocTable[day][loc], the UnivLocs list);
// LoadLocation reads one record into NumScenes / FirstScene / DefaultBInfo;
// FreeLocation frees it. Format: docs/formats/desertdat.md and the
// comment at the head of dbload.c.
//
// Structures (DESERT.H) are JS objects with the original field names,
// made by the new*() helpers below in place of AllocMem(sizeof(...),
// MEMF_PUBLIC | MEMF_CLEAR); FreeMem is still called on them (a no-op for
// objects). Strings read by ReadAllocString are C pointers {buf, off}
// (NUL-terminated zeroed byte buffers). char arrays inside the structures
// (DScene.cast[4][4], DDilog.speaker[8]) are local charArray(2)s, indexable and
// byte pointers at once (cast: four rows of one buffer), so people.c's
// sc->cast[0][0] is sc.cast[0][0] and LoadPerson(sc.cast[i]) passes a
// pointer. Scalar fields keep their C signedness (char: s8, unsigned char: u8).
//
// Globals in G (vars.js): FileBuffer, FBuffEnd (C pointers), LocTable
// [15][39] of DesertLoc objects, LocCount, UnivLocs, FileOff, ReadUnivLocs,
// NumScenes, FirstScene, DefaultBInfo, LocFileOff; index_reset (game.c).
//
// Functions: ClearLocTable, CreateLocTable, LoadLocation, FreeLocation
// (exported) and the statics BuffRead, BuffReadString, BuffSkipBInfo,
// ReadString, ReadAllocString, ReadBInfo, FreeString (closure-local, as in
// C). @sync: ClearLocTable, FreeLocation and the statics except ReadBInfo.
// CreateLocTable, LoadLocation and ReadBInfo are async (they call C.*).
//
// NATIVE PORT (ENGINE.md): fh is an E.assets stream (arc_open); Read and
// Seek are E.assets.read/seek. AllocMem gives a zeroed byte buffer (cbuf)
// and FreeMem does nothing (the calls are kept, so the free walk is the
// original's).
//
// Deviations: reads into a scalar (&count, &len, &scene->sceneNum ...)
// go through a scratch buffer cleared first, then the value is taken with
// the field's signedness (identical unless the file ends early).
// Pacing: CreateLocTable charges LOCTABLE_COST frames (E.clock.spend +
// sync) for the A500's read and byte walk of desert.dat, so the VBI servers
// (PollJoystick in ClockVBIServer) run before the town map's first MapTick.
//
// STORE (docs/PORT.md): with E.store.desert (data/desert.js) CreateLocTable
// and LoadLocation read desert.dat through the stream E.store.desert.open
// gives, over the file as lib/store/desert.js writes it back from the
// records (byte for byte the disk's), instead of arc_open's; everything
// after the open is unchanged, so every offset (LocTable, UnivLocs,
// LocFileOff, the save file) keeps its meaning. The name is resolved as
// arc_open resolves it (storedPath). The file path stays: it is the
// extractor's and verifier's oracle.
import { C, E, G, cbuf, defineUnit, os, s16, s8, u16, u32, u8 } from "../runtime/core.js";

defineUnit('dbload', () => {
  // byte access on C pointers {buf, off} (or typed arrays: their first byte)
  const asMem = p => p.buf ? p : {buf: new Uint8Array(p.buffer), off: p.byteOffset};
  const ptr = (p, n) => { p = asMem(p); return {buf: p.buf, off: p.off + n}; };
  const ptrDiff = (a, b) => asMem(a).off - asMem(b).off;
  const peek8 = (p, i = 0) => { p = asMem(p); return p.buf[p.off + i] | 0; };
  const peekS8 = (p, i = 0) => s8(peek8(p, i));
  const peek16 = (p, i = 0) => (peek8(p, i) << 8) | peek8(p, i + 1);
  const peekS16 = (p, i = 0) => s16(peek16(p, i));
  const poke8 = (p, i, v) => { p = asMem(p); p.buf[p.off + i] = v; };
  // C char arrays: indexable (Int8Array) and C pointers (.buf/.off) at once
  function charArray(n){ const a = new Int8Array(n); a.buf = new Uint8Array(a.buffer); a.off = 0; return a; }
  function charArray2(n, m){
    const ab = new ArrayBuffer(n * m), whole = new Uint8Array(ab);
    return Array.from({length: n}, (_, i) => { const r = new Int8Array(ab, i * m, m); r.buf = whole; r.off = i * m; return r; });
  }
  const AllocMem = (n, flags) => cbuf(n);   // a zeroed byte buffer (MEMF_CLEAR)
  const FreeMem = (p, n) => {};             // garbage collected
  const MODE_OLDFILE = 1005;
  const OFFSET_END = 1;
  const OFFSET_BEGINNING = -1;
  const MEMF_PUBLIC = 1;
  const MEMF_CLEAR = 0x10000;

  const NUMDAYS = 15;                   // DESERT.H
  const NUMLOCS = 39;

  /* Marker bytes of the desert.dat format. */
  const CAST_COUNT = 100;               // cast byte: CAST_COUNT + number of names
  const BRANCH_DILOG = 100;             // 'd': DBranch.branchType: a DDilog follows
  const BINFO_FIXED = -2;               // BranchInfo.branchNum escapes
  const BINFO_UNIV = -3;
  const MENU_BACKGROUND = -4;           // backGround byte before the menu

  /*
   * PACING: CreateLocTable's time on the A500. The 68000 walked all of
   * desert.dat (125070 bytes, byte by byte through BuffRead /
   * BuffReadString), plus the Read itself (the emulator runs used a turbo
   * floppy, so the CPU walk is the floor). That is tens of frames, so the
   * vertical-blank servers ran in between; after a save or load, game.c's
   * StartClockVBI has just restarted ClockVBIServer, which polls the
   * released stick and clears FireDown before the town map's first MapTick
   * (map.c: "as if just loaded"). 40 frames is under TICKS_PER_MINUTE (80),
   * and StartClockVBI zeroes TickCount, so no game minute passes on the
   * new_game path.
   */
  const LOCTABLE_COST = 40;

  // sizeof the structures, for FreeMem (as in C)
  const SIZEOF_UniversalLoc = 12, SIZEOF_DDilog = 22, SIZEOF_DThought = 10,
        SIZEOF_MenuInfo = 14, SIZEOF_Event = 10, SIZEOF_DScene = 44;

  // the structures, cleared (MEMF_CLEAR)
  const newDBranch = () => ({branchPtr: 0, branchType: 0, pad: 0});
  const newBranchInfo = () => ({branchNum: 0, day: 0, loc: 0, scen: 0});
  const newUniversalLoc = () => ({name: 0, fileOffset: 0, nextULoc: 0});
  const newDDilog = () => ({moveName: 0, speaker: charArray(8), speakText: 0, nextBranch: newDBranch()});
  const newDThought = () => ({text: 0, nextBranch: newDBranch()});
  const newMenuInfo = () => ({text: 0, bInfo: newBranchInfo(), nextItem: 0, eventToSet: 0, pad: 0});
  const newEvent = () => ({event: 0, pad: 0, bInfo: newBranchInfo(), nextEvent: 0});
  const newDScene = () => ({sceneNum: 0, numBranches: 0, firstBranch: newDBranch(),
    menu: {pad: 0, numresp: 0, firstItem: 0}, nextScene: 0, cast: charArray2(4, 4),
    backGround: 0, pad: 0, startHour: 0, endHour: 0, eventToSet: 0, numEvents: 0, firstEvent: 0});

  // STORE: the stored path arc_open would open for `name': with an archive
  // open, arc_open's own lookup (arc_find: arc_length, the handle's place)
  // and the member it finds, the first that name_match accepts; else the file.
  function storedPath(name){
    if (G.arc_active && C.arc_find(name))
      for (const m of E.assets.members(G.arc_name))
        if (C.name_match(m.name, name)) return E.assets.resolve(G.arc_name) + '/' + m.name.toLowerCase();
    return E.assets.resolve(name);
  }
  // STORE: arc_open(name, MODE_OLDFILE), or the stored file's stream
  const openDB = async name => E.store && E.store.desert ? E.store.desert.open(storedPath(name))
    : await C.arc_open(name, MODE_OLDFILE);

  // scratch for reads into scalars
  const scratch = cbuf(4);
  function readInto(fh, n){ scratch.buf.fill(0); E.assets.read(fh, scratch, n); return scratch; }

  /*
   * $009F2: clear the location table at the start of a game. Visit flags
   * and evidence always; the first time (index_reset) the offsets and
   * scenarios too. @sync
   */
  function ClearLocTable(){
    let day, loc;

    for (day = 0; day < NUMDAYS; day++)
      for (loc = 0; loc < NUMLOCS; loc++) {
        const e = G.LocTable[day][loc];
        if (G.index_reset) {
          /* first game only: forget where the records are */
          e.fileOffset = 0;
          e.scenario = 0;
        }
        /* every game: nothing played, no evidence offered yet */
        e.visitFlag = 0;
        e.uVisitFlag = 0;
        e.evidence = 0;
      }
    G.index_reset = 0;
  }

  /*
   * $00AAA: copy n bytes from the file buffer to dst, advancing FileBuffer
   * and FileOff. Returns 1, or 0 if the buffer ran out (FileOff is then not
   * advanced, though FileBuffer is). One byte past FBuffEnd gets through. @sync
   */
  function BuffRead(dst, n){
    let i;
    const fb = G.FileBuffer, end = ptrDiff(G.FBuffEnd, fb);
    const d = asMem(dst);
    for (i = 0; i < n; i++) {
      if (i > end) {
        G.FileBuffer = ptr(fb, i);
        return 0;
      }
      d.buf[d.off + i] = fb.buf[fb.off + i] | 0;
    }
    G.FileBuffer = ptr(fb, n);
    G.FileOff += n;
    return 1;
  }

  /*
   * $00AF0: read a counted string (word length, characters) from the file
   * buffer into dst and terminate it. Returns nothing. @sync
   */
  function BuffReadString(dst){
    let len;
    const t = cbuf(2);

    BuffRead(t, 2);
    len = peek16(t);
    BuffRead(dst, len);
    poke8(dst, len, 0);
  }

  /*
   * $00B22: skip what follows a BranchInfo's first byte: three bytes for
   * BINFO_FIXED, a string for BINFO_UNIV, nothing otherwise. @sync
   */
  function BuffSkipBInfo(type){
    let n;
    const buf = cbuf(100);

    type = s8(type);
    n = 0;
    if (type === BINFO_FIXED) {
      BuffRead(buf, 3);
      n = 3;
    }
    if (type === BINFO_UNIV)
      n = BuffReadString(buf);
  }

  /*
   * $00B62: build the location table from the database file `name'. The
   * whole file is read and walked record by record, keeping only offsets:
   * a "<day>-<location><scenario>" record of the wanted scenario sets
   * LocTable[day-1][location-1]; a "*" record is appended to UnivLocs if
   * ReadUnivLocs is set. Does nothing if the file cannot be opened.
   */
  async function CreateLocTable(name, scenario){
    let fh;
    let nrecs, nscenes, nbranches;
    let i, count;
    let day, loc;
    let rec_scenario;
    let flen;
    let branch_type;
    let p;
    let buffStart;
    const number = cbuf(20);
    const text = cbuf(1000);
    const t = cbuf(2);
    let uloc;

    scenario = s8(scenario - 65 /* 'A' */);   // letter to 0..25, as DesertLoc.scenario
    if ((fh = await openDB(name))) {
      /* the length: seek to the end, then back; the second Seek returns the end */
      E.assets.seek(fh, 0, OFFSET_END);
      flen = E.assets.seek(fh, 0, OFFSET_BEGINNING);
      /* read the whole file (about 125K) into one buffer */
      G.FileBuffer = buffStart = AllocMem(flen, MEMF_PUBLIC);
      G.FBuffEnd = ptr(G.FileBuffer, flen);
      E.assets.read(fh, G.FileBuffer, flen);
      await C.arc_close(fh);
      G.FileOff = 0;
      if (G.ReadUnivLocs)
        G.UnivLocs = 0;                   // start a new list
      BuffRead(t, 2);
      nrecs = peekS16(t);
      G.LocCount = nrecs;
      while (nrecs) {
        BuffReadString(text);             // the record's name
        if (peek8(text) === 42 /* '*' */) {
          /* a universal record: keep its number and offset */
          if (G.ReadUnivLocs) {
            /* append a cleared node at the list's tail */
            if (!G.UnivLocs)
              G.UnivLocs = uloc = newUniversalLoc();
            else {
              uloc.nextULoc = newUniversalLoc();
              uloc = uloc.nextULoc;
            }
            /* the name without its '*' (the block is one byte larger than needed) */
            uloc.name = AllocMem(os.strlen(text) + 1, MEMF_PUBLIC | MEMF_CLEAR);
            os.strcpy(uloc.name, ptr(text, 1));
            uloc.fileOffset = G.FileOff;
          }
        } else {
          /* "<day>-<location><scenario>", both numbers from 1 */
          /* the digits before the '-': the day */
          i = 0;
          p = 0;
          while (peek8(text, p) && peek8(text, p) !== 45 /* '-' */)
            poke8(number, i++, peek8(text, p++));
          poke8(number, i, 0);
          day = u16(os.atoi(number) - 1);
          p++;                            // past the '-'
          /* the digits up to the first letter: the location */
          i = 0;
          while (peek8(text, p) && peekS8(text, p) < 65 /* 'A' */)
            poke8(number, i++, peek8(text, p++));
          poke8(number, i, 0);
          loc = u16(os.atoi(number) - 1);
          /* the letter: the scenario */
          rec_scenario = peekS8(text, p) - 65;
          /* day and loc are unsigned, so a 0 in the name is also out of range */
          if (day < NUMDAYS && loc < NUMLOCS && scenario === rec_scenario) {
            G.LocTable[day][loc].fileOffset = u32(G.FileOff);
            G.LocTable[day][loc].scenario = u8(rec_scenario);
          }
        }
        /* skip the scenes, reading them as LoadLocation does */
        BuffRead(t, 2);
        nscenes = peekS16(t);
        while (nscenes) {
          nscenes = s16(nscenes - 1);
          BuffRead(t, 1);                 // scene_num
          /*
           * peek: a byte above 100 is the optional cast count (100 + n),
           * followed by n names; anything else is numBranches' high byte
           */
          if (peekS8(G.FileBuffer) > CAST_COUNT) {
            BuffRead(text, 1);
            count = u16(peekS8(text) - CAST_COUNT);
            for (i = 0; i < count; i++)
              BuffReadString(text);
          }
          BuffRead(t, 2);
          nbranches = peekS16(t);
          BuffRead(t, 1);
          branch_type = peekS8(t);
          /* the branch chain: three strings for dialogue, one for a thought */
          while (nbranches) {
            if (branch_type === BRANCH_DILOG) {
              BuffReadString(text);
              BuffReadString(text);
              BuffReadString(text);
              BuffRead(t, 1);
              branch_type = peekS8(t);
            } else {
              BuffReadString(text);
              BuffRead(t, 1);
              branch_type = peekS8(t);
            }
            nbranches = s16(nbranches - 1);
          }
          /* the optional backdrop: marker -4 and its byte */
          if (peekS8(G.FileBuffer) === MENU_BACKGROUND)
            BuffRead(text, 2);
          /* the menu: label, BranchInfo, eventToSet each */
          BuffRead(t, 2);
          count = peek16(t);
          for (i = 0; i < count; i++) {
            BuffReadString(text);
            BuffRead(text, 1);
            BuffSkipBInfo(peek8(text));
            BuffRead(text, 1);
          }
          BuffRead(text, 2);              // startHour, endHour
          BuffRead(text, 2);              // eventToSet, numEvents
          /* the event tests: flag and BranchInfo each */
          i = u16(peekS8(text, 1));
          while (i) {
            i--;
            BuffRead(text, 2);            // event, branchNum
            BuffSkipBInfo(peek8(text, 1));
          }
        }
        BuffRead(text, 1);                // defaultBInfo
        BuffSkipBInfo(peek8(text));
        nrecs = s16(nrecs - 1);
      }
      FreeMem(buffStart, flen);
      E.clock.spend(LOCTABLE_COST);   /* PACING: the read and walk (see above) */
      await E.clock.sync();           /* the VBI servers run meanwhile */
    }
  }

  /*
   * $00FA2: read a counted string from file fh into dst and terminate it.
   * Returns the bytes used in dst, terminator included. @sync
   */
  function ReadString(fh, dst){
    let len;

    len = peek16(readInto(fh, 2));
    E.assets.read(fh, dst, len);
    poke8(dst, len, 0);
    return len + 1;
  }

  /*
   * $00FEA: read a counted string from fh into a new cleared block one byte
   * longer (so it is terminated). Returns the block. @sync
   */
  function ReadAllocString(fh){
    let len;
    let s;

    len = peek16(readInto(fh, 2));
    len = u16(len + 1);                   // room for the terminator
    s = AllocMem(len, MEMF_PUBLIC | MEMF_CLEAR);
    len = u16(len - 1);
    E.assets.read(fh, s, len);
    return s;
  }

  /*
   * $01042: read a BranchInfo from fh. BINFO_FIXED carries day, loc, scen;
   * BINFO_UNIV names a universal record, which becomes its index in
   * UnivLocs (day; FindULoc) and its number less one (loc).
   */
  async function ReadBInfo(binfo, fh){
    const name = cbuf(20);

    binfo.branchNum = peekS8(readInto(fh, 1));
    if (binfo.branchNum === BINFO_FIXED) {
      const b = readInto(fh, 3);          // day, loc, scen together
      binfo.day = peekS8(b, 0);
      binfo.loc = peekS8(b, 1);
      binfo.scen = peekS8(b, 2);
    }
    if (binfo.branchNum === BINFO_UNIV) {
      ReadString(fh, name);
      binfo.day = s8(await C.FindULoc(name));
      binfo.loc = s8(os.atoi(name) - 1);
    }
  }

  /*
   * $010BE: load the record at offset pos of database file `name' into
   * NumScenes, FirstScene and DefaultBInfo (JT_007). pos 0 loads nothing.
   * Every list is built in file order, every block cleared.
   */
  async function LoadLocation(name, pos){
    let fh;
    let branch;
    let scene;
    let item;
    let dilog;
    let thought;
    let last, event;
    let offset;
    let count;
    let i;
    let n;
    let ncast, marker;

    G.LocFileOff = pos;
    if (G.LocFileOff) {
      if ((fh = await openDB(name))) {
        /* go to the record's scene count */
        offset = pos;
        E.assets.seek(fh, offset, OFFSET_BEGINNING);
        count = peekS16(readInto(fh, 2));
        G.FirstScene = 0;
        G.NumScenes = count;
        while (count) {
          /* a new cleared DScene at the end of the list */
          if (!G.FirstScene)
            scene = G.FirstScene = newDScene();
          else {
            scene.nextScene = newDScene();
            scene = scene.nextScene;
          }
          count = s16(count - 1);
          scene.sceneNum = peekS8(readInto(fh, 1));
          /*
           * The next byte is a cast count (100 + n) or the high byte of
           * the numBranches word. With a cast, read the names and then
           * that high byte; the low byte is the count.
           */
          ncast = peekS8(readInto(fh, 1));
          if (ncast > CAST_COUNT) {
            ncast = s8(ncast - CAST_COUNT);
            for (i = 0; i < u16(ncast); i++)
              ReadString(fh, scene.cast[i]);
            ncast = peekS8(readInto(fh, 1));    // numBranches' high byte
          }
          scene.numBranches = peekS8(readInto(fh, 1));
          scene.firstBranch.branchType = peek8(readInto(fh, 1));
          /*
           * Build the branch chain: allocate the node the link's type
           * calls for, fill it, read the next type into its own link.
           */
          n = scene.numBranches;
          branch = scene.firstBranch;
          while (n) {
            if (branch.branchType === BRANCH_DILOG) {
              /* animation, portrait, spoken line */
              branch.branchPtr = newDDilog();
              dilog = branch.branchPtr;
              dilog.moveName = ReadAllocString(fh);
              ReadString(fh, dilog.speaker);
              dilog.speakText = ReadAllocString(fh);
              branch = dilog.nextBranch;
            } else {
              /* narration: one text */
              branch.branchPtr = newDThought();
              thought = branch.branchPtr;
              thought.text = ReadAllocString(fh);
              branch = thought.nextBranch;
            }
            branch.branchType = peek8(readInto(fh, 1));
            n = s16(n - 1);
          }
          /* the menu count's high byte, unless a backGround comes first */
          marker = peekS8(readInto(fh, 1));
          if (marker === MENU_BACKGROUND) {
            scene.backGround = peekS8(readInto(fh, 1));
            marker = peekS8(readInto(fh, 1));
          }
          /* the low byte: the number of choices */
          scene.menu.numresp = peekS8(readInto(fh, 1));
          for (i = 0; i < u16(scene.menu.numresp); i++) {
            /* a new cleared MenuInfo at the list's end */
            if (i) {
              item.nextItem = newMenuInfo();
              item = item.nextItem;
            } else
              item = scene.menu.firstItem = newMenuInfo();
            item.text = ReadAllocString(fh);
            await ReadBInfo(item.bInfo, fh);
            item.eventToSet = peek8(readInto(fh, 1));
          }
          /* when the scene may play, and the flag it sets */
          const h = readInto(fh, 2);      // startHour and endHour
          scene.startHour = peekS8(h, 0);
          scene.endHour = peekS8(h, 1);
          scene.eventToSet = peek8(readInto(fh, 1));
          scene.numEvents = peek8(readInto(fh, 1));
          /* the event tests, appended in order (script.c's CheckSceneEvents) */
          i = scene.numEvents;
          scene.firstEvent = 0;
          while (i) {
            i--;
            event = newEvent();
            if (scene.firstEvent) {
              last.nextEvent = event;
              last = event;
            } else {
              last = event;
              scene.firstEvent = event;
            }
            last.event = peek8(readInto(fh, 1));
            await ReadBInfo(last.bInfo, fh);
          }
        }
        /* after the last scene: where the record leads by default */
        await ReadBInfo(G.DefaultBInfo, fh);
        await C.arc_close(fh);
      }
    }
  }

  /*
   * $014F2: free a string allocated by ReadAllocString. @sync
   */
  function FreeString(s){
    let len;

    len = os.strlen(s) + 1;
    FreeMem(s, len);
  }

  /*
   * $0151A: free everything LoadLocation allocated (JT_008). LocFileOff,
   * FirstScene and NumScenes are left as they were. @sync
   */
  function FreeLocation(){
    let branch;
    const next_branch = newDBranch();
    let scene, next;
    let item, next_item;
    let dilog;
    let thought;
    let event, next_event;
    let count, n, nitems;

    if (G.LocFileOff) {
      count = G.NumScenes;
      scene = G.FirstScene;
      while (count) {
        count = s16(count - 1);
        next = scene.nextScene;
        /* the branch chain, node by node */
        if ((n = scene.numBranches)) {
          branch = scene.firstBranch;
          while (n) {
            n = s16(n - 1);
            if (branch.branchType === BRANCH_DILOG) {
              dilog = branch.branchPtr;
              /* save the link before freeing its node */
              next_branch.branchType = dilog.nextBranch.branchType;
              next_branch.branchPtr = dilog.nextBranch.branchPtr;
              FreeString(dilog.speakText);
              FreeString(dilog.moveName);
              FreeMem(dilog, SIZEOF_DDilog);
            } else {
              thought = branch.branchPtr;
              next_branch.branchType = thought.nextBranch.branchType;
              next_branch.branchPtr = thought.nextBranch.branchPtr;
              FreeString(thought.text);
              FreeMem(thought, SIZEOF_DThought);
            }
            branch = next_branch;
          }
        }
        /* the menu items (nitems is read but the list's null end is used) */
        nitems = scene.menu.numresp;
        item = scene.menu.firstItem;
        while (item) {
          next_item = item.nextItem;
          FreeString(item.text);
          FreeMem(item, SIZEOF_MenuInfo);
          item = next_item;
        }
        /* the event tests */
        event = scene.firstEvent;
        while (event) {
          next_event = event.nextEvent;
          FreeMem(event, SIZEOF_Event);
          event = next_event;
        }
        FreeMem(scene, SIZEOF_DScene);
        scene = next;
      }
    }
  }

  return { ClearLocTable, CreateLocTable, LoadLocation, FreeLocation };
});
