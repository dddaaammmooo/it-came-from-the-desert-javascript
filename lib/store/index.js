// lib/store/index.js: the game's data in the browser, as tools/extract.js wrote it: the JavaScript modules of data/
// and the PNG and WAV files of assets/. loadStore() fetches and decodes every asset file first (the game reads its
// data synchronously, so nothing may be fetched later), then builds each kind of data named in data/manifest.js
// with its builder lib/store/<kind>.js. main.js puts the result on E.store before the game starts.
//
// A builder module exports  build(data, io, store) -> the kind's API  where data is the namespace of data/<kind>.js,
// io gives the decoded asset files by their path from the port's root (io.png(rel) -> {width, height, pixels,
// palette}, io.wav(rel) -> {rate, samples}, io.bytes(rel) -> Uint8Array), and store holds the kinds built before it
// (manifest order). lib/store/node.js builds the same store synchronously for Node (tests, tools/verify.js).
import { decodePng } from "../png.js";
import { decodeWav } from "../wav.js";

/**
 * Run fn over items, at most limit at a time.
 * @template T
 * @param {T[]} items @param {number} limit @param {(item: T) => Promise<void>} fn
 */
async function pool(items, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** The io of decoded files that every builder reads (a missing path is an error: extract wrote a bad manifest). */
export function ioOf(files) {
  const need = (rel) => {
    if (!files.has(rel)) throw new Error(`store: ${rel} is not among the extracted files (run npm run extract)`);
    return files.get(rel);
  };
  return { png: need, wav: need, bytes: need, has: (rel) => files.has(rel) };
}

/**
 * Load the whole store.
 * @param {{base?: URL|string, onProgress?: (done: number, total: number, what: string) => void}} [opts]
 *   base: the port's root (default: two levels above this file)
 * @returns {Promise<object>} {manifest, <kind>: api, ...}
 */
export async function loadStore(opts = {}) {
  const base = new URL(opts.base || "../../", import.meta.url);
  const progress = opts.onProgress || (() => {});
  const manifest = await import(new URL("data/manifest.js", base).href);
  const files = new Map();
  let done = 0;
  await pool(manifest.ASSETS, 24, async (rel) => {
    const res = await fetch(new URL(rel, base));
    if (!res.ok) throw new Error(`store: ${rel}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    files.set(rel, rel.endsWith(".png") ? await decodePng(bytes) : rel.endsWith(".wav") ? decodeWav(bytes) : bytes);
    progress(++done, manifest.ASSETS.length, rel);
  });
  const io = ioOf(files);
  const store = { manifest };
  for (const kind of manifest.KINDS) {
    const [builder, data] = await Promise.all([import(`./${kind}.js`), import(new URL(`data/${kind}.js`, base).href)]);
    store[kind] = builder.build(data, io, store);
  }
  return store;
}
