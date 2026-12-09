'use strict';
// tests/paths.js - where the tests find things. PORT is this folder. ORACLE is the read-only ~/icftd tree whose
// Python codecs (tools/formats), emulator runs and goldens some cross-check tests compare against
// ($ICFTD_ORACLE overrides it); nothing is ever written there. CACHE (.cache/) takes every output and the raw disk
// files (filesJson(): every file of your three disks, made by tools/rawfiles.js from the ADFs).
const fs = require('fs'), os = require('os'), path = require('path');
const {execFileSync} = require('child_process');
const PORT = path.resolve(__dirname, '..');
const ORACLE = process.env.ICFTD_ORACLE || path.join(os.homedir(), 'icftd');
const CACHE = path.join(PORT, '.cache');
const FILES_JSON = path.join(CACHE, 'files.json');
function filesJson(){
  if (!fs.existsSync(FILES_JSON)) execFileSync(process.execPath, [path.join(PORT, 'tools', 'rawfiles.js'), FILES_JSON], {stdio: 'ignore'});
  return FILES_JSON;
}
module.exports = {PORT, ORACLE, CACHE, FILES_JSON, filesJson};
