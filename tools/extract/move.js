// tools/extract/move.js: every MovE script of the disks, for data/move.js (lib/store/move.js). Each archive member and
// file is unpacked by the game's own lz.js (OpenLZWBuff on the oracle, as LoadMovE reads it) and kept when it starts
// with LoadMovE's magic "MovE"; the other members ("!B14" and the like are Smash pictures) are left to their kinds.
// The script is decoded field by field as LoadMovE reads it (docs/formats/move.md); the layout has no slack, so
// lib/store/move.js's encode() writes the same bytes back (tools/verify/move.js).
import { COMMANDS, rawArgs } from "../../lib/store/move.js";

const MAGIC = 0x4d6f7645;                // G.MovEMagic, 'MovE'

/**
 * The unpacked bytes of every file and archive member of the disks, through the game's OpenLZWBuff.
 * @param {object} game ctx.oracle()
 * @param {{files: Object<string, Uint8Array>}} raw
 * @returns {Generator<[string, Uint8Array]>} [path, bytes]
 */
export function* unpacked(game, raw) {
  const { C, G, E } = game;
  if (!G.prefix_code) C.AllocLZWTables();   // main() allocates them once
  for (const p of Object.keys(raw.files)) {
    const ms = E.assets.members(p);
    for (const path of ms.length ? ms.map((m) => `${p}/${m.name}`) : [p]) {
      const fh = E.assets.open(path, 1005);
      if (!fh) continue;
      G.arc_length = 0;                     // no archive open: OpenLZWBuff takes the stream's size
      C.OpenLZWBuff(fh);
      E.assets.close(fh);
      const d = G.LZWData;
      const bytes = d ? d.buf.slice(d.off, d.off + G.LZWDataSize) : new Uint8Array(0);
      C.CloseLZWBuff();
      yield [path, bytes];
    }
  }
}

/**
 * A MovE file as a script of data/move.js, or null when it does not start with the magic.
 * @param {Uint8Array} b the unpacked file
 */
export function decode(b) {
  let o = 0;
  const u16 = () => { const v = (b[o] << 8) | b[o + 1]; o += 2; return v; };
  const s16 = () => (u16() << 16) >> 16;
  const s32 = () => { const v = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; o += 4; return v; };
  const str = (n) => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(b[o + i]); o += n; return s; };
  if (b.length < 4 || ((s32() >>> 0) !== MAGIC)) return null;
  const version = u16(), nb = u16(), ns = u16();
  const brushes = [], strips = [];
  for (let i = 0; i < nb; i++) brushes.push({ name: str(u16()), flags: 0 });
  for (let i = 0; i < ns; i++) strips.push({ name: str(u16()) });
  for (const br of brushes) br.flags = u16();
  for (const st of strips) {
    st.flags = u16();
    const n = u16();
    st.firstLine = s16();
    st.dotLine = s16();
    st.window = [s16(), s16(), s16(), s16()];
    st.lines = [];
    for (let j = 0; j < n; j++) {
      const obj = s16(), inc = b[o], c = (b[o + 1] << 24) >> 24;
      o += 2;
      const cmd = c >= 0 && c < COMMANDS.length ? COMMANDS[c] : c;
      const raw = rawArgs(cmd);
      const args = [s32(), s32(), s32()].map((v, i) => (raw[i] ? v : v / 65536));
      st.lines.push({ obj, inc, cmd, args });
    }
  }
  const start = s16();
  if (o !== b.length) throw new Error(`move: ${b.length - o} bytes after the start index`);
  return { version, brushes, strips, start };
}

export async function extract(ctx) {
  const SCRIPTS = {};
  let lines = 0, packed = 0;
  for (const [path, bytes] of unpacked(ctx.oracle(), ctx.raw)) {
    const s = decode(bytes);
    if (!s) continue;
    SCRIPTS[path] = s;
    for (const st of s.strips) lines += st.lines.length;
    const f = ctx.oracle().E.assets.file(path);
    if (f[0] === 0x4c && f[1] === 0x5a) packed++;
  }
  ctx.emit.module("move", { SCRIPTS }, [
    "the MovE scripts, keyed by the game's path: brushes, strips and their command lines (lib/store/move.js).",
    "A line is {obj, inc, cmd, args}: object index (brushes first, -1 none), incarnation, MovE.h command, three",
    "arguments (16.16 ones as values, raw ones as integers: lib/store/move.js RAW).",
  ]);
  return `${Object.keys(SCRIPTS).length} scripts (${packed} LZ packed), ${lines} lines`;
}
