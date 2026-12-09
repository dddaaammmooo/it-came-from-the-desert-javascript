// src/scrollmap.js - port of src/c/scrollmap.c, the scrolling tile map
// shared by the maze and the hospital (CODE $1B62E-$1BA3E, JT_072-JT_077):
// tile sheet and tile offsets (LoadTiles), the .til map with its blank
// border (LoadTMap), freeing them (FreeTMap), the scroll state (InitScroll)
// and borrowing / giving back the screen bitmaps (TakeScreens,
// RestoreScreens). Mirrors the war game's WIO.C / WSCREENE.C set-up code.
//
// Owns no DATA or BSS. Nothing here runs per frame or in an interrupt.
// @sync: InitScroll, TakeScreens, RestoreScreens.
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - TileOffs and TMap were exec memory (AllocMem) of unsigned words; they
//   are Uint16Arrays now. Every offset keeps its C meaning: a TMap entry is
//   the byte offset of its tile's word in TileOffs (TileOffs[TMap[k] >> 1]),
//   StartTile a byte offset in TMap, a TileOffs value the byte offset of the
//   tile's top-left in one row-plane of the sheet (STMapW bytes a line), so
//   the tile's pixel (xx, yy) is sheet.pix[(off + yy * STMapW) * 8 + xx].
//   FreeMem of them is "drop the array" (nothing else to do).
// - The tile sheet: STPlanes held the sheet's five plane pointers; each
//   slot now holds the sheet itself, an indexed bitmap (C.LoadSmshPic), and
//   readers use STPlanes[0] (the one pass replaces the five plane passes).
// - The .til file is opened as before with arc_open (archive.js: the member
//   of the open NewDos archive, else a file) and read with E.assets.read
//   (Read): the four header words into refs, the map as bytes, big-endian
//   as on disk.
// - InitScroll wrote both bitplane modulos of the hospital copper list
//   ((map_width - 304) / 8 bytes skipped a line); a shown buffer is now a
//   bitmap of map_width pixels a line, so there is no modulo to set.
// - TakeScreens set OffBitMap/OnBitMap's BytesPerRow to ScrWidth, so the same
//   plane memory was read as shorter lines. The bitmaps keep their pixels and
//   are reshaped the same way: w = ScrWidth * 8, h = pixels / w (the indexed
//   pixels are laid out exactly like the bits were). DPlanes / DPlanes1 are
//   the drawn / shown bitmap (one object each instead of five planes).
// - STORE (docs/PORT.md): with E.store.tilemaps (data/tilemaps.js) LoadTMap
//   takes the header words and tile words from the stored map instead of
//   the file; the name is resolved as arc_open resolves it (storedPath). A
//   name with no stored map returns 0, as a failed open does. The file
//   path stays: it is the extractor's and verifier's oracle.
import { C, E, G, cdiv, defineUnit, ref, s16, u16, u32 } from "../runtime/core.js";

defineUnit('scrollmap', () => {
  const FULL_BYTES_PER_ROW = 42;
  const MODE_OLDFILE = 1005;
  const SXCOUNT_START = 15;

  const rd16 = (b, o) => (b[o] << 8) | b[o + 1];

  // a bitmap's pixels read as lines of bpr bytes (BytesPerRow = bpr)
  function reshape(bm, bpr){
    bm.BytesPerRow = bpr;
    bm.w = bpr * 8;
    bm.h = Math.floor(bm.pix.length / bm.w);
    bm.Rows = bm.h;
  }

  /* $1B62E LoadTiles (JT_072): load the tile sheet picture; rows tile rows
   * (depth planes, all of them now). Palette to OffCMap. Builds TileOffs
   * and sets up the tile blitter. cols is used uninitialised (0 here) if the
   * picture fails to load. */
  async function LoadTiles(name, rows, depth){
    let i, row, n, cols = 0;

    if ((G.TileBitMap = await C.LoadSmshPic(name, 0, G.OffCMap))){
      /* the sheet in every slot, as blitter.js reads it (STPlanes[0]) */
      for (i = 0; i < depth; i++)
        G.STPlanes[i] = G.TileBitMap;
      G.STMapW = G.TileBitMap.BytesPerRow || (G.TileBitMap.w >> 3);
      cols = u16(cdiv(G.STMapW, G.TileW));
      G.STMapH = rows;
    }
    G.TOLen = u32(cols * 2 * G.STMapH);
    G.TileOffs = new Uint16Array(G.TOLen >>> 1);         // AllocMem(TOLen, MEMF_PUBLIC | MEMF_CLEAR)
    n = 0;
    for (i = 0; i < cols; i++)
      for (row = 0; row < G.STMapH; row++)
        G.TileOffs[n++] = u16(row * G.TileH * G.STMapW + G.TileW * i);
    await C.InitBlitTile(G.TileW, G.TileH, G.STMapW);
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

  /* $1B732 LoadTMap (JT_073): load a .til map into TMap with a one-tile
   * BlankTile border; entries become (n - 1) * 2. Converts TMapW/TMapH/
   * TileW for the VBI and sets SYLimit. Returns 1, or 0 if the file is
   * not there. */
  async function LoadTMap(name){
    let fh, i, j, dst, src, buf, tile;
    const w = ref(0);
    /* STORE: the stored map in place of the file (see the header) */
    const store = E.store && E.store.tilemaps, map = store ? store.map(storedPath(name)) : null;

    if (store ? map : (fh = await C.arc_open(name, MODE_OLDFILE))){
      if (map){
        G.TileW = map.tileW; G.TileH = map.tileH; G.TMapW = map.width; G.TMapH = map.height;
      } else {
        E.assets.read(fh, w, 2); G.TileW = w.v;
        E.assets.read(fh, w, 2); G.TileH = w.v;
        E.assets.read(fh, w, 2); G.TMapW = w.v;
        E.assets.read(fh, w, 2); G.TMapH = w.v;
      }
      G.TMapLen = u32((G.TMapW + 2) * (G.TMapH + 2) * 2);
      G.TMap = new Uint16Array(G.TMapLen >>> 1);         // AllocMem(TMapLen, MEMF_PUBLIC | MEMF_CLEAR)
      if (map)
        tile = k => map.tiles[k];                       // the stored tile words
      else {
        buf = new Uint8Array(G.TMapLen);                // the scratch buffer, bytes as read
        E.assets.read(fh, buf, G.TMapW * G.TMapH * 2);
        await C.arc_close(fh);
        tile = k => rd16(buf, 2 * k);                   // the big-endian word buf[k]
      }
      dst = s16(G.TMapH + 3);
      src = 0;
      for (i = 0; i < G.TMapW; i++){
        for (j = 0; j < G.TMapH; j++){
          G.TMap[dst++] = tile(src);
          src++;
        }
        dst += 2;
      }
      /* FreeMem(buf, TMapLen) */
      G.TMapH = u16(G.TMapH + 2);
      G.TMapW = u16(G.TMapW + 2);
      for (i = 0; i < G.TMapLen >>> 1; i++){
        if (G.TMap[i])
          G.TMap[i] = u16((G.TMap[i] - 1) * 2);
        else
          G.TMap[i] = u16(G.BlankTile * 2);
      }
      G.TMapW = u16(G.TMapW - 1);
      G.TMapW = u16(G.TMapW * G.TileW);
      G.TileW = u16(G.TileW * 2);
      // unsigned 16-bit arithmetic, stored in an int
      G.SYLimit = s16(cdiv(u16(u16(G.TMapH * G.TileH) - G.map_height), G.ScrollYStep) + 1);
      return 1;
    }
    return 0;
  }

  /* $1B926 FreeTMap (JT_074): free TMap and TileOffs (FreeMem: the arrays
   * are simply dropped by whoever loads the next ones). */
  async function FreeTMap(){
  }

  /* $1B94A InitScroll (JT_075): reset the scroll state for a new map.
   * @sync */
  function InitScroll(){
    G.SetTMFlag = 0;
    G.SXCount = SXCOUNT_START;
    G.SYCount = 0;
    G.SYOff = 0;
    G.FlipFlag = 0;
    G.OldJDir = 1;
    G.TileBitMap = 0;
    G.ScrWidth = s16(cdiv(G.map_width, 8));
    G.ScrHeight = G.map_height;
    /* mod = (map_width - FETCH_PIXELS) / 8 into bpl1_mod, bpl2_mod: the
     * shown buffer's lines are map_width pixels (see the header) */
  }

  /* $1B9A4 TakeScreens (JT_076): borrow OnBitMap/OffBitMap as the double
   * buffer (DPlanes drawn, DPlanes1 shown), lines of ScrWidth bytes.
   * Returns 1. @sync */
  function TakeScreens(){
    G.OffBKup = G.OffBitMap;
    G.OnBKup = G.OnBitMap;
    /* for (i = 0; i < SCREEN_PLANES; i++) DPlanes1[i] = OnBitMap->Planes[i],
     * DPlanes[i] = OffBitMap->Planes[i] */
    G.DPlanes1 = G.OnBitMap;
    G.DPlanes = G.OffBitMap;
    reshape(G.OffBitMap, G.ScrWidth);
    reshape(G.OnBitMap, G.ScrWidth);
    return 1;
  }

  /* $1BA1A RestoreScreens (JT_077): the bitmaps back in their order, with
   * 42-byte (336-pixel) lines. @sync */
  function RestoreScreens(){
    G.OffBitMap = G.OffBKup;
    G.OnBitMap = G.OnBKup;
    reshape(G.OffBitMap, FULL_BYTES_PER_ROW);
    reshape(G.OnBitMap, FULL_BYTES_PER_ROW);
  }

  return { LoadTiles, LoadTMap, FreeTMap, InitScroll, TakeScreens, RestoreScreens };
});
