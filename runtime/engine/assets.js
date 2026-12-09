// runtime/engine/assets.js - E.assets: the original game data (ENGINE.md
// "E.assets"). Replaces os/vfs.js + os/dos.js: no volumes, locks, disk
// swaps or requesters, only the files.
//
// SOURCE. The build injects a global FILES, written by
// webport/tools/pack_files.py from original/files/{A,B,C}:
//   {"files":   {"Desert1:dshell": "<base64>", "Desert2:desert.dat": ..., "Desert3:sfx/jet": ...},
//    "assigns": {"DES4": "Desert1:", "FONTS": "Desert1:fonts", "SYS": "Desert1:", ...},
//    "cwd": "Desert1:", ...}
// (other keys are ignored). Values may also be Uint8Arrays (tests). Disks
// 1-3 are the names Desert1:, Desert2:, Desert3:. DES4: is the RAM disk the
// start-up script filled with copies of Desert1:SCORES, INSTS and ANI, so
// it is Desert1: here. Names match ignoring case, like AmigaDOS.
//
// NAMES. "Vol:dir/name", or a name relative to the current directory (cd),
// which diskreq.c's CheckRead sets exactly where the original made its
// path the current directory: the game opens "exp" after
// CheckRead("Desert1:sfx", ...), and Desert1:sfx and Desert3:sfx hold
// different files with the same names. "/" goes up one level. A NewDos
// archive (Desert3:WANI ...) is also a directory of its members:
// "Desert3:WANI/ANTS".
//
// FILE API
//   file(path) -> Uint8Array | null     the bytes as on the disk (a member's own bytes)
//   data(path) -> Uint8Array | null     the same, LZ-unpacked when packed ("LZ" tag)
//   exists(path), isDir(path), list(dir) -> [names]
//   cd(path) -> bool, cwd()             the current directory
//   members(archivePath) -> [{name, offset, length}]
//   unLZ(bytes) -> Uint8Array           LZ unpacking (docs/formats/lzw.md)
// DECODERS
//   sample(path) -> {data: Int8Array, period, bytes, rate}   8SVX as sfx.c's
//                   ReadIFFSample reads it: period = trunc(3579545 / samplesPerSec)
//                   (the NTSC constant, as the game uses), bytes = BODY size
//   score(path), instrument(path) -> Uint8Array   Sonix data (unpacked)
//   font(path) -> Uint8Array            "FONTS:<path>", e.g. font('newnem.font'), font('newnem/7')
//   picture(path) -> Promise {bitmap, mask, palette, cycles, grabx, graby, info}
//                   a Smash picture, decoded once at load by port-move's
//                   C.SmashDecode (picload.js) on the unpacked bytes; mask from
//                   C.Masker (listmask.js) with the header's transparent colour.
//                   Needs those units (and mvdisplay.js's unpack_planes) loaded.
//   pictures(path) -> Promise [picture...]   every picture of a group file
// STREAMS - for the game's own Read/Seek code (archive.c, lz.c, dbload.c,
// sfx.c, wsave.c), which reads files field by field. This is a cursor over
// the bytes, not a file system:
//   open(path, mode) -> stream | 0      mode 1005 MODE_OLDFILE (read), 1006
//                                       MODE_NEWFILE (create/empty, saves only),
//                                       1004 MODE_READWRITE
//   read(s, dst, n) -> bytes read       dst: a C pointer {buf, off}, a typed array
//                                       (its first byte), or a core ref (n = 1/2/4:
//                                       ref.v = the big-endian value, unsigned)
//   write(s, src, n) -> n               src: pointer, typed array, JS string (bytes
//                                       past its end are 0) or ref (big-endian)
//   seek(s, pos, mode) -> old position | -1   mode -1 beginning, 0 current, 1 end
//   close(s)                            a written save is stored
// SAVES. Paths on DSAVE: (the save disk wsave.c uses) live in localStorage,
// key "icftd.save.<NAME>" (base64 of the bytes, the original format, which
// wsave.js owns). save(name) -> Uint8Array | null and save(name, bytes) are
// direct accessors. localStorage errors are ignored (a save then lasts only
// for the session).
// Everything is synchronous. Initialised on first use.
import { C, E } from "../core.js";

E.assets = (() => {
  const SAVE_VOL = 'dsave', SAVE_KEY = 'icftd.save.';
  let nodes = null;                  // lower-case path -> {name, data} | {name, dir: Map}
  let assigns = {};
  let cur = 'desert1:';
  const memSaves = {};                // fallback when localStorage fails

  const lc = s => s.toLowerCase();
  function b64dec(s){
    if (s instanceof Uint8Array) return s;
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
    const bin = atob(s), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function b64enc(u){
    if (typeof Buffer !== 'undefined') return Buffer.from(u.buffer, u.byteOffset, u.length).toString('base64');
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function storage(){ try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } }
  const be32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;
  const be16 = (d, o) => (d[o] << 8) | d[o + 1];
  // a JS string from a JS string or a C pointer / typed array
  function str(s){
    if (typeof s === 'string') { const z = s.indexOf('\0'); return z < 0 ? s : s.slice(0, z); }
    if (!s) return '';
    const b = s.buf || new Uint8Array(s.buffer, s.byteOffset, s.byteLength), o = s.buf ? s.off : 0;
    let r = '', i = o;
    while (i < b.length && b[i]) r += String.fromCharCode(b[i++]);
    return r;
  }

  // NewDos archive directory (archive.c): count, dir size, {name NUL offset length}
  function parseArchive(d){
    if (d.length < 6) return null;
    const count = be16(d, 0), dsize = be32(d, 2), base = 6 + dsize;
    if (!count || base > d.length) return null;
    const out = [];
    let p = 6;
    for (let i = 0; i < count; i++) {
      let e = p;
      while (e < base && d[e]) e++;
      if (e + 9 > base) return null;
      let name = '';
      for (let j = p; j < e; j++) name += String.fromCharCode(d[j]);
      const offset = be32(d, e + 1), length = be32(d, e + 5);
      if (base + offset + length > d.length) return null;
      out.push({name, offset: base + offset, length});
      p = e + 9;
    }
    return p === base ? out : null;
  }

  function addDir(path){
    path = lc(path);
    if (nodes.has(path)) return nodes.get(path);
    const i = Math.max(path.lastIndexOf('/'), path.indexOf(':'));
    const n = {name: i < path.length - 1 ? path.slice(i + 1) : path, dir: new Map()};
    nodes.set(path, n);
    if (i >= 0 && i < path.length - 1) {
      const parent = path.slice(0, i + (path[i] === ':' ? 1 : 0));
      addDir(parent).dir.set(path.slice(i + 1), n);
    }
    return n;
  }
  function addFile(path, data, display){
    const p = lc(path), i = Math.max(p.lastIndexOf('/'), p.indexOf(':'));
    const parent = p.slice(0, i + (p[i] === ':' ? 1 : 0)), leaf = p.slice(i + 1);
    const n = {name: display || path.slice(i + 1), data};
    nodes.set(p, n);
    addDir(parent).dir.set(leaf, n);
    return n;
  }

  // STORE MODE. In the standalone port there are no disk files at run time: E.store (lib/store/) holds what
  // tools/extract.js cut from the disks. Then init() builds the same tree of names from E.store.disk (every file
  // and archive member, without bytes), so exists/isDir/cd/members answer as before, and any code that still asks
  // for raw bytes of a stored file stops with an error naming it (rawless()). A stored NewDos archive still opens:
  // its stream holds the archive's header and directory, rebuilt from the member names, offsets and lengths
  // (dirImage()), so archive.c's OpenNewDos reads its directory as from the disk; a read past it is a raw read.
  function init(files){
    if (files === undefined) files = typeof FILES !== 'undefined' ? FILES
      : E.store && E.store.disk ? E.store.disk.listing() : {files: {}};
    nodes = new Map();
    assigns = {};
    for (const v of ['desert1:', 'desert2:', 'desert3:']) addDir(v);
    for (const [k, v] of Object.entries(files.assigns || {})) {
      let t = String(v);
      if (/^ram:$/i.test(t)) t = 'Desert1:';           // DES4: = RAM: = copies of Desert1 files
      assigns[lc(k)] = t;
    }
    if (!assigns.des4) assigns.des4 = 'Desert1:';
    if (!assigns.fonts) assigns.fonts = 'Desert1:fonts';
    for (const [path, b64] of Object.entries(files.files || {})) {
      if (b64 && b64.stored) {                          // store mode: a name without bytes
        const f = addFile(path, null);
        f.stored = true;
        if (b64.members) {
          const image = dirImage(b64.members), base = image.length;
          f.image = image;
          f.size = b64.size;
          f.members = b64.members.map(m => ({name: m.name, offset: base + m.offset, length: m.length}));
          f.dir = new Map();
          for (const m of b64.members) f.dir.set(lc(m.name), {name: m.name, data: null, stored: true});
        }
        continue;
      }
      const data = b64dec(b64);
      const f = addFile(path, data);
      const ms = parseArchive(data);
      if (ms) {                                         // members as children of the archive
        f.members = ms;
        f.dir = new Map();
        for (const m of ms) f.dir.set(lc(m.name), {name: m.name, data: data.subarray(m.offset, m.offset + m.length)});
      }
    }
    cur = lc(files.cwd || 'Desert1:');
  }
  function ensure(){ if (!nodes) init(); }

  // canonical lower-case path for a name (resolving assigns, cwd, '/')
  function resolve(name, depth = 0){
    name = str(name);
    let vol, rest;
    const c = name.indexOf(':');
    if (c < 0) { const r = resolve(cur, depth + 1); return join(r, name); }
    vol = lc(name.slice(0, c)); rest = name.slice(c + 1);
    if (vol === '') return join(cur.slice(0, cur.indexOf(':') + 1), rest);
    if (assigns[vol] !== undefined && depth < 8) return join(resolve(assigns[vol], depth + 1), rest);
    return join(vol + ':', rest);
  }
  function join(dir, rest){
    let parts = dir.slice(dir.indexOf(':') + 1).split('/').filter(Boolean);
    const vol = dir.slice(0, dir.indexOf(':') + 1);
    let seg = '';
    for (let i = 0; i <= rest.length; i++) {
      const ch = rest[i];
      if (ch === '/' || ch === undefined) {
        if (seg) parts.push(seg);
        else if (ch === '/') parts.pop();
        seg = '';
      } else seg += ch;
    }
    return lc(vol + parts.join('/'));
  }
  function node(path){
    ensure();
    const p = resolve(path);
    if (nodes.has(p)) return nodes.get(p);
    // archive member: walk down from the deepest node
    const i = p.lastIndexOf('/');
    if (i > 0) { const parent = node(p.slice(0, i)); if (parent && parent.dir) return parent.dir.get(p.slice(i + 1)) || null; }
    return null;
  }

  // ---- LZ (lz.c's OpenLZWBuff, docs/formats/lzw.md) ----
  function unLZ(d){
    if (!(d[0] === 0x4C && d[1] === 0x5A && d.length >= 7)) return d;
    const last = d[2], size = be32(d, 3);
    const out = new Uint8Array(size);
    const prefix = new Uint16Array(4096), append = new Uint8Array(4096), stack = new Uint8Array(4096);
    let pos = 7, buf = 0, cnt = 0, nbits = 9, w = 0;
    const input = () => {
      while (cnt <= 24) { buf = (buf | ((d[pos++] | 0) << (24 - cnt))) >>> 0; cnt += 8; }
      const code = buf >>> (32 - nbits);
      buf = (buf << nbits) >>> 0; cnt -= nbits;
      return code;
    };
    for (;;) {
      const maxv = (1 << nbits) - 1, flush = maxv - 1;
      let old = input();
      if (old === maxv) break;
      let fin = old & 0xFF;
      out[w++] = fin;
      let next = 256, code;
      for (;;) {
        code = input();
        if (code === flush || code === maxv) break;
        let sp = 0, c = code;
        if (c >= next) { stack[sp++] = fin; c = old; }
        while (c > 255) { stack[sp++] = append[c]; c = prefix[c]; }
        stack[sp] = c; fin = c;
        while (sp >= 0) out[w++] = stack[sp--];
        append[next] = fin; prefix[next] = old; next++;
        old = code;
      }
      if (code === maxv) break;
      if (nbits < 12) nbits++;
    }
    out[size - 1] = last;
    return out;
  }

  // ---- saves ----
  function saveName(p){ return p.slice(p.indexOf(':') + 1).toUpperCase(); }
  function save(name, bytes){
    name = str(name).toUpperCase();
    const st = storage();
    if (bytes === undefined) {
      try { const v = st && st.getItem(SAVE_KEY + name); if (v != null) return b64dec(v); } catch (e) {}
      return memSaves[name] || null;
    }
    memSaves[name] = bytes.slice();
    try { if (st) st.setItem(SAVE_KEY + name, b64enc(bytes)); } catch (e) {}
    return bytes;
  }
  const isSave = p => p.startsWith(SAVE_VOL + ':');

  // ---- streams ----
  const isRef = p => p && typeof p === 'object' && !p.buf && !ArrayBuffer.isView(p) && 'v' in p;
  function bytesOf(p){ return p.buf ? [p.buf, p.off] : [new Uint8Array(p.buffer), p.byteOffset]; }
  function open(path, mode = 1005){
    ensure();
    const p = resolve(path);
    if (isSave(p)) {
      const old = save(saveName(p));
      if (mode === 1005 && !old) return 0;
      const data = mode === 1006 || !old ? new Uint8Array(0) : old.slice();
      return {path: p, data, size: data.length, pos: 0, save: saveName(p), dirty: mode === 1006};
    }
    const n = node(p);
    if (n && n.stored) {
      if (!n.image || mode !== 1005) rawless(p);
      return {path: p, data: n.image, size: n.size, pos: 0, image: true};
    }
    if (!n || !n.data) return 0;
    if (mode === 1006) return 0;                         // the game disks are read-only
    return {path: p, data: n.data, size: n.data.length, pos: 0};
  }
  function read(s, dst, n){
    if (!s) return -1;
    n = Math.max(0, Math.min(Number(n), s.size - s.pos));
    if (s.image && s.pos + n > s.data.length) rawless(s.path);  // past a stored archive's directory
    if (isRef(dst)) {
      if (n > 0) { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + s.data[s.pos + i]; dst.v = v; }
    } else {
      const [b, o] = bytesOf(dst);
      n = Math.min(n, b.length - o);
      b.set(s.data.subarray(s.pos, s.pos + n), o);
    }
    s.pos += n;
    return n;
  }
  function write(s, src, n){
    if (!s || !s.save) return -1;
    n = Number(n);
    if (s.pos + n > s.data.length) {
      const d = new Uint8Array(Math.max(s.pos + n, s.data.length * 2, 256));
      d.set(s.data.subarray(0, s.size)); s.data = d;
    }
    if (isRef(src)) for (let i = n - 1, v = src.v; i >= 0; i--, v = Math.floor(v / 256)) s.data[s.pos + i] = v & 0xFF;
    else if (typeof src === 'string') for (let i = 0; i < n; i++) s.data[s.pos + i] = i < src.length ? src.charCodeAt(i) & 0xFF : 0;
    else { const [b, o] = bytesOf(src); for (let i = 0; i < n; i++) s.data[s.pos + i] = b[o + i] | 0; }
    s.pos += n;
    if (s.pos > s.size) s.size = s.pos;
    s.dirty = true;
    return n;
  }
  function seek(s, pos, mode){
    if (!s) return -1;
    const old = s.pos;
    const np = mode === -1 ? pos : mode === 1 ? s.size + pos : old + pos;
    if (np < 0 || np > s.size) return -1;
    s.pos = np;
    return old;
  }
  function close(s){
    if (s && s.save && s.dirty) { save(s.save, s.data.slice(0, s.size)); s.dirty = false; }
  }

  // ---- decoders ----
  // sfx.c ReadIFFSample: FORM/8SVX, VHDR (samplesPerSec at +12), BODY
  function sample(path){
    const d = data(path);
    if (!d || str({buf: d, off: 0}).slice(0, 4) !== 'FORM') return null;
    let p = 12, rate = 0;
    while (p + 8 <= d.length) {
      const id = String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]), size = be32(d, p + 4);
      if (id === 'VHDR') rate = be16(d, p + 8 + 12);
      if (id === 'BODY') {
        const body = new Int8Array(d.buffer, d.byteOffset + p + 8, Math.min(size, d.length - p - 8));
        return {data: Int8Array.from(body), period: Math.trunc(3579545 / rate), bytes: size, rate};
      }
      p += 8 + size;                                     // FindChunk: no pad byte
    }
    return null;
  }
  function file(path){ const n = node(path); if (n && n.stored) rawless(path); return n && n.data ? n.data : null; }
  function rawless(path){ throw new Error('E.assets: ' + str(path) + ' is in the store, not on a disk: read it through E.store'); }
  // a NewDos archive's header and directory: UWORD count, ULONG directory size, then per member its name, a NUL,
  // ULONG offset (from the end of the directory) and ULONG length (docs/formats/newdos.md)
  function dirImage(members){
    const size = members.reduce((n, m) => n + m.name.length + 9, 0);
    const d = new Uint8Array(6 + size);
    const put32 = (at, v) => { d[at] = v >>> 24; d[at + 1] = (v >>> 16) & 255; d[at + 2] = (v >>> 8) & 255; d[at + 3] = v & 255; };
    d[0] = members.length >> 8; d[1] = members.length & 255; put32(2, size);
    let p = 6;
    for (const m of members) {
      for (let i = 0; i < m.name.length; i++) d[p++] = m.name.charCodeAt(i);
      d[p++] = 0; put32(p, m.offset); put32(p + 4, m.length); p += 8;
    }
    return d;
  }
  function data(path){ const d = file(path); return d ? unLZ(d) : null; }

  // Smash pictures (decoders are game code: picload.js, listmask.js)
  async function decodeAt(d, off){
    const {next, info} = C.SmashDecode(d, off);
    const h = info.header;
    const mask = await C.Masker(info.bitmap, h.transparentColor, h.w);
    return {next, pic: {bitmap: info.bitmap, mask, palette: info.palette, cycles: info.cycles,
                        grabx: info.grabx, graby: info.graby, info}};
  }
  async function picture(path){
    const d = data(path);
    return d ? (await decodeAt(d, 0)).pic : null;
  }
  async function pictures(path){
    const d = data(path);
    if (!d) return null;
    const out = [];
    for (let off = 0; off < d.length; ) {
      const {next, pic} = await decodeAt(d, off);
      out.push(pic);
      if (!(next > off)) break;
      off = next;
    }
    return out;
  }

  return {
    init, file, data, unLZ, sample, picture, pictures,
    score: path => data(path), instrument: path => data(path),
    font: path => data('FONTS:' + str(path)),
    exists: path => { ensure(); const p = resolve(path); return isSave(p) ? (p === SAVE_VOL + ':' || !!save(saveName(p))) : !!node(p); },
    isDir: path => { const n = node(path); return !!(n && n.dir); },
    list: path => { const n = node(path); return n && n.dir ? [...n.dir.values()].map(c => c.name) : []; },
    members: path => { const n = node(path); return n && n.members ? n.members.map(m => ({...m})) : []; },
    cd(path){
      ensure();
      const p = resolve(path);
      if (isSave(p) || (node(p) && node(p).dir)) { cur = p; return true; }
      return false;
    },
    cwd: () => cur,
    resolve: path => { ensure(); return resolve(path); },
    open, read, write, seek, close, save,
  };
})();
