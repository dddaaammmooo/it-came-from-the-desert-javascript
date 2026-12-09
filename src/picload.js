// src/picload.js - port of src/c/picload.c (CODE $1EC42-$1F03E), native
// engine version (ENGINE.md).
//
// ReadSmash reads one Cinemaware "Smash" picture (docs/formats/smash.md)
// from an archive member / file (OpenLZWBuff unpacks it whole) or, with
// from_stream, from the current LZWBuff position (group files). The
// original allocated one chip-RAM plane per stored plane, ran mvdisplay.c's
// unpack_planes into them and pointed Planes[0..7] at them (or at NULL / -1
// for the PLANE_SKIP / PLANE_ZERO / PLANE_ONES nibbles of the plane map).
// Here the planes are unpacked once, at load, into scratch arrays and
// folded into an indexed bitmap: bit i of a pixel is what destination
// plane i held (stored plane, 0 or 1), for i = 0..7. Everything the game
// reads stays: header.w/h/masking/transparentColor, grabx/graby, SrcDstMap,
// colors (the 128-byte struct Colors), bitmap.BytesPerRow/Rows/Depth/pad.
// Also owns plane_ident, KeepPlanes, SkipPlanes (used by DrawBrush with the
// SrcDstMap nibbles) and the stream pointer LZWBuff.
//
// @sync: SmashDecode, OpenStoreSmash.
//
// Data shapes:
//   info.bitmap: E.gfx.bitmap(BytesPerRow * 8, h) = {w, h, pix} plus
//     BytesPerRow, Rows, Flags, Depth, pad, mask (0 until Masker runs).
//     The width is the whole 16-bit words of the picture: the padding
//     pixels are real (an OBF_NOMASK brush draws them, as on the Amiga).
//   info.colors: {buf: Uint8Array(128), off: 0} (cmap[96] R,G,B, then 4
//     CRanges, big-endian) or 0. For the engine also info.palette
//     (Uint16Array(32) of 0x0RGB, top nibble of each gun, as
//     IFFCMapToColorMap builds) and info.cycles [{count, rate, flags, low,
//     high}] x 4, or null / [] without a colour block.
//   G.SmashHdr {body_size, w, h, grabx, graby, depth, masking,
//     transparentColor, SrcDstMap, flags}; G.LZWBuff {buf, off}, or on
//     the store path the cursor {store: 1, pictures, next}.
//
// Port helper (not an original function): SmashDecode(bytes, off) decodes
// a picture straight from unpacked file bytes, for E.assets.picture.
//
// Store path (port helpers OpenStoreSmash, ReadStoreSmash): in the
// standalone port the pictures come from E.store.pictures
// (lib/store/pictures.js), decoded by this very code at extraction. A
// name the store holds (resolved as arc_open resolves it) becomes the
// stream: G.LZWBuff and G.LZWData are a cursor over its list of pictures
// instead of bytes, and ReadSmash reads the next one, leaving in *info,
// G.SmashHdr and G.SmashHasColors what reading its bytes leaves, with the
// same return codes (loadsmas.js's LoadGroup and LoadSmshBrush open their
// stream the same way). A name the store lacks takes the raw path, which
// the extractor and tools/verify/pictures.js run as the oracle.
//
// Deviations: none in the result; the planes are not kept (nothing reads
// them once the picture is an indexed bitmap). A short body reads on into
// whatever follows in the buffer (the next picture of a group) and 0 past
// its end, as smash.md describes.
import { C, E, G, defineUnit, padd, s16, s8, u16, u32, u8 } from "../runtime/core.js";

defineUnit('picload', () => {
  const PLANE_SKIP = 8, PLANE_ZERO = 12, PLANE_ONES = 13;
  const NIBBLE_MASK = 0xF, NIBBLE_BITS = 4;
  const SMASH_ID = 0x534D5300;
  const SMASH_COLOURS = 0xFF00, SMASH_PACKING = 0xFF;
  const MODE_OLDFILE = 1005;
  const STREAM_HANDLE = 1;
  const STORE_HANDLE = 2;              // port: a file opened from E.store
  const SMASH_OK = 1, NOT_SMASH = 0, PIC_FAILED = 12345;
  const MAXCOL = 32, MAXNCYCS = 4, CRANGE_SIZE = 8;
  const COLORS_SIZE = MAXCOL * 3 + MAXNCYCS * CRANGE_SIZE;
  const SMASHHEADER_SIZE = 22;

  // DATA D_266CE-D_26739
  G.SmashVersion = 0;
  G.plane_ident = [
    0xCCCCCCCC, 0xCCCCCCC0, 0xCCCCCC10, 0xCCCCC210, 0xCCCC3210,
    0xCCC43210, 0xCC543210, 0xC6543210, 0x76543210];
  G.KeepPlanes = [
    0x00000000, 0x0000000F, 0x000000FF, 0x00000FFF, 0x0000FFFF,
    0x000FFFFF, 0x00FFFFFF, 0x0FFFFFFF, 0xFFFFFFFF];
  G.SkipPlanes = [
    0x88888888, 0x88888880, 0x88888800, 0x88888000, 0x88880000,
    0x88800000, 0x88000000, 0x80000000, 0x00000000];
  if (G.LZWBuff === undefined) G.LZWBuff = 0;

  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
  const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

  function fillInfo(info){
    if (!info.header) info.header = {w: 0, h: 0, masking: 0, transparentColor: 0};
    if (info.grabx === undefined) { info.grabx = 0; info.graby = 0; info.SrcDstMap = 0; info.colors = 0; }
    info.bitmap = 0;
    info.palette = null;
    info.cycles = [];
  }

  // The 0x0RGB palette and the colour-cycling ranges of a struct Colors.
  function colorsToEngine(info){
    const c = info.colors.buf, o = info.colors.off;
    info.palette = new Uint16Array(MAXCOL);
    for (let i = 0; i < MAXCOL; i++)
      info.palette[i] = ((c[o + 3 * i] >> 4) << 8) | ((c[o + 3 * i + 1] >> 4) << 4) | (c[o + 3 * i + 2] >> 4);
    info.cycles = [];
    for (let i = 0; i < MAXNCYCS; i++) {
      const p = o + MAXCOL * 3 + CRANGE_SIZE * i;
      info.cycles.push({count: s16(be16(c, p)), rate: s16(be16(c, p + 2)),
        flags: s16(be16(c, p + 4)), low: c[p + 6], high: c[p + 7]});
    }
  }

  // The body of ReadSmash from the plane counts on: unpack the stored
  // planes (unpack_planes, at load) and fold them into the indexed bitmap
  // the way Planes[0..7] were assigned from the plane map. Returns the
  // stored-plane size (0: ReadSmash's InitFailed).
  function buildBitmap(info, packed, map, Events, body_size, depth){
    let nibble, i, bpr, rows, nloaded, bytes;
    bpr = info.header.w;
    rows = info.header.h;
    if (bpr & 7)
      bpr = u16(bpr + 8);
    if (bpr & 8)
      bpr = u16(bpr + 8);
    bpr >>= 3;
    bytes = u16(bpr * rows);
    nloaded = depth;
    for (i = 0, nibble = map; i < depth; i++, nibble >>>= NIBBLE_BITS) {
      const n = nibble & NIBBLE_MASK;
      if (n === PLANE_ZERO || n === PLANE_ONES || n === PLANE_SKIP)
        nloaded = u16(nloaded - 1);
    }
    if (!bytes)
      return 0;
    // the stored planes (AllocMem(MEMF_CHIP | MEMF_CLEAR) in the original)
    const loaded = [];
    for (i = 0; i < nloaded; i++) loaded.push({buf: new Uint8Array(bytes), off: 0});
    if (nloaded && bytes && (info.header.w > 1 || info.header.h > 1) && body_size > 1)
      C.unpack_planes(packed, {Planes: loaded.concat([0, 0, 0, 0, 0, 0, 0, 0]).slice(0, 8)},
        bpr, u16(rows - 1), Events, nloaded, bytes);
    // destination plane i: the next stored plane, NULL or -1
    const W = bpr * 8, bm = E.gfx.bitmap(W, rows, depth || 5), pix = bm.pix;
    let next = 0;
    for (i = 0, nibble = map; i < 8; i++, nibble >>>= NIBBLE_BITS) {
      const n = nibble & NIBBLE_MASK, bit = 1 << i;
      if (n === PLANE_SKIP || n === PLANE_ZERO)
        continue;
      if (n === PLANE_ONES) {
        for (let p = 0; p < pix.length; p++) pix[p] |= bit;
        continue;
      }
      const pl = loaded[next++];
      if (!pl) continue;
      const b = pl.buf;
      for (let y = 0, p = 0; y < rows; y++)
        for (let xb = 0; xb < bpr; xb++) {
          const v = b[y * bpr + xb];
          for (let k = 0; k < 8; k++, p++)
            if (v & (0x80 >> k)) pix[p] |= bit;
        }
    }
    Object.assign(bm, {BytesPerRow: bpr, Rows: rows, Flags: 0, Depth: depth, pad: 1, mask: 0});
    info.bitmap = bm;
    return bytes;
  }

  // $1EC42
  async function ReadSmash(name, info, from_stream){
    let fh, body_size, packed, nibble, b;
    fillInfo(info);
    fh = 0;
    if (from_stream)
      fh = STREAM_HANDLE;
    else if (await OpenStoreSmash(name))   // port: the store holds it
      fh = STORE_HANDLE;
    else
      fh = await C.arc_open(name, MODE_OLDFILE);
    if (fh === STORE_HANDLE || (fh === STREAM_HANDLE && G.LZWBuff && G.LZWBuff.store))
      return await ReadStoreSmash(info, fh);
    InitFailed: {
      if (!fh)
        break InitFailed;
      if (fh !== STREAM_HANDLE) {
        await C.OpenLZWBuff(fh);
        await C.arc_close(fh);
      }
      b = {buf: new Uint8Array(4), off: 0};
      await C.ReadLZWBuff(b, 4);
      nibble = be32(b.buf, 0);
      if (u32(G.SmashVersion + SMASH_ID) !== nibble)
        return NOT_SMASH;          // (any open stream is left as it is)
      // the header goes to the global SmashHdr, then into *info
      b = {buf: new Uint8Array(SMASHHEADER_SIZE), off: 0};
      await C.ReadLZWBuff(b, SMASHHEADER_SIZE);
      const h = b.buf;
      G.SmashHdr = Object.assign(G.SmashHdr || {}, {
        body_size: be32(h, 0), w: s16(be16(h, 4)), h: s16(be16(h, 6)),
        grabx: s16(be16(h, 8)), graby: s16(be16(h, 10)), depth: s8(h[12]),
        masking: s8(h[13]), transparentColor: s16(be16(h, 14)),
        SrcDstMap: be32(h, 16), flags: be16(h, 20)});
      const SmashHdr = G.SmashHdr;
      let Events;
      body_size = SmashHdr.body_size;
      info.header.w = u16(SmashHdr.w);
      info.header.h = u16(SmashHdr.h);
      info.grabx = SmashHdr.grabx;
      info.graby = SmashHdr.graby;
      info.header.masking = u8(SmashHdr.masking);
      info.header.transparentColor = u16(SmashHdr.transparentColor);
      Events = SmashHdr.flags;
      info.SrcDstMap = SmashHdr.SrcDstMap;
      if (Events & SMASH_COLOURS) {
        info.colors = {buf: new Uint8Array(COLORS_SIZE), off: 0};
        Events &= SMASH_PACKING;
        await C.ReadLZWBuff(info.colors, MAXCOL * 3);
        await C.ReadLZWBuff(padd(info.colors, MAXCOL * 3), MAXNCYCS * CRANGE_SIZE);
        G.SmashHasColors = 1;
        colorsToEngine(info);
      } else
        G.SmashHasColors = 0;
      packed = padd(G.LZWBuff, 0);   // the body follows at the read pointer
      const ok = buildBitmap(info, packed, SmashHdr.SrcDstMap, Events, body_size, u8(SmashHdr.depth));
      if (!ok)
        break InitFailed;
      if (fh !== STREAM_HANDLE)
        await C.CloseLZWBuff();
      else
        G.LZWBuff = padd(G.LZWBuff, body_size);   // on to the next picture
      return SMASH_OK;
    }
    // InitFailed:
    if (info.bitmap) info.bitmap.pad = 0;
    await C.CloseLZWBuff();
    return PIC_FAILED;
  }

  // Port helper: the picture at bytes[off] (unpacked Smash bytes) as ReadSmash
  // would read it from a stream. Returns {next, info} or null (not 'SMS').
  /* @sync */
  function SmashDecode(bytes, off = 0){
    const at = (n) => bytes[off + n] | 0;
    if (((at(0) << 24 | at(1) << 16 | at(2) << 8 | at(3)) >>> 0) !== u32(G.SmashVersion + SMASH_ID))
      return null;
    const h = bytes.subarray(off + 4, off + 4 + SMASHHEADER_SIZE);
    const info = {};
    fillInfo(info);
    const body_size = be32(h, 0);
    let Events = be16(h, 20);
    info.header.w = be16(h, 4);
    info.header.h = be16(h, 6);
    info.grabx = s16(be16(h, 8));
    info.graby = s16(be16(h, 10));
    info.header.masking = h[13];
    info.header.transparentColor = be16(h, 14);
    info.SrcDstMap = be32(h, 16);
    let p = off + 4 + SMASHHEADER_SIZE;
    if (Events & SMASH_COLOURS) {
      info.colors = {buf: bytes.slice(p, p + COLORS_SIZE), off: 0};
      Events &= SMASH_PACKING;
      p += COLORS_SIZE;
      colorsToEngine(info);
    }
    buildBitmap(info, {buf: bytes, off: p}, info.SrcDstMap, Events, body_size, h[12]);
    return {next: p + body_size, info};
  }

  // Port helper: the store path of arc_open + OpenLZWBuff + arc_close.
  // `name' resolves as arc_open resolves it: the first member of the open
  // archive that name_match matches (arc_find's walk of the directory),
  // else the file E.assets finds. When the store holds that file (as
  // pictures, or as a file of none), its pictures become the stream and 1
  // is returned; else 0 (no store, or a name not on the disks: the raw path).
  /* @sync */
  function OpenStoreSmash(name){
    const S = E.store && E.store.pictures;
    let path = null, pictures;
    if (!S || !E.assets || !name)
      return 0;
    if (G.arc_active)
      for (const m of E.assets.members(G.arc_name))
        if (C.name_match(m.name, name)) {
          path = E.assets.resolve(G.arc_name) + '/' + m.name;
          break;
        }
    if (!(pictures = S.file(path || E.assets.resolve(name))))
      return 0;
    G.LZWBuff = G.LZWData = {store: 1, pictures, next: 0};
    return 1;
  }

  // Port helper: the bitmap buildBitmap makes, from the store's decoded
  // pixels. Returns the stored-plane size (0: ReadSmash's InitFailed).
  function storeBitmap(info, pic, depth){
    let bpr, rows, bytes;
    bpr = info.header.w;
    rows = info.header.h;
    if (bpr & 7)
      bpr = u16(bpr + 8);
    if (bpr & 8)
      bpr = u16(bpr + 8);
    bpr >>= 3;
    bytes = u16(bpr * rows);
    if (!bytes)
      return 0;
    const bm = E.gfx.bitmap(bpr * 8, rows, depth || 5);
    bm.pix.set(pic.pix);
    Object.assign(bm, {BytesPerRow: bpr, Rows: rows, Flags: 0, Depth: depth, pad: 1, mask: 0});
    info.bitmap = bm;
    return bytes;
  }

  // Port helper: ReadSmash on the store's stream (OpenStoreSmash). The next
  // picture of the cursor leaves what reading its header, colour block and
  // body leaves; past the last one (or in a file of none) the magic check
  // fails as it does on the bytes.
  async function ReadStoreSmash(info, fh){
    const s = G.LZWBuff, pic = s.pictures[s.next];
    if (!pic)
      return NOT_SMASH;
    G.SmashHdr = Object.assign(G.SmashHdr || {}, pic.header);
    const SmashHdr = G.SmashHdr;
    let Events;
    info.header.w = u16(SmashHdr.w);
    info.header.h = u16(SmashHdr.h);
    info.grabx = SmashHdr.grabx;
    info.graby = SmashHdr.graby;
    info.header.masking = u8(SmashHdr.masking);
    info.header.transparentColor = u16(SmashHdr.transparentColor);
    Events = SmashHdr.flags;
    info.SrcDstMap = SmashHdr.SrcDstMap;
    if (Events & SMASH_COLOURS) {
      info.colors = {buf: pic.colors.slice(), off: 0};
      G.SmashHasColors = 1;
      colorsToEngine(info);
    } else
      G.SmashHasColors = 0;
    if (!storeBitmap(info, pic, u8(SmashHdr.depth))) {
      // InitFailed:
      await C.CloseLZWBuff();
      return PIC_FAILED;
    }
    if (fh !== STREAM_HANDLE)
      await C.CloseLZWBuff();
    else
      s.next++;                          // on to the next picture
    return SMASH_OK;
  }

  return { ReadSmash, SmashDecode, OpenStoreSmash };
});
