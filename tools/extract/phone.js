// tools/extract/phone.js: phone.dat as days, numbers, conversations and lines, for data/phone.js (lib/store/phone.js).
// The parse is the amiga-exposed repository's tools/formats/phone.py (proven there) in JavaScript: blocks split at
// "*\n", lines at "\n"; a "#" line starts a number, an "@from/to" line a conversation, and each conversation line is
// split into its "+n ", ">n " and "WHO:" parts as phone.js's CheckPhoneFlags and PhoneCall read them. Empty lines and
// the hours' spelling are kept, so lib/store/phone.js writes the same bytes back (tools/verify/phone.js).

/** The path of phone.dat on the disks. */
export const FILE = "Desert2:phone.dat";

const HOURS = /^@(\d+)\/(\d+)$/;
const LINE = /^(?:\+(\d+) )?(?:>(\d+) )?(?:([^ :]{1,3}):)?([\s\S]*)$/;

/** One conversation line: {needs?, sets?, who?, text}. */
function parseLine(text) {
  const m = LINE.exec(text);
  const line = {};
  if (m[1] !== undefined) line.needs = m[1];
  if (m[2] !== undefined) line.sets = m[2];
  if (m[3] !== undefined) line.who = m[3];
  line.text = m[4];
  return line;
}

/**
 * The days of phone.dat.
 * @param {Uint8Array} d
 * @returns {object[]}
 */
export function decode(d) {
  let text = "";
  for (const b of d) text += String.fromCharCode(b);
  if (text.includes("\r")) throw new Error("phone: CR in phone.dat");
  return text.split("*\n").map((block) => {
    const day = { before: [], numbers: [] };
    let call = null;
    for (const raw of block.split("\n")) {
      if (raw.startsWith("#")) {
        day.numbers.push({ mark: raw, calls: [] });
        call = null;
        continue;
      }
      if (!day.numbers.length) { day.before.push(raw); continue; }
      const calls = day.numbers[day.numbers.length - 1].calls;
      const m = HOURS.exec(raw);
      if (m) {
        call = { from: m[1], to: m[2], lines: [] };
        calls.push(call);
      } else {
        if (!call) { call = { from: null, to: null, lines: [] }; calls.push(call); }
        call.lines.push(parseLine(raw));
      }
    }
    return day;
  });
}

export async function extract(ctx) {
  const bytes = ctx.raw.files[FILE];
  if (!bytes) throw new Error(`phone: ${FILE} is not on the disks`);
  const DAYS = decode(bytes);
  ctx.emit.module("phone", { FILE, DAYS }, [
    "phone.dat, the telephone conversations, by day, number and hours (lib/store/phone.js writes the text back).",
  ]);
  let calls = 0, lines = 0;
  for (const day of DAYS) for (const n of day.numbers) for (const c of n.calls) { calls++; lines += c.lines.length; }
  return `${DAYS.length} day blocks, ${calls} conversations, ${lines} lines`;
}
