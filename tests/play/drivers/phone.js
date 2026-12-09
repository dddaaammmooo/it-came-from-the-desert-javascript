'use strict';
// tests/play/drivers/phone.js - the phone book (src/phone.js PhoneCall).
//
// 1. The driver: pathways.py "phone" -> ui.phone. The arrow onto number
//    `choice` with the stick (closed loop, Player.dial), fire; then the
//    call's lines are pressed through (status screens from WaitButton, or
//    narration pages for a 'T:' line) while PhoneCall is on the stack, and
//    what was heard is checked against the oracle's trace entry for this
//    phone input (a call's lines, "Trying to call yourself?..." or "Sorry
//    Doc, they're not in right now."). A difference is a note (the
//    original's end save and transcript decide the status, pathways.js).
//    input: {decision: 'phone', choice (0..6), hold_down_frames, arrow_y, place}
//
// 2. A suite: node tests/play/drivers/phone.js [--out DIR]
//    What the pathways do not exercise (they always dial from the arrow's
//    start, going down, once or twice a day):
//    - steering: the arrow's clamps on all four sides (x 0x40..0xAA, y
//      0x97..0xCE), every number dialled from the top (pushing down) and
//      from the bottom (pushing up), the number = (y - 0x97) / 8;
//    - every number's answer on one day as a model of FindPhoner predicts
//      it from PHONE.DAT's conversations in pathways.json (first
//      conversation whose hours hold DHour and whose '+n' holds), own
//      number, and "not in" on calling again the same day;
//    - phone-shadowed (F-032): the shadowed conversations (phone/2/0/1,
//      9/2/1, 9/2/2, 14/2/2) never heard: their shadowing pathways are run
//      in-process and their lines must not appear;
//    - DDay 0 (F-031, phone/day0): what the port does (src/phone.js stops
//      the scan at the end of PHONE.DAT: "not in"); the original runs past
//      its buffer and was never captured, so this is reported, not judged.
//    Outputs only under build/webport/play/phone-suite/.
//
// 3. The sweep's selection (kind phone and every pathway with a phone input):
//    node tests/play/drivers/phone.js --ids > ../build/webport/play/phone.ids
//    node tests/play/sweep.js --out phone --ids @../build/webport/play/phone.ids
const PHONE_TOP = 0x97, PHONE_BOTTOM = 0xCE, PHONE_LEFT = 0x40, PHONE_RIGHT = 0xAA, PHONE_ROW = 8;
const YOURSELF = "Trying to call yourself? Sorry Doc, it doesn't work that way.";
const NOT_IN = "Sorry Doc, they're not in right now.";
const flat = t => String(t || '').split(/\s+/).filter(Boolean).join(' ').toUpperCase();

// press through the call (its lines) while PhoneCall runs; the texts heard
async function hear(p){
  const heard = [];
  for (let k = 0; k < 60; k++){
    const s = await p.waitFor('*', {allowEnd: true});
    if (!p._on('PhoneCall')) return {heard, screen: s};
    if (s.kind === 'status' || s.kind === 'narration'){
      heard.push((s.lines || []).join(' '));
      await p.press();
      continue;
    }
    throw new Error(`phone: during the call the game shows ${s.kind}`);
  }
  throw new Error('phone: more than 60 screens in one call');
}

// what the oracle's trace says this phone input hears
function expectedTexts(e){
  if (!e) return null;
  if (e.result === 'self') return [YOURSELF];
  if (e.result === 'not_in') return [NOT_IN];
  return (e.lines || []).map(l => l.text);
}

async function phone(ctx, inp){
  const p = ctx.player;
  await ctx.next(['phone']);
  const r = await p.dial(inp.choice);
  if (r.number !== inp.choice) throw new ctx.Fail(`dialled ${r.number} (arrow y ${r.y}), not ${inp.choice}`);
  if (inp.arrow_y !== undefined && r.y !== inp.arrow_y)
    ctx.note(`phone: arrow at y ${r.y}, the oracle's recipe gives ${inp.arrow_y}`);
  if (ctx.gameNext) return;
  const {heard} = await hear(p);
  ctx.log(`phone ${inp.choice}: heard ${JSON.stringify(heard).slice(0, 300)}`);
  // the oracle's trace entry of this phone input (the n-th phone input)
  const nth = ctx.inputs.slice(0, ctx.index).filter(i => i.decision === 'phone').length;
  const trace = ((ctx.pathway.expected || {}).trace || []).filter(t => t.kind === 'phone');
  const want = expectedTexts(trace[nth]);
  if (!want){ ctx.note(`phone ${inp.choice}: the oracle's trace has no phone entry ${nth}: not checked`); return; }
  if (!heard.length) throw new ctx.Fail(`phone ${inp.choice}: nothing heard during the call`);
  if (flat(heard.join(' ')) === flat(want.join(' '))) return;
  const msg = `phone ${inp.choice}: heard ${JSON.stringify(heard.join(' / ').slice(0, 120))}, ` +
    `the oracle ${trace[nth].result} ${JSON.stringify(want.join(' / ').slice(0, 120))}`;
  // differs from the oracle: allowed only where the ORIGINAL's transcript
  // shows it too (a screen of the call's text that is in what the port
  // heard and not in what the oracle expects); otherwise a failure (the
  // transcript comparison only finds screens missing, not extra ones)
  if (originalShows(ctx, heard, want)) ctx.note(msg + ' (as the original showed)');
  else throw new ctx.Fail(msg);
}

// the original's transcript (build/emutest run of this pathway) has a
// status/narration screen whose every line is in `heard` and not all in `want`
const squash = t => String(t || '').toUpperCase().replace(/[^A-Z0-9?]+/g, '');
const fuzzyIn = (line, text) => new RegExp(squash(line).split('?')
  .map(x => x.replace(/[.*+^${}()|[\]\\]/g, '\\$&')).join('.')).test(text);
function originalShows(ctx, heard, want){
  const fs = require('fs'), path = require('path');
  const cov = (require('../story.js').coverage().pathways || {})[ctx.pathway.id];
  const f = cov && cov.dir && path.join(cov.dir, 'result.json');
  if (!f || !fs.existsSync(f)) return false;
  const h = squash(heard.join(' ')), w = squash(want.join(' '));
  return (JSON.parse(fs.readFileSync(f, 'utf8')).transcript || []).some(t =>
    (t.kind === 'status' || t.kind === 'narration') && squash((t.lines || []).join('')).length >= 8 &&
    (t.lines || []).every(l => !squash(l) || fuzzyIn(l, h)) &&
    !(t.lines || []).every(l => !squash(l) || fuzzyIn(l, w)));
}

module.exports = {family: 'phone', handles: {phone}, skip: null, hear, YOURSELF, NOT_IN,
  // the pathways this driver serves (kind phone and every pathway with a
  // phone input) for tests/play/sweep.js --ids @FILE
  sweepIds: pathways => pathways.filter(p => p.kind === 'phone' ||
    (p.inputs || []).some(i => i.decision === 'phone')).map(p => p.id)};

// ---- the suite ------------------------------------------------------------------
// PHONE.DAT's conversations per DDay and number, from the oracle's phone
// pathways (phone/D/N/K, dead ones included: FindPhoneEntry sees them all)
function conversations(pathways){
  const by = {};
  for (const p of pathways){
    const m = /^phone\/(\d+)\/(\d+)\/(\d+)$/.exec(p.id);
    if (!m) continue;
    const key = `${m[1]}/${m[2]}`;
    (by[key] = by[key] || [])[+m[3]] = p;
  }
  return by;
}
// FindPhoner as the model sees it (reading G.Events without CheckEvent's
// clearing): the expected texts, and the heard set updated
function model(G, convs, n, heard){
  if (G.PhonePlaces[n] === G.CurrMapLoc) return {result: 'self', texts: [YOURSELF]};
  for (const c of convs[`${G.DDay}/${n}`] || []){
    if (!c) continue;
    if (!(c.hours[0] <= G.DHour && G.DHour < c.hours[1])) continue;
    const first = c.lines[0];
    if (first.if != null && !G.Events[+first.if]) continue;
    const key = `${G.DDay}/${n}/${c.conv}`;
    if (heard.has(key)) return {result: 'not_in', texts: [NOT_IN], conv: c.conv};
    heard.add(key);
    return {result: 'call', conv: c.conv, id: c.id,
      texts: c.lines.filter((l, i) => !i || l.if == null || G.Events[+l.if]).map(l => l.text)};
  }
  return {result: 'not_in', texts: [NOT_IN]};
}

async function suite(){
  const fs = require('fs'), path = require('path');
  const play = require('../play.js');
  const story = require('../story.js');
  const pathways = require('../pathways.js');
  const {tester} = require('../../os.harness.js');
  const t = tester('play.phone');
  const argv = process.argv.slice(2);
  const OUT = argv.includes('--out') ? path.resolve(argv[argv.indexOf('--out') + 1])
    : path.join(pathways.OUT_ROOT, 'phone-suite');
  fs.mkdirSync(OUT, {recursive: true});
  const report = {steering: [], calls: [], shadowed: [], day0: null};
  const all = story.load().pathways;
  const convs = conversations(all);

  // a start state through a pathway's own seed (tools/story over the
  // port's template), with fields changed: the run's start, then the menu
  async function start(id, change = {}){
    const base = story.byId(id);
    const p = JSON.parse(JSON.stringify(base));
    Object.assign(p.precondition, change);
    const player = await play.boot({answer: null});
    const enc = story.seed(p, player.template());
    player.setSave(enc.save);
    player.setUnsaved(enc.unsaved);
    await player.yes();
    if (p.precondition.entry === 'map'){
      const route = [...(p.precondition.route || [])];
      await player.mapReady();
      await player.travel(route.length ? route[0] : p.precondition.CurrMapLoc);
    }
    return player;
  }
  const arrow = player => player.last && player.last.kind === 'phone' ? player.last.data : null;
  // hold the stick in the phone book until the arrow stops moving
  async function push(player, dirs, frames = 40){
    await player.hold(dirs, frames);
    await player.step(2);
    return Object.assign({}, arrow(player));
  }

  // ---- 1. steering and every number, from the top and from the bottom -----
  // Hilbers Field on June 14 (phone/self/0's start: number 0 is our own)
  {
    const id = 'phone/self/0';
    // rounds: from the top on a new start (each number's conversation),
    // from the bottom on another new start (each conversation again, so a
    // wrong row going up is heard as a different conversation, not hidden
    // behind "not in"), then from the top on that start ("not in")
    let player = null, heard = null;
    let round = 0;
    for (const [from, fresh] of [['top', true], ['bottom', true], ['top', false]]){
      if (fresh){ player = await start(id); heard = new Set(); }
      for (let n = 0; n < 7; n++){
        await player.choose('Make a Call');
        const s = await player.advance(['phone']);
        if (round === 0){
          t.eq(s.data.x, 0x5A, 'phone book: the arrow starts at x 0x5A');
          t.eq(s.data.y, 0x98, 'phone book: the arrow starts at y 0x98');
          let a = await push(player, 'right');
          t.eq(a.x, PHONE_RIGHT, 'arrow clamped right (0xAA)');
          a = await push(player, 'left', 60);
          t.eq(a.x, PHONE_LEFT, 'arrow clamped left (0x40)');
          a = await push(player, 'up');
          t.eq(a.y, PHONE_TOP, 'arrow clamped at the top (0x97)');
          a = await push(player, 'down', 60);
          t.eq(a.y, PHONE_BOTTOM, 'arrow clamped at the bottom (0xCE)');
          t.eq(Math.trunc((a.y - PHONE_TOP) / PHONE_ROW), 6, 'the bottom is number 6');
          a = await push(player, 'up+right', 60);
          t.ok(a.x === PHONE_RIGHT && a.y === PHONE_TOP, 'a diagonal moves both ways (top right corner)');
          report.steering.push({clamps: 'ok'});
        }
        // from the top: pushed to the top first (dial pushes down); from
        // the bottom: pushed down first (dial pushes up)
        await push(player, from === 'top' ? 'up' : 'down', 60);
        const r = await player.dial(n);
        t.eq(r.number, n, `dial ${n} from the ${from}`);
        t.ok(r.y >= PHONE_TOP + n * PHONE_ROW && r.y <= Math.min(PHONE_TOP + n * PHONE_ROW + PHONE_ROW - 1, PHONE_BOTTOM),
          `dial ${n} from the ${from}: the arrow in its row (y ${r.y})`);
        const want = model(player.G, convs, n, heard);
        // on a new start every number answers differently (its own
        // conversation, 0 our own number): the heard lines tell the row
        if (fresh) t.ok(want.result === (n ? 'call' : 'self'),
          `number ${n} (${from}, new start): the model expects ${n ? 'a conversation' : 'our own number'}, not ${want.result}`);
        const {heard: got} = await hear(player);
        const ok = flat(got.join(' ')) === flat(want.texts.join(' '));
        t.ok(ok, `DDay ${player.G.DDay} hour ${player.G.DHour} number ${n} (${from}${fresh ? ', new start' : ', again'}): ${want.result}` +
          (ok ? '' : ` heard ${JSON.stringify(got)}, expected ${JSON.stringify(want.texts)}`));
        report.calls.push({DDay: player.G.DDay, DHour: player.G.DHour, number: n, from, fresh, y: r.y,
          expected: want.result, conv: want.conv, heard: got, ok});
        round++;
      }
    }
  }

  // ---- 2. shadowed conversations are never heard ----------------------------
  // the pathway that calls the number at the shadowed conversation's hours
  // twice: the shadowing conversation, then "not in" (never the shadowed)
  const shadowed = all.filter(p => p.kind === 'phone' && /shadowed/.test(String(p.dead || '')));
  t.ok(shadowed.length >= 4, `phone-shadowed: ${shadowed.length} conversations`);
  for (const sh of shadowed){
    const m = /^phone\/(\d+)\/(\d+)\/(\d+)$/.exec(sh.id);
    const list = convs[`${m[1]}/${m[2]}`] || [];
    const by = list.find(c => c && c.conv < +m[3] && c.hours[0] === sh.hours[0] && c.hours[1] === sh.hours[1]) ||
      list.find(c => c && c.conv < +m[3] && c.hours[0] <= sh.hours[0] && c.hours[1] >= sh.hours[1]);
    const id = by && `${by.id}/again`;
    if (!by || !all.some(p => p.id === id) || pathways.skipReason(story.byId(id))){
      report.shadowed.push({id: sh.id, by: by && by.id, run: 'no runnable shadowing pathway'});
      t.ok(false, `phone-shadowed ${sh.id}: no runnable pathway calls it twice`);
      continue;
    }
    const r = await pathways.run(id, {out: path.join(OUT, 'shadowed', pathways.dirName(id))});
    const text = flat((r.transcript || []).map(x => (x.lines || []).join(' ')).join(' '));
    // a line's start is enough to count it as heard (a whole long line
    // could be split differently over screens)
    const leaked = sh.lines.filter(l => text.includes(flat(l.text).slice(0, 24)));
    const shadow = flat(by.lines[0].text);
    t.ok(r.status === 'pass', `phone-shadowed ${sh.id}: ${id} ${r.status} ${r.reason || ''}`);
    t.ok(!leaked.length, `phone-shadowed ${sh.id}: its lines never shown`);
    t.ok(text.includes(shadow), `phone-shadowed ${sh.id}: ${by.id} heard instead`);
    t.ok(text.includes(flat(NOT_IN)), `phone-shadowed ${sh.id}: calling again: not in`);
    report.shadowed.push({id: sh.id, by: by.id, run: id, status: r.status, leaked: leaked.map(l => l.text)});
  }

  // ---- 3. DDay 0 (no PHONE.DAT block): reported, not judged ------------------
  // the hospital's Make a Call (phone/1/0/0's start) on June 15
  {
    const player = await start('phone/1/0/0', {DDay: 0});
    const r = {};
    try {
      await player.choose('Make a Call');
      r.dial = await player.dial(6);
      r.heard = (await hear(player)).heard;
      r.after = play.describe(player.screen());
      t.ok(true, 'DDay 0: the port answers a call (no crash or hang)');
    } catch (x){
      r.error = `${x.name}: ${x.message}`;
      t.ok(false, `DDay 0: ${r.error}`);
    }
    report.day0 = r;
    console.log(`DDay 0 call to 6 (original never captured, F-031): ${JSON.stringify(r.heard || r.error)}`);
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  t.done();
}

if (require.main === module){
  if (process.argv.includes('--ids')){
    // the sweep's selection: node tests/play/sweep.js --ids @FILE with
    // FILE = the output of: node tests/play/drivers/phone.js --ids
    const ps = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '..', '..', '..', '..',
      'build', 'story', 'pathways.json'), 'utf8')).pathways;
    console.log(module.exports.sweepIds(ps).join('\n'));
  } else suite().catch(e => { console.error(e); process.exit(2); });
}
