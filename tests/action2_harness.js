'use strict';
require('./esm.js');
// tests/action2_harness.js - shared set-up for the maze / hospital tests
// (maze.test.js, hosp.test.js, scrollmap.test.js, scrollvbi.test.js,
// hospvbi.test.js, hospmap.test.js), engine v2.
//
// load(opts) runs runtime/core.js, the engine (clock, gfx, screen, audio,
// assets), src/vars.js and the action2 units in a vm context. With
// opts.statics the units' closure-local functions are also returned (the
// test rewrites each factory's final `return {...}` to add them under
// __statics_<unit>); opts.patch = [[from, to]] edits a unit's source (to try
// other cost constants).
//
// fixtures() decodes the real game files with tools/formats (python3):
// the six maze maps, the two hospital floors (raw .til bytes) and the two
// tile sheets (Tilz.pic, tiles.dat) as indexed pixels; nothing is stored in
// webport/. sheetBitMap() is what LoadSmshPic gives for a sheet.

const fs = require('fs'), path = require('path'), vm = require('vm'), cp = require('child_process');

const root = path.join(__dirname, '..');
const {ORACLE: icftd} = require('./paths.js');
const UNITS = ['scrollvbi', 'hospvbi', 'hosp', 'hospmap', 'scrollmap', 'maze'];

const STATICS = {
  maze: 'place_player, TickQuake, move_player, FlameThrower, move_ants, position_view, ' +
    'ChangeLevel, ignite, add_burn, turn_toward, fade_out, draw_maze_objects, CheckFire, ' +
    'check_walls, check_ant_walls, ant_wall_at, wall_at, load_maze, free_maze, ' +
    'load_maze_bobs, load_maze_sounds, free_maze_sounds, BlitBehind',
  hosp: 'BlitPeople',
};

function load(opts = {}){
  const ctx = vm.createContext({console, Promise, setTimeout, MessageChannel: undefined});
  const run = f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, {filename: f});
  for (const f of ['runtime/core.js', 'runtime/engine/clock.js', 'runtime/engine/assets.js',
    'runtime/engine/gfx.js', 'runtime/engine/screen.js', 'runtime/engine/audio.js', 'src/vars.js']) run(f);
  for (const u of ['maze', 'scrollvbi', 'hospvbi', 'hosp', 'hospmap', 'scrollmap']){
    let src = fs.readFileSync(path.join(root, 'src', u + '.js'), 'utf8');
    for (const [a, b] of (opts.patch || [])) if (src.includes(a)) src = src.replace(a, b);
    if (opts.statics && STATICS[u]){
      const i = src.lastIndexOf('return {');
      src = src.slice(0, i) + `globalThis.__statics_${u} = { ${STATICS[u]} };\n  ` + src.slice(i);
    }
    vm.runInContext(src, ctx, {filename: 'src/' + u + '.js'});
  }
  vm.runInContext('startUnits()', ctx);
  const env = vm.runInContext('({G, C, E, s16, u16, cdiv, cmod})', ctx);
  const {E} = env;
  // the real E.clock (runtime/engine/clock.js) with its sync(): no stand-in
  if (typeof E.clock.sync !== 'function') throw new Error('E.clock.sync missing from clock.js');
  // no sound in node: record what the units ask of the voices
  env.audio = [];
  E.audio.set = (v, o) => env.audio.push(['set', v, o]);
  E.audio.free = () => {};
  env.S = {maze: ctx.__statics_maze, hosp: ctx.__statics_hosp};
  env.ctx = ctx;
  return env;
}

let FIX = null;
function fixtures(){
  if (FIX) return FIX;
  const py = `
import sys, json, base64
sys.path.insert(0, ${JSON.stringify(path.join(icftd, 'tools/formats'))})
import tilemap, move, smash
out = {'maps': {}, 'sheets': {}}
for l, d in tilemap.map_files():
    if l.endswith('.til'):
        out['maps'][l.split('/')[-1].lower()] = base64.b64encode(bytes(d)).decode()
for l, r in move.disk_files(tilemap.FILES):
    n = l.split('/')[-1].lower()
    if n in ('tilz.pic', 'tiles.dat'):
        p = smash.read_pictures(move.unpack_lz(r))[0]
        out['sheets'][n] = {'w': p.w, 'h': p.h, 'bpr': p.bpr, 'pixels': base64.b64encode(bytes(p.pixels)).decode()}
print(json.dumps(out))
`;
  const txt = cp.execFileSync('python3', ['-c', py], {cwd: icftd, maxBuffer: 64 << 20}).toString();
  const j = JSON.parse(txt);
  FIX = {maps: {}, sheets: {}};
  for (const k of Object.keys(j.maps)) FIX.maps[k] = new Uint8Array(Buffer.from(j.maps[k], 'base64'));
  for (const k of Object.keys(j.sheets)){
    const s = j.sheets[k];
    FIX.sheets[k] = {w: s.w, h: s.h, bpr: s.bpr, pixels: new Uint8Array(Buffer.from(s.pixels, 'base64'))};
  }
  return FIX;
}

// a tile sheet as LoadSmshPic gives it: indexed, a line of bpr * 8 pixels
function sheetBitMap(env, name){
  const s = fixtures().sheets[name];
  const w = s.bpr * 8;
  return {w, h: s.h, depth: 5, pix: s.pixels.slice(), BytesPerRow: s.bpr, Rows: s.h, Depth: 5};
}

// the files and pictures the units load
function stubFiles(env){
  const {C, E} = env;
  const maps = fixtures().maps;
  // the maps come from the stub below: LoadTMap's raw path, without the store's tile maps
  if (E.store && E.store.tilemaps) E.store = {...E.store, tilemaps: undefined};
  // arc_open: a stream over the member (archive.js gives E.assets streams)
  C.arc_open = async name => {
    const d = maps[String(name).toLowerCase()];
    return d ? {data: d, pos: 0, size: d.length} : 0;
  };
  C.arc_close = async () => {};
  C.InitBlitTile = async (w, h, tmw) => { env.blitTile = [w, h, tmw]; };
  C.LoadSmshPic = async (name) => sheetBitMap(env, String(name).toLowerCase());
}

// an indexed bitmap
function bitmap(w, h){ return {w, h, depth: 5, pix: new Uint8Array(w * h)}; }

let pass = 0, fail = 0;
async function test(name, fn){
  try { await fn(); pass++; console.log('ok   ' + name); }
  catch (e){ fail++; console.log('FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; }
}
function done(){ console.log(`${pass} passed, ${fail} failed`); }

module.exports = {load, fixtures, sheetBitMap, stubFiles, bitmap, test, done, UNITS};
