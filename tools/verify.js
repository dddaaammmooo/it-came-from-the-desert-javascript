// tools/verify.js: the store (data/ and assets/, built by lib/store/node.js exactly as the browser builds it) against
// the disks, item by item. Each kind has its check, tools/verify/<kind>.js, exporting  verify(ctx)  that returns
// {checked, failures: [message...]}: ctx.store is the store, ctx.raw every disk file, ctx.oracle() the game's own
// code on the raw files (tools/oracle.js). A kind passes when every item it checks decodes the same both ways.
//   node tools/verify.js [disk1.adf disk2.adf disk3.adf]       (npm run verify -- ...)
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openDisks, rawFiles, defaultPaths } from "./adf/disks.js";
import { loadStoreSync } from "../lib/store/node.js";
import { oracle } from "./oracle.js";

const ROOT = path.resolve(import.meta.dirname, "..");

export async function verifyAll(raw, opts = {}) {
  const store = loadStoreSync(ROOT);
  let game = null;
  const ctx = { root: ROOT, raw, store, oracle: opts.game || (() => (game ||= oracle(raw))) };
  let ok = true;
  for (const kind of store.manifest.KINDS) {
    const file = path.join(import.meta.dirname, "verify", `${kind}.js`);
    if (!fs.existsSync(file)) { console.log(`verify  ${kind.padEnd(9)} NO CHECK`); ok = false; continue; }
    const t = Date.now();
    const { checked, failures } = await (await import(pathToFileURL(file).href)).verify(ctx);
    const pass = failures.length === 0 && checked > 0;
    ok &&= pass;
    console.log(`verify  ${kind.padEnd(9)} ${pass ? "PASS" : "FAIL"} ${checked} checked, ${failures.length} differ ` +
      `(${((Date.now() - t) / 1000).toFixed(1)} s)`);
    for (const f of failures.slice(0, 10)) console.log(`        ${f}`);
  }
  console.log(`verify: ${ok ? "PASS" : "FAIL"}`);
  return ok;
}

if (import.meta.main || process.argv[1] === import.meta.filename) {
  const paths = process.argv.slice(2);
  const raw = rawFiles(await openDisks(paths.length ? paths : defaultPaths()));
  process.exit((await verifyAll(raw)) ? 0 : 1);
}
