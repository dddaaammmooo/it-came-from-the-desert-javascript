// tools/extract/desert.js: desert.dat as records with named fields, for data/desert.js (lib/store/desert.js). The
// file is walked as dbload.js's CreateLocTable walks it (the amiga-exposed repository's tools/formats/desertdat.py,
// proven there, in JavaScript): the optional cast and backdrop are recognised by the byte where a count's high byte
// would be, and everything the writer cannot derive is kept (the type byte after the last step, a narration type other
// than 't', the bytes after the last record). tools/verify/desert.js checks the records write back the same bytes and
// that CreateLocTable and LoadLocation read the same from the store as from the disk.
const CAST_COUNT = 100;
const BRANCH_DILOG = 0x64;                // 'd'
const BRANCH_THOUGHT = 0x74;              // 't'
const BINFO_FIXED = -2, BINFO_UNIV = -3;
const MENU_BACKGROUND = 0xfc;

/** The path of desert.dat on the disks. */
export const FILE = "Desert2:desert.dat";

/**
 * The records of desert.dat, and where each one's scenes start (the offset CreateLocTable notes, just past the name).
 * @param {Uint8Array} d
 * @returns {{RECORDS: object[], TAIL: number[], OFFSETS: number[]}}
 */
export function decode(d) {
  let o = 0;
  const byte = () => { if (o >= d.length) throw new Error(`desert: past the end at ${o}`); return d[o++]; };
  const sbyte = () => (byte() << 24) >> 24;
  const word = () => (byte() << 8) | byte();
  const string = () => {
    const n = word();
    if (o + n > d.length) throw new Error(`desert: string past the end at ${o}`);
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCharCode(d[o + i]);
    o += n;
    return s;
  };
  const binfo = () => {
    const b = { branchNum: sbyte() };
    if (b.branchNum === BINFO_FIXED) { b.day = byte(); b.loc = byte(); b.scen = byte(); }
    else if (b.branchNum === BINFO_UNIV) b.univ = string();
    return b;
  };
  const scene = () => {
    const s = { sceneNum: sbyte() };
    if (d[o] < 128 && d[o] > CAST_COUNT) {
      const n = byte() - CAST_COUNT;
      s.cast = [];
      for (let i = 0; i < n; i++) s.cast.push(string());
    }
    const nbranches = word();
    let type = byte();
    s.branches = [];
    for (let i = 0; i < nbranches; i++) {
      if (type === BRANCH_DILOG) s.branches.push({ moveName: string(), speaker: string(), speakText: string() });
      else {
        const br = { text: string() };
        if (type !== BRANCH_THOUGHT) br.type = type;
        s.branches.push(br);
      }
      type = byte();
    }
    s.endType = type;
    if (d[o] === MENU_BACKGROUND) { byte(); s.backGround = byte(); }
    s.menu = [];
    for (let i = word(); i > 0; i--) s.menu.push({ text: string(), bInfo: binfo(), eventToSet: byte() });
    s.startHour = byte();
    s.endHour = byte();
    s.eventToSet = byte();
    s.events = [];
    for (let i = byte(); i > 0; i--) s.events.push({ event: byte(), bInfo: binfo() });
    return s;
  };
  const RECORDS = [], OFFSETS = [];
  for (let n = word(); n > 0; n--) {
    const rec = { name: string(), scenes: [] };
    OFFSETS.push(o);
    for (let i = word(); i > 0; i--) rec.scenes.push(scene());
    rec.defaultBInfo = binfo();
    RECORDS.push(rec);
  }
  return { RECORDS, TAIL: Array.from(d.subarray(o)), OFFSETS };
}

export async function extract(ctx) {
  const bytes = ctx.raw.files[FILE];
  if (!bytes) throw new Error(`desert: ${FILE} is not on the disks`);
  const { RECORDS, TAIL } = decode(bytes);
  ctx.emit.module("desert", { FILE, RECORDS, TAIL }, [
    "desert.dat, the scene database, as records with named fields (lib/store/desert.js writes the file back).",
  ]);
  const scenes = RECORDS.reduce((n, r) => n + r.scenes.length, 0);
  return `${RECORDS.length} records, ${scenes} scenes`;
}
