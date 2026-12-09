'use strict';
// node tests/picload.test.js - ReadSmash (picload.js, with mvdisplay.js's
// unpack_planes at load) on every Smash picture of the original disks, in
// file and group-stream mode, and SmashDecode on the same bytes: header,
// colour block, palette, the indexed pixels (bits below the depth against
// tools/formats/smash.py, bits above it against the plane map), and
// Masker's mask (listmask.js) against smash.py's transparency rule.
const {load, expect, check, done} = require('./move_harness');
const X = load();
const {G, C, files} = X;
const b64 = s => Buffer.from(s, 'base64');
const eq = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

function checkInfo(info, e, lab){
  const bm = info.bitmap;
  check(info.header.w === e.w && info.header.h === e.h && info.grabx === e.grabx &&
    info.graby === e.graby && bm.Depth === e.depth && info.header.masking === e.masking &&
    info.header.transparentColor === e.tc && info.SrcDstMap === e.map, `${lab} header`);
  check(e.colors === null ? info.colors === 0 && info.palette === null
    : eq(info.colors.buf.subarray(info.colors.off, info.colors.off + 128), b64(e.colors)) &&
      info.palette[1] === (((b64(e.colors)[3] >> 4) << 8) | ((b64(e.colors)[4] >> 4) << 4) | (b64(e.colors)[5] >> 4)), `${lab} colours`);
  const px = b64(e.pixels), lo = (1 << e.depth) - 1;
  let hi = 0;                       // bits >= depth: 1 where the map says PLANE_ONES
  for (let i = e.depth; i < 8; i++) if (((e.map >>> (4 * i)) & 15) === 13) hi |= 1 << i;
  let ok = bm.w === ((e.w + 15) >> 4) * 16 && bm.h === e.h && bm.pix.length === px.length;
  for (let i = 0; ok && i < px.length; i++) ok = (bm.pix[i] & lo) === px[i] && (bm.pix[i] & ~lo & 0xFF) === hi;
  check(ok, `${lab} pixels`);
}

(async () => {
  let npics = 0, nfiles = 0;
  for (const arc of expect('list')) {
    for (const m of expect('archive', arc)) {
      if (m.kind !== 'smash') continue;
      nfiles++;
      files.clear();
      const data = b64(m.data);
      files.set(m.name, data);
      const label = arc.split('/').slice(-2).join('/') + ':' + m.name;
      const group = m.pictures.length > 1;
      if (group) await C.OpenLZWBuff(await C.arc_open(m.name));
      let off = 0;
      for (let k = 0; k < m.pictures.length; k++) {
        const e = m.pictures[k], lab = `${label}#${k}`;
        const info = {};
        const r = await C.ReadSmash(group ? 0 : m.name, info, group ? 1 : 0);
        check(r === 1, `${lab} ReadSmash returned ${r}`);
        if (r !== 1) continue;
        npics++;
        checkInfo(info, e, lab);
        const mask = await C.Masker(info.bitmap, info.header.transparentColor, info.header.w);
        const em = b64(e.mask), bpr = info.bitmap.BytesPerRow;
        let ok = mask.length === bpr * 8 * e.h;
        for (let i = 0; ok && i < mask.length; i++) {
          const y = Math.floor(i / (bpr * 8)), x = i % (bpr * 8);
          ok = mask[i] === ((em[y * bpr + (x >> 3)] >> (7 - (x & 7))) & 1);
        }
        check(ok, `${lab} mask`);
        // the same picture through the port helper
        const d = C.SmashDecode(data, off);
        check(d && eq(d.info.bitmap.pix, info.bitmap.pix), `${lab} SmashDecode`);
        off = d ? d.next : off;
      }
      check(off === data.length, `${label} SmashDecode end`);
      if (group) await C.CloseLZWBuff();
    }
  }
  console.log(`${nfiles} picture files, ${npics} pictures`);
  done('picload');
})();
