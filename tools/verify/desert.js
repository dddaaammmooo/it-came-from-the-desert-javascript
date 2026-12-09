// tools/verify/desert.js: the records of data/desert.js write back desert.dat byte for byte; CreateLocTable builds the
// same LocTable, LocCount and UnivLocs from the store as from the disk for scenario A and then Z (map.c's rebuild);
// LoadLocation loads the same scenes, branches, menus, events and default branch for every record.
import { FILE, decode } from "../extract/desert.js";
import { storeGame } from "./move.js";

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Run the game's async call p while stepping the clock (CreateLocTable charges its A500 time). */
export async function paced(g, p) {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  while (!done) await g.E.clock.step(1);
  return p;
}

/** JSON of game values: C strings as text, char arrays as bytes. */
function json(g, v) {
  const jstr = g.run("jstr");
  return JSON.stringify(v, (k, x) => {
    if (x && typeof x === "object" && x.buf instanceof Uint8Array && typeof x.off === "number")
      return ArrayBuffer.isView(x) ? Array.from(x) : jstr(x);
    return x;
  });
}

/** The location table and universal list after CreateLocTable of both scenarios, as game.c and map.c build them. */
export async function locTable(g) {
  const { C, G } = g;
  C.FreeNewDos();
  await C.CheckRead("Desert2:", "desert.dat", 1);
  G.index_reset = 1;
  C.ClearLocTable();
  G.ReadUnivLocs = 1;
  await paced(g, C.CreateLocTable("desert.dat", 0x41));    // 'A'
  G.ReadUnivLocs = 0;
  const a = json(g, [G.LocCount, G.FileOff, G.LocTable, G.UnivLocs]);
  await paced(g, C.CreateLocTable("desert.dat", 0x5a));    // 'Z'
  return a + json(g, [G.LocCount, G.FileOff, G.LocTable]);
}

/** One record as LoadLocation builds it. */
export async function location(g, pos) {
  const { C, G } = g;
  G.FirstScene = 0;
  G.NumScenes = 0;
  await C.LoadLocation("desert.dat", pos);
  const out = json(g, [G.LocFileOff, G.NumScenes, G.FirstScene, G.DefaultBInfo]);
  C.FreeLocation();
  return out;
}

export async function verify(ctx) {
  const failures = [];
  const D = ctx.store.desert;
  const bytes = ctx.raw.files[FILE];
  let checked = 1;
  if (!same(D.image, bytes)) failures.push(`${FILE}: the records write back other bytes`);
  const oracle = ctx.oracle(), g = storeGame(ctx);
  checked++;
  if ((await locTable(oracle)) !== (await locTable(g))) failures.push("CreateLocTable differs");
  if (g.G.LocCount !== D.records.length) failures.push(`LocCount ${g.G.LocCount}, ${D.records.length} records`);
  for (const [i, pos] of decode(bytes).OFFSETS.entries()) {
    checked++;
    if ((await location(oracle, pos)) !== (await location(g, pos))) failures.push(`record ${i} at ${pos}: LoadLocation differs`);
    if (g.G.NumScenes !== D.records[i].scenes.length) failures.push(`record ${i}: ${g.G.NumScenes} scenes loaded`);
  }
  return { checked, failures };
}
