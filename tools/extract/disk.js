// tools/extract/disk.js: the names on the three disks, for data/disk.js (lib/store/disk.js): every file the game
// may open, each NewDos archive's directory (member name, offset from the end of the directory, length, in the
// archive's order, from the game's own E.assets archive parser), and the boot assigns.
// The AmigaDOS commands, libraries and devices of disk 1 and the two hard-disk installers are left out: the port runs
// none of them.
const SKIP = /^Desert1:(c|l|libs|devs|s)\/|^Desert1:(HD_INSTALL|HDesert)$/;

export async function extract(ctx) {
  const A = ctx.oracle().E.assets;
  const FILES = {};
  let members = 0;
  for (const [p, bytes] of Object.entries(ctx.raw.files)) {
    if (SKIP.test(p)) continue;
    const m = A.members(p);
    if (m && m.length) {
      const base = 6 + m.reduce((n, x) => n + x.name.length + 9, 0);
      FILES[p] = { size: bytes.length, members: m.map((x) => ({ name: x.name, offset: x.offset - base, length: x.length })) };
    } else FILES[p] = { size: bytes.length };
    if (m) members += m.length;
  }
  ctx.emit.module("disk", { FILES, ASSIGNS: ctx.raw.assigns, CWD: ctx.raw.cwd },
    ["the names on the three disks: files, NewDos archive directories and the boot assigns (no contents)."]);
  return `${Object.keys(FILES).length} files, ${members} archive members`;
}
