'use strict';
// node tests/phone.test.js - phone.js's PHONE.DAT scanner on the real
// file (original/files/B/phone.dat): FindPhoner for every day, number and
// hour, with no flags and with every flag set, against an oracle built
// from tools/formats/phone.py's JSON; the heard-today ring; a whole
// PhoneCall with the stub harness.
const assert = require('assert');
const {execFileSync} = require('child_process');
const fs = require('fs');
const os_ = require('os');
const path = require('path');
const {load, DISK_B, ICFTD} = require('./storyA_harness');

const tmp = fs.mkdtempSync(path.join(os_.tmpdir(), 'storyA-'));
execFileSync('python3', [path.join(ICFTD, 'tools/formats/phone.py'), 'json',
                         path.join(DISK_B, 'phone.dat'), path.join(tmp, 'phone.json')]);
const PJ = JSON.parse(fs.readFileSync(path.join(tmp, 'phone.json'), 'utf8'));

// a parsed line as FindPhoner returns it: after its "+n " / ">n " prefixes
const shown = l => (l.who !== undefined ? l.who + ':' : '') + l.text;
// the oracle: docs/formats/phone.md's rules on the parsed file
function expected(dday, number, hour, flag){
  const day = PJ.days[14 - dday];
  if (!day || !day.numbers[number]) return null;
  for (const call of day.numbers[number].calls) {
    if (!(+call.from <= hour && +call.to > hour)) continue;
    const l = call.lines[0];
    if (l.if !== undefined && !flag(+l.if)) continue;     // "+n" with n clear: search on
    return shown(l);
  }
  return null;
}
// what PhoneCall prints of that conversation with no flags set: each line's text after "WHO:", the "+n" lines
// left out, up to the empty line that ends a block (every speaker here is printed, none narrates)
function printedCall(dday, number, hour){
  const day = PJ.days[14 - dday];
  const call = day.numbers[number].calls.find(c => +c.from <= hour && +c.to > hour && c.lines[0].if === undefined);
  const out = [];
  for (const l of call.lines) {
    if (!shown(l) && l.if === undefined && l.set === undefined) break;
    if (l.if === undefined) out.push(l.text);
  }
  return out;
}

(async () => {
  const h = load();
  const {G, C, SA} = h;
  let checked = 0, found = 0;
  for (const allFlags of [false, true]) {
    for (let dday = 14; dday >= 1; dday--)
      for (let number = 0; number < 7; number++)
        for (let hour = 0; hour < 24; hour++) {
          C.ClearEvents();
          if (allFlags) for (let e = 0; e < 256; e++) G.Events[e] = 1;
          C.ForgetCalls();
          G.DDay = dday; G.DHour = hour;
          await C.LoadPhone();
          const got = await C.FindPhoner(number);
          const want = expected(dday, number, hour, () => allFlags);
          assert.strictEqual(got ? SA.js(got) : null, want,
                             `DDay ${dday} number ${number} hour ${hour} flags ${allFlags}`);
          checked++;
          if (got) {
            found++;
            // heard: the same conversation again today is refused
            await C.LoadPhone();
            assert.strictEqual(await C.FindPhoner(number), 0, 'heard once a day');
          }
        }
  }
  assert.ok(found > 500);

  // ">5" sets event 5 when the line is examined (DDay 14, number 5)
  C.ClearEvents(); C.ForgetCalls(); G.DDay = 14; G.DHour = 10;
  await C.LoadPhone();
  const l = await C.FindPhoner(5);
  const sets5 = PJ.days[0].numbers[5].calls.find(c => c.lines[0].set === '5');
  if (l && sets5 && SA.js(l) === shown(sets5.lines[0])) assert.ok(G.Events[5]);

  // the ring wraps after CALLSPERDAY entries
  C.ForgetCalls();
  for (let i = 0; i < 21; i++) C.RememberCall({buf: G.PhoneText.buf, off: 100 + i});
  assert.strictEqual(G.NextHeard, 1);
  assert.strictEqual(G.CallsHeard[0], 120);

  // DDay 0 has no block: "not in right now" instead of running off
  G.DDay = 0; C.ForgetCalls();
  await C.LoadPhone();
  assert.strictEqual(await C.FindPhoner(2), 0);

  // a whole call: number 0 (the arrow starts on row 0), DDay 14, 10 a.m.
  C.ClearEvents(); C.ForgetCalls(); G.DDay = 14; G.DHour = 10; G.CurrMapLoc = 23;
  h.printed.length = 0;
  await C.PhoneCall({HeadDLE: {}});
  assert.deepStrictEqual(h.printed, printedCall(14, 0, 10));
  assert.ok(h.printed.length > 1);
  // calling the place you are at: phone.c's own one-line answer, not a line of the file
  G.CurrMapLoc = 20; h.printed.length = 0;
  await C.PhoneCall({HeadDLE: {}});
  assert.strictEqual(h.printed.length, 1);
  assert.notDeepStrictEqual(h.printed, printedCall(14, 0, 10).slice(0, 1));
  const yourself = h.printed.slice();
  // the literal is restored for next time (":" put back): the same line again
  h.printed.length = 0;
  await C.PhoneCall({HeadDLE: {}});
  assert.deepStrictEqual(h.printed, yourself);

  console.log(`phone.test.js: ok (${checked} lookups, ${found} conversations)`);
})().catch(e => { console.error(e); process.exit(1); });
