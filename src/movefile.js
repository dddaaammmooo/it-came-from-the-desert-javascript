// src/movefile.js - port of src/c/movefile.c (CODE $1DE7A-$1E1A2).
//
// The MovE file loader. LoadMovE reads a ".MOV" file (archive member or
// disk file, LZ packed or plain, through lz.c's OpenLZWBuff/ReadLZWBuff),
// links every name to the brush (anims.c FindBrush) or strip (sequence.c
// FindStrip + ClearStrip) of that name, reads the strips' command lines
// and returns the start strip, or 0. Layout: docs/formats/move.md.
//
// @sync: none (LoadMovE reads files).
//
// Port notes:
// - Records are read with C.ReadLZWBuff into a scratch Mem and decoded
//   big-endian into the JS objects' fields (the C reads them straight into
//   the structures). Same bytes, same order, same pointer movement.
// - The object table and strip->Lines are JS arrays, not AllocMem blocks;
//   the out-of-memory branches cannot happen and are kept only as code.
// - A Line is {Object, Incarnation, Command, Arg: [a0, a1, a2]}: Command is
//   a signed char, Arg[] signed 32-bit longs (16.16).
// - Globals: G.MovEFile (main.c), G.ObjCount, G.NameLen, G.NameBuf (vars.c
//   BSS); G.NameBuf is set to a 256-byte C string buffer here if vars.js
//   did not make one. DATA: G.NoObject, G.MovEMagic.
// - STORE (docs/PORT.md): with E.store.move (data/move.js) LoadMovE takes
//   the script from the store instead of the file (LoadStoredMovE): the
//   name is resolved as arc_open resolves it (storedPath), and the steps
//   below run on the script's fields in the same order, with the same
//   FindBrush / FindStrip / ClearStrip calls and globals. A path with no
//   script (a missing file, or a Smash picture such as "!B14") gives 0, as
//   the magic test does. The file path stays: it is the extractor's and
//   verifier's oracle.
import { C, E, G, defineUnit, s16, s32, s8, u16 } from "../runtime/core.js";

defineUnit('movefile', () => {
  // a C string (JS string, {buf, off} pointer, typed array or 0) as a JS
  // string; core.js's jstr without the 0 / typed-array cases
  const sz = p => {
    if (!p) return '';
    if (typeof p === 'string') { const z = p.indexOf('\0'); return z < 0 ? p : p.slice(0, z); }
    const b = p.buf || p; let i = p.buf ? p.off : 0, s = '';
    while (i < b.length && b[i]) s += String.fromCharCode(b[i++] & 0xFF);
    return s;
  };
  const MODE_OLDFILE = 1005;
  const NAME_MAX = 256;
  const DISKBRUSH_SIZE = 2, DISKSTRIP_SIZE = 16, DISKLINE_SIZE = 14;

  G.NoObject = -1;                       // D_2657A
  G.MovEMagic = 0x4D6F7645;              // D_2657C 'MovE'

  const be16 = (b, o) => s16((b[o] << 8) | b[o + 1]);
  const be32 = (b, o) => s32((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);

  // ReadLZWBuff(&x, n) into a scratch block; returns its bytes.
  async function rd(n){
    const m = {buf: new Uint8Array(n), off: 0, size: n};
    await C.ReadLZWBuff(m, n);
    return m.buf;
  }

  // STORE: the stored path arc_open would open for `name': with an archive
  // open, arc_open's own lookup (arc_find: arc_length, the handle's place)
  // and the member it finds, the first that name_match accepts; else the file.
  function storedPath(name){
    if (G.arc_active && C.arc_find(name))
      for (const m of E.assets.members(G.arc_name))
        if (C.name_match(m.name, name)) return E.assets.resolve(G.arc_name) + '/' + m.name.toLowerCase();
    return E.assets.resolve(name);
  }

  // STORE: LoadMovE on the script of E.store.move (lib/store/move.js) in
  // place of the file: steps 2 to 5 below, field for field.
  async function LoadStoredMovE(file){
    let strip, line, num_brushes, num_strips, objects, index, i, j, s;

    // Step 1: the script (none: as a failed open or a wrong magic). MovEFile
    // is non-zero when the name opens, as arc_open's handle is.
    const path = storedPath(file);
    s = E.store.move.script(path);
    G.MovEFile = E.assets.exists(path) ? path : 0;
    if (!s) {
      await C.CloseLZWBuff();
      return 0;
    }
    // Step 2: the header.
    num_brushes = s.brushes.length;
    num_strips = s.strips.length;
    objects = new Array(num_brushes + num_strips).fill(0);

    // Step 3: names, through NameBuf as the file's are.
    if (!G.NameBuf) G.NameBuf = new Int8Array(NAME_MAX);
    const nbv = G.NameBuf.buf ? G.NameBuf : {buf: new Uint8Array(G.NameBuf.buffer, G.NameBuf.byteOffset, G.NameBuf.byteLength), off: 0};
    const nb = nbv.buf, no = nbv.off;
    const setName = n => {
      G.NameLen = n.length;
      for (let k = 0; k < n.length; k++) nb[no + k] = n.charCodeAt(k);
      nb[no + G.NameLen] = 0;
    };
    G.ObjCount = 0;
    for (i = 0; i < num_brushes; i++) {
      setName(s.brushes[i].name);
      objects[G.ObjCount++] = await C.FindBrush(G.NameBuf);
    }
    for (i = 0; i < num_strips; i++) {
      setName(s.strips[i].name);
      objects[G.ObjCount++] = await C.ClearStrip(await C.FindStrip(G.NameBuf));
    }

    // Step 4: brush flags, then each strip's header and lines.
    G.ObjCount = 0;
    for (i = 0; i < num_brushes; i++)
      objects[G.ObjCount++].Flags = u16(s.brushes[i].flags);
    for (i = 0; i < num_strips; i++) {
      strip = objects[G.ObjCount++];
      const d = s.strips[i];
      strip.Flags = u16(d.flags);
      strip.NumLines = s16(d.numLines);
      strip.FirstLine = s16(d.firstLine);
      strip.DotLine = s16(d.dotLine);
      strip.LeftEdge = s16(d.leftEdge);
      strip.TopEdge = s16(d.topEdge);
      strip.Width = s16(d.width);
      strip.Height = s16(d.height);
      if (strip.NumLines) {
        strip.Lines = new Array(u16(strip.NumLines));
        strip.SizLines = strip.NumLines;
        for (j = 0; j < strip.NumLines; j++) {
          line = {Object: 0, Incarnation: 0, Command: 0, Arg: [0, 0, 0]};
          strip.Lines[j] = line;
          index = s16(d.lines[j].object);
          if (index !== G.NoObject)
            line.Object = objects[index];
          else
            line.Object = 0;
          line.Incarnation = d.lines[j].incarnation & 0xFF;
          line.Command = s8(d.lines[j].command);
          line.Arg[0] = s32(d.lines[j].arg[0]);
          line.Arg[1] = s32(d.lines[j].arg[1]);
          line.Arg[2] = s32(d.lines[j].arg[2]);
        }
      }
    }

    // Step 5: the start object must be a strip.
    index = s16(s.start);
    if (index >= num_brushes && index < num_brushes + num_strips)
      strip = objects[index];
    else
      strip = 0;
    objects = 0;
    await C.CloseLZWBuff();
    return strip;
  }

  // $1DE7A
  async function LoadMovE(file){
    let strip, line, magic, version, num_brushes, num_strips, objects, index, i, j, b;

    if (E.store && E.store.move) return await LoadStoredMovE(file);   // STORE (header)

    // Step 1: open and load.
    G.MovEFile = await C.arc_open(file, MODE_OLDFILE);
    if (G.MovEFile) {
      await C.OpenLZWBuff(G.MovEFile);
      await C.arc_close(G.MovEFile);
      magic = be32(await rd(4), 0);
    }
    if (!G.MovEFile || magic !== G.MovEMagic) {
      await C.CloseLZWBuff();
      return 0;
    }
    // Step 2: the header (version ignored).
    version = be16(await rd(2), 0);
    num_brushes = be16(await rd(2), 0);
    num_strips = be16(await rd(2), 0);
    objects = new Array(Math.max(0, num_brushes + num_strips)).fill(0);
    if (!objects) {
      await C.CloseLZWBuff();
      return 0;
    }

    // Step 3: names: find or create each brush, then each strip.
    if (!G.NameBuf) G.NameBuf = new Int8Array(NAME_MAX);
    const nbv = G.NameBuf.buf ? G.NameBuf : {buf: new Uint8Array(G.NameBuf.buffer, G.NameBuf.byteOffset, G.NameBuf.byteLength), off: 0};
    const nb = nbv.buf, no = nbv.off;
    G.ObjCount = 0;
    for (i = 0; i < num_brushes; i++) {
      G.NameLen = be16(await rd(2), 0);
      b = await rd(G.NameLen);
      nb.set(b, no);
      nb[no + G.NameLen] = 0;
      objects[G.ObjCount++] = await C.FindBrush(G.NameBuf);
    }
    for (i = 0; i < num_strips; i++) {
      G.NameLen = be16(await rd(2), 0);
      b = await rd(G.NameLen);
      nb.set(b, no);
      nb[no + G.NameLen] = 0;
      objects[G.ObjCount++] = await C.ClearStrip(await C.FindStrip(G.NameBuf));
    }

    // Step 4: bodies: brush flags, then each strip's header and lines.
    G.ObjCount = 0;
    for (i = 0; i < num_brushes; i++) {
      b = await rd(DISKBRUSH_SIZE);
      objects[G.ObjCount++].Flags = u16(be16(b, 0));
    }
    for (i = 0; i < num_strips; i++) {
      strip = objects[G.ObjCount++];
      // Flags, NumLines, FirstLine, DotLine, LeftEdge, TopEdge, Width, Height
      b = await rd(DISKSTRIP_SIZE);
      strip.Flags = u16(be16(b, 0));
      strip.NumLines = be16(b, 2);
      strip.FirstLine = be16(b, 4);
      strip.DotLine = be16(b, 6);
      strip.LeftEdge = be16(b, 8);
      strip.TopEdge = be16(b, 10);
      strip.Width = be16(b, 12);
      strip.Height = be16(b, 14);
      if (strip.NumLines) {
        // (unsigned) NumLines lines of 18 bytes
        strip.Lines = new Array(u16(strip.NumLines));
        if (strip.Lines) {
          strip.SizLines = strip.NumLines;
          for (j = 0; j < strip.NumLines; j++) {
            line = {Object: 0, Incarnation: 0, Command: 0, Arg: [0, 0, 0]};
            strip.Lines[j] = line;
            index = be16(await rd(2), 0);
            if (index !== G.NoObject)
              line.Object = objects[index];
            else
              line.Object = 0;
            b = await rd(DISKLINE_SIZE);
            line.Incarnation = b[0];
            line.Command = s8(b[1]);
            line.Arg[0] = be32(b, 2);
            line.Arg[1] = be32(b, 6);
            line.Arg[2] = be32(b, 10);
          }
        } else {
          objects = 0;               // FreeMem(objects, ...)
          await C.CloseLZWBuff();
          return 0;
        }
      }
    }

    // Step 5: the start object must be a strip.
    index = be16(await rd(2), 0);
    if (index >= num_brushes && index < num_brushes + num_strips)
      strip = objects[index];
    else
      strip = 0;
    objects = 0;                     // FreeMem(objects, ...)
    await C.CloseLZWBuff();
    return strip;
  }

  return { LoadMovE };
});
