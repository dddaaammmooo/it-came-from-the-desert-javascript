// tools/oracle.js: the game's own code run headless on the raw disk files, with no store. tools/extract.js decodes
// each file through the same routines the game uses (picload.js's SmashDecode, movefile.js, sfx.js, dbload.js ...),
// so what it writes is what the game would have decoded, and tools/verify.js compares the store's view of every
// item with this oracle's. It is tests/game_harness.js with FILES given and E.store left empty.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
require("../tests/esm.js");
const harness = require("../tests/game_harness.js");

/**
 * A headless game on raw files.
 * @param {{files: Object<string, Uint8Array>, assigns: object, cwd: string}} raw (tools/adf/disks.js rawFiles)
 * @param {object} [opt] more game_harness options
 * @returns {{ctx, run, E, G, C}}
 */
export function oracle(raw, opt = {}) {
  return harness({ main: false, mouse: false, ...opt, FILES: raw, store: false });
}
