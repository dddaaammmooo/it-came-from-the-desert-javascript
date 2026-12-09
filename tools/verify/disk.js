// tools/verify/disk.js: every name of data/disk.js is on the disks with that size, and every archive's directory
// rebuilt from it (E.assets in store mode) is byte for byte the directory on the disk.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** A headless game with the store only (no raw files): the browser's situation. */
function storeGame() {
  require("../../tests/esm.js");
  return require("../../tests/game_harness.js")({ main: false, mouse: false, raw: false });
}

export async function verify(ctx) {
  const failures = [];
  const A = ctx.oracle().E.assets;
  const S = storeGame().E.assets;
  let checked = 0;
  for (const p of ctx.store.disk.names) {
    const e = ctx.store.disk.entry(p), bytes = ctx.raw.files[p];
    checked++;
    if (!bytes) { failures.push(`${p}: not on the disks`); continue; }
    if (bytes.length !== e.size) failures.push(`${p}: size ${e.size}, disk ${bytes.length}`);
    const m = (A.members(p) || []).map((x) => `${x.name}@${x.offset}+${x.length}`);
    const s = (S.members(p) || []).map((x) => `${x.name}@${x.offset}+${x.length}`);
    if (s.join("/") !== m.join("/")) failures.push(`${p}: members differ`);
    if (e.members) {
      const st = S.open(p, 1005), dir = new Uint8Array(st.data.length);
      S.read(st, dir, dir.length);
      if (dir.some((b, i) => b !== bytes[i])) failures.push(`${p}: rebuilt directory differs from the disk's`);
    }
  }
  return { checked, failures };
}
