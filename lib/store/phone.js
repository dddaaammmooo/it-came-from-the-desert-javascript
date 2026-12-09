// lib/store/phone.js: phone.dat, the telephone conversations (data/phone.js; docs/formats/phone.md in the
// amiga-exposed repository). The data module holds the days, numbers, conversations and lines with named fields; this
// builder writes the text back from them, byte for byte the disk's (tools/verify/phone.js), and phone.js's LoadPhone
// takes that text in place of the file's bytes. PhoneCall scans and cuts the text in place and CallsHeard[] holds
// offsets into it (the save file keeps them), so the game reads the file's own layout rather than the structure.
//
// data/phone.js:
//   FILE  the path ("Desert2:phone.dat")
//   DAYS  one per "*"-separated block, the first DDay 14: {before, numbers}
//         before: the lines before the first "#"; numbers: {mark, calls}, mark the "#" line as written
//         a call {from, to, lines}: the hours of its "@from/to" line as written (null for lines before any "@")
//         a line {needs?, sets?, who?, text}: "+n " (needs flag n), ">n " (sets flag n), "WHO:" (the speaker)

/** A conversation line as written. */
const lineText = (l) =>
  (l.needs !== undefined ? `+${l.needs} ` : "") + (l.sets !== undefined ? `>${l.sets} ` : "") +
  (l.who !== undefined ? `${l.who}:` : "") + l.text;

/**
 * phone.dat from its days.
 * @param {{DAYS: object[]}} data
 * @returns {Uint8Array}
 */
export function encode(data) {
  const blocks = data.DAYS.map((day) => {
    const lines = [...day.before];
    for (const number of day.numbers) {
      lines.push(number.mark);
      for (const call of number.calls) {
        if (call.from !== null) lines.push(`@${call.from}/${call.to}`);
        for (const l of call.lines) lines.push(lineText(l));
      }
    }
    return lines.join("\n");
  });
  const text = blocks.join("*\n");
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/**
 * @param {{FILE: string, DAYS: object[]}} data
 */
export function build(data) {
  const text = encode(data);
  return {
    /** The path of phone.dat, the disks' spelling. */
    path: data.FILE,
    /** The days of data/phone.js. */
    days: data.DAYS,
    /** phone.dat's bytes when p (any case) names it, else null (E.assets.file's answer for a missing file). */
    file: (p) => (p && String(p).toLowerCase() === data.FILE.toLowerCase() ? text : null),
    encode,
  };
}
