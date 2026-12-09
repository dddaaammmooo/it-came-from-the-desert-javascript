// runtime/engine/audio.js - E.audio: the game's four voices and its music driver.
//
// The sound runs in an AudioWorklet (runtime/engine/audio-worklet.js + sonix-core.js).
// This side keeps the sound heap (samples, scores and instruments, at the handles the
// music driver's structures point to), stamps every operation with the time the game
// logic reached it (E.clock.now() + a fixed lead), and reports the music driver's state
// the game polls (tb_PlayMode, tb_Volume).
//
//   E.audio.alloc(bytes) / free(handle, bytes) / ptr(handle) / sync(handle, bytes)
//   E.audio.start(v, handle, bytes, period, vol)   begin (or follow the current pass)
//   E.audio.queue(v, handle, bytes)                 what plays when this pass ends
//   E.audio.set(v, {period, vol})                   pitch / volume at once
//   E.audio.stop(v)
//   E.audio.music(fn, ...args)                      a Sonix entry point
//   E.audio.tb                                      the driver state last reported
//   await E.audio.boot()                            needs a user gesture
import { E } from "../core.js";
E.audio = (() => {
  const SIZE = 0x200000, LEAD = 0.035;
  const heap = new Uint8Array(SIZE);
  let ctx = null, node = null, gain = null, queue = [], muted = false;
  const freeList = [{a: 0x1000, n: SIZE - 0x1000}];
  function alloc(bytes){
    const n = (bytes + 15) & ~15;
    if (n <= 0) return 0;                                   // as exec's AllocMem(0)
    for (let i = 0; i < freeList.length; i++){
      const f = freeList[i];
      if (f.n >= n){ const a = f.a; f.a += n; f.n -= n; if (!f.n) freeList.splice(i, 1); heap.fill(0, a, a + n); return a; }
    }
    return 0;
  }
  function free(a, bytes){
    const n = (bytes + 15) & ~15; if (!a || n <= 0) return;
    freeList.push({a, n}); freeList.sort((x, y) => x.a - y.a);
    for (let i = 0; i + 1 < freeList.length; ){ const x = freeList[i], y = freeList[i + 1]; if (x.a + x.n === y.a){ x.n += y.n; freeList.splice(i + 1, 1); } else i++; }
  }
  // the main program's position in time, in seconds: its frame plus the CPU time it has spent
const now = () => E.clock.now();
  function send(c){ c.t = now() + LEAD; queue.push(c); }
  function flush(){ if (node && queue.length){ node.port.postMessage(queue); queue = []; } else if (!node && queue.length > 4096) queue = queue.slice(-4096); }
  const A = {
    heap, tb: {PlayMode: 0, Volume: 0, Count: 0},
    alloc, free,
    ptr: a => ({buf: heap, off: a}),
    sync(a, bytes){ if (bytes > 0) send({op: 'poke', addr: a, bytes: heap.slice(a, a + bytes)}); },
    start(v, a, bytes, period, vol){ send({op: 'start', v, addr: a, words: (bytes >>> 1) & 0xFFFF, per: period, vol}); },
    queue(v, a, bytes){ send({op: 'queue', v, addr: a, words: (bytes >>> 1) & 0xFFFF}); },
    set(v, o){ send({op: 'set', v, per: o.period, vol: o.vol}); },
    stop(v){ send({op: 'stop', v}); },
    music(fn, ...args){
      send({op: 'music', fn, args: args.map(x => (typeof x === 'number' ? x : 0) | 0)});
      if (fn === 'PlayScore') A.tb.PlayMode = (args[3] & 0xFFFF) ? 1 : 0;
      if (fn === 'StopSound') A.tb.PlayMode = 0;
    },
    flush,
    get ready(){ return !!node; },
    seconds(){ return ctx ? ctx.currentTime : null; },
    setMuted(m){ muted = m; if (gain) gain.gain.value = m ? 0 : 1; },
    // stop the sound exactly where it is (the AudioContext's clock stops too,
    // so the frame clock, which follows it, stands still); resume goes on
    suspend(){ if (ctx && ctx.state === 'running') return ctx.suspend(); },
    resume(){ if (ctx && ctx.state === 'suspended') return ctx.resume(); },
    async boot(){
      if (node){ if (ctx.state === 'suspended') await ctx.resume(); return true; }
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)({latencyHint: 'interactive'});
        await ctx.audioWorklet.addModule(new URL("./audio-worklet.js", import.meta.url).href);
        node = new AudioWorkletNode(ctx, 'icftd-audio', {numberOfInputs: 0, outputChannelCount: [2]});
        gain = ctx.createGain(); gain.gain.value = muted ? 0 : 1;
        node.connect(gain); gain.connect(ctx.destination);
        node.port.onmessage = e => { if (e.data.op === 'tb') Object.assign(A.tb, e.data); };
        node.port.postMessage({op: 'init', size: SIZE});
        node.port.postMessage([{op: 'poke', addr: 0, bytes: heap.slice(0), t: 0}]);   // what was loaded before audio started
        if (ctx.state === 'suspended') await ctx.resume();
        return true;
      } catch (e) { console.error('audio failed to start', e); ctx = null; node = null; return false; }
    },
  };
  return A;
})();
