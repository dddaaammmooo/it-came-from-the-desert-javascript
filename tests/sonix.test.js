// tests/sonix.test.js - the ported Sonix sequencer against the ORIGINAL driver.
//
// Golden traces (tools/gen_sonix_golden.py) record every register write the original
// 68000 driver makes, tick by tick, playing each of the game's 17 songs. The port's
// sequencer speaks in voice operations instead (start/queue/set/stop). Both are reduced
// here to what a listener can observe after each tick, per voice: whether a sound began
// and from where, what follows when the current pass ends, period, volume, on/off; and
// the tick rate. They must be identical on every tick. The chip buffer the synth builds
// its waves in is compared byte for byte as well.
const fs = require('fs'), DIR = require('path').join(require('./paths.js').ORACLE, 'build/webport/golden');
const { makeSonixCore } = require('../runtime/engine/sonix-core.js');

function voiceModel(){
  const ch = [0, 1, 2, 3].map(() => ({on: false, latch: [0, 0], per: 0, vol: 0, began: null}));
  return {
    ch, timer: [],
    start(v, a, l, p, vol){ const c = ch[v]; c.latch = [a, l]; c.per = p; c.vol = vol; if (!c.on){ c.on = true; c.began = [a, l]; } },
    queue(v, a, l){ ch[v].latch = [a, l]; },
    set(v, p, vol){ ch[v].per = p; ch[v].vol = vol; },
    stop(v){ ch[v].on = false; },
    // a stopped voice is silent: its period/volume are not heard (every restart sets them)
    snap(){ const s = ch.map(c => [c.on, c.began, c.latch.slice(), c.on ? c.per : null, c.on ? c.vol : null]); for (const c of ch) c.began = null; const t = this.timer; this.timer = []; return JSON.stringify([s, t]); },
  };
}
// the original's register writes, read for their meaning (Paula: DMA on starts a channel
// from its latched pointer/length; pointer/length writes only change the latch)
function registerModel(){
  const m = voiceModel(), lc = [0, 0, 0, 0];
  let talo = 0, tahi = 0;
  m.write = (addr, size, v) => {
    if (addr === 0xDFF096){
      for (let c = 0; c < 4; c++) if (v & (1 << c)){
        const C = m.ch[c];
        if (v & 0x8000){ if (!C.on){ C.on = true; C.began = C.latch.slice(); } }
        else C.on = false;
      }
    } else if (addr >= 0xDFF0A0 && addr < 0xDFF0E0){
      const c = (addr - 0xDFF0A0) >> 4, r = (addr - 0xDFF0A0) & 15, C = m.ch[c];
      if (r === 0) lc[c] = ((v << 16) | (lc[c] & 0xFFFF)) >>> 0;
      else if (r === 2){ lc[c] = ((lc[c] & 0xFFFF0000) | v) >>> 0; C.latch[0] = lc[c]; }
      else if (r === 4) C.latch[1] = v;
      else if (r === 6) C.per = v;
      else if (r === 8) C.vol = v;
    } else if (addr === 0xBFE401) talo = v;
    else if (addr === 0xBFE501) tahi = v;
    else if (addr === 0xBFEE01 && (v & 0x11) === 0x11) m.timer.push((tahi << 8) | talo);
  };
  return m;
}

let allOk = true;
for (const f of fs.readdirSync(DIR).filter(f => f.startsWith('song_')).sort()){
  const Gd = JSON.parse(fs.readFileSync(DIR + '/' + f));
  const mem = new Uint8Array(0x100000);
  for (const [a, b64] of Gd.blocks) mem.set(Buffer.from(b64, 'base64'), a);
  const mine = voiceModel();
  const S = makeSonixCore(mem, {start: mine.start.bind(mine), queue: mine.queue.bind(mine), set: mine.set.bind(mine),
    stop: mine.stop.bind(mine), timer: c => mine.timer.push(c)}, {chip: Gd.chipbuf});
  const gold = registerModel();
  let gi = 0, bad = 0, chipBad = 0, ticks = 0, first = '';
  function check(){
    const g = Gd.trace[gi++];
    for (const [a, s, v] of (g[0] === 'tick' ? g[1] : g[2])) gold.write(a, s, v);
    const want = gold.snap(), got = mine.snap();
    if (want !== got && !bad++) first = `item ${gi - 1} (${g[0]}${g[0] === 'call' ? ' ' + g[1] : ''}, tick ${ticks})\n  want ${want.slice(0, 260)}\n  got  ${got.slice(0, 260)}`;
    if (g[0] === 'tick'){
      const cb = Buffer.from(g[2], 'base64');
      if (Buffer.compare(cb, Buffer.from(mem.subarray(Gd.chipbuf, Gd.chipbuf + cb.length))) !== 0 && !chipBad++ && !first) first = `chip buffer differs at tick ${ticks}`;
    }
  }
  for (const e of Gd.events){
    switch (e[0]){
      case 'init': S.startSonix(); check(); for (const [ins, d] of Gd.insts){ S.initInstrument(ins, d); check(); } break;
      case 'play': S.playScore(Gd.score, 0, -1, -1, 0); check(); break;
      case 'vol': S.setVolume(e[1]); break;
      case 'steal': S.stealTrack(e[1]); check(); break;
      case 'resume': S.resumeTrack(e[1]); check(); break;
      case 'stopsound': S.stopSound(); check(); break;
      case 'tick': S.tick(); ticks++; check(); break;
    }
  }
  const ok = !bad && !chipBad; allOk = allOk && ok;
  console.log(f.padEnd(26), ok ? 'IDENTICAL' : `DIFF ticks:${bad} chip:${chipBad}`, `(${ticks} ticks)`);
  if (!ok) console.log('  first:', first);
}
process.exit(allOk ? 0 : 1);
