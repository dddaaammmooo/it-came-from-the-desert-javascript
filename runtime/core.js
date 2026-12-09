// runtime/core.js - namespaces, unit registration, C integer helpers and the
// PAL machine clock that drives every vertical blank. See CONTRACT.md.

export var G = {};          // the game's globals, by their C names
export var C = {};          // every game function, by its C name
export var os = {};         // AmigaOS libraries
export var E = {};          // the native engine: E.clock, E.gfx, E.screen, E.audio, E.input, E.assets

// ---- integer helpers (Aztec C: int = 16 bits) ----
export const u8 = x => x & 0xFF, s8 = x => (x << 24) >> 24;
export const u16 = x => x & 0xFFFF, s16 = x => (x << 16) >> 16;
export const u32 = x => x >>> 0, s32 = x => x | 0;
export const cdiv = (a, b) => Math.trunc(a / b);           // C division, toward zero
export const cmod = (a, b) => a - Math.trunc(a / b) * b;  // C remainder
export const ref = v => ({v});                             // an out-parameter (&x)
export const aref = (arr, i) => ({get v(){ return arr[i]; }, set v(x){ arr[i] = x; }});   // &arr[i]
export const gref = name => ({get v(){ return G[name]; }, set v(x){ G[name] = x; }});   // &Global
// C strings (char *): {buf: Uint8Array, off} pointing at NUL-terminated Latin-1 bytes,
// the same shape as exec Mem pointers, so in-place edits and pointers into text work.
export function cstr(s, extra = 0){ const b = new Uint8Array(s.length + 1 + extra); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xFF; return {buf: b, off: 0}; }
export function jstr(p){
  if (p == null) return '';
  if (typeof p === 'string') return p;
  const b = p.buf; let e = p.off, s = '';
  while (e < b.length && b[e] !== 0) s += String.fromCharCode(b[e++]);
  return s;
}
export const pchar = (p, i = 0) => p.buf[p.off + i] || 0;            // *(p + i)
export const padd = (p, n) => ({buf: p.buf, off: p.off + n});         // p + n
export const cbuf = n => ({buf: new Uint8Array(n), off: 0});          // char x[n] (zeroed)

// ---- units ----
export const UNITS = [];
export function defineUnit(name, factory){ UNITS.push({name, factory}); }
export function startUnits(){
  for (const u of UNITS){
    const fns = u.factory() || {};
    for (const k of Object.keys(fns)){
      if (C[k] && C[k] !== fns[k]) console.warn(`C.${k} defined by ${u.name} and earlier unit`);
      C[k] = fns[k];
    }
  }
}

// ---- yielding: a macrotask that runs after all pending microtasks ----
export const yieldTask = (() => {
  if (typeof MessageChannel === 'undefined') return () => new Promise(r => setTimeout(r, 0));
  const ch = new MessageChannel(), q = [];
  ch.port1.onmessage = () => { const r = q.shift(); if (r) r(); };
  return () => new Promise(r => { q.push(r); ch.port2.postMessage(0); });
})();

// c.lib exit(): unwinds the game's async task
export class GameExit extends Error { constructor(code){ super('exit ' + code); this.code = code; } }
