'use strict';
// tests/esm.js - lets the vm-based harnesses keep loading the game's files into one shared context: the files are
// ES modules (one top-level scope each, joined by import/export), and a vm context runs scripts. Required first by
// every harness and test that runs game files through vm.runInContext; it rewrites those sources on the way in.
const vm = require('vm');
const IMPORT = /^import\s+(?:\{[^}]*\}\s+from\s+)?["'][^"']+["'];?[ \t]*$/gm;
function strip(src){
  if (typeof src !== 'string' || !/^(?:import|export)\s/m.test(src)) return src;
  return src.replace(IMPORT, '').replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}
// It also gives every harness the store: the first time a context runs startUnits(), E.store is set to the
// extracted data (tests/store.js) unless the harness already chose (game_harness sets ctx.__store itself, null for
// none).
if (!vm.runInContext.__esm){
  const run = vm.runInContext;
  vm.runInContext = function (code, ctx, opts){
    if (typeof code === 'string' && /(?<!function\s)\bstartUnits\(\)/.test(code) && ctx && !('__store' in ctx)){
      ctx.__store = require('./store.js').store();
      if (ctx.__store) run.call(this, "if (typeof E !== 'undefined') E.store = __store", ctx);
    }
    return run.call(this, strip(code), ctx, opts);
  };
  vm.runInContext.__esm = true;
}
module.exports = { strip };
