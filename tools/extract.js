// tools/extract.js: cuts the game's data from your three disk images into data/ and assets/, then checks it.
//   node tools/extract.js [disk1.adf disk2.adf disk3.adf]      (npm run extract -- ...)
// Each image is accepted only by its SHA-256 (tools/adf/media.js). Every kind of data has its own extractor,
// tools/extract/<kind>.js, exporting  extract(ctx)  that writes data/<kind>.js and its assets through ctx.emit
// (tools/emit.js). ctx.raw is every file of the disks ("Desert1:dshell" -> bytes), ctx.oracle() a headless game on
// those files (tools/oracle.js) for decoding through the game's own routines. The kinds run in KINDS order, so a
// later kind may read what an earlier one wrote. Then data/manifest.js lists the kinds and assets, and
// tools/verify.js runs.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openDisks, rawFiles, defaultPaths } from "./adf/disks.js";
import { makeEmitter, literal } from "./emit.js";
import { oracle } from "./oracle.js";
import { verifyAll } from "./verify.js";

/** The kinds in the order they are extracted and built (lib/store/<kind>.js builds each in the browser). */
export const KINDS = ["disk", "texts", "tables", "fonts", "pictures", "move", "sounds", "music", "tilemaps", "desert", "phone"];

const ROOT = path.resolve(import.meta.dirname, "..");

export async function extractAll(paths, opts = {}) {
  const disks = await openDisks(paths);
  const raw = rawFiles(disks);
  for (const dir of ["data", "assets"]) fs.rmSync(path.join(ROOT, dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const emit = makeEmitter(ROOT);
  let game = null;
  const ctx = { root: ROOT, disks, raw, emit, oracle: () => (game ||= oracle(raw)), log: (...a) => console.log(...a) };
  for (const kind of KINDS) {
    const file = path.join(import.meta.dirname, "extract", `${kind}.js`);
    if (!fs.existsSync(file)) continue;
    const t = Date.now();
    const mod = await import(pathToFileURL(file).href);
    const summary = await mod.extract(ctx);
    console.log(`extract ${kind.padEnd(9)} ${summary || ""} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  }
  const media = [...disks.values()].map((d) => ({ id: d.row.id, sha256: d.row.sha256 }));
  const manifest = [
    "// data/manifest.js: what tools/extract.js wrote: the kinds of data/ in build order and every file under assets/.",
    "// lib/store/index.js fetches the assets and builds the kinds from it. Generated: do not edit.",
    "",
    `export const KINDS = ${literal(emit.kinds)};`,
    "",
    `export const MEDIA = ${literal(media)};`,
    "",
    `export const ASSETS = ${literal([...emit.assets].sort())};`,
    "",
  ].join("\n");
  fs.writeFileSync(path.join(ROOT, "data", "manifest.js"), manifest);
  console.log(`extract: ${emit.kinds.length} kinds, ${emit.assets.size} asset files`);
  if (opts.verify !== false) return verifyAll(raw, { game: ctx.oracle });
  return true;
}

if (import.meta.main || process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const noVerify = args.includes("--no-verify");
  const paths = args.filter((a) => !a.startsWith("--"));
  const ok = await extractAll(paths.length ? paths : defaultPaths(), { verify: !noVerify });
  process.exit(ok ? 0 : 1);
}
