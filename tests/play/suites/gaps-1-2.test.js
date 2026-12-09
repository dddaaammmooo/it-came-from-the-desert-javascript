#!/usr/bin/env node
'use strict';
// tests/play/suites/gaps-1-2.test.js - coverage gaps of the play suites,
// closed by driving the port through the play API (tests/play/play.js):
// the stick and fire only, reading the game's state (G) and its screens.
//
//   node tests/play/suites/gaps-1-2.test.js [SECTION ...] [--list] [--jobs N]
//        [--sample N | --all]        (the scan sections: how many pathways)
//
// 1. War outcomes rare in play (sections war-*):
//   war-tank       a battle with tanks on a NORMAL day (DDay > 0): the hero
//                  walks into the battle's last tank with the stick and sits
//                  in it until the ants wreck it (CheckTank: 25 bumps):
//                  DeadInTank, OutcomeText's tank text, SetHospital(196),
//                  Events[196], CurrMapLoc 29, the hospital's scene 14
//                  ("They pulled you out of that wrecked tank...") and the
//                  story oracle for that run (tools/story re-run with the
//                  war decision 'tank': expected effects, segment). No war
//                  pathway on DDay > 0 has tanks in the oracle (WGame: tanks
//                  need EV_ANT_WAR and men at the place, AMenAtLoc); the
//                  start save is therefore SEEDED with men at the battle's
//                  place (AMenAtLoc[loc] = 10: one tank), a deliberate start
//                  state (the situation map's deployment, written into the
//                  save as tools/story encodes it); documented in the log.
//   war-tank-day0  game/war/1-35A/0/0/tank PLAYED (not forced): the same bot
//                  in the 1-35A battle (DDay 0, Main Street's default men);
//                  the hospital (*30 scene 14), Accept Treatment, the ending
//                  (WinLoseFlag 3); the ORIGINAL's transcript of that
//                  pathway (it forced the tank) must appear in the port's.
//   war-won        game/war/13-1A/0/0/won and 1-1A/0/0/won played for real
//                  (tests/play/suites/action-play.test.js's war bot: grenades,
//                  and on 1-1A the four air strikes): the battle's own
//                  result (AllAntsDead or DriveEmOff, from OutcomeText's
//                  entry), ants killed, jets flown (1-1A), and the end save
//                  equal to the ORIGINAL's (which forced 'won') but for
//                  TotalAntsKilled - so the evidence (flags 235-243), flag 36,
//                  Elmer's / Ida's / the Armory's flags are the original's.
//   war-nest       the 13 nest pathways: where the hero starts against the
//                  nest (8140,8148) - within the strand limit (960 across,
//                  600 down) or not, read in the port's battle; the ones
//                  within played for real into the nest: NestFlag, the nest
//                  text, and the maze (UnderGame) that follows.
//   need: 13-1A won, 1-1A won, 2-1A nest, war-tank, war-tank-day0 must be
//   achieved (others are reported).
//
// 2. Pathways with no ORIGINAL reference (section noref): phone/day0, the
//    empty/garbage menus (F-040), the 3-23A family, ending/1/escaped,
//    ending/1/collapsed, ending/2/collapse_then_ant, game/war/1-35A/0/0/tank.
//    Re-running them on the original (tests/emu) needs the Kickstart ROM,
//    which this suite must not use: what the original left is used instead
//    (the partial transcripts of its failed or incomplete runs; the 3-23A
//    runs stopped on a map screen, timeout.png: Fortune Teller, June 13,
//    1951 - 00:00, which the emulator harness did not classify), and the
//    port's behaviour is pinned (run twice: the same screens, texts, end
//    save) and reported per id in summary.json.
//
// 3. Reverse transcript pass (sections scan:i/n): pathways the original
//    passed, run as tests/play/pathways.js does (forced games); every port
//    screen of kind map_message, narration, status or requester must match
//    some screen of the original's transcript, or belong to a class the
//    original's OCR could not see (listed in ALLOWED below): reported as
//    extra_vs_original, a failure. Also: no hidden line (segment/trace
//    'line' shown=false, text of 8+ characters, its text from desert.dat)
//    is printed, and no printed text has 'Please insert disk', 'Unprotect
//    and re-insert' or 'Unresolvable'.
//
// 4. Dialogue (the same scan runs, and section dialogue): a spy on DoDilog's
//    calls (C.DonkeyBray: the speaker bytes; G.CurrPerson: the portrait
//    slot FindPerson gave; C.SplitPages: the text) records every dialogue
//    line; the sequence must equal the oracle's (the trace's 'line' events
//    with a speaker, desert.dat's parse) in order, speaker and text.
//    scene/10-27A/{1,2}: the speaker is exactly 'Youlily-' (8 bytes, the
//    NUL past DDilog.speaker[8]), the text after it intact ('ivered, ...'),
//    and the end save equal to the original's. F-046: the donkey bray is
//    loaded exactly for speaker GLF. F-047: AntAttack (a giant ant breaking
//    into a scene with people) draws the '!Blr' blur over the portraits
//    (twice when NewPeople > 1, none at the S.W. Volcanic Cone on DDay 4).
//
// Port behaviour that differs from the original is reported as a failure
// (a PORT BUG), never fixed here. Outputs only under
// build/webport/play/gaps-1-2/.
const fs = require('fs'), path = require('path');
const {fork, execFileSync} = require('child_process');
const play = require('../play.js');
const story = require('../story.js');
const pathways = require('../pathways.js');
const ap = require('./action-play.test.js');
const drivers = require('../drivers/index.js').load();

const OUT = path.join(story.OUT, 'play', 'gaps-1-2');
const DIRS = play.DIRS;
const s16 = v => (v << 16) >> 16;

// ---- checks ---------------------------------------------------------------------
let N = 0, FAILS = [], LOG = [], INFO = {};
const log = m => { LOG.push(m); if (process.env.GAPS_VERBOSE) console.log(m); };
function ok(cond, msg){ N++; if (!cond){ FAILS.push(msg); console.log('FAIL', msg); } else log('ok ' + msg); return !!cond; }
function eq(a, b, msg){
  N++;
  if (JSON.stringify(a) !== JSON.stringify(b)){ const m = `${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`; FAILS.push(m); console.log('FAIL', m); return false; }
  log('ok ' + msg); return true;
}
const info = (k, v) => { INFO[k] = v; log(`info ${k}: ${JSON.stringify(v).slice(0, 600)}`); };

// ---- the oracle (tools/story) from python ---------------------------------------------
// synth: a pathway re-run by the oracle with the war decision replaced
// (and start fields), built like build/story/pathways.json's entries;
// lines: per pathway id, its hidden lines (with desert.dat's text) and its
// dialogue lines (trace 'line' events with a speaker) in order.
const PY = String.raw`
import sys, json, copy, re
ROOT = sys.argv[1]
sys.path.insert(0, ROOT); sys.path.insert(0, ROOT + '/tests/emu')
from tools.story import explore, expect, data
req = json.load(sys.stdin)
P = {p['id']: p for p in json.load(open(ROOT + '/build/story/pathways.json'))['pathways']}
D = None
def desert():
    global D
    if D is None:
        D = {}
        for r in data.desert().records:
            D[r['name']] = r          # a name twice (15-26A): the later one wins, as LocTable
    return D
COND = re.compile(r'^\^\s*\S+\s*')
def body(t):
    while t and t.startswith('^'):
        t2 = COND.sub('', t, count=1)
        if t2 == t: break
        t = t2
    return t
def branch_text(rec, scene, index):
    r = desert().get(rec)
    if not r: return None
    for sc in r['scenes']:
        if sc['num'] == scene:
            b = sc['branches'][index] if index < len(sc['branches']) else None
            if not b: return None
            return {'text': body(b.get('text') if 'text' in b else b.get('thought') or ''), 'speaker': b.get('speaker')}
    return None
def war_infos(pre, decs):
    res = explore.run(pre, decs)
    return [i for k, c, i in res.model.script.log if k == 'game' and i.get('game') in ('war', 'flight')]
out = {}
if req['op'] == 'synth':
    p = P[req['base']]
    pre = copy.deepcopy(p['precondition'])
    decs = [list(d) for d in p['decisions']]
    k = max(i for i, inp in enumerate(p['inputs'][:len(decs)]) if inp['decision'] == 'game' and inp.get('game') == 'war')
    decs = decs[:k + 1]
    decs[k][1] = req['outcome']
    base_info = war_infos(pre, decs)
    loc = base_info[-1]['loc'] if base_info else pre['CurrMapLoc']
    if req.get('men'):
        st = explore.seed_state(pre)
        men = copy.deepcopy(st.AMenAtLoc)
        men[loc] = list(req['men'])
        pre.setdefault('fields', {})['AMenAtLoc'] = men
    infos = war_infos(pre, decs)
    exp, inputs, completion = expect.expectation({'seed': pre, 'decisions': decs})
    q = {'id': req['id'], 'kind': 'game', 'game': 'war', 'outcome': req['outcome'], 'precondition': pre,
         'decisions': decs, 'completion': completion, 'inputs': inputs, 'expected': exp, 'reachable': True,
         'synth': {'base': req['base'], 'loc': loc, 'men': req.get('men'), 'war_info': infos[-1] if infos else None,
                   'base_war_info': base_info[-1] if base_info else None}}
    out = {'pathway': q}
elif req['op'] == 'lines':
    for pid in req['ids']:
        p = P.get(pid)
        if not p or 'expected' not in p:
            out[pid] = None; continue
        tr = p['expected'].get('trace') or []
        seg = p['expected'].get('segment') or []
        shown = set()
        for e in tr + seg:
            if e['kind'] == 'line' and e.get('shown') and e.get('text'): shown.add(e['text'])
        hidden, seen = [], set()
        for e in tr + seg:
            if e['kind'] != 'line' or e.get('shown'): continue
            key = (e['record'], e['scene'], e['index'])
            if key in seen: continue
            seen.add(key)
            b = branch_text(e['record'], e['scene'], e['index'])
            if b and b['text'] and b['text'] not in shown:
                hidden.append({'record': e['record'], 'scene': e['scene'], 'index': e['index'], 'text': b['text'], 'speaker': b['speaker']})
        dil = []
        for e in tr:
            if e['kind'] == 'line' and e.get('shown') and 'speaker' in e:
                b = branch_text(e['record'], e['scene'], e['index'])
                dil.append({'record': e['record'], 'scene': e['scene'], 'index': e['index'], 'speaker': e['speaker'],
                            'text': e.get('text'), 'raw_speaker': b['speaker'] if b else None})
        texts = []
        for e in tr:              # the whole run (the segment is a part of it)
            if e.get('shown') is False: continue
            if isinstance(e.get('text'), str) and e['kind'] != 'choose': texts.append(e['text'])
            for l in (e.get('lines') or []):
                if isinstance(l, str): texts.append(l)
                elif isinstance(l, dict) and isinstance(l.get('text'), str): texts.append(l['text'])
        out[pid] = {'hidden': hidden, 'dialogue': dil, 'end': p['expected'].get('end'), 'texts': texts}
elif req['op'] == 'text':
    out = {'texts': [branch_text(r, sc, i) for r, sc, i in req['items']]}
print(json.dumps(out))
`;
function py(req){
  const o = execFileSync('python3', ['-c', PY, story.ROOT], {input: JSON.stringify(req), maxBuffer: 256 << 20, cwd: story.ROOT});
  return JSON.parse(o.toString());
}

// ---- spies on a Player (observe only) -------------------------------------------------
// bytes of a C string argument: a JS string, a byte pointer {buf, off}, or
// a char array (a typed array: its own length bounds it, as DDilog.speaker[8])
function cbytes(s, max = 32){
  if (typeof s === 'string') return Buffer.from(s.split('\0')[0], 'latin1');
  let buf, off = 0, end;
  if (s && s.buf){ buf = s.buf; off = s.off | 0; end = Math.min(buf.length, off + max); }
  else if (ArrayBuffer.isView(s)){ buf = new Uint8Array(s.buffer, s.byteOffset, s.byteLength); end = Math.min(buf.length, max); }
  else return Buffer.alloc(0);
  let e = off;
  while (e < end && buf[e]) e++;
  return Buffer.from(buf.slice(off, e));
}
function spy(p){
  if (p._gaps) return p._gaps;
  const S = p._gaps = {dialogue: [], antAttacks: [], blurs: [], bray: []};
  const top = () => p.stack[p.stack.length - 1];
  ap.observe(p, 'DonkeyBray', a => {
    const sp = cbytes(a[0]);
    S.dialogue.push({speaker: sp.toString('latin1'), speakerHex: sp.toString('hex'), person: p.G.CurrPerson, text: null,
      frame: p.frame, len: ArrayBuffer.isView(a[0]) ? a[0].length : null,
      // C.DoDilog on the stack: called through C (evidence.c's "Now about
      // this other evidence...", not a desert.dat line); DoScene calls its
      // own DoDilog directly
      direct: p._on('DoDilog')});
  }, () => { const d = S.dialogue[S.dialogue.length - 1]; d.donkey = !!p.G.donkey_sound; S.bray.push({speaker: d.speaker, donkey: d.donkey}); });
  ap.observe(p, 'SplitPages', a => {
    const d = S.dialogue[S.dialogue.length - 1];
    if (d && d.text === null){ d.text = p._str(a[0]); d.lines = a[1]; }   // the first SplitPages after DonkeyBray: DoDilog's
  });
  // (AntAttack is not one of play.js's stack entries: our own flag)
  ap.observe(p, 'AntAttack', () => {
    S.inAnt = true;
    S.antAttacks.push({frame: p.frame, NewPeople: p.G.NewPeople, CurrMapLoc: p.G.CurrMapLoc, DDay: p.G.DDay, blur: 0, movie: null});
  }, () => { S.inAnt = false; });
  ap.observe(p, 'LoadMovE', a => {
    const at = S.antAttacks[S.antAttacks.length - 1];
    if (S.inAnt && at) at.movie = p._str(a[0]);
  });
  ap.observe(p, 'Command', a => {
    const at = S.antAttacks[S.antAttacks.length - 1];
    if (at && S.inAnt && a[0] === 1) at.blur++;   // CM_DRAW
  });
  return S;
}
// every Player made in this process (pathways.run, action-play's start)
// gets the spies before its first frame of play
const realBoot = play.boot;
let ON_PLAYER = null;
play.boot = async (opt = {}) => {
  const before = opt.beforeAnswer;
  const p = await realBoot(Object.assign({}, opt, {beforeAnswer: async q => { spy(q); if (ON_PLAYER) ON_PLAYER(q); if (before) await before(q); }}));
  return p;
};

// ---- the war: a bot that boards a tank and sits in it ----------------------------------
// The hero walks (2 px a loop) to the middle of the battle's last tank
// (SelectTank: his point strictly inside its box); once in (TankFlag) the
// stick is let go and he sits: the ants that walk into the tank's box
// count TankDeadCnt up to TANKHITS (25) and the tank is wrecked with him
// in it (DeadInTank, GameOver). If no ant has touched the tank for 3000
// frames he drives toward the nearest ant (still in the tank).
const JD = {R: 1, L: 2, D: 4, U: 8};
async function botTank(p, goal, entry, v, r, ctx){
  const G = p.G;
  p.warOutcome = null;
  const st = {f: 0, inAt: null, t: null, last: null, stuck: 0, side: 0, hits: 0, hitAt: 0};
  const say = m => { log(m); if (ctx) ctx.log(m); };
  const decide = () => {
    st.f++;
    if (st.f === 60 && (!(G.WGameFlag & 8) || !G.ActiveTanks))
      throw new ap.NotAchieved(`war: no tanks in this battle (WGameFlag ${G.WGameFlag}, ActiveTanks ${G.ActiveTanks})`, {game: 'war'});
    if (G.TankFlag){
      if (st.inAt === null){ st.inAt = p.frame; st.hitAt = p.frame; say(`tank: in tank ${G.CurrTank} at frame ${p.frame} (dude ${G.RealDudeX},${G.RealDudeY})`); }
      const t = G.CurrTank, hits = G.TankDeadCnt[t];
      if (hits !== st.hits){ st.hits = hits; st.hitAt = p.frame; }
      let dirs = 0;
      if (p.frame - st.hitAt > 3000){
        // nobody comes: toward the nearest ant (the tank drives, no fire)
        let best = null, bd = 1e9;
        for (let i = 0; i < G.MaxAnts; i++){
          const a = G.Ants[i];
          if (!a.active || a.wait < 0) continue;
          const d = Math.abs(s16(a.x) - G.TankX[t]) + Math.abs(s16(a.y) - G.TankY[t]);
          if (d < bd){ bd = d; best = a; }
        }
        if (best){
          const ex = s16(best.x) - G.TankX[t], ey = s16(best.y) - G.TankY[t];
          dirs = (ex > 8 ? DIRS.right : ex < -8 ? DIRS.left : 0) | (ey > 8 ? DIRS.down : ey < -8 ? DIRS.up : 0);
        }
      }
      p.inject({dirs, fire: false});
      return;
    }
    if (!G.DudeFlag || !G.ActiveTanks){ p.inject({dirs: 0, fire: false}); return; }
    if (st.t === null || G.TankDead[st.t]){
      st.t = -1;
      for (let i = G.ActiveTanks - 1; i >= 0; i--) if (!G.TankDead[i]){ st.t = i; break; }
      if (st.t < 0) throw new ap.NotAchieved('war: every tank is wrecked before he got in', {game: 'war'});
      say(`tank: walking to tank ${st.t} at ${G.TankX[st.t]},${G.TankY[st.t]} (dude ${G.RealDudeX},${G.RealDudeY})`);
    }
    const t = st.t, w = G.ChkXOffs[G.TankDir[t]], h = G.ChkYOffs[G.TankDir[t]];
    const tx = G.TankX[t] + (w >> 1), ty = G.TankY[t] + (h >> 1);
    const x = G.RealDudeX, y = G.RealDudeY;
    // stuck (an obstacle): sidestep for a while
    if (st.last && st.last[0] === x && st.last[1] === y) st.stuck++; else st.stuck = 0;
    st.last = [x, y];
    if (st.stuck > 8){ st.side = 40; st.stuck = 0; st.sideDir = (st.sideDir || 0) + 1; }
    let dirs;
    if (st.side > 0){
      st.side--;
      const k = st.sideDir % 4;
      dirs = [DIRS.up, DIRS.down, DIRS.left, DIRS.right][k] | (Math.abs(tx - x) > Math.abs(ty - y) ? 0 : 0);
    } else {
      const ex = tx - x, ey = ty - y;
      dirs = (ex > 1 ? DIRS.right : ex < -1 ? DIRS.left : 0) | (ey > 1 ? DIRS.down : ey < -1 ? DIRS.up : 0);
    }
    p.inject({dirs, fire: false});
  };
  await ap.drive(p, entry, decide, {max: 200000});
  const o = p.warOutcome || {};
  say(`tank: battle over at frame ${p.frame}: ${o.outcome} ${JSON.stringify(o.flags || {})} (in tank from ${st.inAt}, hits ${st.hits})`);
  return o.outcome || 'unknown';
}
// the war bot of action-play for every other goal; 'tank' is ours; the
// battle's result flags (OutcomeText's entry) and a little of its course
// are kept per Player
const apWar = ap.BOTS.war;
ap.BOTS.war = async (p, goal, entry, v, r, ctx) => {
  const G = p.G, rec = {goal, killed0: G.TotalAntsKilled, jetsSeen: 0, jets0: null, strikes: 0, maxAnts: 0};
  (p._wars = p._wars || []).push(rec);
  if (!p._warWatch){
    p._warWatch = true;
    ap.observe(p, 'DoExplode', () => {
      const w = p._wars[p._wars.length - 1];
      if (!w) return;
      if (w.jets0 === null) w.jets0 = G.JetCount;
      if (G.JetsOn && !w._on) w.strikes++;
      w._on = !!G.JetsOn;
      w.maxAnts = Math.max(w.maxAnts, G.MaxAnts);
      w.wgameflag = G.WGameFlag; w.activeTanks = G.ActiveTanks;
      w.start = [G.StartDudeX, G.StartDudeY]; w.nest = [G.NestX, G.NestY]; w.noNest = G.NoNest;
    });
  }
  let got;
  try { got = goal === 'tank' ? await botTank(p, goal, entry, v, r, ctx) : await apWar(p, goal, entry, v, r, ctx); }
  finally {
    rec.outcome = p.warOutcome;
    rec.jetsLeft = G.JetCount;
    rec.killed = G.TotalAntsKilled - rec.killed0;
    delete rec._on;
  }
  return got;
};

// ---- a pathway, its games played (action-play's attempt), with a record ---------------
// opt: as action-play's attempt (variant, clock, now, force, seed); the
// Player of the run is kept (ON_PLAYER) for the checks
async function playReal(pw, opt = {}){
  let player = null;
  ON_PLAYER = q => { player = q; };
  try {
    const res = await ap.attempt(pw, opt);
    return {res, player};
  } finally { ON_PLAYER = null; }
}
// variants x clocks until the pathway's own game comes (as playPathway)
async function playUntil(pw, opt = {}){
  const variants = opt.variants || 4, clocks = opt.clocks || 8, tries = [];
  let last = null;
  for (let c = 0; c < clocks; c++){
    for (let v = 0; v < variants; v++){
      const r = await playReal(pw, Object.assign({}, opt, {variant: v, clock: c, now: 562000000000 + c * 60000}));
      tries.push({variant: v, clock: c, status: r.res.status, reason: (r.res.reason || '').slice(0, 160)});
      last = r;
      if (r.res.status !== 'not-achieved'){ last.tries = tries; return last; }
    }
  }
  last.tries = tries;
  return last;
}
function saveRun(name, res, extra = {}){
  const dir = path.join(OUT, 'runs', name.replace(/\//g, '_'));
  fs.mkdirSync(dir, {recursive: true});
  const {log: lines, end, ...rest} = res;
  if (end) fs.writeFileSync(path.join(dir, 'end.ICFTD'), end);
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(Object.assign(rest, extra), null, 1));
  fs.writeFileSync(path.join(dir, 'log.txt'), (lines || []).join('\n') + '\n');
  return dir;
}
const origDir = id => { const c = (story.coverage().pathways || {})[id]; return c && c.dir && fs.existsSync(c.dir) ? c.dir : null; };
const origFile = (id, f) => { const d = origDir(id); return d && fs.existsSync(path.join(d, f)) ? path.join(d, f) : null; };

// ---- sections -------------------------------------------------------------------------
const SECTIONS = {};
function section(name, fn){ SECTIONS[name] = fn; }

// (1a) a tank on a normal day
const TANK_BASE = 'game/war/4-12A/0/0/killed';
section('war-tank', async () => {
  const pw = py({op: 'synth', base: TANK_BASE, outcome: 'tank', men: [10, 0, 0, 0], id: 'gaps/war/4-12A/tank'}).pathway;
  const si = pw.synth;
  info('tank.synth', {base: si.base, loc: si.loc, DDay: pw.precondition.DDay, war_info: si.war_info, base_war_info: si.base_war_info,
    end: pw.expected.end, final: pw.expected.final});
  log(`seeded start state: AMenAtLoc[${si.loc}] = [10,0,0,0] (one tank), the rest as ${si.base}'s precondition (tools/story encoding)`);
  ok(pw.precondition.DDay > 0, `a normal day (DDay ${pw.precondition.DDay})`);
  ok(si.war_info && si.war_info.tanks, 'the oracle: tanks in this battle (EV_ANT_WAR and men here)');
  ok(si.base_war_info && !si.base_war_info.tanks, `the unseeded pathway has none (why the seed: no DDay > 0 war pathway has tanks)`);
  const segHosp = pw.expected.segment.filter(e => e.kind === 'hospital').map(e => e.reason);
  ok(segHosp.includes(196), `the oracle: hospital 196 (${JSON.stringify(segHosp)})`);
  // the encoded seed against the base pathway's ORIGINAL seed: only the men differ
  const tmpl = await (async () => { const q = await realBoot({answer: null}); return q.template(); })();
  const enc = story.seed(pw, tmpl);
  const os = origFile(TANK_BASE, 'seed.ICFTD');
  if (os){
    const d = story.diff(enc.save, fs.readFileSync(os)).diffs;
    info('tank.seed_vs_base_original', d);
    ok(d.every(x => /^AMenAtLoc/.test(x)), `the seed differs from ${TANK_BASE}'s original seed only in AMenAtLoc: ${d.join('; ').slice(0, 200)}`);
  }
  let got = null;
  for (let v = 0; v < 2 && !(got && got.res.status !== 'not-achieved'); v++)
    got = await playReal(pw, {variant: v, seed: 'encode'});
  const {res, player: p} = got;
  saveRun('war-tank', res, {pathway: pw});
  info('tank.result', {status: res.status, reason: res.reason, games: res.games, oracle: res.oracle});
  const war = (p._wars || []).find(w => w.goal === 'tank');
  const o = war && war.outcome || {};
  ok(war && war.wgameflag & 8, `WGame had tanks (WGameFlag ${war && war.wgameflag}, ActiveTanks ${war && war.activeTanks})`);
  eq(o.outcome, 'tank', 'the battle ended with him in a wrecked tank (OutcomeText: DeadInTank)');
  ok(o.flags && o.flags.DeadInTank === 1 && !o.flags.DudeDead, `DeadInTank 1, DudeDead 0 (${JSON.stringify(o.flags)})`);
  ok(p.printed.some(t => /tank shuddered as if it were being shaken like a leaf/i.test(t)), "OutcomeText's tank text printed");
  ok(res.status === 'pass' || res.status === 'as-original', `the run against the oracle's expectation for the tank: ${res.status} ${res.reason}`);
  eq(res.oracle || [], [], 'oracle: no differences (end state, effects, segment)');
  ok(p.printed.some(t => /pulled you out of that wrecked tank/i.test(t)), "the hospital's tank scene (*30 scene 14): 'They pulled you out of that wrecked tank...'");
  ok(SETHOSP.some(h => h.player === p && h.arg === 196 && h.after.Events196 === 1 && h.after.CurrMapLoc === 29),
    `SetHospital(196): Events[196] 1, CurrMapLoc 29 (${JSON.stringify(SETHOSP.filter(h => h.player === p).map(h => ({arg: h.arg, after: h.after})))})`);
});
// SetHospital's calls (arg, and Events[196] / CurrMapLoc right after), all Players
const SETHOSP = [];
{
  const inner = play.boot;
  play.boot = async (opt = {}) => {
    const before = opt.beforeAnswer;
    return inner(Object.assign({}, opt, {beforeAnswer: async q => {
      ap.observe(q, 'SetHospital', null, a => SETHOSP.push({player: q, arg: a[0], frame: q.frame,
        after: {Events196: q.G.Events[196], CurrMapLoc: q.G.CurrMapLoc}}));
      if (before) await before(q);
    }}));
  };
}

// (1b) the day-0 tank, played: 1-35A
section('war-tank-day0', async () => {
  const id = 'game/war/1-35A/0/0/tank';
  const pw = story.byId(id);
  let got = null;
  for (let v = 0; v < 2 && !(got && got.res.status !== 'not-achieved'); v++) got = await playReal(pw, {variant: v});
  const {res, player: p} = got;
  saveRun('war-tank-day0', res);
  info('tank0.result', {status: res.status, reason: res.reason, games: res.games, ending: res.ending, transcript_vs_original: res.transcript_vs_original});
  const war = (p._wars || []).find(w => w.goal === 'tank');
  eq(war && war.outcome && war.outcome.outcome, 'tank', 'played: DeadInTank');
  ok(SETHOSP.some(h => h.player === p && h.arg === 196 && h.after.Events196 === 1 && h.after.CurrMapLoc === 29), 'SetHospital(196): Events[196], CurrMapLoc 29');
  ok(p.printed.some(t => /pulled you out of that wrecked tank/i.test(t)), 'the hospital: *30 scene 14');
  eq(res.ending && res.ending.flag, 3, 'the ending: WinLoseFlag 3 (hospital/196, flag/196 oracle)');
  // the original forced the tank in this pathway: its screens must come up
  const o = origFile(id, 'result.json');
  ok(!!o, `the original's transcript of ${id} exists`);
  if (o){
    const tr = JSON.parse(fs.readFileSync(o, 'utf8')).transcript;
    const miss = pathways.compareTranscripts(tr, p.transcript, false);
    eq(miss, [], "every screen of the original's run comes up in the port's, in order");
    const extra = extraVsOriginal(tr, p.transcript, p, (py({op: 'lines', ids: [id]})[id] || {}).texts);
    eq(extra.map(e => e.what), [], 'no port screen the original did not show (reverse pass)');
  }
  ok(res.status === 'pass' || res.status === 'as-original', `status ${res.status}: ${res.reason}`);
});

// (1c) won, played: 13-1A (grenades), 1-1A (grenades and the jets)
for (const [id, needJets] of [['game/war/13-1A/0/0/won', false], ['game/war/1-1A/0/0/won', true]]){
  section('war-won:' + id.split('/')[2], async () => {
    const pw = story.byId(id);
    const got = await playUntil(pw, {variants: 4, clocks: 8});
    const {res, player: p} = got;
    saveRun('war-won_' + id.split('/')[2], res, {tries: got.tries});
    info(id, {status: res.status, reason: res.reason, games: res.games, tries: got.tries.length,
      vs_original: res.vs_original, play_diffs: res.play_diffs});
    const war = (p._wars || []).filter(w => w.goal === 'won').pop();
    const o = war && war.outcome || {};
    eq(o.outcome, 'won', `${id}: won for real (${got.tries.length} tries)`);
    ok(o.flags && (o.flags.AllAntsDead || o.flags.DriveEmOff), `${id}: AllAntsDead or DriveEmOff at OutcomeText (${JSON.stringify(o.flags)})`);
    ok(war && war.killed > 0, `${id}: ants killed for real (${war && war.killed}; TotalAntsKilled ${o.flags && o.flags.TotalAntsKilled})`);
    if (needJets) ok(war && war.strikes > 0 && war.jetsLeft < war.jets0, `${id}: air strikes flown (${war && war.strikes}, jets ${war && war.jets0} -> ${war && war.jetsLeft})`);
    ok(p.printed.some(t => /last mutation collapsed|had enough\. The rest of the column/i.test(t)), `${id}: the won text`);
    eq(res.vs_original, 'same', `${id}: end save equal to the original's but for TotalAntsKilled (evidence, flags 36, 235-243, Elmer, Ida, Armory)`);
    eq(res.vs_original_diffs || [], [], `${id}: no other field differs`);
    // the fields the gap names, explicitly
    const oe = origFile(id, 'end.ICFTD');
    if (oe && res.end){
      const a = story.decode(res.end), b = story.decode(fs.readFileSync(oe));
      const flagsOf = f => (f.flags || f.Events || []);
      const pick = f => ({ev: [36, 235, 236, 237, 238, 240, 241, 242, 243].map(k => Array.isArray(f.Events) ? f.Events[k] : (flagsOf(f).includes ? +flagsOf(f).includes(k) : null)),
        evidence: f.evidence, EvidenceGiven: f.EvidenceGiven, EvidenceSeen: f.EvidenceSeen});
      eq(pick(a), pick(b), `${id}: flags 36/235-243 and evidence as the original's`);
      eq(a.Events, b.Events, `${id}: every event flag as the original's (Elmer, Ida, the Armory included)`);
    }
    ok(res.status === 'pass' || res.status === 'as-original', `${id}: status ${res.status} ${res.reason}`);
  });
}

// (1d) the nest
section('war-nest', async () => {
  const ids = story.load().pathways.filter(q => /^game\/war\/.*\/nest$/.test(q.id)).map(q => q.id);
  const rows = [];
  for (const id of ids){
    const pw = story.byId(id);
    // the games before the battle (another battle, a giant ant) forced as
    // tests/emu did; the battle into the nest and the maze after it real
    const keys = gameKeys(pw), own = keys.filter(k => k.game === 'war' && k.outcome === 'nest').pop();
    const before = keys.filter(k => k.k0 < own.k0).map(k => k.key);
    const after = keys.filter(k => k.k0 === own.k0 && k.i > own.i).map(k => k.key);
    const got = await playReal(pw, {variant: 0, force: before});
    let {res, player: p} = got;
    let war = (p._wars || []).find(w => w.goal === 'nest');
    const row = {id, start: war && war.start, nest: war && war.nest, noNest: war && war.noNest};
    if (war && war.start){
      const dx = Math.abs(war.nest[0] + 10 - war.start[0]), dy = Math.abs(war.nest[1] + 10 - war.start[1]);
      row.within = dx <= 950 && dy <= 590;
      row.reach = [dx, dy];
    }
    if (row.within && res.status === 'not-achieved'){
      // as action-play's playPathway: every variant on every clock, the
      // earlier games real first (their kills open the nest), then forced
      let last = null;
      ON_PLAYER = q => { last = q; };
      try { res = await ap.playPathway(id, {out: path.join(OUT, 'nest-play'), variants: 4, clocks: 8}); }
      finally { ON_PLAYER = null; }
      p = last; row.tries = (res.tries || []).length;
      war = (p._wars || []).filter(w => w.goal === 'nest').pop();
    }
    row.status = res.status; row.reason = (res.reason || '').slice(0, 160);
    row.outcome = war && war.outcome && war.outcome.outcome;
    row.maze = (res.games || []).filter(g => g.game === 'maze').map(g => `${g.mode}:${g.achieved}`);
    row.nestText = p.printed.some(t => /dropped through the nest opening/i.test(t));
    rows.push(row);
    saveRun('war-nest_' + id.split('/')[2], res);
  }
  info('nest.rows', rows);
  for (const r of rows){
    if (r.within === false) { log(`nest ${r.id}: start ${r.start} beyond the strand limit from the nest ${r.nest}: nest cannot be played`); continue; }
    if (r.status === 'not-achieved' && r.id !== 'game/war/2-1A/0/0/nest'){ log(`nest ${r.id}: within reach, not achieved (bots): ${r.reason}`); continue; }
    eq(r.outcome, 'nest', `${r.id}: NestFlag (walked into the nest)`);
    ok(r.nestText, `${r.id}: the nest text`);
    ok(r.maze.length && r.maze.every(m => !/not reached/.test(m)), `${r.id}: the maze follows (${r.maze})`);
    ok(r.status === 'pass' || r.status === 'as-original', `${r.id}: status ${r.status} ${r.reason}`);
  }
  ok(rows.some(r => r.id === 'game/war/2-1A/0/0/nest' && r.outcome === 'nest'), 'need: 2-1A nest played for real');
  info('nest.within', rows.filter(r => r.within).map(r => r.id));
});

// the game inputs of a pathway as action-play keys them: "<input>:<index in its run>"
function gameKeys(pw){
  const inputs = pw.inputs || [], out = [];
  for (let k = 0; k < inputs.length; k++){
    if (inputs[k].decision !== 'game') continue;
    const gr = play.gameRun(inputs, k);
    gr.run.forEach((r, i) => out.push({key: `${k}:${i}`, k0: k, i, game: r.game, outcome: String(r.outcome)}));
    k = gr.next - 1;
  }
  return out;
}

// ---- (2) pathways with no ORIGINAL reference -------------------------------------------
// A run of the pathway's own inputs with forced games (as pathways.js,
// without its skip rule: the oracle's model stops on these), recording
// what the port shows; the end: the map + save sign, or an ending.
async function runNoRef(id){
  const pw = story.byId(id);
  const lines = [];
  const L = m => lines.push(m);
  let p = null;
  ON_PLAYER = q => { p = q; };
  const out = {id, status: null, reason: ''};
  try {
    const ctx = await ap.start(pw, {logLines: lines});
    const inputs = pw.inputs || [];
    for (let k = 0; k < inputs.length; k++){
      const inp = inputs[k];
      ctx.index = k; ctx.gameRun = null;
      if (inp.decision === 'game'){
        const gr = play.gameRun(inputs, k);
        if (!gr.run.length) continue;
        ctx.gameRun = gr.run; k = gr.next - 1;
      }
      const nxt = inputs[k + 1];
      ctx.gameNext = !!(nxt && nxt.decision === 'game');
      L(`input ${k}: ${JSON.stringify(inp).slice(0, 160)}`);
      await drivers.handler(inp)(ctx, inp);
    }
    // to the map (or an ending)
    try {
      for (let i = 0; i < 40; i++){
        const s = await p.advance(['map', 'menu', 'ending'], {allowEnd: true});
        if (s.kind === 'map') break;
        if (s.kind === 'menu' && !(s.items || []).length){
          // an empty menu (F-040): nothing drawn; fire takes whatever the
          // game has as the choice - recorded
          const rec = {data: s.data, selected: s.selected, frame: p.frame};
          await p.press({strict: false});
          await p.step(5);
          Object.assign(rec, {menu_choice: p.G.menu_choice, menu_action: p.G.menu_action, after: play.describe(p.screen())});
          (out.emptyMenus = out.emptyMenus || []).push(rec);
          continue;
        }
        if (s.kind === 'menu'){
          (out.menusAfter = out.menusAfter || []).push(s.items);
          let j = s.items.findIndex(t => /accept treatment/i.test(t));
          if (j < 0) j = s.items.findIndex(t => /map/i.test(t));
          await p.choose(j >= 0 ? j : 0);
          continue;
        }
        break;
      }
      if (p.ended()){ out.ending = await p.ending(); out.status = 'ended'; }
      else { await p.mapReady(); out.end = await p.save(); out.status = out.end ? 'saved' : 'no-save'; }
    } catch (x){
      if (x instanceof play.Ended){ out.ending = await p.ending(); out.status = 'ended'; }
      else throw x;
    }
  } catch (x){
    out.status = 'error'; out.reason = `${x.name}: ${x.message}`; out.stack = x.stack;
  } finally { ON_PLAYER = null; }
  if (p){
    out.transcript = p.transcript; out.printed = p.printed; out.frames = p.frame;
    out.dialogue = p._gaps ? p._gaps.dialogue : [];
    out.forced = p.forced; out.lastScreen = play.describe(p.screen());
    out.clock = p.clock(); out.CurrMapLoc = p.G.CurrMapLoc; out.DDay = p.G.DDay;
  }
  out.log = lines;
  return out;
}
const NOREF = ['phone/day0', 'choice/1-24A/0/1', 'choice/*30/14/1', 'choice/*30/15/1', 'choice/7-32A/1/1', 'scene/7-32A/2',
  'choice/3-23A/0/0', 'scene/3-23A/0', 'game/bigant/3-23A/0/no_giant_ant', 'game/war/3-23A/0/0/killed',
  'game/war/3-23A/0/0/shelled', 'game/war/3-23A/0/0/stranded', 'game/war/3-23A/0/0/won',
  'ending/1/escaped', 'ending/1/collapsed', 'ending/2/collapse_then_ant', 'game/war/1-35A/0/0/tank'];
const NOT_IN = "Sorry Doc, they're not in right now.";
for (const id of NOREF) section('noref:' + id, async () => {
  const a = await runNoRef(id), b = await runNoRef(id);
  const strip = r => ({status: r.status, transcript: (r.transcript || []).map(t => { const {frame, ...x} = t; return x; }),
    printed: r.printed, end: r.end ? r.end.toString('hex') : null, ending: r.ending});
  saveRun('noref_' + id, Object.assign({}, a, {log: a.log}), {});
  const rep = {status: a.status, reason: a.reason, frames: a.frames, ending: a.ending, lastScreen: a.lastScreen, emptyMenus: a.emptyMenus, menusAfter: a.menusAfter,
    menus: (a.transcript || []).filter(t => t.kind === 'menu').map(t => t.items),
    lastTexts: (a.printed || []).slice(-6)};
  info('noref ' + id, rep);
  ok(a.status !== 'error', `${id}: the port runs it (${a.status} ${a.reason || ''})`);
  eq(strip(a), strip(b), `${id}: the port's behaviour is the same in two runs (screens, texts, end save)`);
  const cov = (story.coverage().pathways || {})[id] || {};
  // what the original left of these runs
  if (/3-23A/.test(id)){
    // the original's runs stopped on a map screen (timeout.png): Fortune
    // Teller, June 13, 1951 - 00:00, after loading the seed
    const m = (a.transcript || []).find(t => t.kind === 'map' && t.place);
    ok(m && play.norm(m.place) === play.norm('Fortune Teller') && /JUNE 13, 1951 - 00:00/.test(play.norm(m.date)),
      `${id}: the first map after the load shows what the original's timeout.png shows (Fortune Teller, June 13, 1951 - 00:00): ${m && m.place} ${m && m.date}`);
    const o = cov.superseded ? null : (cov.dir && path.join(cov.dir, 'result.json'));
    const odir = ['gfix1', 'game1'].map(r => path.join(story.ROOT, 'build', 'emutest', 'runs', r, 'pathways', pathways.dirName(id), 'result.json')).find(f => fs.existsSync(f));
    if (odir){
      const tr = JSON.parse(fs.readFileSync(odir, 'utf8')).transcript || [];
      eq(pathways.compareTranscripts(tr, a.transcript, false), [], `${id}: the original's partial transcript comes up in the port's`);
    }
  }
  if (/^ending\//.test(id) || id === 'game/war/1-35A/0/0/tank'){
    const o = origFile(id, 'result.json');
    if (o){
      const tr = JSON.parse(fs.readFileSync(o, 'utf8')).transcript || [];
      eq(pathways.compareTranscripts(tr, a.transcript, false), [], `${id}: the original's (incomplete) transcript comes up in the port's`);
      const ex = extraVsOriginal(tr, a.transcript, null);
      info('noref extra ' + id, ex);
    }
    const pw = story.byId(id);
    const want = pw.expected.ending != null ? pw.expected.ending : ((pw.expected.effects.unsaved || {}).WinLoseFlag || [0, null])[1];
    eq(a.ending && a.ending.flag, want, `${id}: the ending (WinLoseFlag)`);
  }
  if (id === 'phone/day0' || /^choice\/(1-24A\/0\/1|\*30\/1[45]\/1)$/.test(id)){
    // F-031: the port's FindPhoner stops at PHONE.DAT's end: "not in"; the
    // original reads past its buffer (never captured: reported, not judged)
    const heard = (a.printed || []).filter(t => /Sorry Doc|Trying to call/i.test(t));
    info('phone day0 heard ' + id, heard);
    ok(heard.some(t => play.norm(t) === play.norm(NOT_IN)), `${id}: the day-0 call: the port answers "not in" (F-031; no original capture)`);
  }
  if (/7-32A/.test(id)){
    // F-040: the empty menu: what the port draws and does
    const menus = (a.transcript || []).filter(t => t.kind === 'menu');
    info('garbage menu ' + id, {menus: menus.map(m => ({items: m.items, selected: m.selected})), empty: a.emptyMenus,
      end: a.end ? story.decode(a.end) && {CurrMapLoc: a.CurrMapLoc, DDay: a.DDay, clock: a.clock} : null});
    ok((a.emptyMenus || []).length > 0, `${id}: the empty menu comes up (nothing drawn) and takes fire (${JSON.stringify(a.emptyMenus)})`);
  }
});

// ---- (3)+(4) the scan: reverse transcript pass, hidden lines, disk texts, dialogue -----
// Port screens the original's OCR never captured as such (allowed):
//   - gametext / message kinds are not checked (the original called game
//     texts status; they are matched by compareTranscripts);
//   - a status line that is a dialogue line (DoDilog's AnimateUntilClick):
//     the original's harness pressed dialogue away without a transcript
//     entry (tests/emu ui: no dialogue kind);
//   - a requester the run itself makes (load at the start, save at the end).
const CHECKED = new Set(['map_message', 'narration', 'status', 'requester']);
const fuzzy = s => new RegExp(s.split('?').map(x => x.replace(/[.*+^${}()|[\]\\]/g, '\\$&')).join('.'));
const TXT = new Set(['narration', 'status', 'gametext', 'message', 'map_message', 'ending']);
// does original screen o show port screen q (the same screen, as the
// original's OCR read it)? the port's text must hold every OCR'd line
function covers(o, q){
  const norm = play.norm;
  if (q.kind === 'map_message'){
    if (o.kind === 'map_message' || (o.kind === 'map' && o.message)) return !o.message || fuzzy(norm(o.message)).test(norm(q.message));
    if ((o.kind === 'menu' || o.kind === 'status' || o.kind === 'narration'))
      return [...(o.items || []), ...(o.lines || [])].some(l => norm(l).length > 6 && fuzzy(norm(l)).test(norm(q.message)));
    return false;
  }
  if (q.kind === 'requester') return o.kind === 'requester' && o.what === q.what;
  // narration / status: an original text screen (or the one-pen menu the
  // OCR made of it) with a line of it
  const text = norm((q.lines || []).join(' '));
  const ls = (o.kind === 'menu' ? (o.items || []) : TXT.has(o.kind) ? (o.lines || []) : []).map(norm).filter(l => l.replace(/[^A-Z0-9]/g, '').length >= 4);
  return ls.length > 0 && ls.some(l => fuzzy(l).test(text));
}
// The original's transcript is what its harness waited at: a screen it
// pressed through on its way (a later page of a narration or a map
// message, the texts before a forced game) may be missing from it. A port
// screen the original's transcript does not show is therefore EXTRA only if
// nothing accounts for it:
//   - not a later page of a screen that matched (the same kind, next);
//   - not a line the oracle's trace shows for this run (desert.dat lines,
//     the phone's lines), oracleTexts;
//   - not a dialogue line (DoDilog's status bar; the original's harness has
//     no dialogue kind).
// Repeats: a text screen shown more often (not in a row) than the oracle's
// trace and the original's transcript show it is extra too (a duplicated
// scene).
function extraVsOriginal(orig, port, p, oracleTexts = null){
  const dlg = p && p._gaps ? p._gaps.dialogue.map(d => play.norm(d.text || '')).filter(Boolean) : [];
  const otext = (oracleTexts || []).map(play.norm);
  const textOf = q => q.kind === 'map_message' ? (q.message || '') : (q.lines || []).join(' ');
  const out = [];
  let prevOk = null;
  const seen = new Map();
  for (const q of port || []){
    if (!CHECKED.has(q.kind)){ prevOk = null; continue; }
    const text = textOf(q), nt = play.norm(text);
    if (q.kind !== 'requester' && nt.replace(/[^A-Z0-9]/g, '').length < 4) continue;   // inkless
    let why = null;
    if ((orig || []).some(o => covers(o, q))) why = 'original';
    else if (prevOk && prevOk.kind === q.kind && q.kind !== 'requester') why = 'next page';
    else if (q.kind !== 'requester' && otext.some(t => t.includes(nt.slice(0, 60)) || nt.includes(t.slice(0, 60)) && t.length >= 8)) why = 'oracle';
    else if (q.kind === 'status' && dlg.some(d => d.includes(nt.slice(0, 40)))) why = 'dialogue';
    if (!why){ out.push({kind: q.kind, what: `${q.kind} ${JSON.stringify(text || q.what).slice(0, 90)}`, frame: q.frame}); prevOk = null; continue; }
    prevOk = q;
    if (q.kind === 'narration' || q.kind === 'status' || q.kind === 'map_message'){
      const k = q.kind + '|' + nt;
      seen.set(k, {q, n: ((seen.get(k) || {}).n || 0) + 1});
    }
  }
  // repeats (a screen recorded again only when another came between)
  for (const [k, {q, n}] of seen){
    if (n < 2) continue;
    const nt = k.slice(k.indexOf('|') + 1);
    const inOracle = otext.filter(t => t.includes(nt.slice(0, 60))).length;
    // the original's screens showing it, its own repeats (in a row) as one
    let inOrig = 0, last = -2;
    (orig || []).forEach((o, i) => { if (covers(o, q)){ if (i !== last + 1) inOrig++; last = i; } });
    if (n > Math.max(inOracle, 1) && n > inOrig) out.push({kind: 'repeat', what: `repeat x${n} ${JSON.stringify(nt).slice(0, 80)}`});
  }
  return out.filter((e, i) => !i || e.what !== out[i - 1].what);
}
const DISK = /Please insert disk|Unprotect and re-insert|Unresolvable/i;
function scanIds(){
  const cov = story.coverage().pathways || {};
  const all = story.load().pathways.filter(q => q.expected && !pathways.skipReason(q) && cov[q.id] && cov[q.id].status === 'pass' && !cov[q.id].sibling &&
    cov[q.id].dir && fs.existsSync(path.join(cov[q.id].dir, 'result.json'))).map(q => q.id);
  if (process.env.GAPS_IDS) return process.env.GAPS_IDS.split(',').filter(id => all.includes(id));
  const a = process.argv.slice(2);
  const si = a.indexOf('--sample');
  const n = a.includes('--all') ? all.length : si >= 0 ? +a[si + 1] : (+process.env.GAPS_SAMPLE || 480);
  if (n >= all.length) return all;
  // evenly spaced, plus the ids the gaps name
  const pick = new Set();
  for (let i = 0; i < n; i++) pick.add(all[Math.floor(i * all.length / n)]);
  for (const id of all) if (/^line\/|^scene\/10-27A|bigant/.test(id) && pick.size < n + 60) pick.add(id);
  return all.filter(id => pick.has(id));
}
const SHARDS = +(process.env.GAPS_SHARDS || 40);
// one pathway as pathways.js runs it, and the checks of (3) and (4)
async function scanRow(id, L){
  let p = null;
  ON_PLAYER = q => { p = q; };
  let r;
  try { r = await pathways.run(id, {out: path.join(OUT, 'scan', pathways.dirName(id))}); }
  finally { ON_PLAYER = null; }
  const row = {id, status: r.status, reason: (r.reason || '').slice(0, 140)};
  if (!p){ row.error = 'no player'; return row; }
  const orig = JSON.parse(fs.readFileSync(path.join(origDir(id), 'result.json'), 'utf8')).transcript || [];
  // (3) the reverse pass, up to the final save (as compareTranscripts)
  const cut = tr => { let k = tr.length; while (k > 0 && !(tr[k - 1].kind === 'requester' && tr[k - 1].what === 'save')) k--; if (!k) return tr; while (k > 0 && tr[k - 1].kind === 'requester' && tr[k - 1].what === 'save') k--; return tr.slice(0, k); };
  const ending = (story.byId(id).expected || {}).end === 'ending';
  const lines0 = L[id] || {};
  row.extra = extraVsOriginal(ending ? orig : cut(orig), ending ? p.transcript : cut(p.transcript), p, lines0.texts).map(e => e.what);
  // hidden lines never printed
  const printed = p.printed.map(play.norm).join(' ');
  const lines = L[id] || {hidden: [], dialogue: []};
  row.hiddenShown = lines.hidden.filter(h => play.norm(h.text).length >= 8 && printed.includes(play.norm(h.text))).map(h => `${h.record}/${h.scene}/${h.index}`);
  row.hiddenChecked = lines.hidden.length;
  row.disk = p.printed.filter(t => DISK.test(t));
  // (4) dialogue: speaker and text, in order, against the oracle's trace
  const got = p._gaps.dialogue.filter(d => !d.direct).map(d => ({speaker: d.speaker, text: d.text, person: d.person}));
  row.directDialogue = p._gaps.dialogue.filter(d => d.direct).map(d => `${d.speaker}: ${d.text}`);
  const want = lines.dialogue;
  row.dialogue = {port: got.length, oracle: want.length};
  const bad = [];
  for (let k = 0, j = 0; k < want.length; k++){
    // the port's next dialogue with this text (a line the oracle does not
    // trace may come between: reported below)
    const w = want[k], wt = play.norm(w.text || '');
    let m = j;
    while (m < got.length && !(play.norm(got[m].text || '').startsWith(wt.slice(0, 30)))) m++;
    if (m >= got.length){ bad.push(`line not spoken: ${w.record}/${w.scene}/${w.index} ${JSON.stringify(w.speaker)}: ${wt.slice(0, 40)}`); continue; }
    if (got[m].speaker !== (w.raw_speaker || w.speaker)) bad.push(`speaker ${JSON.stringify(got[m].speaker)} for ${w.record}/${w.scene}/${w.index}, expected ${JSON.stringify(w.raw_speaker || w.speaker)}`);
    if (m > j) bad.push(`${m - j} port dialogue line(s) before ${w.record}/${w.scene}/${w.index} not in the oracle: ${got.slice(j, m).map(g => g.speaker + ':' + play.norm(g.text || '').slice(0, 30)).join(' | ')}`);
    j = m + 1;
    if (k === want.length - 1 && j < got.length && (story.byId(id).expected || {}).end !== 'ending')
      bad.push(`${got.length - j} port dialogue line(s) after the oracle's last: ${got.slice(j).map(g => g.speaker + ':' + play.norm(g.text || '').slice(0, 30)).join(' | ')}`);
  }
  if (!want.length && got.length && (story.byId(id).expected || {}).end !== 'ending')
    bad.push(`${got.length} port dialogue line(s), the oracle traces none: ${got.map(g => g.speaker + ':' + play.norm(g.text || '').slice(0, 30)).join(' | ')}`);
  row.dialogueBad = bad;
  if (bad.length) row.dialogueSeen = {port: got.slice(0, 12), oracle: want.slice(0, 12)};
  row.bray = p._gaps.bray.filter(b => b.donkey !== (b.speaker === 'GLF'));
  row.antAttacks = p._gaps.antAttacks;
  row.printed = p.printed;
  return row;
}
for (let i = 0; i < SHARDS; i++) section(`scan:${i}/${SHARDS}`, async () => {
  const ids = scanIds().filter((_, k) => k % SHARDS === i);
  const L = py({op: 'lines', ids});
  const rows = [];
  for (const id of ids){ const r = await scanRow(id, L); delete r.printed; rows.push(r); }
  fs.mkdirSync(path.join(OUT, 'scan-rows'), {recursive: true});
  fs.writeFileSync(path.join(OUT, 'scan-rows', `${i}.json`), JSON.stringify(rows, null, 1));
  for (const r of rows){
    if (r.error) { ok(false, `${r.id}: ${r.error}`); continue; }
    eq(r.extra, [], `${r.id}: extra_vs_original (port screens the original did not show)`);
    eq(r.hiddenShown, [], `${r.id}: hidden lines not printed (${r.hiddenChecked} checked)`);
    eq(r.disk, [], `${r.id}: no disk requester / unresolvable file text`);
    eq(r.dialogueBad, [], `${r.id}: dialogue speakers and order as the oracle (${r.dialogue.port} spoken, ${r.dialogue.oracle} traced)`);
    eq(r.bray, [], `${r.id}: the donkey bray only for GLF (F-046)`);
    for (const at of r.antAttacks){
      const cone = at.CurrMapLoc === 17 && at.DDay === 4;      // LOC_SW_CONE (people.c)
      if (!at.NewPeople) continue;
      ok(cone ? at.blur === 0 && !at.movie : at.movie === '!Blr' && at.blur === (at.NewPeople > 1 ? 2 : 1),
        `${r.id}: AntAttack draws the !Blr blur ${cone ? 'none (S.W. cone, DDay 4)' : at.NewPeople > 1 ? 'twice' : 'once'} (F-047): ${JSON.stringify(at)}`);
    }
  }
  info('scan.count', rows.length);
});

// the line pathways (F-006): line/<record>/<scene>/<index>/<hidden|shown>:
// the line's text (desert.dat, its '^ +n' condition stripped) must be
// printed in the 'shown' run and not in the 'hidden' one
section('hidden-lines', async () => {
  const ids = story.load().pathways.filter(q => /^line\//.test(q.id) && !pathways.skipReason(q)).map(q => q.id);
  const items = ids.map(id => { const m = /^line\/(.+)\/(\d+)\/(\d+)\/(hidden|shown)$/.exec(id); return [m[1], +m[2], +m[3]]; });
  const T = py({op: 'text', items}).texts;
  const L = py({op: 'lines', ids});
  for (let k = 0; k < ids.length; k++){
    const id = ids[k], text = T[k] && T[k].text;
    const r = await scanRow(id, L);
    const printed = r.printed.map(play.norm).join(' ');
    ok(!!text && text.length >= 8, `${id}: its line's text ${JSON.stringify((text || '').slice(0, 50))}`);
    if (/hidden$/.test(id)){
      ok(!printed.includes(play.norm(text)), `${id}: the hidden line is not printed`);
      ok(r.hiddenChecked > 0, `${id}: hidden lines checked (${r.hiddenChecked})`);
    } else ok(printed.includes(play.norm(text)), `${id}: the shown line is printed (the check's positive control)`);
    eq(r.hiddenShown, [], `${id}: no hidden line of the run printed`);
    eq(r.extra, [], `${id}: extra_vs_original`);
    ok(r.status === 'pass' || r.status === 'as-original', `${id}: ${r.status} ${r.reason}`);
  }
});

// the reverse pass catches what it is for: a real run's transcript (the
// original's own, as the port would show it) with one screen added
section('selftest', async () => {
  const id = 'flag/220';
  const orig = JSON.parse(fs.readFileSync(path.join(origDir(id), 'result.json'), 'utf8')).transcript;
  const texts = (py({op: 'lines', ids: [id]})[id] || {}).texts;
  const asPort = orig.map(t => Object.assign({}, t));
  eq(extraVsOriginal(orig, asPort, null, texts), [], 'the original against itself: nothing extra');
  const at = asPort.findIndex(t => t.kind === 'narration');
  const add = (k, e) => { const q = asPort.slice(); q.splice(k, 0, e); return q; };
  const cases = [
    ['a disk requester', {kind: 'status', lines: ['Please insert disk: Desert3']}],
    ['the unresolvable file error', {kind: 'narration', lines: ['Unresolvable file read/write error!']}],
    ['an extra map message', {kind: 'map_message', message: 'Bulletin: Giant ants attack downtown Lizard Breath... inhabitants make last stand.'}],
    ['an extra narration', {kind: 'narration', lines: ['It was good to come home to a quiet house.']}],
  ];
  for (const [what, e] of cases)
    ok(extraVsOriginal(orig, add(1, e), null, texts).length === 1, `detected: ${what}`);
  // a duplicated scene: its first narration again after the map
  const dup = add(asPort.length - 1, Object.assign({}, asPort[at]));
  ok(extraVsOriginal(orig, dup, null, texts).some(x => x.kind === 'repeat'), 'detected: a narration shown twice (a duplicated scene)');
  ok(DISK.test('Please insert disk: DSAVE') && DISK.test('Unprotect and re-insert') && DISK.test('Unresolvable file read/write error!'), 'the disk texts pattern');
});

// ---- (4) dialogue: 10-27A's speaker overflow, the donkey ------------------------------
section('dialogue', async () => {
  for (const id of ['scene/10-27A/1', 'scene/10-27A/2']){
    let p = null;
    ON_PLAYER = q => { p = q; };
    let r;
    try { r = await pathways.run(id, {out: path.join(OUT, 'dialogue', pathways.dirName(id))}); }
    finally { ON_PLAYER = null; }
    const d = p._gaps.dialogue.find(x => /^ivered, yellow-bellied commie/.test(x.text || ''));
    ok(!!d, `${id}: the line 'ivered, yellow-bellied commie...' is spoken`);
    if (d){
      eq(d.speakerHex, Buffer.from('Youlily-', 'latin1').toString('hex'), `${id}: the speaker bytes are exactly 'Youlily-' (8 bytes, no NUL inside DDilog.speaker[8])`);
      eq(d.len, 8, `${id}: DDilog.speaker is char[8] (the 9th byte, the NUL, overflows into speakText)`);
      ok(/^ivered, yellow-bellied commie\. You college boys are all the same\. No guts\.$/.test(d.text),
        `${id}: speakText, the overflowed neighbour, keeps its value (the whole line): ${JSON.stringify(d.text)}`);
      eq(d.person, -1, `${id}: no portrait for 'Youlily-' (FindPerson -1), as the oracle's speaker table has none`);
    }
    eq(r.vs_original, 'same', `${id}: end save equal to the original's (${(r.vs_original_diffs || []).join('; ')})`);
    ok(r.status === 'pass' || r.status === 'as-original', `${id}: ${r.status} ${r.reason}`);
  }
  // F-046: GLF brays; someone else does not (a scene with Geez)
  const glf = story.load().pathways.filter(q => q.expected && (q.expected.trace || []).some(e => e.kind === 'line' && e.speaker === 'GLF') &&
    !pathways.skipReason(q)).map(q => q.id).slice(0, 2);
  info('donkey.ids', glf);
  for (const id of glf){
    let p = null;
    ON_PLAYER = q => { p = q; };
    try { await pathways.run(id, {out: path.join(OUT, 'dialogue', pathways.dirName(id))}); } finally { ON_PLAYER = null; }
    const b = p._gaps.bray;
    ok(b.some(x => x.speaker === 'GLF' && x.donkey), `${id}: GLF speaks with the donkey's bray loaded (F-046)`);
    eq(b.filter(x => x.donkey !== (x.speaker === 'GLF')), [], `${id}: the bray for GLF only`);
  }
});

// ---- run ----------------------------------------------------------------------------------
async function runSection(name){
  N = 0; FAILS = []; LOG = []; INFO = {};
  const t0 = Date.now();
  try { await SECTIONS[name](); }
  catch (x){ FAILS.push(`${name}: ${x.name}: ${x.message}`); LOG.push(x.stack); console.log('FAIL', name, x.stack); N++; }
  const r = {name, checks: N, fails: FAILS, info: INFO, seconds: Math.round((Date.now() - t0) / 1000)};
  fs.mkdirSync(path.join(OUT, 'sections'), {recursive: true});
  const f = name.replace(/[/:*]/g, '_');
  fs.writeFileSync(path.join(OUT, 'sections', f + '.log'), LOG.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'sections', f + '.json'), JSON.stringify(r, null, 1));
  return r;
}
async function main(){
  const argv = process.argv.slice(2);
  if (argv.includes('--list')){ for (const n of Object.keys(SECTIONS)) console.log(n); return; }
  if (argv.includes('--worker')){
    const name = argv[argv.indexOf('--worker') + 1];
    const r = await runSection(name);
    process.send(r);
    process.exit(0);
  }
  const ji = argv.indexOf('--jobs'), si = argv.indexOf('--sample');
  const jobs = Math.min(47, ji >= 0 ? +argv[ji + 1] : 44);
  if (!(jobs >= 1) || !Number.isInteger(jobs)){ console.error(`gaps: bad --jobs ${argv[ji + 1]}`); process.exit(2); }
  const names = argv.filter((a, i) => !a.startsWith('--') && !(ji >= 0 && i === ji + 1) && !(si >= 0 && i === si + 1));
  const todo = names.length ? Object.keys(SECTIONS).filter(n => names.some(x => n === x || (x.endsWith('*') && n.startsWith(x.slice(0, -1))))) : Object.keys(SECTIONS);
  if (todo.length === 1){
    const r = await runSection(todo[0]);
    console.log(`gaps ${r.name}: ${r.checks - r.fails.length}/${r.checks} passed (${r.seconds}s)`);
    process.exit(r.fails.length ? 1 : 0);
  }
  const queue = todo.slice(), results = [];
  const extra = argv.filter((a, i) => a === '--all' || a === '--sample' || (si >= 0 && i === si + 1));
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      const name = queue.shift(); live++;
      const w = fork(__filename, ['--worker', name, ...extra], {stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
      let got = null;
      w.on('message', m => { got = m; });
      w.on('exit', code => {
        results.push(got || {name, checks: 1, fails: [`${name}: the worker died (exit ${code})`], seconds: 0});
        live--; spawn();
      });
    };
    for (let i = 0; i < Math.min(jobs, todo.length); i++) spawn();
  });
  let n = 0, f = 0;
  results.sort((a, b) => todo.indexOf(a.name) - todo.indexOf(b.name));
  for (const r of results){
    n += r.checks; f += r.fails.length;
    console.log(`  ${r.name.padEnd(44)} ${String(r.checks - r.fails.length).padStart(4)}/${String(r.checks).padEnd(4)} ${r.seconds}s` +
      (r.fails.length ? '  ' + r.fails.slice(0, 2).join(' | ').slice(0, 300) : ''));
  }
  fs.mkdirSync(OUT, {recursive: true});
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({checks: n, failed: f, sections: results}, null, 1));
  console.log(`gaps-1-2: ${n - f}/${n} passed`);
  process.exit(f ? 1 : 0);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(2); });
module.exports = {extraVsOriginal, covers, botTank, cbytes};
