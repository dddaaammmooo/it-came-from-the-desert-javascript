// src/loadsmas.js - port of src/c/loadsmas.c (CODE $16978-$16C5C), Cinemaware's
// LOADSMAS.C: the generic Smash picture loader of the action scenes.
// SetBMapInfo turns a ReadSmash result into a shape (a NewBMap: a BitMap
// with Planes[6] = SrcDstMap, Planes[7] = mask, Flags = width, linked on
// CurrBMap); LoadSmshPic (no mask, optional palette), UnSmshPic,
// LoadSmshBMap (with Masker's mask), LoadSmshBrush (one-picture file),
// FreePics (free the whole list), SetColorMap, LoadGroup (a group file).
//
// Owns DATA D_24E0A (CurrBMap = 0) and BSS D_2AD9A-D_2ADA9 (TransColor,
// PicWidth, BrushPSize, TBMap, TColMask).
//
// @sync: SetColorMap.
//
// ENGINE.md v2: a shape (NewBMap) is an indexed bitmap {w, h, pix, mask}
// with the BitMap fields the game reads (BytesPerRow, Rows, Flags = width,
// Depth, Planes[6] = SrcDstMap, Planes[7] = the mask) and LastBMap; the
// BitMap and the NewBMap are the same object, as in C where
// &smshBM->BMap == smshBM. The pixels come from ReadSmash (picload.c), which
// decodes the Smash planes once at load (the SrcDstMap's ZERO / ONES planes
// applied); "taking over the planes" is taking over that bitmap. Masker
// (listmask.c) gives the mask as a Uint8Array (1 = opaque). FreePics drops
// the list (free_planes / FreeMem have nothing to free natively but are
// still called in the C's order where they exist). ReadSmash fills a plain object laid
// out like struct ILBM_info. The C's "return by falling off the end with
// D0 still 0" becomes an explicit `return 0`.
//
// Store path (standalone port): LoadSmshBrush and LoadGroup open a file
// that E.store holds with picload.js's OpenStoreSmash (its pictures become
// the stream UnSmshPic reads) instead of arc_open + OpenLZWBuff; the
// pictures LoadSmshPic and UnSmshPic read come through ReadSmash's own
// store path.
import { C, G, defineUnit, u16, u8 } from "../runtime/core.js";

defineUnit('loadsmas', () => {
  const MODE_OLDFILE = 1005, SMASH_FAILED = 12345;
  const STORE_STREAM = 1;                  // port: a file opened from E.store (no handle)
  const MAP_PLANE = 6, MASK_PLANE = 7, CMAP_BYTES = 32 * 3;
  const NEWBMAP_SIZE = 32;                 // sizeof(struct NewBMap)

  G.CurrBMap = 0;
  G.TransColor = 0; G.PicWidth = 0; G.BrushPSize = 0; G.TBMap = 0; G.TColMask = 0;

  // $16978
  async function SetBMapInfo(info){
    let smshBM;
    // AllocMem(sizeof(struct NewBMap), MEMF_PUBLIC|MEMF_CLEAR): a cleared object
    smshBM = { w: 0, h: 0, pix: null, mask: null, BytesPerRow: 0, Rows: 0, Flags: 0, Depth: 0, pad: 0,
      Planes: [0, 0, 0, 0, 0, 0, 0, 0], LastBMap: 0, BMap: null };
    smshBM.BMap = smshBM;
    smshBM.LastBMap = G.CurrBMap;
    G.CurrBMap = smshBM;
    G.PicWidth = info.header.w;
    G.CurrBMap.BytesPerRow = info.bitmap.BytesPerRow;
    G.CurrBMap.Rows = info.bitmap.Rows;
    G.CurrBMap.Flags = u8(G.PicWidth);
    G.CurrBMap.Depth = info.bitmap.Depth;
    G.TransColor = info.header.transparentColor;
    // for (i = 0; i < Depth; i++) Planes[i] = info->bitmap.Planes[i]: the
    // planes are taken over, i.e. the decoded pixels (bit i = plane i)
    G.CurrBMap.w = info.bitmap.w; G.CurrBMap.h = info.bitmap.h;
    G.CurrBMap.depth = info.bitmap.depth; G.CurrBMap.pix = info.bitmap.pix;
    G.CurrBMap.mask = info.bitmap.mask || null;
    G.CurrBMap.Planes[MAP_PLANE] = info.SrcDstMap >>> 0;
    return G.CurrBMap;
  }

  // $16A40
  async function LoadSmshPic(filename, vp, colorMap){
    const info = {};
    let success;
    if ((success = await C.ReadSmash(filename, info, 0))){
      if (success === SMASH_FAILED)
        return 0;
      if (colorMap)
        SetColorMap(info.colors, colorMap);     // info.colors->cmap: bytes 0-95 of the Colors Mem
      return await SetBMapInfo(info);
    }
    return 0;
  }

  // $16A8C
  async function UnSmshPic(){
    const info = {};
    let success;
    if ((success = await C.ReadSmash(0, info, 1))){
      if (success === SMASH_FAILED)
        return 0;
      return await SetBMapInfo(info);
    }
    return 0;
  }

  // $16AC4
  async function LoadSmshBMap(){
    G.TBMap = await UnSmshPic();
    G.TBMap.Planes[MASK_PLANE] = await C.Masker(G.TBMap, G.TransColor, G.PicWidth);
    G.TBMap.mask = G.TBMap.Planes[MASK_PLANE];
    return G.TBMap;
  }

  // $16AF2
  async function LoadSmshBrush(filename){
    let fh, bmap;
    if (await C.OpenStoreSmash(filename))     // port: the store's pictures are the stream (picload.js)
      fh = STORE_STREAM;
    else if ((fh = await C.arc_open(filename, MODE_OLDFILE))){
      await C.OpenLZWBuff(fh);
      await C.arc_close(fh);
    }
    if (fh){
      bmap = await LoadSmshBMap();
      await C.CloseLZWBuff();
      return bmap;
    }
    return 0;
  }

  // $16B34
  async function FreePics(){
    let tempnbmap;
    while (G.CurrBMap){
      G.CurrBMap.Planes[MAP_PLANE] = 0;
      await C.free_planes(G.CurrBMap);
      tempnbmap = G.CurrBMap;
      G.CurrBMap = G.CurrBMap.LastBMap;
      void tempnbmap;                  // FreeMem(tempnbmap, sizeof(struct NewBMap)): GC
    }
    G.CurrBMap = 0;
  }

  // byte i of the colour block (a {buf, off} pointer or a Uint8Array)
  const cb = (p, i) => (p.buf ? p.buf[p.off + i] : p[i]) | 0;

  // $16B78 /* @sync */  cmap: a byte pointer to 96 bytes (R, G, B); colorMap: 32 words (OffCMap ...)
  function SetColorMap(cmap, colorMap){
    let i, j, color;
    color = 0; j = 0; i = 0;
    while (i < CMAP_BYTES){
      color = u16(cb(cmap, i++) << 4);
      color |= cb(cmap, i++);
      color |= cb(cmap, i++) >> 4;
      colorMap[j++] = color;
    }
  }

  // $16C00  ptrs: an array the shapes are stored into
  async function LoadGroup(filename, num, ptrs){
    let fh, i;
    if (await C.OpenStoreSmash(filename))     // port: the store's pictures are the stream (picload.js)
      fh = STORE_STREAM;
    else if ((fh = await C.arc_open(filename, MODE_OLDFILE))){
      await C.OpenLZWBuff(fh);
      await C.arc_close(fh);
    }
    if (fh){
      for (i = 0; i < num; i++)
        ptrs[i] = await LoadSmshBMap();
      await C.CloseLZWBuff();
    }
  }

  void NEWBMAP_SIZE;
  return { SetBMapInfo, LoadSmshPic, UnSmshPic, LoadSmshBMap, LoadSmshBrush,
    FreePics, SetColorMap, LoadGroup };
});
