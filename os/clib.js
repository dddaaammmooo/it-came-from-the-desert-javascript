// os/clib.js - the Manx Aztec C 3.6a c.lib routines dshell links
// (CODE $20810-$2140C and c.o): strcpy $20810, strlen $20820, atoi $20832,
// setmem $208A4, toupper $208B8, strcmp $208E8, geta4 $2098A, strcat
// $20C92, sprintf $20DB6, exit $21254. stricmp is game code (sequence.c).
// Also tolower, strncpy, strncmp, movmem, printf for completeness.
//
// Strings follow CONTRACT.md: a source string is a JS string or a byte
// pointer ({buf, off}: core.js cstr/cbuf, a vars.js char array; a plain
// typed array means its first byte); a destination is a byte pointer.
// Everything is on os (os.strcpy ...), and this file is self-contained (it
// does not need os/exec.js). Results that are C ints are 16-bit (Aztec int), as in the
// original: atoi returns s16, strlen u16 is not applied (no game string is
// near 32K). Characters are compared as signed chars (Aztec char is signed),
// which only matters for bytes >= $80.
//
// sprintf follows Aztec's format.c: %d %u %x %X %o %c %s %%, flags '-' and
// '0', width, precision (.n for %s), and 'l' for long arguments. Without
// 'l', %d/%u/%x/%o take a 16-bit int (Aztec pushes ints as words): the JS
// argument is truncated to 16 bits (s16 for %d, u16 otherwise), so callers
// may pass JS numbers exactly as the C code passes ints.
// exit(code) throws core.js's GameExit (runtime/boot.js stops quietly).
// All functions are synchronous and @sync (pure computation).
import { GameExit, cbuf, jstr, os, s16, s32, s8, u16, u32 } from "../runtime/core.js";

(() => {
const clib = {};
// byte pointers: {buf, off}, or a typed array (its first byte)
function asMem(p){
  if (p && p.buf) return p;
  if (ArrayBuffer.isView(p)) return {buf: new Uint8Array(p.buffer), off: p.byteOffset};
  throw new TypeError('not a byte pointer: ' + p);
}
const ptr = (p, n) => { p = asMem(p); return {buf: p.buf, off: p.off + n}; };
// byte i of a C string given as a JS string or a pointer (0 past the end)
function cbyte(s, i = 0){
  if (typeof s === 'string') return i < s.length ? s.charCodeAt(i) & 0xFF : 0;
  const p = asMem(s); return p.buf[p.off + i] | 0;
}
function cstrlen(s){
  if (typeof s === 'string') { const z = s.indexOf('\0'); return z < 0 ? s.length : z; }
  const p = asMem(s), b = p.buf; let o = p.off;
  while (o < b.length && b[o]) o++;
  return o - p.off;
}
const js = s => typeof s === 'string' ? s.slice(0, cstrlen(s)) : (s ? jstr(asMem(s)) : '');
function putstr(p, s){ p = asMem(p); for (let i = 0; i < s.length; i++) p.buf[p.off + i] = s.charCodeAt(i); p.buf[p.off + s.length] = 0; return p; }

// a = destination byte pointer; s = source (JS string or byte pointer)
clib.strcpy = function strcpy(dst, src){
  const d = asMem(dst), n = cstrlen(src);
  for (let i = 0; i < n; i++) d.buf[d.off + i] = cbyte(src, i);
  d.buf[d.off + n] = 0;
  return dst;
};
clib.strncpy = function strncpy(dst, src, n){
  const d = asMem(dst), len = cstrlen(src);
  for (let i = 0; i < n; i++) d.buf[d.off + i] = i < len ? cbyte(src, i) : 0;
  return dst;
};
clib.strlen = function strlen(s){ return cstrlen(s); };
clib.strcat = function strcat(dst, src){
  clib.strcpy(ptr(dst, cstrlen(dst)), src);
  return dst;
};
clib.strcmp = function strcmp(a, b){
  for (let i = 0; ; i++) {
    const x = s8(cbyte(a, i)), y = s8(cbyte(b, i));
    if (x !== y) return x - y;
    if (!x) return 0;
  }
};
clib.strncmp = function strncmp(a, b, n){
  for (let i = 0; i < n; i++) {
    const x = s8(cbyte(a, i)), y = s8(cbyte(b, i));
    if (x !== y) return x - y;
    if (!x) return 0;
  }
  return 0;
};
// Aztec atoi: skip blanks, optional sign, decimal digits; int (16 bits).
clib.atoi = function atoi(s){
  let i = 0, c = cbyte(s, i), neg = false, v = 0;
  while (c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12) c = cbyte(s, ++i);
  if (c === 45) { neg = true; c = cbyte(s, ++i); } else if (c === 43) c = cbyte(s, ++i);
  while (c >= 48 && c <= 57) { v = v * 10 + (c - 48); c = cbyte(s, ++i); }
  return s16(neg ? -v : v);
};
clib.atol = function atol(s){ return s32(Number.parseInt(js(s).trim(), 10) || 0); };
clib.setmem = function setmem(p, n, v){ const m = asMem(p); m.buf.fill(v & 0xFF, m.off, m.off + (n >>> 0)); };
clib.movmem = function movmem(src, dst, n){
  const a = asMem(src), b = asMem(dst);
  b.buf.set(a.buf.slice(a.off, a.off + n), b.off);
};
clib.toupper = function toupper(c){ return (c >= 97 && c <= 122) ? c - 32 : c; };
clib.tolower = function tolower(c){ return (c >= 65 && c <= 90) ? c + 32 : c; };
clib.malloc = function malloc(n){ return cbuf(n >>> 0); };    // not used by dshell
clib.free = function free(p){};
clib.geta4 = function geta4(){};          // small-data base: nothing to load in JS

// Format like Aztec's format(); returns the JS string.
clib.format = function format(fmt, args){
  fmt = js(fmt);
  let out = '', a = 0;
  for (let i = 0; i < fmt.length; i++) {
    let c = fmt[i];
    if (c !== '%') { out += c; continue; }
    c = fmt[++i];
    let left = false, zero = false, width = 0, prec = -1, long = false;
    for (; c === '-' || c === '0'; c = fmt[++i]) { if (c === '-') left = true; else zero = true; }
    if (c === '*') { width = args[a++] | 0; c = fmt[++i]; }
    else for (; c >= '0' && c <= '9'; c = fmt[++i]) width = width * 10 + (+c);
    if (c === '.') {
      prec = 0; c = fmt[++i];
      if (c === '*') { prec = args[a++] | 0; c = fmt[++i]; }
      else for (; c >= '0' && c <= '9'; c = fmt[++i]) prec = prec * 10 + (+c);
    }
    if (c === 'l') { long = true; c = fmt[++i]; }
    let s, num = false;
    switch (c) {
    case 'd': { const v = long ? s32(args[a++]) : s16(args[a++]); s = String(v); num = true; break; }
    case 'u': { const v = long ? u32(args[a++]) : u16(args[a++]); s = String(v); num = true; break; }
    case 'x': case 'X': { const v = long ? u32(args[a++]) : u16(args[a++]); s = v.toString(16); if (c === 'X') s = s.toUpperCase(); num = true; break; }
    case 'o': { const v = long ? u32(args[a++]) : u16(args[a++]); s = v.toString(8); num = true; break; }
    case 'c': s = String.fromCharCode(args[a++] & 0xFF); break;
    case 's': s = js(args[a++]); if (prec >= 0) s = s.slice(0, prec); break;
    case undefined: return out;
    default: s = c; break;           // "%%" and unknown conversions print the character
    }
    if (s.length < width) {
      const pad = width - s.length;
      if (left) s += ' '.repeat(pad);
      else if (zero && num) s = s[0] === '-' ? '-' + '0'.repeat(pad) + s.slice(1) : '0'.repeat(pad) + s;
      else s = ' '.repeat(pad) + s;
    }
    out += s;
  }
  return out;
};
clib.sprintf = function sprintf(dst, fmt, ...args){
  const s = clib.format(fmt, args);
  putstr(dst, s);
  return s.length;
};
clib.printf = function printf(fmt, ...args){
  const s = clib.format(fmt, args);
  if (typeof console !== 'undefined') console.log(s.replace(/\n$/, ''));
  return s.length;
};

// exit(code): c.lib's exit runs the close-down and ends the program; in
// the browser the game stops: GameExit (core.js) is thrown up through every
// await and runtime/boot.js ignores it.
clib.exit = function exit(code){ throw new GameExit(code); };

clib.jstrOf = js;                       // JS string from a JS string, pointer or typed array
Object.assign(os, clib);
})();
