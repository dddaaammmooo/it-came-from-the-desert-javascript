// src/archive.js - port of src/c/archive.c (CODE $20204-$204A6): "NewDos",
// reading game files out of packed archive files (Level 9: OpenNewDos,
// FreeNewDos).
//
// Archive format (big-endian): UWORD count, ULONG directory size, then per
// member { name, NUL, ULONG offset, ULONG length } packed with no padding,
// then the data; offsets count from 6 + directory size.
//
// One archive is open at a time. While it is, arc_open looks a name up in
// its directory and returns the archive's own handle Seek()ed to the
// member, leaving the length in arc_length (lz.c uses it as the file size);
// arc_close leaves that handle open. Other names (or no archive) go to the
// real Open/Close.
//
// NATIVE PORT (ENGINE.md): the original opened the archive with dos.library
// and read it with Read/Seek. Here a "file handle" is an E.assets stream (a
// cursor over the original bytes): Open/Read/Seek/Close are
// E.assets.open/read/seek/close, and the directory is read into a plain
// byte buffer (cbuf) instead of AllocMem'd memory (FreeMem: dropped, the
// buffer is garbage). The lookup itself (name_match over the in-memory
// directory, Seek to the member) is unchanged.
//
// Globals (all in G, defined by vars.js): arc_active, arc_fh (a stream or
// 0), arc_dir (a C pointer {buf, off}), arc_name (char[50]), arc_dir_size,
// arc_count, arc_length.
//
// @sync: name_match, InitNewDos, FreeNewDos, get_long, arc_find, arc_open,
// arc_close (no waiting; they are plain functions, callers still await).
// OpenNewDos is async (CheckRead may put up a requester).
//
// Deviations: the #asm bodies (name_match, get_long) and the frameless
// asm arc_open/arc_close, which tail-jump to the _Open/_Close glue, are
// JS doing the same thing; the tail jumps are plain calls of
// E.assets.open / close. Read into &arc_count / &arc_dir_size uses refs.
import { C, E, G, cbuf, defineUnit, os, padd, pchar, ref, s32, s8 } from "../runtime/core.js";

defineUnit('archive', () => {
  const MODE_OLDFILE = 1005;           // dos.h: open an existing file
  const OFFSET_BEGINNING = -1;         // dos.h: Seek from the start of file
  // byte i of a name given as a JS string or a C pointer
  const cbyte = (s, i) => typeof s === 'string' ? (i < s.length ? s.charCodeAt(i) & 0xFF : 0) : pchar(s, i);
  const ptr = (s, n) => typeof s === 'string' ? s.slice(n) : padd(s, n);
  const ARC_HEADER_SIZE = 6;           // UWORD count + ULONG directory size

  /*
   * $20204
   * Compare two NUL-terminated names ignoring case; 1 when they match, 0
   * when not. A differing character from `entry' is raised by $20 while it
   * is not above $60, then the one from `name' likewise; a character with
   * bit 7 set ends the compare as a mismatch. Cruder than tolower ('.'
   * matches 'N' and 'n'); the loop runs until `name' ends. (asm body) @sync
   */
  function name_match(entry, name){
    let d0 = 1;                        // assume a match
    let i = 0, d1, d2;
    for (;;) {
      d1 = cbyte(entry, i);            // next char of entry
      d2 = cbyte(name, i);             // next char of name
      i++;
      if (d2 === 0) break;             // end of name: entry must end here too
      // compare d1 with d2, folding whichever is still "upper case"
      let done = false;
      for (;;) {
        if (d1 === d2) break;          // same: go on
        if (d1 & 0x80) { done = true; break; }       // 8-bit char: mismatch
        if (s8(d1) > 0x60) {           // entry char already lower case:
          if (d2 & 0x80) { done = true; break; }     // try raising the name char
          if (s8(d2) > 0x60) { done = true; break; } // both lower case and still different
          d2 = (d2 + 0x20) & 0xFF;
          continue;
        }
        d1 = (d1 + 0x20) & 0xFF;       // fold the entry char down and retry
      }
      if (done) break;
    }
    // final verdict: equal last chars (both NUL at the end) is a match
    if (d1 !== d2) d0 = 0;
    return d0;
  }

  /*
   * $20246
   * Start with no archive open. Called once from main at start-up. @sync
   */
  function InitNewDos(){
    G.arc_active = 0;
    G.arc_fh = 0;
    G.arc_dir = 0;
    G.arc_count = 0;
    G.arc_name[0] = 0;
    G.arc_length = 0;
  }

  /*
   * $20266 (Level 9: FreeNewDos)
   * Close the open archive, if any, and free its directory. arc_active is
   * cleared first so that arc_close really closes the archive's handle. @sync
   */
  function FreeNewDos(){
    G.arc_active = 0;
    /* close the archive's file handle (really, since arc_active is 0) */
    if (G.arc_fh) {
      arc_close(G.arc_fh);
      G.arc_fh = 0;
    }
    /* give back the in-memory copy of the directory */
    if (G.arc_dir) {
      G.arc_dir = 0;                   // FreeMem(arc_dir, arc_dir_size)
    }
    G.arc_name[0] = 0;
    G.arc_length = 0;
    G.arc_count = 0;
  }

  /*
   * $202AA
   * The big-endian long at p, which need not be word aligned. (asm body) @sync
   */
  function get_long(p){
    const b = p.buf, o = p.off;
    return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
  }

  /*
   * $202C4 (Level 9: OpenNewDos)
   * Make the archive `name' ("Volume:NAME", e.g. "Desert3:WANI") the open
   * archive. Asks for the volume's disk through CheckRead first (result
   * ignored). If it is already the open archive nothing else is done;
   * otherwise the old one is closed, the new one opened and its whole
   * directory read into memory. Returns 1 when the archive is open, 0 when
   * it could not be opened.
   */
  async function OpenNewDos(name){
    const volume = cbuf(25);
    const path = cbuf(40);
    let i;

    /* split "Volume:NAME" into "Volume:" and "NAME" */
    i = 0;
    while (cbyte(name, i) !== 58 /* ':' */) {
      volume.buf[i] = cbyte(name, i);
      i++;
    }
    volume.buf[i++] = 58;
    volume.buf[i] = 0;
    os.strcpy(path, ptr(name, i));
    /* wait for the disk (requester if needed) and check the file is on it */
    await C.CheckRead(volume, path, 1);
    /* reopen only when a different archive is wanted */
    if (os.strcmp(G.arc_name, name)) {
      FreeNewDos();
      if ((G.arc_fh = arc_open(name, MODE_OLDFILE))) {
        os.strcpy(G.arc_name, name);
        G.arc_active = 1;
        /* header: UWORD member count, ULONG directory size */
        const count = ref(0), size = ref(0);
        E.assets.read(G.arc_fh, count, 2);
        G.arc_count = count.v;
        E.assets.read(G.arc_fh, size, 4);
        G.arc_dir_size = s32(size.v);
        /* the whole directory, kept in memory while open (AllocMem MEMF_PUBLIC|MEMF_CLEAR) */
        G.arc_dir = cbuf(G.arc_dir_size);
        E.assets.read(G.arc_fh, G.arc_dir, G.arc_dir_size);
        return 1;
      }
      return 0;
    }
    return 1;
  }

  /*
   * $203DE
   * Look `name' up in the open archive's directory (ignoring case). When
   * found, Seek the archive handle to the member, leave its length in
   * arc_length and return the handle; else arc_length = 0 and return 0. @sync
   */
  function arc_find(name){
    let i;
    let p;
    let entry;
    let offset;

    p = G.arc_dir;
    for (i = 0; i < G.arc_count; i++) {
      /* entry: name, NUL, ULONG offset, ULONG length (unaligned) */
      entry = p;
      p = padd(p, os.strlen(entry) + 1);
      offset = get_long(p);
      p = padd(p, 4);
      G.arc_length = get_long(p);
      p = padd(p, 4);
      if (name_match(entry, name)) {
        /* member data starts after header and directory */
        E.assets.seek(G.arc_fh, G.arc_dir_size + offset + ARC_HEADER_SIZE, OFFSET_BEGINNING);
        return G.arc_fh;
      }
    }
    G.arc_length = 0;
    return 0;
  }

  /*
   * $20476
   * arc_open(name, mode): with an archive open, a member called `name' is
   * returned as the archive handle placed on that member (`mode' is
   * ignored); otherwise Open(name, mode). (frameless asm) @sync
   */
  function arc_open(name, mode){
    if (G.arc_active) {                /* any archive open? */
      const d0 = arc_find(name);
      if (d0) return d0;               /* arc_fh, at the member */
    }
    return E.assets.open(name, mode);  /* jmp __Open */
  }

  /*
   * $20490
   * arc_close(fh): the archive's own handle stays open while the archive
   * is active; any other handle is passed on to Close. (frameless asm) @sync
   */
  function arc_close(fh){
    if (G.arc_active && G.arc_fh === fh)
      return G.arc_fh;                 /* keep the archive open */
    return E.assets.close(fh);         /* jmp __Close */
  }

  return { name_match, InitNewDos, FreeNewDos, get_long, OpenNewDos, arc_find, arc_open, arc_close };
});
