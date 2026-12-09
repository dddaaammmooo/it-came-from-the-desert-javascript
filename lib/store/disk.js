// lib/store/disk.js: the names on the three disks (data/disk.js): every file the game may name, every NewDos archive
// with its directory (member name, offset from the end of the directory, length), and the boot assigns. No bytes:
// E.assets builds its tree of names from listing() in store mode (runtime/engine/assets.js), so the game's
// exists/cd/OpenNewDos/arc_open bookkeeping works as on the disks, and the other kinds of the store give the contents.

/**
 * @param {{FILES: Object<string, {size: number, members?: {name: string, offset: number, length: number}[]}>,
 *   ASSIGNS: Object<string,string>, CWD: string}} data
 */
export function build(data) {
  const names = Object.keys(data.FILES);
  return {
    /** Every "Volume:path" on the disks. */
    names,
    /** The entry of one path (exact spelling), or undefined. */
    entry: (p) => data.FILES[p],
    /** The shape E.assets.init reads: names without bytes ({stored: true}), with archive directories. */
    listing() {
      const files = {};
      for (const [p, e] of Object.entries(data.FILES)) files[p] = { stored: true, size: e.size, members: e.members || null };
      return { files, assigns: { ...data.ASSIGNS }, cwd: data.CWD };
    },
  };
}
