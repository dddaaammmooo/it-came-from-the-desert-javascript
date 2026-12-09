'use strict';
// node tests/movefile.test.js - LoadMovE (movefile.js) with the real
// FindBrush/FindStrip/ClearStrip/InsertName (anims, sequence, listmask) on
// every MovE file of the original disks, against tools/formats/move.py.
const {load, expect, check, done} = require('./move_harness');
const X = load();
const {G, C, files} = X;
const sz = p => { const b = p.buf; let i = p.off, s = ''; while (b[i]) s += String.fromCharCode(b[i++]); return s; };

(async () => {
  let n = 0, nlines = 0;
  for (const arc of expect('list')) {
    for (const m of expect('archive', arc)) {
      if (m.kind !== 'move') continue;
      n++;
      const lab = arc.split('/').slice(-2).join('/') + ':' + m.name, e = m.move;
      files.clear();
      files.set(m.name, Buffer.from(m.data, 'base64'));
      await C.FreeAllStrips();
      await C.FreeAllBrushes();
      const start = await C.LoadMovE(m.name);
      const objs = [];
      for (const [name, flags] of e.brushes) {
        const b = await C.FindBrush(name);
        check(G.BrushFromDisk === 0 && b.Flags === flags, `${lab} brush ${name}`);
        objs.push(b);
      }
      for (const s of e.strips) objs.push(await C.FindStrip(s.name));
      e.strips.forEach((es, i) => {
        const s = objs[e.brushes.length + i];
        check(s.Flags === es.flags && s.FirstLine === es.first && s.DotLine === es.dot &&
          [s.LeftEdge, s.TopEdge, s.Width, s.Height].join() === es.window.join(), `${lab} strip ${es.name} header`);
        check(Math.max(s.NumLines, 0) === es.lines.length, `${lab} strip ${es.name} NumLines`);
        let ok = true;
        es.lines.forEach(([obj, inc, cmd, a0, a1, a2], j) => {
          const l = s.Lines[j];
          ok = ok && l.Object === (obj === -1 ? 0 : objs[obj]) && l.Incarnation === inc &&
            l.Command === cmd && l.Arg[0] === a0 && l.Arg[1] === a1 && l.Arg[2] === a2;
          nlines++;
        });
        check(ok, `${lab} strip ${es.name} lines`);
      });
      const want = e.start >= e.brushes.length && e.start < objs.length ? objs[e.start] : 0;
      check(start === want, `${lab} start`);
      // the lists are sorted by stricmp
      for (const head of [G.BrushList, G.StripList]) {
        let ok = true;
        for (let p = head; p && p.Next; p = p.Next) ok = ok && C.stricmp(p.Name, p.Next.Name) <= 0;
        check(ok, `${lab} list order`);
      }
    }
  }
  // a missing file and a non-MovE file give 0
  files.clear(); files.set('X', Buffer.from('NotMovE...'));
  check((await C.LoadMovE('X')) === 0 && (await C.LoadMovE('nothing')) === 0, 'bad files');
  console.log(`${n} MovE files, ${nlines} lines`);
  done('movefile');
})();
