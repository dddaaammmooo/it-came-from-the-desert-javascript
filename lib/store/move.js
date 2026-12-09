// lib/store/move.js: the MovE scripts (data/move.js), keyed by the game's path ("Desert3:WANI/!DIE"). A script is the
// readable form of one MovE file (docs/formats/move.md in the amiga-exposed repository): the header's version, the
// brushes and strips in file order with their flags, each strip's editor fields and command lines, and the index of
// the start strip. script(path) gives it in the form movefile.js's LoadMovE links (numbers as the file holds them:
// command numbers, raw 32-bit arguments, the window as LeftEdge/TopEdge/Width/Height); encode() writes the file
// back, byte for byte the unpacked member (tools/verify/move.js checks every one).
//
// A line in data/move.js is {obj, inc, cmd, args}: obj is the object index (brushes first, then strips; -1 for none),
// inc the incarnation, cmd the MovE.h command name without CM_ (a number for one the player does not know), args the
// three LONG arguments. An argument the player reads as 16.16 fixed point is written as its value (10.5 for
// $000A8000); the raw ones (RAW below: plane maps, colours, CM_CALL's arguments, and every argument of an unknown
// command) are written as the integer.

/** MovE.h's commands in number order (sequence.js CM_*). */
export const COMMANDS = [
  "NOOP", "DRAW", "UNDRAW", "CLEAR", "MOVE", "SEND", "ACCEL", "TICKS", "WAIT", "UNTIL", "HIDE", "SHOW", "PALETTE",
  "FADE", "REPEAT", "DEPTH", "SRCDSTMAP", "YSKIP", "SRCXY", "SIZXY", "CYCLEON", "CYCLEOFF", "JUMP", "PALETTE_VALUE",
  "FADE_VALUE", "CREG_SWAP", "CREG_SET", "CALL",
];

/** The arguments sequence.js's Command takes as raw longs, by command name; the others are 16.16. */
export const RAW = {
  SRCDSTMAP: [true, false, false],
  PALETTE_VALUE: [true, false, false],
  FADE_VALUE: [true, false, false],
  CREG_SET: [false, true, false],
  CALL: [true, true, true],
};
const ALL_RAW = [true, true, true];

/** Which arguments of command cmd (a name, or a number for an unknown command) are raw. */
export const rawArgs = (cmd) => (typeof cmd === "number" ? ALL_RAW : RAW[cmd] || [false, false, false]);

const MAGIC = 0x4d6f7645;                // 'MovE'

/**
 * A line of data/move.js as LoadMovE's struct Line holds it.
 * @param {{obj: number, inc: number, cmd: string|number, args: number[]}} l
 * @returns {{object: number, incarnation: number, command: number, arg: number[]}}
 */
function gameLine(l) {
  const raw = rawArgs(l.cmd);
  const command = typeof l.cmd === "number" ? l.cmd : COMMANDS.indexOf(l.cmd);
  if (command < 0) throw new Error(`move: unknown command ${l.cmd}`);
  return {
    object: l.obj,
    incarnation: l.inc,
    command,
    arg: l.args.map((v, i) => (raw[i] ? v : Math.round(v * 65536)) | 0),
  };
}

/**
 * A script in LoadMovE's terms.
 * @param {object} s a script of data/move.js
 */
function gameScript(s) {
  return {
    version: s.version,
    brushes: s.brushes.map((b) => ({ name: b.name, flags: b.flags })),
    strips: s.strips.map((t) => ({
      name: t.name, flags: t.flags, numLines: t.lines.length, firstLine: t.firstLine, dotLine: t.dotLine,
      leftEdge: t.window[0], topEdge: t.window[1], width: t.window[2], height: t.window[3],
      lines: t.lines.map(gameLine),
    })),
    start: s.start,
  };
}

/**
 * The MovE file of a script (unpacked), as on the disk.
 * @param {object} s a script of data/move.js
 * @returns {Uint8Array}
 */
export function encode(s) {
  const g = gameScript(s);
  const out = [];
  const w16 = (v) => out.push((v >> 8) & 0xff, v & 0xff);
  const w32 = (v) => out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  const name = (n) => { w16(n.length); for (let i = 0; i < n.length; i++) out.push(n.charCodeAt(i) & 0xff); };
  w32(MAGIC);
  w16(g.version);
  w16(g.brushes.length);
  w16(g.strips.length);
  for (const b of g.brushes) name(b.name);
  for (const t of g.strips) name(t.name);
  for (const b of g.brushes) w16(b.flags);
  for (const t of g.strips) {
    for (const v of [t.flags, t.numLines, t.firstLine, t.dotLine, t.leftEdge, t.topEdge, t.width, t.height]) w16(v);
    for (const l of t.lines) {
      w16(l.object);
      out.push(l.incarnation & 0xff, l.command & 0xff);
      for (const a of l.arg) w32(a);
    }
  }
  w16(g.start);
  return Uint8Array.from(out);
}

/**
 * @param {{SCRIPTS: Object<string, object>}} data
 */
export function build(data) {
  const byPath = new Map();
  for (const [p, s] of Object.entries(data.SCRIPTS)) byPath.set(p.toLowerCase(), { path: p, s, game: null });
  const find = (p) => (p ? byPath.get(String(p).toLowerCase()) : undefined);
  return {
    /** Every script's path, the disks' spelling. */
    paths: Object.keys(data.SCRIPTS),
    /** The script of data/move.js at path (any case), or undefined. */
    readable: (p) => find(p)?.s,
    /**
     * The script at path (any case) in LoadMovE's terms, or undefined when the path holds no MovE script.
     * @returns {{version, brushes: {name, flags}[], strips: {name, flags, numLines, firstLine, dotLine, leftEdge,
     *   topEdge, width, height, lines: {object, incarnation, command, arg}[]}[], start: number}|undefined}
     */
    script(p) {
      const e = find(p);
      if (!e) return undefined;
      return (e.game ||= gameScript(e.s));
    },
    encode,
  };
}
