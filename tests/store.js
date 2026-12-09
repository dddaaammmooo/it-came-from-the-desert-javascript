'use strict';
// tests/store.js - the extracted store (data/ and assets/) for the vm harnesses, built once per process by
// lib/store/node.js, or null when npm run extract has not run yet.
let cached;
function store(){
  if (cached === undefined){
    const {hasStore, loadStoreSync} = require('../lib/store/node.js');
    cached = hasStore() ? loadStoreSync() : null;
  }
  return cached;
}
module.exports = {store};
