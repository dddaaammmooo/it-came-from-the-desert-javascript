'use strict';
require('./esm.js');
// tests/os.harness.js - loads runtime/core.js, E.clock, E.assets, os/clib.js,
// vars.js and the given units into a vm context, the way the build
// concatenates them, for the os agent's tests (assets, clock, clib, rand,
// archive, lz, dbload, diskreq).
//
//   const {ctx, run, G, C, os, py} = load(['src/archive.js'], {files: true});
//
// files: true injects FILES from .cache/files.json (made by
// tools/rawfiles.js if missing). py(code) runs python3 with
// tools/formats on the path and returns its stdout.
const fs = require('fs'), path = require('path'), vm = require('vm');
const {execFileSync} = require('child_process');

const WEB = path.join(__dirname, '..');
const {ORACLE: ROOT, filesJson} = require('./paths.js');

function load(units = [], opt = {}){
  // a MessageChannel whose ports do not keep node alive once the test ends
  class MC { constructor(){ const c = new MessageChannel(); c.port1.unref(); c.port2.unref(); this.port1 = c.port1; this.port2 = c.port2; } }
  const ctx = vm.createContext({console, Buffer, MessageChannel: MC, setTimeout, clearTimeout,
                                atob, btoa, TextDecoder, TextEncoder});
  if (opt.files) {
    ctx.FILES = JSON.parse(fs.readFileSync(filesJson(), 'utf8'));
  } else if (opt.FILES) ctx.FILES = opt.FILES;
  if (opt.localStorage) ctx.localStorage = opt.localStorage;
  const base = ['runtime/core.js', 'runtime/engine/clock.js', 'runtime/engine/assets.js', 'os/clib.js', 'src/vars.js'];
  for (const f of base.concat(units))
    vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, {filename: f});
  const run = code => vm.runInContext(code, ctx);
  if (opt.before) opt.before(run);
  run('startUnits()');
  return {ctx, run, G: run('G'), C: run('C'), os: run('os'), E: run('E'), py};
}

function py(code){
  return execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'tools', 'formats'))})\n` + code],
                      {maxBuffer: 1 << 28, cwd: ROOT}).toString();
}

// a tiny assertion counter
function tester(name){
  let n = 0, fail = 0;
  return {
    ok(cond, msg){ n++; if (!cond) { fail++; console.log('FAIL', msg); } },
    eq(a, b, msg){ n++; if (a !== b) { fail++; console.log('FAIL', msg, JSON.stringify(a), '!==', JSON.stringify(b)); } },
    done(){ console.log(`${name}: ${n - fail}/${n} passed`); process.exit(fail ? 1 : 0); },
  };
}

module.exports = {load, py, tester, ROOT, WEB};
