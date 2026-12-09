// tools/verify/move.js: every MovE script of the disks is in the store and nothing else is; each script encodes back
// to the member's bytes as the game's lz.js unpacks them; and LoadMovE of every script through the store links the
// same brushes and strips (names, flags, every strip field and line, the start strip, ObjCount / NameLen / NameBuf,
// arc_length) as the game's LoadMovE on the raw file. A Smash picture member and a missing name give 0 both ways.
import { createRequire } from "node:module";
import { unpacked, decode } from "../extract/move.js";

const require = createRequire(import.meta.url);

/** A headless game on the raw files whose E.store is ctx.store: the units take their store paths. */
export function storeGame(ctx) {
  require("../../tests/esm.js");
  const g = require("../../tests/game_harness.js")({ main: false, mouse: false, FILES: ctx.raw, store: false });
  g.ctx.__store = ctx.store;
  g.run("E.store = __store");
  if (!g.G.prefix_code) g.C.AllocLZWTables();
  return g;
}

/** What LoadMovE left: both lists, every strip's fields and lines (objects by kind and name), the globals. */
export function snapshot(g, start) {
  const { G } = g, jstr = g.run("jstr");
  const brushes = new Set(), out = { brushes: [], strips: [] };
  for (let b = G.BrushList; b; b = b.Next) { brushes.add(b); out.brushes.push([jstr(b.Name), b.Index, b.Flags]); }
  const ref = (o) => (!o ? o : `${brushes.has(o) ? "B" : "S"}:${jstr(o.Name)}`);
  for (let s = G.StripList; s; s = s.Next) {
    out.strips.push({
      name: jstr(s.Name), fields: [s.Index, s.Flags, s.NumLines, s.FirstLine, s.DotLine, s.LeftEdge, s.TopEdge, s.Width,
        s.Height, s.SizLines, s.MarkLine],
      lines: s.Lines ? Array.from(s.Lines, (l) => (l ? [ref(l.Object), l.Incarnation, l.Command, ...l.Arg] : l)) : s.Lines,
    });
  }
  out.start = ref(start);
  out.globals = [G.ObjCount, G.NameLen, jstr(G.NameBuf), !!G.MovEFile, G.LZWData, G.arc_length];
  return JSON.stringify(out);
}

/** LoadMovE(member) with archive arc open, from empty lists. */
export async function load(g, arc, member) {
  const { C } = g;
  await C.FreeAllStrips();
  await C.FreeAllBrushes();
  await C.OpenNewDos(arc);
  const start = await C.LoadMovE(member);
  return snapshot(g, start);
}

export async function verify(ctx) {
  const failures = [];
  const M = ctx.store.move;
  const oracle = ctx.oracle();
  let checked = 0;
  // the MovE members of the disks, through the game's own LZ
  const onDisk = new Map();
  const others = [];
  for (const [path, bytes] of unpacked(oracle, ctx.raw)) {
    if (decode(bytes)) onDisk.set(path, bytes);
    else if (path.includes("/")) others.push(path);
  }
  for (const p of onDisk.keys()) if (!M.readable(p)) failures.push(`${p}: a MovE file not in the store`);
  for (const p of M.paths) if (!onDisk.has(p)) failures.push(`${p}: in the store, not a MovE file of the disks`);
  // the round trip
  for (const p of M.paths) {
    const want = onDisk.get(p);
    if (!want) continue;
    const got = M.encode(M.readable(p));
    if (got.length !== want.length || got.some((v, i) => v !== want[i])) failures.push(`${p}: encodes to other bytes`);
  }
  // LoadMovE both ways
  const g = storeGame(ctx);
  for (const p of M.paths) {
    const i = p.lastIndexOf("/"), arc = p.slice(0, i), member = p.slice(i + 1);
    checked++;
    const want = await load(oracle, arc, member), got = await load(g, arc, member);
    if (want !== got) failures.push(`${p}: LoadMovE differs`);
  }
  // not MovE: a picture member of an archive that holds scripts, and a name on no disk
  const pic = others.find((p) => /^Desert2:BACKS\/!/.test(p));
  for (const p of [pic, "Desert2:BACKS/NOSUCHFILE"]) {
    const i = p.lastIndexOf("/"), arc = p.slice(0, i), member = p.slice(i + 1);
    checked++;
    const want = await load(oracle, arc, member), got = await load(g, arc, member);
    if (want !== got || !want.includes('"start":0')) failures.push(`${p}: LoadMovE should give 0 both ways`);
  }
  for (const x of [oracle, g]) { await x.C.FreeAllStrips(); await x.C.FreeAllBrushes(); x.C.FreeNewDos(); }
  return { checked, failures };
}
