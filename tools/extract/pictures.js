// tools/extract/pictures.js: every Smash picture on the disks, for data/pictures.js (lib/store/pictures.js) and one
// 8-bit indexed PNG per picture under assets/pictures/. Each file and archive member is read the way the game reads a
// group (loadsmas.js's LoadGroup): OpenLZWBuff (lz.js), then picload.js's ReadSmash(0, info, 1) on the oracle until
// the data ends, so every picture is decoded by the game's own routines (ReadSmash, mvdisplay.js's unpack_planes).
// A member whose first read is NOT_SMASH (the game's own magic check) holds no picture: a MovE script, a tile map,
// a sample. The palette files (Desert1:OPEN/*.pal, Desert3:FIRE/BurnMe.pal, Desert3:BACKS1/B&W.pal) are Smash
// pictures of one or two pixels that carry a colour block, and are stored like the others.
//
// Per picture data/pictures.js holds the fields of struct SmashHeader as ReadSmash leaves them in G.SmashHdr, the
// colour block as 32 $0RGB words and 4 cycle ranges when the picture has one, and the path of its PNG. The PNG holds
// the decoded bitmap whole: BytesPerRow * 8 pixels wide (the padding pixels to the next 16-bit word are real: an
// OBF_NOMASK brush draws them), one colour index a pixel, every bit plane the plane map gave (stored, zero or ones).
// Its PLTE holds the picture's own colours, else those of the first picture of the same archive that has colours
// (named in shownWith), else DEFAULT_PALETTE; the game reads only the indices. The masks are not stored: the game
// computes them from the pixels (listmask.js's Masker).
import path from "node:path";
import { colourBlock } from "../../lib/store/pictures.js";

const MODE_OLDFILE = 1005;
const SMASH_OK = 1, NOT_SMASH = 0;
const SMASH_COLOURS = 0xFF00;
const MAXCOL = 32;

/** 32 steps of grey, for the PNG files of pictures with no palette to borrow. Not the game's colours. */
const DEFAULT_PALETTE = Array.from({ length: MAXCOL }, (_, i) => {
  const g = Math.round((i * 15) / (MAXCOL - 1));
  return (g << 8) | (g << 4) | g;
});

/**
 * Every picture of one file or member, read as the game reads a group: OpenLZWBuff on its own stream, then
 * ReadSmash(0, info, 1) while the stream has data. [] when the first read is NOT_SMASH.
 * @returns {Promise<{header: object, info: object}[]>}
 */
async function readPictures(game, p) {
  const { E, C, G } = game;
  const fh = E.assets.open(p, MODE_OLDFILE);
  if (!fh) throw new Error(`${p}: cannot open`);
  const keep = G.arc_length;
  G.arc_length = 0;                                 // not an archive member of NewDos: OpenLZWBuff takes its size
  await C.OpenLZWBuff(fh);
  G.arc_length = keep;
  E.assets.close(fh);
  const size = G.LZWDataSize, pics = [];
  while (G.LZWBuff.off - G.LZWData.off < size) {
    const info = {};
    const r = await C.ReadSmash(0, info, 1);
    if (r === NOT_SMASH && !pics.length) break;
    if (r !== SMASH_OK) throw new Error(`${p}: picture ${pics.length}: ReadSmash returned ${r}`);
    pics.push({ header: { ...G.SmashHdr }, info });
  }
  await C.CloseLZWBuff();
  return pics;
}

/** A path segment safe as a file name and a URL path (anything but letters, digits and ._!&- becomes _XX). */
const safe = (s) => s.replace(/[^A-Za-z0-9._!&-]/g, (c) => `_${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

/** Meaningful flat prefix for each archive name. */
const ARCHIVE_LABEL = {
  OPEN: "opening",
  ANI: "map_anim",
  UNDER: "ant_nest",
  BACKS: "background",
  BACKS1: "background2",
  PEOPLE: "character",
  HOSP: "hospital",
  CHICK: "chicken",
  WANI: "war_anim",
  BIGANT: "giant_ant",
  FIRE: "firefighting",
  FIGHT: "knife_fight",
};

/** "Desert3:WANI/ANTS" -> "pictures/war_anim_ANTS" (flat, meaningful filename) */
const assetBase = (p) => {
  const [disk, rest] = p.split(":");
  const parts = rest.split("/");
  if (parts.length > 1 && ARCHIVE_LABEL[parts[0]]) {
    parts[0] = ARCHIVE_LABEL[parts[0]];
  } else {
    parts.unshift(disk.toLowerCase());
  }
  return path.posix.join("pictures", parts.map(safe).join("_"));
};

export async function extract(ctx) {
  const game = ctx.oracle();
  const A = game.E.assets;
  if (!game.G.prefix_code) await game.C.AllocLZWTables();   // main() allocates the LZW tables; the oracle runs no main
  // every file and archive member with its pictures, in disk order
  const found = [];
  for (const p of Object.keys(ctx.raw.files)) {
    const members = A.members(p);
    const list = members.length ? members.map((m) => ({ path: `${p}/${m.name}`, archive: p })) : [{ path: p, archive: null }];
    for (const f of list) {
      const pics = await readPictures(game, f.path);
      if (pics.length) found.push({ ...f, pics });
    }
  }
  // the colours each archive's colourless pictures are shown with in their PNG
  const lender = new Map();
  for (const f of found) {
    if (f.archive && !lender.has(f.archive)) {
      const k = f.pics.findIndex((x) => x.header.flags & SMASH_COLOURS);
      if (k >= 0) lender.set(f.archive, { name: f.pics.length > 1 ? `${f.path}#${k}` : f.path, colours: [...f.pics[k].info.palette] });
    }
  }
  const PICTURES = {};
  let pictures = 0, coloured = 0, bytes = 0;
  for (const f of found) {
    const entries = f.pics.map(({ header, info }, k) => {
      const e = { ...header };
      let palette;
      if (header.flags & SMASH_COLOURS) {
        e.colours = [...info.palette];
        e.cycles = info.cycles.map((c) => ({ count: c.count, rate: c.rate, flags: c.flags, low: c.low, high: c.high }));
        const block = colourBlock(e.colours, e.cycles), raw = info.colors.buf.subarray(info.colors.off);
        if (block.some((v, i) => v !== raw[i])) throw new Error(`${f.path}#${k}: colour bytes with low nibbles set`);
        palette = e.colours;
        coloured++;
      } else {
        const l = f.archive && lender.get(f.archive);
        e.shownWith = l ? l.name : "DEFAULT_PALETTE";
        palette = l ? l.colours : DEFAULT_PALETTE;
      }
      const bm = info.bitmap;
      let top = 0;
      for (const v of bm.pix) if (v > top) top = v;
      let depth = Math.max(1, bm.Depth);              // the PLTE covers every index the bitmap uses
      while (depth < 8 && top >= 1 << depth) depth++;
      const rel = `${assetBase(f.path)}${f.pics.length > 1 ? `-${k}` : ""}.png`;
      e.png = ctx.emit.png(rel, { width: bm.w, height: bm.h, depth, indices: bm.pix },
        Array.from({ length: 1 << depth }, (_, i) => palette[i % MAXCOL]));
      bytes += bm.pix.length;
      pictures++;
      return e;
    });
    PICTURES[f.path] = entries.length > 1 ? entries : entries[0];
  }
  ctx.emit.module("pictures", { PICTURES, DEFAULT_PALETTE }, [
    "every Smash picture of the disks, by the path of its file or archive member",
    "(lib/store/pictures.js). A group of pictures is an array. Per picture: struct SmashHeader as ReadSmash leaves it",
    "in G.SmashHdr; colours (32 $0RGB words) and cycles (struct CRange: count, rate, flags, low, high) when it carries",
    "a colour block, else shownWith, the picture whose colours its PNG is shown with (or DEFAULT_PALETTE); png, its",
    "decoded bitmap as 8-bit colour indices.",
  ]);
  return `${found.length} files, ${pictures} pictures (${coloured} with colours), ${(bytes / 1048576).toFixed(1)} MB of pixels`;
}
