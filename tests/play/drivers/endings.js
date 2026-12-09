'use strict';
// tests/play/drivers/endings.js - the end of the game: helpers that play the
// port to one of its three endings through the play API (tests/play/play.js)
// and check what the ending shows. Used by tests/play/suites/endings.test.js.
//
// The ending pathways (pathways.json kind 'ending', and every pathway whose
// expected end is 'ending') need no decision kind of their own: their inputs
// are menus and forced action games (drivers/menu.js, drivers/game.js), and
// the ending check is the runner's (tests/play/pathways.js endCheck). So this
// driver registers no handler; it holds the procedures the suite plays.
//
// What decides the game (src/c/ending.c, wgamer.c, clock.c, wsave.c):
//   WinLoseFlag 1  the nest blown up (UnderGame with Success)     !WIN
//   WinLoseFlag 2  killed in the nest (KillDude without Success)  !LOS
//   WinLoseFlag 3  the town lost: midnight of June 15th (clock.c),
//                  no bulletin by 18:00 or the downtown column still
//                  alive at the next bulletin (wsave.c TownBulletin)  !LOS
// CheckWinLose -> PlayEnding plays the scene from Desert1:OPEN under
// EndSong; its first tick prints EndingTexts[flag - 1] (MessageWait) and
// waits for a click; the scene never returns.
//
// Helpers (all drive the game only through the stick and fire):
//   autoplay(p, policy, opt)  press through texts, wait out self-running
//                             games (the nightmare), and let policy(s, p)
//                             act on menus / the map / the sleep chooser;
//                             returns {ended: flag} when WinLoseFlag is set
//                             or {stopped: screen} when policy says 'stop'
//   sleepPolicy(until)        sleep 24 hours (or what until(p) says) at
//                             every menu that offers Sleep
//   home(p)                   back to the Home Base menu (map -> Home Base)
//   watchEnding(p)            spies on PlayScene / PlayNewSong (observe only)
//   ending(p, opt)            WinLoseFlag, the ending text screen, the scene
//                             played, the song, the settled frame, and that
//                             the ending is never left (opt.hold frames)
//   endingTexts()             src/c/ending.c's EndingTexts
//   frameRGB(p) / cropWindow  the rendered frame (E.screen.frame)
//   readPNG(file)             8-bit RGB/RGBA PNG -> {w, h, rgb} (zlib only)
//   matchScreens(p, files)    the displayed window against the original's
//                             screenshots (fraction of matching pixels)
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const play = require('../play.js');
const story = require('../story.js');

const WL = {WON: 1, NEST_DEATH: 2, TOWN_LOST: 3};
const SCENES = {1: '!WIN', 2: '!LOS', 3: '!LOS'};
const EMU = path.join(story.ROOT, 'build', 'emutest', 'runs');
// the original's screenshots of each ending's text screen (runs that passed:
// result.json status pass; read in place, never copied)
const ORIGINAL_SHOTS = {
  1: ['gfix1/pathways/ending_1_collapsed/02-ending.png', 'gfix1/pathways/ending_1_escaped/02-ending.png',
    'game1/pathways/game_maze_5-18A_0_0_collapsed/02-ending.png', 'game1/pathways/game_maze_6-22A_0_0_escaped/02-ending.png'],
  2: ['gfix1/pathways/ending_2_collapse_then_ant/02-ending.png',
    'game1/pathways/game_maze_5-18A_0_0_collapse_then_ant/02-ending.png'],
  3: ['game1/pathways/ending_3_time_out/04-ending.png', 'ng-f/pathways/bulletin_lost/04-ending.png',
    'ng-f/pathways/bulletin_too-late/01-ending.png', 'ng-f/pathways/sleep_time-out/02-ending.png'],
};

let TEXTS = null;
function endingTexts(){
  if (!TEXTS){
    const src = fs.readFileSync(path.join(story.ROOT, 'src', 'c', 'ending.c'), 'latin1');
    let body = src.slice(src.indexOf('char *EndingTexts[3]'));
    body = body.slice(0, body.indexOf('};'));
    TEXTS = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  }
  return TEXTS;
}

// ---- observing (no writes) ----------------------------------------------------
// wrap C[name] on top of play.js's own wrapper; before(args) only reads
function spy(p, name, before){
  const f = p.C[name];
  if (typeof f !== 'function') throw new Error('no C.' + name);
  const w = function(...a){ before(a); return f.apply(this, a); };
  for (const k of Object.getOwnPropertyNames(f))
    if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(k))
      Object.defineProperty(w, k, Object.getOwnPropertyDescriptor(f, k));
  p.C[name] = w;
}
function watchEnding(p){
  if (p.endingWatch) return p.endingWatch;
  const w = p.endingWatch = {scenes: [], songs: [], checks: 0};
  spy(p, 'PlayScene', a => w.scenes.push({scene: p._str(a[2]), frame: p.frame}));
  spy(p, 'PlayNewSong', a => w.songs.push({song: a[0], end: a[0] === p.G.EndSong, repeat: a[1], frame: p.frame}));
  return w;
}

// ---- playing ----------------------------------------------------------------------
const TEXT = new Set(['narration', 'status', 'mapmessage', 'message']);
// policy(screen, player) for menus, look, wells, the map, the sleep chooser,
// the phone: performs one action (await) and returns nothing, or returns
// 'stop'. opt.max: screens handled before giving up.
async function autoplay(p, policy, opt = {}){
  const max = opt.max || 2000;
  let gameSince = null;
  for (let n = 0; n < max; n++){
    let s;
    try { s = await p.waitFor('*', {max: 60000}); }
    catch (e){ if (e instanceof play.Ended) return {ended: e.flag || p.ended()}; throw e; }
    if (p.ended()) return {ended: p.ended()};
    if (TEXT.has(s.kind) || s.prompt){ await p.press(); gameSince = null; continue; }
    if (s.kind.startsWith('game:')){
      // a game that plays itself (the nightmare: DreamState) is waited out;
      // one that waits for the stick is not this helper's business
      if (gameSince === null) gameSince = p.frame;
      if (p.frame - gameSince > (opt.gameFrames || 20000))
        throw new play.PlayError(`an action game (${s.kind}) runs and waits for the player (DreamState ${p.G.DreamState})`, s);
      await p.step(50);
      continue;
    }
    gameSince = null;
    if (s.kind === 'ending') return {ended: p.ended(), screen: s};
    const r = await policy(s, p);
    if (r === 'stop') return {stopped: s};
  }
  throw new play.PlayError(`autoplay: still playing after ${max} screens`);
}

// sleep at every menu that offers it; hours(p) -> hours for this sleep
// (default 24); stop(p, s) -> true to stop at a menu instead
function sleepPolicy(o = {}){
  const hours = o.hours || (() => 24);
  return async (s, p) => {
    if (o.stop && o.stop(p, s)) return 'stop';
    if (s.kind === 'sleep') return void await p.sleepHours(hours(p));
    if (s.kind === 'menu' || s.kind === 'wells' || s.kind === 'look'){
      const items = s.items.map(t => String(t).toLowerCase().split(/\s+/).join(' ').trim());
      let k = items.indexOf('sleep');
      if (k < 0) k = items.indexOf('accept treatment');
      if (k < 0) k = items.findIndex(t => /map/.test(t));
      if (k < 0) throw new play.PlayError(`no way on from ${play.describe(s)}`, s);
      return void await p.choose(k, {kinds: [s.kind]});
    }
    if (s.kind === 'map') return void await p.travel('Home Base');
    throw new play.PlayError(`sleepPolicy: ${play.describe(s)}`, s);
  };
}

// from the map or any shell screen to the Home Base menu
async function home(p){
  const s = await p.advance(['menu', 'map', 'mapmessage']);
  if (s.kind === 'menu' && p.G.CurrMapLoc === 23) return s;
  if (s.kind === 'menu') await p.choose(s.items.findIndex(t => /map/i.test(t)));
  await p.travel('Home Base');
  return p.advance(['menu']);
}
// from a menu (or the map) to the map, its messages clicked away
async function toMap(p){
  const s = await p.advance(['menu', 'map', 'mapmessage']);
  if (s.kind === 'menu'){
    const k = s.items.findIndex(t => /map/i.test(t));
    if (k < 0) throw new play.PlayError(`no map choice in ${play.describe(s)}`, s);
    await p.choose(k);
  }
  return p.mapReady();
}

// ---- the ending ---------------------------------------------------------------------
// The rendered frame as RGB bytes, and the display window (E.screen.current)
function frameRGB(p){
  const f = p.E.screen.frame, W = p.E.screen.width, H = p.E.screen.height;
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++){ const v = f[i]; rgb[i * 3] = v & 255; rgb[i * 3 + 1] = (v >> 8) & 255; rgb[i * 3 + 2] = (v >> 16) & 255; }
  return {w: W, h: H, rgb};
}
function writePPM(file, img){
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`P6 ${img.w} ${img.h} 255\n`), img.rgb]));
}
// 8-bit RGB / RGBA, non-interlaced PNG (the emulator harness's screenshots)
function readPNG(file){
  const b = fs.readFileSync(file);
  let o = 8, w = 0, h = 0, ct = 0, idat = [];
  while (o < b.length){
    const len = b.readUInt32BE(o), type = b.toString('latin1', o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR'){ w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || d[12]) throw new Error('png: 8-bit non-interlaced only'); ct = d[9]; }
    else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const bpp = ct === 2 ? 3 : ct === 6 ? 4 : 0;
  if (!bpp) throw new Error('png: colour type ' + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * bpp);
  for (let y = 0; y < h; y++){
    const ft = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++){
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, up = y ? out[(y - 1) * stride + x] : 0,
        c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (ft === 1) v += a; else if (ft === 2) v += up; else if (ft === 3) v += (a + up) >> 1;
      else if (ft === 4){ const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[y * stride + x] = v & 255;
    }
  }
  if (bpp === 3) return {w, h, rgb: out};
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++){ rgb[i * 3] = out[i * 4]; rgb[i * 3 + 1] = out[i * 4 + 1]; rgb[i * 3 + 2] = out[i * 4 + 2]; }
  return {w, h, rgb};
}
// fraction of pixels of ref (w x h) equal (within tol, summed over RGB) to
// img at (ox, oy); rows [y0, y1) only if given
function similarity(img, ref, ox, oy, tol = 24, y0 = 0, y1 = ref.h){
  let ok = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = 0; x < ref.w; x++){
    const i = ((oy + y) * img.w + ox + x) * 3, j = (y * ref.w + x) * 3;
    if (oy + y < 0 || oy + y >= img.h || ox + x < 0 || ox + x >= img.w){ n++; continue; }
    const d = Math.abs(img.rgb[i] - ref.rgb[j]) + Math.abs(img.rgb[i + 1] - ref.rgb[j + 1]) + Math.abs(img.rgb[i + 2] - ref.rgb[j + 2]);
    if (d <= tol) ok++;
    n++;
  }
  return n ? ok / n : 0;
}
// the displayed window against the original's screenshots: [{file, match,
// text}] (match over the whole 320x200 shot, text over its text box rows)
function matchScreens(p, files, img = frameRGB(p)){
  const cur = p.E.screen.current || {};
  const out = [];
  for (const f of files){
    const file = path.isAbsolute(f) ? f : path.join(EMU, f);
    if (!fs.existsSync(file)) continue;
    const ref = readPNG(file);
    let best = {match: -1};
    // the window's position (E.screen.current x/y), or the best one near it
    const cands = [[cur.x | 0, cur.y | 0]];
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (dx || dy) cands.push([(cur.x | 0) + dx, (cur.y | 0) + dy]);
    for (const [x, y] of cands){
      const m = similarity(img, ref, x, y);
      if (m > best.match) best = {match: m, x, y};
      if (m === 1) break;
    }
    best.text = similarity(img, ref, best.x, best.y, 24, Math.round(ref.h * 0.75), ref.h);
    out.push(Object.assign({file: path.relative(story.ROOT, file)}, best));
  }
  return out;
}

const crc = buf => { let h = 0x811C9DC5; for (let i = 0; i < buf.length; i += 3) h = Math.imul(h ^ buf[i] ^ (buf[i + 1] << 8) ^ (buf[i + 2] << 16), 16777619) >>> 0; return h; };

// The ending: waits for WinLoseFlag (pressing texts on the way, as
// pathways.py check_ending), then the ending text screen. Returns
// {flag, text, expected, textOk, scene, sceneOk, song, frame, settled,
//  shots (matchScreens against the original's), held: {frames, left,
//  changes}}. opt.hold: frames to run after the text is clicked away,
// checking that no shell screen ever comes back (PlayEnding never returns).
// opt.dump: a .ppm file for the settled frame.
async function ending(p, opt = {}){
  const w = watchEnding(p);
  const r = await p.ending({max: opt.max || 20000});
  const res = {flag: r.flag, text: r.text, frame: p.frame};
  if (!(r.flag >= 1 && r.flag <= 3)) return res;
  const want = endingTexts()[r.flag - 1];
  res.expected = want;
  res.textOk = play.norm(r.text || '') === play.norm(want);
  const sc = w.scenes[w.scenes.length - 1];
  res.scene = sc ? sc.scene : null;
  res.sceneOk = res.scene === SCENES[r.flag];
  const song = w.songs[w.songs.length - 1];
  res.song = song ? {end: song.end, repeat: song.repeat} : null;
  // the text is typed into the picture over a few frames: wait until the
  // shown frame stops changing (the screen still waits for the click)
  let last = null, same = 0, n = 0;
  for (; n < 600 && same < 20; n++){
    await p.step(1);
    const h = crc(frameRGB(p).rgb);
    if (h === last) same++; else { same = 0; last = h; }
  }
  res.settled = same >= 20 ? n : null;
  const img = frameRGB(p);
  if (opt.dump) writePPM(opt.dump, img);
  res.shots = matchScreens(p, opt.shots || ORIGINAL_SHOTS[r.flag], img);
  res.waiting = p.screen().kind;
  // click the text away; the scene keeps animating and never hands back
  if (opt.hold !== 0){
    await p.press();
    const hold = opt.hold || 3000;
    let left = null, changes = 0, prev = crc(frameRGB(p).rgb);
    for (let k = 0; k < hold; k++){
      // a press now and then: nothing may take it back to the game
      if (k % 500 === 250) p.inject({fire: true});
      if (k % 500 === 260) p.inject({fire: false});
      await p.step(1);
      const s = p.screen();
      if (!left && s.waiting && s.kind !== 'ending') left = play.describe(s);
      if (!left && !p._on('CheckWinLose')) left = 'CheckWinLose returned';
      if (k % 25 === 0){ const h = crc(frameRGB(p).rgb); if (h !== prev) changes++; prev = h; }
    }
    p.inject({fire: false});
    res.held = {frames: hold, left, changes, flag: p.G.WinLoseFlag};
  }
  return res;
}

module.exports = {
  family: 'endings',
  handles: {},
  WL, SCENES, ORIGINAL_SHOTS, EMU,
  endingTexts, watchEnding, spy, autoplay, sleepPolicy, home, toMap, ending,
  frameRGB, writePPM, readPNG, similarity, matchScreens,
};
