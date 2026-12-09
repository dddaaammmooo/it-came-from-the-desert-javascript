'use strict';
// node tests/pictures.store.test.js - the picture loaders on the store alone
// (game_harness raw: false, the browser's situation: no disk bytes at all)
// against the same loaders on the disk files with no store (store: false,
// the oracle): picload.js's ReadSmash by name and as a group stream,
// mvdisplay.js's read_iff through anims.js's AnimsLoadBrush (with Masker),
// loadsmas.js's LoadGroup, LoadSmshBrush and LoadSmshPic with its colour
// map, names resolved through the open archive (name_match), a palette
// file through palette.js, the return codes (NOT_SMASH for a file of no
// pictures and past the last picture of a group, PIC_FAILED for a name on
// no disk), then every picture of the store by name, as a stream and
// through LoadGroup. Needs npm run extract first.
require('./esm.js');
const harness = require('./game_harness.js');
const {tester} = require('./os.harness.js');
const t = tester('pictures.store');

const MODE_OLDFILE = 1005, SMASH_OK = 1, NOT_SMASH = 0, PIC_FAILED = 12345;
const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);
const json = v => JSON.stringify(v, (k, x) => ArrayBuffer.isView(x) ? Array.from(x) : x);

// what ReadSmash leaves, as plain values: return code, *info, G.SmashHdr, G.SmashHasColors
function result(g, r, info){
  const bm = info.bitmap;
  return json({r, header: info.header, grabx: info.grabx, graby: info.graby, SrcDstMap: info.SrcDstMap,
    colors: info.colors ? info.colors.buf.subarray(info.colors.off, info.colors.off + 128) : info.colors,
    palette: info.palette, cycles: info.cycles,
    bitmap: bm && {w: bm.w, h: bm.h, depth: bm.depth, BytesPerRow: bm.BytesPerRow, Rows: bm.Rows, Flags: bm.Flags,
      Depth: bm.Depth, pad: bm.pad, mask: bm.mask, pix: bm.pix},
    SmashHdr: r === SMASH_OK ? g.G.SmashHdr : null, SmashHasColors: r === SMASH_OK ? g.G.SmashHasColors : null});
}
async function readSmash(g, name, fromStream){
  const info = {};
  const r = await g.C.ReadSmash(name, info, fromStream);
  return result(g, r, info);
}
// a loadsmas.js shape (NewBMap) as plain values
const shape = s => s ? json({w: s.w, h: s.h, BytesPerRow: s.BytesPerRow, Rows: s.Rows, Flags: s.Flags, Depth: s.Depth,
  map: s.Planes[6], pix: s.pix, mask: s.mask}) : json(s);
// make `name' the open archive: OpenNewDos on the disk files; in store mode the state it leaves
// (archive.js's OpenNewDos still reads the archive's directory from the disk bytes)
async function openArchive(g, name){
  if (g.E.store) { g.os.strcpy(g.G.arc_name, name); g.G.arc_active = 1; }
  else await g.C.OpenNewDos(name);
}
async function closeArchive(g){
  if (g.E.store) { g.G.arc_name.buf.fill(0); g.G.arc_active = 0; }
  else await g.C.FreeNewDos();
}

(async () => {
  const S = harness({main: false, mouse: false, raw: false});
  const O = harness({main: false, mouse: false, store: false});
  S.os = S.run('os'); O.os = O.run('os');
  if (!(S.E.store && S.E.store.pictures)) { console.log('pictures.store: no pictures in the store: run npm run extract'); process.exit(1); }
  await O.C.AllocLZWTables();             // main() allocates them; neither game runs main
  await S.C.AllocLZWTables();
  const both = async f => [await f(S), await f(O)];

  // no disk bytes in store mode: a raw read of a picture file stops
  let threw = false;
  try { S.E.assets.data('Desert3:WANI/ANTS'); } catch (e) { threw = /in the store/.test(e.message); }
  t.ok(threw, 'store mode has no raw bytes of a picture file');

  // ReadSmash by full name, a picture with a colour block and one without
  for (const p of ['Desert3:CHICK/dash', 'Desert3:FIGHT/Bar1.win', 'Desert1:OPEN/OII?.win']) {
    const [s, o] = await both(g => readSmash(g, p, 0));
    t.ok(JSON.parse(o).r === SMASH_OK && s === o, `ReadSmash ${p}`);
  }

  // names through the open archive, as the scenes give them (name_match ignores case)
  await openArchive(S, 'Desert3:FIGHT'); await openArchive(O, 'Desert3:FIGHT');
  {
    const [s, o] = await both(g => readSmash(g, 'bar1.WIN', 0));
    t.ok(JSON.parse(o).r === SMASH_OK && s === o, 'ReadSmash of a member of the open archive');
    // read_iff through AnimsLoadBrush: the brush's info and Masker's mask
    const [bs, bo] = await both(async g => {
      const brush = await g.C.NewBrush('Bar1.win');
      const ok = await g.C.AnimsLoadBrush(brush);
      return json({ok, info: result(g, ok, brush.Info), mask: brush.Info.bitmap.mask});
    });
    t.ok(bs === bo, 'AnimsLoadBrush (read_iff, Masker)');
    const [ms, mo] = await both(async g => g.C.AnimsLoadBrush(await g.C.NewBrush('GlowRockSml.win')));
    t.ok(ms === 0 && mo === 0, 'AnimsLoadBrush of a picture on no disk fails');
  }
  await closeArchive(S); await closeArchive(O);

  // LoadGroup, LoadSmshBrush and LoadSmshPic in their scenes' archives
  await openArchive(S, 'Desert1:UNDER'); await openArchive(O, 'Desert1:UNDER');
  {
    const [s, o] = await both(async g => { const a = []; await g.C.LoadGroup('UANT', 41, a); return a.map(shape).join(); });
    t.ok(s === o && s.length > 0, 'LoadGroup UANT (41 shapes with masks)');
    await S.C.FreePics(); await O.C.FreePics();
  }
  await closeArchive(S); await closeArchive(O);
  await openArchive(S, 'Desert3:WANI'); await openArchive(O, 'Desert3:WANI');
  {
    const [s, o] = await both(async g => shape(await g.C.LoadSmshBrush('RBAR')));
    t.ok(s === o && s !== 'null', 'LoadSmshBrush RBAR');
    const [n, m] = await both(async g => json(await g.C.LoadSmshBrush('NoSuchBrush')));
    t.ok(n === '0' && m === '0', 'LoadSmshBrush of a name on no disk returns 0');
    await S.C.FreePics(); await O.C.FreePics();
  }
  await closeArchive(S); await closeArchive(O);
  await openArchive(S, 'Desert3:CHICK'); await openArchive(O, 'Desert3:CHICK');
  {
    const [s, o] = await both(async g => {
      const map = new Uint16Array(32);
      const bm = await g.C.LoadSmshPic('dash', 0, map);
      return json({bm: shape(bm), map, colours: g.G.SmashHasColors});
    });
    t.ok(s === o, 'LoadSmshPic dash with its colour map');
    await S.C.FreePics(); await O.C.FreePics();
  }
  await closeArchive(S); await closeArchive(O);

  // a palette file: its colours and cycle ranges through palette.js
  {
    const [s, o] = await both(async g => {
      const info = {};
      const r = await g.C.ReadSmash('Desert3:FIRE/BurnMe.pal', info, 0);
      const rgb = new Uint16Array(32);
      g.C.IFFCMapToColorMap(info.colors, rgb);
      g.C.LoadCRanges(info);
      return json({r, rgb, ranges: g.G.CRanges});
    });
    t.ok(s === o && JSON.parse(o).r === SMASH_OK, 'palette file: IFFCMapToColorMap and LoadCRanges');
  }

  // return codes: a file of no pictures, a name on no disk, the read past a group
  {
    const [s, o] = await both(g => readSmash(g, 'Desert2:BACKS/!B01', 0));
    t.ok(JSON.parse(o).r === NOT_SMASH && s === o, 'a MovE script reads as NOT_SMASH');
    const [s2, o2] = await both(async g => (await readSmash(g, 'Desert3:WANI/NoSuchPicture.win', 0)) + !!g.G.LZWData);
    t.ok(o2.startsWith(`{"r":${PIC_FAILED},`) && o2.endsWith('false') && s2 === o2, 'a name on no disk fails with PIC_FAILED, the buffer closed');
  }

  // every picture of the store: by name, as a group stream (and the read past its end), through LoadGroup
  let n = 0, files = 0, bad = [];
  for (const p of S.E.store.pictures.names) {
    files++;
    const count = S.E.store.pictures.file(p).length;
    const [s, o] = await both(g => readSmash(g, p, 0));
    if (s !== o) bad.push(`${p} by name`);
    S.C.OpenStoreSmash(p);
    const fh = await O.C.arc_open(p, MODE_OLDFILE);
    await O.C.OpenLZWBuff(fh);
    await O.C.arc_close(fh);
    for (let k = 0; k <= count; k++) {
      const s1 = await readSmash(S, 0, 1), o1 = await readSmash(O, 0, 1);
      if (s1 !== o1) bad.push(`${p}#${k} stream`);
      if (k === count && JSON.parse(o1).r !== NOT_SMASH) bad.push(`${p} past the end`);
      if (k < count) n++;
    }
    await S.C.CloseLZWBuff(); await O.C.CloseLZWBuff();
    const [gs, go] = await both(async g => { const a = []; await g.C.LoadGroup(p, count, a); await g.C.FreePics(); return a.map(shape).join(); });
    if (gs !== go) bad.push(`${p} LoadGroup`);
  }
  for (const b of bad.slice(0, 10)) console.log('  differs:', b);
  t.ok(bad.length === 0 && n > 1000, `every picture of the store (${files} files, ${n} pictures) as on the disks`);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
