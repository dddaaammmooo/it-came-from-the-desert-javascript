#!/usr/bin/env node
'use strict';
// tests/play/sweep.js - many pathways through the port in parallel (node
// child processes running tests/play/pathways.js in worker mode, one
// pathway after another, each in a fresh game context).
//
//   node tests/play/sweep.js --out RUN [--kind K[,K...]] [--ids ID,ID|@FILE|PREFIX*]
//                            [--sample N] [--jobs J] [--timeout SEC] [--seed original|encode]
//
//   --kind     pathway kinds (pathways.json "kind"), comma separated
//   --ids      ids, comma separated; @FILE: one id per line; a trailing *
//              is a prefix (e.g. 'choice/*' - the * is not a wildcard
//              elsewhere: record names contain '*')
//   --sample N take N of the selection, evenly spaced (deterministic)
//   --jobs J   worker processes (default 32, PLAY_JOBS; never more than 47:
//              with this process at most 48 node processes)
//   --timeout  seconds per pathway (default 300); the worker is killed and
//              replaced, the pathway is 'timeout'
//   --seed     the start save: the original run's (default) or tools/story's
//              encoding over the port's template
//
// Output: build/webport/play/RUN/pathways/<id>/{result.json, seed.ICFTD,
// end.ICFTD, log.txt}, build/webport/play/RUN/results.json (one summary
// per pathway) and summary.json / summary.txt (counts, and failures
// grouped by signature: the reason with numbers and quoted text folded).
const fs = require('fs'), path = require('path');
const {fork} = require('child_process');
const story = require('./story.js');
const {OUT_ROOT, dirName, skipReason} = require('./pathways.js');

const MAX_WORKERS = 47;

function args(argv){
  const a = {};
  for (let i = 0; i < argv.length; i++){
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) a[k] = argv[++i]; else a[k] = true;
  }
  return a;
}

function select(a){
  let ps = story.load().pathways;
  if (a.kind){ const ks = new Set(String(a.kind).split(',')); ps = ps.filter(p => ks.has(p.kind)); }
  if (a.ids){
    let ids = String(a.ids);
    ids = ids.startsWith('@') ? fs.readFileSync(ids.slice(1), 'utf8').split('\n').map(s => s.trim()).filter(Boolean) : ids.split(',');
    const exact = new Set(ids.filter(i => !i.endsWith('*')));
    const pre = ids.filter(i => i.endsWith('*')).map(i => i.slice(0, -1));
    ps = ps.filter(p => exact.has(p.id) || pre.some(x => p.id.startsWith(x)));
  }
  if (a.runnable) ps = ps.filter(p => !skipReason(p));
  if (a.sample){
    const n = +a.sample;
    if (n < ps.length){
      const step = ps.length / n;
      ps = Array.from({length: n}, (_, i) => ps[Math.floor(i * step)]);
    }
  }
  return ps.map(p => p.id);
}

// a reason with its particulars folded, to group failures
function signature(r){
  return `${r.status}: ` + String(r.reason || '').split(';')[0]
    .replace(/"[^"]*"|'[^']*'|\[[^\]]*\]/g, '…').replace(/-?\d+/g, 'N').slice(0, 140);
}

async function main(){
  const a = args(process.argv.slice(2));
  const runName = a.out || ('sweep-' + new Date().toISOString().replace(/[:.]/g, '-'));
  const dir = path.join(OUT_ROOT, runName);
  const ids = select(a);
  const jobs = Math.max(1, Math.min(MAX_WORKERS, +(a.jobs || process.env.PLAY_JOBS || 32), ids.length));
  const timeout = (+(a.timeout || 300)) * 1000;
  fs.mkdirSync(path.join(dir, 'pathways'), {recursive: true});
  console.log(`${ids.length} pathways, ${jobs} workers -> ${dir}`);
  const queue = ids.slice(), results = [];
  const t0 = Date.now();
  let done = 0;
  const report = r => {
    results.push(r);
    done++;
    if (!a.quiet) console.log(`[${done}/${ids.length}] ${r.status.padEnd(11)} ${r.id}  ${(r.reason || '').slice(0, 110)}`);
  };
  await new Promise(resolve => {
    let live = 0;
    const spawn = () => {
      if (!queue.length){ if (!live) resolve(); return; }
      live++;
      const w = fork(path.join(__dirname, 'pathways.js'), ['--worker'], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
      let cur = null, timer = null;
      const give = () => {
        clearTimeout(timer);
        if (!queue.length){ cur = null; w.kill(); return; }
        cur = queue.shift();
        timer = setTimeout(() => {
          report({id: cur, status: 'timeout', reason: `no result in ${timeout / 1000}s`});
          cur = null;
          w.kill('SIGKILL');
        }, timeout);
        w.send({id: cur, out: path.join(dir, 'pathways', dirName(cur)), seed: a.seed});
      };
      w.on('message', m => {
        if (m.ready) return give();
        if (cur && m.id === cur){ report(m); give(); }
      });
      w.on('exit', () => {
        clearTimeout(timer);
        live--;
        if (cur){ report({id: cur, status: 'error', reason: 'the worker died'}); cur = null; }
        spawn();
      });
    };
    for (let i = 0; i < jobs; i++) spawn();
  });
  results.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  const counts = {}, groups = {};
  for (const r of results){
    counts[r.status] = (counts[r.status] || 0) + 1;
    if (r.status === 'pass') continue;
    const s = signature(r);
    (groups[s] = groups[s] || []).push(r.id);
  }
  const vs = {};
  for (const r of results) if (r.vs_original) vs[r.vs_original.split(' ')[0]] = (vs[r.vs_original.split(' ')[0]] || 0) + 1;
  const summary = {run: runName, pathways: ids.length, seconds: Math.round((Date.now() - t0) / 1000), counts,
    vs_original: vs, groups: Object.entries(groups).sort((x, y) => y[1].length - x[1].length)
      .map(([signature, ids]) => ({signature, count: ids.length, ids}))};
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({run: runName, results}, null, 1));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
  const txt = [`run ${runName}: ${ids.length} pathways in ${summary.seconds}s`, 'counts ' + JSON.stringify(counts),
    'end save vs the original ' + JSON.stringify(vs), '',
    ...summary.groups.map(g => `${String(g.count).padStart(4)}  ${g.signature}\n        ${g.ids.slice(0, 8).join(' ')}${g.ids.length > 8 ? ' ...' : ''}`)];
  fs.writeFileSync(path.join(dir, 'summary.txt'), txt.join('\n') + '\n');
  console.log(txt.join('\n'));
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(2); });
