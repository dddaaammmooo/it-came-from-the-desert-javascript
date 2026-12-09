// tools/verify/pictures.js: every picture of the store read by the game in store mode (a headless game with no raw
// files, as in the browser) against the oracle's read of the disk bytes (tools/oracle.js), through the game's own
// loaders: ReadSmash of each file (its first picture), ReadSmash on each file's group stream (every picture, then the
// NOT_SMASH past the last), and loadsmas.js's LoadGroup (the shapes, with Masker's masks). Equal means the same
// return code, info header, grabx and graby, SrcDstMap, colour block, palette and cycle ranges, bitmap (its fields
// and every pixel), G.SmashHdr and G.SmashHasColors. Every other name on the disks must read as no picture
// (NOT_SMASH) both ways, a name on no disk must fail (PIC_FAILED), and every picture file of the disks must be in
// the store.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("../../tests/esm.js");
const harness = require("../../tests/game_harness.js");

const MODE_OLDFILE = 1005;
const SMASH_OK = 1, NOT_SMASH = 0, PIC_FAILED = 12345;

/** The values of two arrays (of any realm) are the same. */
const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);
const block = (c) => (c ? Array.from(c.buf.subarray(c.off, c.off + 128)) : null);

/** The fields of two ILBM_info results that differ. */
function infoDiff(a, b) {
  const d = [];
  for (const k of ["w", "h", "masking", "transparentColor"]) if (a.header[k] !== b.header[k]) d.push(`header.${k}`);
  for (const k of ["grabx", "graby", "SrcDstMap"]) if (a[k] !== b[k]) d.push(k);
  if (JSON.stringify(block(a.colors)) !== JSON.stringify(block(b.colors))) d.push("colors");
  if (JSON.stringify(a.palette && Array.from(a.palette)) !== JSON.stringify(b.palette && Array.from(b.palette))) d.push("palette");
  if (JSON.stringify(a.cycles) !== JSON.stringify(b.cycles)) d.push("cycles");
  const x = a.bitmap, y = b.bitmap;
  if (!x !== !y) d.push("bitmap");
  else if (x) {
    for (const k of ["w", "h", "depth", "BytesPerRow", "Rows", "Flags", "Depth", "pad", "mask"]) if (x[k] !== y[k]) d.push(`bitmap.${k}`);
    if (!same(x.pix, y.pix)) d.push("bitmap.pix");
  }
  return d;
}

/** The fields of two shapes (loadsmas.js NewBMap) that differ. */
function shapeDiff(a, b) {
  if (!a || !b) return a === b ? [] : ["shape"];
  const d = [];
  for (const k of ["w", "h", "depth", "BytesPerRow", "Rows", "Flags", "Depth"]) if (a[k] !== b[k]) d.push(k);
  if (a.Planes[6] !== b.Planes[6]) d.push("Planes[6]");
  if (!same(a.pix, b.pix)) d.push("pix");
  if (!a.mask !== !b.mask || (a.mask && !same(a.mask, b.mask))) d.push("mask");
  return d;
}

/** What one ReadSmash call left: its return code, *info, G.SmashHdr and G.SmashHasColors. */
async function read(g, name, fromStream) {
  const info = {};
  const r = await g.C.ReadSmash(name, info, fromStream);
  return { r, info, hdr: { ...g.G.SmashHdr }, colours: g.G.SmashHasColors };
}

/** The differences between the store game's and the oracle's results of one read. */
function readDiff(s, o) {
  if (s.r !== o.r) return [`returned ${s.r}, oracle ${o.r}`];
  if (o.r !== SMASH_OK) return [];
  const d = infoDiff(s.info, o.info);
  for (const k of Object.keys(o.hdr)) if (s.hdr[k] !== o.hdr[k]) d.push(`SmashHdr.${k}`);
  if (s.colours !== o.colours) d.push("SmashHasColors");
  return d;
}

export async function verify(ctx) {
  const failures = [];
  const oracle = ctx.oracle();
  if (!oracle.G.prefix_code) await oracle.C.AllocLZWTables();   // main() allocates them; the oracle runs no main
  const store = harness({ main: false, mouse: false, raw: false });
  store.E.store = ctx.store;                 // the store under test, as tools/verify.js built it
  const fail = (what, d) => { if (d.length) failures.push(`${what}: ${d.join(", ")}`); };
  // names resolve on their own, not through an archive another kind left open on the oracle
  const keep = { active: oracle.G.arc_active, length: oracle.G.arc_length };
  oracle.G.arc_active = 0;
  oracle.G.arc_length = 0;
  let checked = 0;
  try {
    for (const p of ctx.store.pictures.names) {
      const n = ctx.store.pictures.file(p).length;
      checked += n;
      // one picture by name, as read_iff and LoadSmshPic read it
      fail(`${p} ReadSmash`, readDiff(await read(store, p, 0), await read(oracle, p, 0)));
      // the whole group as a stream, and the read past its end
      if (!store.C.OpenStoreSmash(p)) { failures.push(`${p}: not opened from the store`); continue; }
      const fh = await oracle.C.arc_open(p, MODE_OLDFILE);
      await oracle.C.OpenLZWBuff(fh);
      await oracle.C.arc_close(fh);
      for (let k = 0; k <= n; k++) {
        const s = await read(store, 0, 1), o = await read(oracle, 0, 1);
        fail(`${p}#${k} stream`, readDiff(s, o));
        if (k === n && o.r !== NOT_SMASH) failures.push(`${p}: the oracle reads a picture past the store's ${n}`);
      }
      await store.C.CloseLZWBuff();
      await oracle.C.CloseLZWBuff();
      // LoadGroup: the shapes with their masks
      const sp = [], op = [];
      await store.C.LoadGroup(p, n, sp);
      await oracle.C.LoadGroup(p, n, op);
      for (let k = 0; k < n; k++) fail(`${p}#${k} LoadGroup`, shapeDiff(sp[k], op[k]));
      await store.C.FreePics();
      await oracle.C.FreePics();
    }
    // every other name on the disks holds no picture, both ways; a name on no disk fails both ways
    const pictures = new Set(ctx.store.pictures.names);
    const names = [];
    for (const p of ctx.store.disk.names) for (const m of [null, ...(ctx.store.disk.entry(p).members || [])]) names.push(m ? `${p}/${m.name}` : p);
    for (const p of names.filter((q) => !pictures.has(q)).concat(["Desert3:WANI/NoSuchPicture.win"])) {
      const s = await read(store, p, 0), o = await read(oracle, p, 0);
      checked++;
      fail(`${p} (no picture)`, readDiff(s, o));
      if (o.r !== NOT_SMASH && o.r !== PIC_FAILED) failures.push(`${p}: the oracle reads a picture the store lacks`);
    }
    // every picture file of the disks is in the store (the magic of the game's check)
    const A = oracle.E.assets;
    for (const p of Object.keys(ctx.raw.files)) {
      const ms = A.members(p);
      for (const q of ms.length ? ms.map((m) => `${p}/${m.name}`) : [p]) {
        const d = A.data(q);
        if (d && d.length >= 4 && d[0] === 0x53 && d[1] === 0x4d && d[2] === 0x53 && d[3] === 0 && !pictures.has(q))
          failures.push(`${q}: a picture file the store lacks`);
      }
    }
  } finally {
    oracle.G.arc_active = keep.active;
    oracle.G.arc_length = keep.length;
  }
  return { checked, failures };
}
