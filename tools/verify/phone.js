// tools/verify/phone.js: the days of data/phone.js write back phone.dat byte for byte; LoadPhone gives the same text
// from the store as from the disk; and FindPhoner finds the same conversation (its offset in the text and its line)
// both ways for every day, number and hour, with no story flags set and with all of them set.
import { FILE } from "../extract/phone.js";
import { storeGame } from "./move.js";

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** FindPhoner(number) on a fresh LoadPhone, as PhoneCall calls it: [offset, line] or 0. */
export async function find(g, dday, hour, number, allFlags) {
  const { C, G } = g, jstr = g.run("jstr");
  C.ClearEvents();
  if (allFlags) for (let e = 0; e < 256; e++) C.SetEvent(e);
  C.ForgetCalls();
  G.DDay = dday;
  G.DHour = hour;
  await C.LoadPhone();
  const p = await C.FindPhoner(number);
  return p ? `${p.off}:${jstr(p)}` : "0";
}

export async function verify(ctx) {
  const failures = [];
  const P = ctx.store.phone;
  const bytes = ctx.raw.files[FILE];
  const text = P.file(FILE);
  let checked = 1;
  if (!text || !same(text, bytes)) failures.push(`${FILE}: the conversations write back other bytes`);
  const oracle = ctx.oracle(), g = storeGame(ctx);
  checked++;
  await oracle.C.LoadPhone();
  await g.C.LoadPhone();
  if (oracle.G.PhoneSize !== g.G.PhoneSize || !same(oracle.G.PhoneText.buf, g.G.PhoneText.buf))
    failures.push("LoadPhone differs");
  let found = 0;
  for (const allFlags of [false, true])
    for (let dday = 14; dday >= 0; dday--)
      for (let number = 0; number < 7; number++)
        for (let hour = 0; hour < 24; hour++) {
          checked++;
          const want = await find(oracle, dday, hour, number, allFlags), got = await find(g, dday, hour, number, allFlags);
          if (want !== got) failures.push(`DDay ${dday} number ${number} hour ${hour}: FindPhoner differs`);
          if (want !== "0") found++;
        }
  if (found < 500) failures.push(`only ${found} conversations found`);
  oracle.C.ClearEvents();
  return { checked, failures };
}
