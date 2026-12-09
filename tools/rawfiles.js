// tools/rawfiles.js: writes every file of the three disks as JSON (base64 values) for the vm-based tests, which load
// it as the global FILES that E.assets reads. Game data: the output stays under .cache/, never in git.
//   node tools/rawfiles.js [OUT.json] [disk1.adf disk2.adf disk3.adf]
import fs from "node:fs";
import path from "node:path";
import { openDisks, rawFiles, defaultPaths } from "./adf/disks.js";

const args = process.argv.slice(2);
const out = args[0] && args[0].endsWith(".json") ? args.shift() : path.join(import.meta.dirname, "..", ".cache", "files.json");
const disks = await openDisks(args.length ? args : defaultPaths());
const raw = rawFiles(disks);
const files = {};
for (const [k, v] of Object.entries(raw.files)) files[k] = Buffer.from(v).toString("base64");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ ...raw, files }));
console.log(`rawfiles: ${Object.keys(files).length} files from ${[...disks.values()].map((d) => path.basename(d.path)).join(", ")} -> ${out}`);
