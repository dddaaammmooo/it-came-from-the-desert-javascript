'use strict';
require('./esm.js');
// tests/move_harness.js - loads runtime/core.js, the engine's E.gfx
// (runtime/engine/gfx.js) and the move agent's units (movefile, sequence,
// anims, mvdisplay, objects, listmask, mblit, picload) into a vm context,
// with minimal stand-ins for lz.c/archive.c: arc_open over in-memory
// files, OpenLZWBuff = take the unpacked bytes (followed by zeros),
// ReadLZWBuff copies and advances G.LZWBuff. Expected values come from
// tests/move_expect.py (tools/formats) run on the original disks.
const fs = require('fs'), path = require('path'), vm = require('vm'), cp = require('child_process');
const WEB = path.join(__dirname, '..');
const UNITS = ['movefile', 'sequence', 'anims', 'mvdisplay', 'objects', 'listmask', 'mblit', 'picload'];

function load(){
  let src = '';
  for (const f of ['runtime/core.js', 'runtime/engine/gfx.js'])
    src += '\n' + fs.readFileSync(path.join(WEB, f), 'utf8').replace("'use strict';", '');
  for (const u of UNITS) src += '\n' + fs.readFileSync(path.join(WEB, 'src', u + '.js'), 'utf8').replace("'use strict';", '');
  src += '\n;globalThis.__x = {G, C, E, startUnits, ref};';
  const ctx = vm.createContext({console, MessageChannel: undefined, setTimeout});
  vm.runInContext(src, ctx, {filename: 'move-bundle.js'});
  const {G, C, startUnits} = ctx.__x;
  startUnits();
  const files = new Map();
  let open = 0;
  const name = p => { if (typeof p === 'string') return p; const b = p.buf || p; let i = p.buf ? p.off : 0, r = ''; while (b[i]) r += String.fromCharCode(b[i++] & 255); return r; };
  C.arc_open = async (n) => files.has(name(n)) ? {name: name(n)} : 0;
  C.arc_close = async () => {};
  C.OpenLZWBuff = async (fh) => { const d = files.get(fh.name); const b = new Uint8Array(d.length + 64); b.set(d); open = b; G.LZWBuff = {buf: b, off: 0}; };
  C.CloseLZWBuff = async () => { open = 0; };
  C.ReadLZWBuff = async (dest, n) => {
    if (!n) throw new Error('ReadLZWBuff 0');
    const s = G.LZWBuff;
    for (let i = 0; i < n; i++) dest.buf[dest.off + i] = s.buf[s.off + i] | 0;
    G.LZWBuff = {buf: s.buf, off: s.off + n};
  };
  return Object.assign(ctx.__x, {files});
}

function expect(...args){
  const out = cp.execFileSync('python3', [path.join(__dirname, 'move_expect.py'), ...args], {maxBuffer: 1 << 30});
  return JSON.parse(out.toString());
}

let fails = 0, passes = 0;
function check(cond, msg){ if (cond) passes++; else { fails++; if (fails <= 30) console.log('FAIL', msg); } }
function done(name){ console.log(`${name}: ${passes} passed, ${fails} failed`); process.exitCode = fails ? 1 : 0; }

module.exports = {load, expect, check, done};
