// tools/adf/disks.js: the three game disks as the port's extractor sees them. Each image is checked against
// media.js by SHA-256, then read as an AmigaDOS OFS volume (ofs.js). rawFiles() gives every file of the three
// volumes in the shape the webport's E.assets reads (runtime/engine/assets.js "SOURCE"): "Desert1:dshell",
// "Desert3:sfx/jet" and so on, with the assigns of Desert1:s/startup-sequence. DES4: is the RAM disk the start-up
// script fills with copies of SCORES, INSTS and ANI, so it is an assign to Desert1: here, as in the webport.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OfsVolume } from "./ofs.js";
import { matchMedium } from "./verify.js";
import { MEDIA } from "./media.js";

/** Where the disks are looked for when no paths are given: $ICFTD_ADF_DIR, else ~/icftd/original. */
export const DEFAULT_DIR = process.env.ICFTD_ADF_DIR || path.join(os.homedir(), "icftd", "original");

/** The assigns of the floppy boot (Desert1:s/startup-sequence) and the system directories of disk 1. */
export const ASSIGNS = Object.freeze({
  DES4: "Desert1:", SYS: "Desert1:", C: "Desert1:c", S: "Desert1:s", L: "Desert1:l",
  LIBS: "Desert1:libs", DEVS: "Desert1:devs", FONTS: "Desert1:fonts",
});

/**
 * The default disk paths: disk1.adf .. disk3.adf in DEFAULT_DIR, else the media.tsv names there.
 * @returns {string[]}
 */
export function defaultPaths() {
  return MEDIA.map((m, i) => {
    const short = path.join(DEFAULT_DIR, `disk${i + 1}.adf`);
    return fs.existsSync(short) ? short : path.join(DEFAULT_DIR, m.name);
  });
}

/**
 * Open and check the three disk images, in any order.
 * @param {string[]} [paths]
 * @returns {Promise<Map<string, {row: object, volume: OfsVolume, path: string, bytes: Uint8Array}>>} by volume name
 */
export async function openDisks(paths = defaultPaths()) {
  const out = new Map();
  for (const p of paths) {
    const bytes = new Uint8Array(fs.readFileSync(p));
    const row = await matchMedium(bytes, { name: p });
    if (out.has(row.volume)) throw new Error(`${p} is ${row.volume} again (already given as ${out.get(row.volume).path})`);
    const volume = new OfsVolume(bytes);
    if (volume.name !== row.volume) throw new Error(`${p}: volume ${volume.name}, expected ${row.volume}`);
    out.set(row.volume, { row, volume, path: p, bytes });
  }
  const missing = MEDIA.filter((m) => !out.has(m.volume)).map((m) => m.name);
  if (missing.length) throw new Error(`missing disk image(s): ${missing.join(", ")}`);
  return out;
}

/**
 * Every file of the three volumes, keyed "Volume:path" with the disks' own spelling.
 * @param {Map<string, {volume: OfsVolume}>} disks
 * @returns {{files: Object<string, Uint8Array>, assigns: Object<string,string>, cwd: string}}
 */
export function rawFiles(disks) {
  const files = {};
  for (const [vol, { volume }] of disks) {
    for (const e of volume.walk("")) if (e.kind === "file") files[`${vol}:${e.path}`] = volume.readByHeader(e.header);
  }
  return { files, assigns: { ...ASSIGNS }, cwd: "Desert1:" };
}
