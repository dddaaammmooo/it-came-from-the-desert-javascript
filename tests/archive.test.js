'use strict';
// tests/archive.test.js - archive.js (NewDos) and lz.js (LZW) on every
// archive of the three disks, against tools/formats/newdos.py and lzw.py:
// for each archive, OpenNewDos; arc_count matches; for each member,
// arc_open finds it (by the name upper-cased, to exercise name_match),
// arc_length and the bytes read match newdos.py, and OpenLZWBuff gives
// lzw.py's unpacked bytes (or the member itself when not packed).
// Also the name_match folding quirks and arc_open falling back to Open.
const crypto = require('crypto');
const {load, py, tester} = require('./os.harness.js');
const t = tester('archive+lz');
const {C, G, os, E, run} = load(['src/rand.js', 'src/diskreq.js', 'src/archive.js', 'src/lz.js'], {files: true,
  before: run => run(`defineUnit('stubs', () => ({ReadJoystick(){}}))`)});

const md5 = u => crypto.createHash('md5').update(u).digest('hex');
const ARCS = {A: ['ANI', 'INSTS', 'OPEN', 'SCORES', 'UNDER'], B: ['BACKS', 'PEOPLE'],
              C: ['BACKS1', 'BIGANT', 'CHICK', 'FIGHT', 'FIRE', 'HOSP', 'WANI']};
const VOL = {A: 'Desert1', B: 'Desert2', C: 'Desert3'};
const list = JSON.parse(py(`
import json, hashlib, newdos, lzw
out = {}
for d, names in ${JSON.stringify(ARCS)}.items():
    for n in names:
        ms = []
        for name, blob in newdos.parse(open(f'original/files/{d}/{n}', 'rb').read()):
            un = lzw.unpack(blob) if lzw.is_packed(blob) else blob
            ms.append([name, len(blob), hashlib.md5(blob).hexdigest(), lzw.is_packed(blob), len(un), hashlib.md5(un).hexdigest()])
        out[d + n] = ms
print(json.dumps(out))`));

(async () => {
  await C.InitNewDos();
  await C.AllocLZWTables();
  let members = 0, packed = 0;
  for (const [d, names] of Object.entries(ARCS)) for (const n of names) {
    const arc = `${VOL[d]}:${n}`, ms = list[d + n];
    t.eq(await C.OpenNewDos(run(`cstr(${JSON.stringify(arc)})`)), 1, 'OpenNewDos ' + arc);
    t.eq(G.arc_count, ms.length, 'arc_count ' + arc);
    t.eq(await C.OpenNewDos(arc), 1, 'OpenNewDos again (no reopen)');
    for (const [name, len, sum, isLZ, ulen, usum] of ms) {
      members++;
      let fh = await C.arc_open(name.toUpperCase(), 1005);
      t.ok(fh && fh === G.arc_fh, `arc_open ${arc}:${name}`);
      t.eq(G.arc_length, len, `arc_length ${name}`);
      const m = run(`cbuf(${len})`);
      E.assets.read(fh, m, len);
      t.eq(md5(m.buf), sum, `member bytes ${arc}:${name}`);
      await C.arc_close(fh);
      // LZ: the loaders' sequence
      fh = await C.arc_open(name, 1005);
      await C.OpenLZWBuff(fh);
      await C.arc_close(fh);
      t.eq(G.LZWDataSize, ulen, `LZWDataSize ${name}`);
      t.eq(md5(G.LZWData.buf.subarray(G.LZWData.off, G.LZWData.off + ulen)), usum, `OpenLZWBuff ${arc}:${name}${isLZ ? ' (LZ)' : ''}`);
      t.ok(G.LZWBuff.buf === G.LZWData.buf && G.LZWBuff.off === G.LZWData.off, 'LZWBuff rewound');
      if (isLZ) packed++;
      // ReadLZWBuff walks the buffer
      const d4 = run('cbuf(4)');
      await C.ReadLZWBuff(d4, 4);
      t.eq(G.LZWBuff.off - G.LZWData.off, 4, 'ReadLZWBuff advances');
      t.eq(Array.from(d4.buf).join(), Array.from(G.LZWData.buf.slice(G.LZWData.off, G.LZWData.off + 4)).join(), 'ReadLZWBuff bytes');
      await C.CloseLZWBuff();
      t.eq(G.LZWData, 0, 'CloseLZWBuff');
    }
    t.eq(await C.arc_open('no such member', 1005), 0, 'not a member, not a file');
    t.eq(G.arc_length, 0, 'arc_length 0 when not found');
  }
  // a loose file while an archive is open goes to Open, arc_close really closes it
  const fh = await C.arc_open('Desert2:desert.dat', 1005);
  t.ok(fh && fh !== G.arc_fh, 'loose file through arc_open');
  await C.arc_close(fh);
  await C.FreeNewDos();
  t.eq(G.arc_active, 0, 'FreeNewDos'); t.eq(G.arc_dir, 0, 'FreeNewDos dir');
  t.eq(os.jstrOf(G.arc_name), '', 'arc_name cleared');
  // name_match quirks (archive.c comment)
  t.eq(C.name_match('Title', 'TITLE'), 1, 'case fold');
  t.eq(C.name_match('N', '.'), 1, "'.' matches 'N'");
  t.eq(C.name_match('n', '.'), 1, "'.' matches 'n'");
  t.eq(C.name_match('P', '0'), 1, "'0' matches 'P'");
  t.eq(C.name_match('DUDE', 'DUD'), 0, 'longer entry');
  t.eq(C.name_match('DUD', 'DUDE'), 0, 'shorter entry');
  t.eq(C.name_match('AB', 'AB '), 1, "entry's NUL matches ' '");
  console.log(`  ${members} members, ${packed} LZ-packed`);
  t.done();
})().catch(e => { console.log(e); process.exitCode = 1; });
