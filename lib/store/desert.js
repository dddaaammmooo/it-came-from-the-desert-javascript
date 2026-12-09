// lib/store/desert.js: desert.dat, the scene database (data/desert.js; docs/formats/desertdat.md in the amiga-exposed
// repository). The data module holds the records with named fields; this builder writes the file back from them, byte
// for byte the disk's (tools/verify/desert.js), and dbload.js's CreateLocTable and LoadLocation read that image
// through the stream open() gives, unchanged. The game keeps byte offsets into the file (LocTable[day][loc].
// fileOffset, the UnivLocs list, LocFileOff), and the save file holds them, so the reader works on the file's own
// layout rather than on the records.
//
// data/desert.js:
//   FILE      the path ("Desert2:desert.dat")
//   RECORDS   {name, scenes, defaultBInfo}: name "<day>-<location><scenario>" or "*<n>", its scenes, the default branch
//     scene   {sceneNum, cast?, branches, endType, backGround?, menu, startHour, endHour, eventToSet, events}
//             cast: the people's names (only when the file has a cast); branches: a dialogue step {moveName, speaker,
//             speakText} or a narration {text} (with its type byte when not 't'); endType: the type byte after the
//             last step; backGround: the backdrop number (only when the file names one); menu: {text, bInfo,
//             eventToSet}; events: {event, bInfo}
//     bInfo   {branchNum}, or {branchNum: -2, day, loc, scen}, or {branchNum: -3, univ}
//   TAIL      the bytes after the last record, which the game never reads

const CAST_COUNT = 100;                   // cast byte: CAST_COUNT + number of names
const BRANCH_DILOG = 0x64;                // 'd'
const BRANCH_THOUGHT = 0x74;              // 't'
const BINFO_FIXED = -2, BINFO_UNIV = -3;
const MENU_BACKGROUND = 0xfc;             // -4: a backGround byte comes before the menu

/**
 * desert.dat from its records.
 * @param {{RECORDS: object[], TAIL: number[]}} data
 * @returns {Uint8Array}
 */
export function encode(data) {
  const out = [];
  const byte = (v) => out.push(v & 0xff);
  const word = (v) => out.push((v >> 8) & 0xff, v & 0xff);
  const string = (s) => { word(s.length); for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff); };
  const binfo = (b) => {
    byte(b.branchNum);
    if (b.branchNum === BINFO_FIXED) { byte(b.day); byte(b.loc); byte(b.scen); }
    else if (b.branchNum === BINFO_UNIV) string(b.univ);
  };
  word(data.RECORDS.length);
  for (const rec of data.RECORDS) {
    string(rec.name);
    word(rec.scenes.length);
    for (const s of rec.scenes) {
      byte(s.sceneNum);
      if (s.cast) { byte(CAST_COUNT + s.cast.length); s.cast.forEach(string); }
      word(s.branches.length);
      for (const br of s.branches) {
        if ("speaker" in br) { byte(BRANCH_DILOG); string(br.moveName); string(br.speaker); string(br.speakText); }
        else { byte(br.type ?? BRANCH_THOUGHT); string(br.text); }
      }
      byte(s.endType);
      if (s.backGround !== undefined) { byte(MENU_BACKGROUND); byte(s.backGround); }
      word(s.menu.length);
      for (const item of s.menu) { string(item.text); binfo(item.bInfo); byte(item.eventToSet); }
      byte(s.startHour); byte(s.endHour); byte(s.eventToSet); byte(s.events.length);
      for (const e of s.events) { byte(e.event); binfo(e.bInfo); }
    }
    binfo(rec.defaultBInfo);
  }
  out.push(...data.TAIL);
  return Uint8Array.from(out);
}

/**
 * @param {{FILE: string, RECORDS: object[], TAIL: number[]}} data
 */
export function build(data) {
  const image = encode(data);
  return {
    /** The path of desert.dat, the disks' spelling. */
    path: data.FILE,
    /** The records of data/desert.js. */
    records: data.RECORDS,
    /** desert.dat as on the disk. */
    image,
    /**
     * A read stream over the file for dbload.js (an E.assets stream, runtime/engine/assets.js STREAMS: its read, seek
     * and close take it), or 0 when p (any case) is not desert.dat.
     */
    open: (p) => (p && String(p).toLowerCase() === data.FILE.toLowerCase()
      ? { path: data.FILE, data: image, size: image.length, pos: 0 } : 0),
    encode,
  };
}
