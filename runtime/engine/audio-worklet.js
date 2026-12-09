// runtime/engine/audio-worklet.js - the game's sound, as an AudioWorkletProcessor.
// An ES module loaded with audioWorklet.addModule; sonix-core.js is the music driver.
//
// Four voices play signed 8-bit samples at 3546895/period Hz with volume 0..64, panned
// as on the A500 (voices 0 and 3 left, 1 and 2 right). A voice plays its sample to the
// end of the pass and then whatever was queued (by default the same sample again: a
// sound loops until something replaces it), which is how the game finishes a sound
// before going quiet. The music driver runs on its own tempo timer and drives the same
// voices. The A500's fixed output low-pass and its "LED" filter are applied, because
// they are part of how the game sounds. Commands arrive stamped with the time the game
// logic reached them (seconds on the audio clock) and are applied at that time.
import { makeSonixCore } from "./sonix-core.js";

const PAL = 3546895, ECLOCK = 709379;

class Voice {
  constructor(){ this.on = false; this.cur = [0, 0]; this.next = [0, 0]; this.pos = 0; this.left = 0; this.per = 0; this.vol = 0; this.hold = 0; this.phase = 0; }
}

class GameAudio extends AudioWorkletProcessor {
  constructor(){
    super();
    this.heap = new Int8Array(1);
    this.v = [new Voice(), new Voice(), new Voice(), new Voice()];
    this.queue = [];
    this.tickNext = Infinity; this.tickPeriod = (0x2E9C + 1) / ECLOCK;
    this.S = null; this.report = 0;
    this.lp = [0, 0]; this.bq = [[0, 0, 0, 0], [0, 0, 0, 0]];
    this.port.onmessage = e => {
      const m = e.data;
      if (m.op === 'init'){ this.heap = new Int8Array(m.size); return; }
      for (const c of (Array.isArray(m) ? m : [m])) this.insert(c);
    };
  }
  insert(c){ const q = this.queue; let i = q.length; while (i > 0 && q[i - 1].t > c.t) i--; q.splice(i, 0, c); }

  // ---- the voices ----
  start(n, addr, words, per, vol){
    const v = this.v[n];
    v.next = [addr >>> 0, words & 0xFFFF];
    if (per !== undefined) v.per = per & 0xFFFF;
    if (vol !== undefined) v.vol = Math.min(64, vol & 0x7F);
    if (!v.on){ v.on = true; this.begin(v); v.phase = 0; }
  }
  queueNext(n, addr, words){ this.v[n].next = [addr >>> 0, words & 0xFFFF]; }
  set(n, per, vol){ const v = this.v[n]; if (per !== undefined && per !== null) v.per = per & 0xFFFF; if (vol !== undefined && vol !== null) v.vol = Math.min(64, vol & 0x7F); }
  stop(n){ this.v[n].on = false; }
  begin(v){ v.cur = v.next.slice(); v.pos = v.cur[0]; v.left = (v.cur[1] || 0x10000) * 2; }

  apply(c){
    switch (c.op){
      case 'poke': this.heap.set(new Int8Array(c.bytes.buffer, c.bytes.byteOffset, c.bytes.length), c.addr); break;
      case 'start': this.start(c.v, c.addr, c.words, c.per, c.vol); break;
      case 'queue': this.queueNext(c.v, c.addr, c.words); break;
      case 'set': this.set(c.v, c.per, c.vol); break;
      case 'stop': this.stop(c.v); break;
      case 'music': this.music(c.fn, c.args || [], c.t); break;
    }
  }
  // ---- the music driver ----
  music(fn, a, t){
    if (fn === 'StartSonix'){
      const out = {start: (v, ad, w, p, vol) => this.start(v, ad, w, p, vol), queue: (v, ad, w) => this.queueNext(v, ad, w),
        set: (v, p, vol) => this.set(v, p, vol), stop: v => this.stop(v),
        timer: count => { this.tickPeriod = (count + 1) / ECLOCK; this.tickNext = this.clock + this.tickPeriod; }};
      this.S = makeSonixCore(new Uint8Array(this.heap.buffer), out, {chip: a[0]});
      this.S.startSonix();
      return;
    }
    const S = this.S; if (!S) return;
    switch (fn){
      case 'StopSonix': this.tickNext = Infinity; break;
      case 'InitInstrument': S.initInstrument(a[0], a[1]); break;
      case 'PlayScore': S.playScore(a[0], a[1], a[2], a[3], a[4]); break;
      case 'StopScore': S.stopScore(); break;
      case 'StartNote': S.startNote(a[0], a[1], a[2], a[3]); break;
      case 'ReleaseNote': S.releaseNote(a[0]); break;
      case 'StopNote': S.stopNote(a[0]); break;
      case 'ReleaseSound': S.releaseSound(); break;
      case 'StopSound': S.stopSound(); break;
      case 'RampVolume': S.rampVolume(a[0], a[1]); break;
      case 'StealTrack': S.stealTrack(a[0]); break;
      case 'ResumeTrack': S.resumeTrack(a[0]); break;
      case 'tb_Volume': S.setVolume(a[0]); break;
    }
    this.port.postMessage({op: 'tb', PlayMode: S.tb.PlayMode, Volume: S.tb.Volume, Count: S.tb.Count});
  }
  tick(){
    if (!this.S) return;
    this.S.tick();
    if (++this.report >= 4){ this.report = 0; const tb = this.S.tb; this.port.postMessage({op: 'tb', PlayMode: tb.PlayMode, Volume: tb.Volume, Count: tb.Count}); }
  }
  // one voice for `dt` seconds: returns the time-weighted sum of its (sample * volume)
  run(v, dt){
    if (!v.on) return v.hold * v.vol * dt;
    let acc = 0;
    const H = this.heap;
    const step = PAL / Math.max(124, v.per || 0x10000);          // bytes per second
    while (dt > 0){
      if (v.phase <= 0){
        if (v.left <= 0) this.begin(v);                        // end of the pass: what was queued
        v.hold = H[v.pos] || 0; v.pos++; v.left--;
        v.phase += 1 / step;
      }
      const k = Math.min(dt, v.phase);
      acc += v.hold * v.vol * k; v.phase -= k; dt -= k;
    }
    return acc;
  }
  process(_in, outputs){
    const L = outputs[0][0], R = outputs[0][1] || outputs[0][0], N = L.length, sr = sampleRate;
    if (this.clock === undefined) this.clock = currentTime;
    const dtS = 1 / sr;
    const rc = 1 - Math.exp(-2 * Math.PI * 4900 / sr);        // the A500's fixed output filter
    const w = 2 * Math.PI * 3275 / sr, q = Math.SQRT1_2, al = Math.sin(w) / (2 * q), cw = Math.cos(w), a0 = 1 + al;
    const b0 = (1 - cw) / 2 / a0, b1 = (1 - cw) / a0, a1 = -2 * cw / a0, a2 = (1 - al) / a0;   // the "LED" filter
    for (let i = 0; i < N; i++){
      let need = dtS, l = 0, r = 0;
      while (need > 1e-12){
        let nextT = Infinity;
        if (this.queue.length) nextT = this.queue[0].t;
        if (this.tickNext < nextT) nextT = this.tickNext;
        const k = Math.max(0, Math.min(need, nextT - this.clock));
        if (k > 0){
          l += this.run(this.v[0], k) + this.run(this.v[3], k);
          r += this.run(this.v[1], k) + this.run(this.v[2], k);
          this.clock += k; need -= k;
        }
        let fired = true;
        while (fired){
          fired = false;
          while (this.queue.length && this.queue[0].t <= this.clock + 1e-12){ this.apply(this.queue.shift()); fired = true; }
          if (this.tickNext <= this.clock + 1e-12){ this.tickNext += this.tickPeriod; this.tick(); fired = true; }
        }
        if (k === 0 && !fired) break;
      }
      const s = 1 / (dtS * 128 * 64 * 2);
      let yl = l * s, yr = r * s;
      this.lp[0] += rc * (yl - this.lp[0]); this.lp[1] += rc * (yr - this.lp[1]);
      const out = [this.lp[0], this.lp[1]];
      for (let c = 0; c < 2; c++){
        const z = this.bq[c], x = out[c];
        const y = b0 * x + b1 * z[0] + b0 * z[1] - a1 * z[2] - a2 * z[3];
        z[1] = z[0]; z[0] = x; z[3] = z[2]; z[2] = y; out[c] = y;
      }
      L[i] = out[0]; R[i] = out[1];
    }
    return true;
  }
}
/*SONIX_CORE*/
registerProcessor('icftd-audio', GameAudio);
