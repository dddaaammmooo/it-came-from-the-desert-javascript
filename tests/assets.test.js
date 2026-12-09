'use strict';
// tests/assets.test.js - runtime/engine/assets.js and os/clib.js:
//   names (volumes, assigns, case, cwd, '/', archive members), file/data
//   against the disk files and tools/formats (newdos.py members, lzw.py
//   unpacking of every packed file), sample() against svx.py, streams
//   (read into pointers/refs, seek), saves in localStorage, clib.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const {load, py, tester, ROOT} = require('./os.harness.js');
const t = tester('assets+clib');
const store = {data: {}, getItem(k){ return k in this.data ? this.data[k] : null; }, setItem(k, v){ this.data[k] = String(v); }};
const {E, os, run} = load([], {files: true, localStorage: store});
const A = E.assets;
const disk = rel => new Uint8Array(fs.readFileSync(path.join(ROOT, 'original', 'files', rel)));
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
const md5 = u => crypto.createHash('md5').update(u).digest('hex');

// names
t.ok(same(A.file('Desert2:desert.dat'), disk('B/desert.dat')), 'Desert2:desert.dat');
t.ok(same(A.file('DESERT3:wani'), disk('C/WANI')), 'case-insensitive');
t.ok(same(A.file('DES4:SCORES'), disk('A/SCORES')), 'DES4: is Desert1:');
t.ok(same(A.file('FONTS:newnem/7'), disk('A/fonts/newnem/7')), 'FONTS:');
t.ok(same(A.font('newnem.font'), disk('A/fonts/newnem.font')), 'font()');
t.ok(same(A.file('Desert1:fonts/newnem//newnem.font'), disk('A/fonts/newnem.font')), '"//" is the parent');
t.eq(A.file('Desert3:nothing'), null, 'missing file');
t.eq(A.cwd(), 'desert1:', 'starts in Desert1:');
t.ok(same(A.file('dshell'), disk('A/dshell')), 'relative to Desert1:');
t.ok(A.cd('Desert3:sfx'), 'cd Desert3:sfx');
t.ok(same(A.file('JET'), disk('C/sfx/jet')), 'relative after cd');
t.ok(!same(A.file('exp'), null) && same(A.file('exp'), disk('C/sfx/exp')), 'Desert3:sfx/exp');
t.ok(same(A.file(':BIGANT'), disk('C/BIGANT')), '":" is the volume root');
t.ok(same(A.file('/FIRE'), disk('C/FIRE')), '"/" is the parent');
t.ok(!A.cd('Desert9:'), 'cd to an unknown volume fails');
t.ok(A.cd(run('cstr("Desert1:sfx")')), 'cd with a C pointer');
t.eq(A.list('Desert1:fonts').sort().join(), 'newnem,newnem.font', 'list');

// archives as directories, against newdos.py and lzw.py
const ref = JSON.parse(py(`
import json, hashlib, newdos, lzw, os
out = []
for d, vol in (('A','Desert1'),('B','Desert2'),('C','Desert3')):
    for f in sorted(os.listdir('original/files/' + d)):
        p = f'original/files/{d}/{f}'
        if not os.path.isfile(p): continue
        data = open(p, 'rb').read()
        if newdos.is_archive(data):
            for n, b in newdos.parse(data):
                out.append([f'{vol}:{f}/{n}', hashlib.md5(b).hexdigest(), hashlib.md5(lzw.unpack(b) if lzw.is_packed(b) else b).hexdigest()])
        else:
            out.append([f'{vol}:{f}', hashlib.md5(data).hexdigest(), hashlib.md5(lzw.unpack(data) if lzw.is_packed(data) else data).hexdigest()])
print(json.dumps(out))`));
let bad = 0;
for (const [p, raw, un] of ref) {
  if (md5(A.file(p.toUpperCase())) !== raw) { bad++; console.log('raw', p); }
  if (md5(A.data(p)) !== un) { bad++; console.log('unpacked', p); }
}
t.eq(bad, 0, `${ref.length} files and archive members, raw and unpacked`);
t.eq(A.members('Desert3:WANI').length, 23, 'members()');

// 8SVX, as ReadIFFSample: period = trunc(3579545 / rate), BODY bytes
const sv = JSON.parse(py(`
import json, struct
d = open('original/files/C/sfx/jet', 'rb').read()
i = d.index(b'VHDR'); rate = struct.unpack('>H', d[i+8+12:i+8+14])[0]
j = d.index(b'BODY'); n = struct.unpack('>I', d[j+4:j+8])[0]
print(json.dumps([rate, n, list(d[j+8:j+8+16])]))`));
const smp = A.sample('Desert3:sfx/jet');
t.eq(smp.rate, sv[0], 'sample rate'); t.eq(smp.period, Math.trunc(3579545 / sv[0]), 'sample period');
t.eq(smp.bytes, sv[1], 'sample bytes'); t.eq(smp.data.length, sv[1], 'sample data length');
t.eq(Array.from(smp.data.slice(0, 16)).join(), sv[2].map(x => (x << 24) >> 24).join(), 'sample data signed');

// streams
let s = A.open('Desert1:HDesert', 1005);
const hd = disk('A/HDesert');
t.eq(A.seek(s, 10, -1), 0, 'seek returns the old position');
t.eq(A.seek(s, -2, 0), 10, 'seek current');
t.eq(A.seek(s, 0, 1), 8, 'seek end');
t.eq(A.seek(s, 1, 1), -1, 'seek past the end fails');
A.seek(s, 0, -1);
const r = run('ref(0)');
t.eq(A.read(s, r, 2), 2, 'read into a ref');
t.eq(r.v, hd[0] * 256 + hd[1], 'ref = big-endian value');
const b = run('cbuf(8)'), b2 = {buf: b.buf, off: 3};
A.read(s, b2, 4);
t.eq(Array.from(b.buf.slice(3, 7)).join(), Array.from(hd.slice(2, 6)).join(), 'read into a pointer at its offset');
t.eq(A.open('Desert1:HDesert', 1006), 0, 'game data is read-only');
t.eq(A.open('Desert1:nothing', 1005), 0, 'open missing');

// saves
t.eq(A.open('DSAVE:ICFTD', 1005), 0, 'no save yet');
t.ok(!A.exists('DSAVE:ICFTD'), 'exists(): no save yet');
A.cd('DSAVE:');
s = A.open('ICFTD', 1006);
A.write(s, run('cstr("hello")'), 5); A.write(s, '', 1); A.write(s, run('ref(0x01020304)'), 4);
A.close(s);
t.ok(same(A.save('ICFTD'), [104, 101, 108, 108, 111, 0, 1, 2, 3, 4]), 'save stored');
t.ok(store.getItem('icftd.save.ICFTD'), 'in localStorage');
const second = load([], {files: true, localStorage: store});
s = second.E.assets.open('dsave:icftd', 1005);
t.ok(s && s.size === 10, 'save survives a restart');
t.ok(A.exists('DSAVE:ICFTD') && !A.exists('DSAVE:OTHER') && A.exists('DSAVE:'), 'exists() on saves');

// clib (self-contained now)
const buf = run('cbuf(64)');
os.sprintf(buf, 'June %d, 1951 - %02d:%02d %s', 70000, 5, 7, 'p.m.');
t.eq(run('jstr')(buf), 'June 4464, 1951 - 05:07 p.m.', 'sprintf: %d is a 16-bit int');
os.sprintf(buf, '%ld|%-4s|%4d|%x|%c', 70000, 'ab', -5, 255, 65);
t.eq(os.jstrOf(buf), '70000|ab  |  -5|ff|A', 'sprintf flags');
t.eq(os.atoi('  -12x'), -12, 'atoi'); t.eq(os.atoi('40000'), -25536, 'atoi 16-bit');
t.ok(os.strcmp('abc', run('cstr("abc")')) === 0 && os.strcmp('abd', 'abc') > 0, 'strcmp');
os.strcpy(buf, 'Desert'); os.strcat(buf, '2:');
t.eq(os.jstrOf(buf), 'Desert2:', 'strcpy/strcat'); t.eq(os.strlen(buf), 8, 'strlen');
const ca = run('G.VolumeName'); os.strcpy(ca, 'DSAVE');
t.eq(ca[1], 83, 'vars char array is indexable and a pointer'); t.eq(run('jstr')(ca), 'DSAVE', 'jstr on a char array');
let ex = null; try { os.exit(3); } catch (e) { ex = e; }
t.ok(ex && ex.code === 3 && ex instanceof run('GameExit'), 'exit throws GameExit');
t.done();
