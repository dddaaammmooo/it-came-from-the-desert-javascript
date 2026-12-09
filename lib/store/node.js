// lib/store/node.js: the store of lib/store/index.js built synchronously in Node, for the tests (which load the game
// into a vm context synchronously) and for tools/verify.js. Files are read and decoded on first use, so a test that
// touches ten pictures decodes ten. require() of the ES modules of data/ is synchronous in Node 22.12 or later.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { decodePngSync } from "../png.js";
import { decodeWav } from "../wav.js";

const require = createRequire(import.meta.url);
/** The port's root folder. */
export const ROOT = path.resolve(import.meta.dirname, "..", "..");

/** True once tools/extract.js has written data/manifest.js under root. */
export function hasStore(root = ROOT) {
  return fs.existsSync(path.join(root, "data", "manifest.js"));
}

/**
 * Build the store from root/data and root/assets.
 * @param {string} [root]
 * @param {{kinds?: string[]}} [opts] kinds: build only these (default: every kind of the manifest)
 * @returns {object} {manifest, <kind>: api, ...}
 */
export function loadStoreSync(root = ROOT, opts = {}) {
  const manifest = require(path.join(root, "data", "manifest.js"));
  const cache = new Map();
  const memo = (rel, make) => {
    if (!cache.has(rel)) {
      const file = path.join(root, rel);
      if (!fs.existsSync(file)) throw new Error(`store: ${rel} is not among the extracted files (run npm run extract)`);
      cache.set(rel, make(new Uint8Array(fs.readFileSync(file))));
    }
    return cache.get(rel);
  };
  const io = {
    png: (rel) => memo(rel, (b) => decodePngSync(b, zlib.inflateSync)),
    wav: (rel) => memo(rel, decodeWav),
    bytes: (rel) => memo(rel, (b) => b),
    has: (rel) => fs.existsSync(path.join(root, rel)),
  };
  const store = { manifest };
  for (const kind of manifest.KINDS) {
    if (opts.kinds && !opts.kinds.includes(kind)) continue;
    store[kind] = require(`./${kind}.js`).build(require(path.join(root, "data", `${kind}.js`)), io, store);
  }
  return store;
}
