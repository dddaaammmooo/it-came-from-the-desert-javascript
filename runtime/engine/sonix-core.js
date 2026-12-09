// Sonix 2.0b "tiny" driver (Mark Riley): sequencer, RFF and synth techniques, ported from
// src/asm/sonix.asm / src/sonix/sonix.c with 68000 word/long arithmetic, and verified
// tick for tick against the original driver (tests/sonix.test.js).
// mem: the music heap (Uint8Array) holding scores, instruments and samples at their
// handles, laid out as the driver's big-endian structures.
// out: the four voices. The original wrote Paula's registers; the port says what those
// writes meant:
//   out.start(v, addr, words, period, vol)  begin a sound (if the voice is already
//                                           sounding, it takes this up when the current
//                                           pass ends, with period/vol at once)
//   out.queue(v, addr, words)               what the voice plays when this pass ends
//   out.set(v, period, vol)                 pitch and volume, at once
//   out.stop(v)                             silence the voice
//   out.timer(count)                        the tick rate: one tick per (count+1) E clocks
export function makeSonixCore(mem, out, opt){
  const CHIP = opt.chip;                         // the driver's 1032-byte chip buffer
  const u16 = x => x & 0xFFFF, s16 = x => (x << 16) >> 16, s8 = x => (x << 24) >> 24, u32 = x => x >>> 0;
  const r8 = a => mem[a], r16 = a => (mem[a] << 8) | mem[a + 1];
  const r32 = a => u32((mem[a] << 24) | (mem[a + 1] << 16) | (mem[a + 2] << 8) | mem[a + 3]);
  const w32 = (a, v) => { mem[a] = v >>> 24; mem[a + 1] = (v >>> 16) & 255; mem[a + 2] = (v >>> 8) & 255; mem[a + 3] = v & 255; };
  const mulu = (a, b) => (a & 0xFFFF) * (b & 0xFFFF);                 // exact u32
  const muls = (a, b) => s16(a) * s16(b);
  const wrap32 = x => ((x % 4294967296) + 4294967296) % 4294967296;

  const TEMPO = [0xfa83,0xf525,0xefe4,0xeac0,0xe5b9,0xe0cc,0xdbfb,0xd744,0xd2a8,0xce24,0xc9b9,0xc567,0xc12c,0xbd08,0xb8fb,0xb504,
    0xb123,0xad58,0xa9a1,0xa5fe,0xa270,0x9ef5,0x9b8d,0x9837,0x94f4,0x91c3,0x8ea4,0x8b95,0x8898,0x85aa,0x82cd,0x8000,
    0x7d41,0x7a92,0x77f2,0x7560,0x72dc,0x7066,0x6dfd,0x6ba2,0x6954,0x6712,0x64dc,0x62b3,0x6096,0x5e84,0x5c7d,0x5a82,
    0x5891,0x56ac,0x54d0,0x52ff,0x5138,0x4f7a,0x4dc6,0x4c1b,0x4a7a,0x48e1,0x4752,0x45ca,0x444c,0x42d5,0x4166,0x4000,
    0x3ea0,0x3d49,0x3bf9,0x3ab0,0x396e,0x3833,0x36fe,0x35d1,0x34aa,0x3389,0x326e,0x3159,0x304b,0x2f42,0x2e3e,0x2d41,
    0x2c48,0x2b56,0x2a68,0x297f,0x289c,0x27bd,0x26e3,0x260d,0x253d,0x2470,0x23a9,0x22e5,0x2226,0x216a,0x20b3,0x2000,
    0x1f50,0x1ea4,0x1dfc,0x1d58,0x1cb7,0x1c19,0x1b7f,0x1ae8,0x1a55,0x19c4,0x1937,0x18ac,0x1825,0x17a1,0x171f,0x16a0,
    0x1624,0x15ab,0x1534,0x14bf,0x144e,0x13de,0x1371,0x1306,0x129e,0x1238,0x11d4,0x1172,0x1113,0x10b5,0x1059,0x1000];
  const SEMI = [0x8000,0x78d1,0x7209,0x6ba2,0x6598,0x5fe4,0x5a82,0x556e,0x50a3,0x4c1c,0x47d6,0x43ce,0x4000];
  const IDLE = 0, PLAYING = 1, RELEASED = 2, REQ_START = 1, REQ_RELEASE = 2, REQ_STOP = 3;

  const tb = {Volume:0, Tempo:0, Tune:0, Score:0, PlayMode:0, Start:0, Count:0, End:0, Flags:0, StepTimer:0,
    TempoIndex:0, TickLength:0, TicksPerStep:0, TrackOn:[0,0,0,0], LastVoice:0, RampLevel:0, RampTarget:0, RampStep:0,
    TrackInstr:[0,0,0,0], TrackHold:[0,0,0,0], TrackWait:[0,0,0,0], StartPos:[0,0,0,0], StartInstr:[0,0,0,0], StartSkip:[0,0,0,0],
    TrackPos:[0,0,0,0]};
  const vc = [0,1,2,3].map(() => ({Request:0, State:IDLE, Pitch:0, Instrument:0, Velocity:0, Restart:0,
    Sample:0, Length:0, Period:0, AudVolume:0}));
  const rf = [0,1,2,3].map(() => ({LoopStart:0, LoopLength:0, Period:0, EGPhase:0, EGLevel:0, VibPhase:0, VibDelay:0, Vibrato:0}));
  const tech = new Map();                         // instrument address -> 'rff' | 'synth' | 'iff'
  const techOf = ins => tech.get(ins) || null;

  // VoiceOff: the original cleared the channel's DMA and set its period to 2
  function voiceOff(v){ out.stop(v); }

  // ---- RFF technique ----
  function rffUpdate(v){
    const c = vc[v], r = rf[v], ins = c.Instrument, ss = r32(ins + 4);
    if (c.Request === REQ_START){
      const p = c.Pitch & 0xFF;
      const oct = s16(10 - Math.floor(p / 12)), semi = p % 12;
      if (s8(oct) > s8(r8(ss + 5)) || s8(oct) < s8(r8(ss + 4))){
        c.Request = 0;
        if (c.State === IDLE) return c.Restart === 2 ? -1 : 0;
      } else {
        if (c.State === IDLE) r.EGLevel = 0;
        if (c.State !== PLAYING) r.EGPhase = 0;
        r.Period = (0xD5C8 * SEMI[semi]) >>> 15;
        const n = oct, seg = r16(ss), lseg = r16(ss + 2), hi = r8(ss + 4);
        const off = u16(((1 << n) - (1 << hi)) * seg);
        c.Sample = u32(ss + 0x3E + off);
        c.Length = u16((seg * (1 << n)) >>> 1);
        if (lseg === seg){ r.LoopStart = CHIP + 0x400; r.LoopLength = 4; }
        else { r.LoopStart = u32(c.Sample + lseg * (1 << n)); r.LoopLength = u16((u16(seg - lseg) * (1 << n)) >>> 1); }
        r.VibPhase = 0;
        r.VibDelay = u16(Math.floor((r16(ins + 0x1E) * 0x8000) / tb.TickLength)) >> 1;
        c.Restart = 2;
        voiceOff(v);
      }
    } else if (c.Request === REQ_RELEASE) r.EGPhase = 6;
    else if (c.Request === REQ_STOP){ voiceOff(v); return c.Restart === 2 ? -1 : 0; }
    // ---- every tick: vibrato ----
    if (r.VibDelay !== 0) r.VibDelay = u16(r.VibDelay - 1);
    else {
      const inc = (wrap32(mulu(r16(ins + 0x1C), tb.TickLength) * 128) >>> 16) & 0xFFFF;
      r.VibPhase = u16(r.VibPhase + u16(inc + 0x40));
    }
    let x = (r.VibPhase >> 7) + 0x80;
    if (x & 0x100) x ^= 0xFF;
    x ^= 0x80;
    r.Vibrato = s16(-s8(x & 0xFF));
    // ---- envelope ----
    const ph = r.EGPhase, target = r16(ins + 0x0A + ph) * 65536, rate = r16(ins + 0x12 + ph) & 0xFF;
    const step = wrap32(wrap32(((rate & 31) + 33) * tb.TickLength) * 8) / Math.pow(2, 7 - (rate >> 5));
    const stepI = Math.floor(step);
    const dist = Math.abs(target - r.EGLevel);
    if (dist <= stepI){ r.EGLevel = target; if (ph < 4) r.EGPhase = ph + 2; }
    else if (r.EGLevel < target) r.EGLevel += stepI;
    else r.EGLevel -= stepI;
    // ---- period ----
    let d1 = u16(muls(r.Vibrato, r16(ins + 0x1A)));
    d1 = s16(d1) >> 7;
    d1 = u16(d1 - (s16(tb.Tune) - 0x80) + 0x1000);
    c.Period = Math.floor(mulu(r.Period, d1) / 524288) & 0xFFFF;
    // ---- volume ----
    const lvl = r.EGLevel >>> 16;
    let a = (mulu(u16(tb.Volume + 1), c.Velocity) & 0xFFFF) >> 8;
    a = a + 1;
    a = (mulu(a, r16(ins + 8)) & 0xFFFF) >> 8;
    a = (mulu(a, lvl) & 0xFFFF) >> 10;
    c.AudVolume = a;
    return c.Restart === 2 ? -1 : 0;
  }
  function rffStart(v){
    const c = vc[v], r = rf[v];
    if (c.Restart !== 0){
      c.Restart--;
      // the note's first tick: the whole wave from the start (the channel was stopped)
      if (c.Restart === 1){ out.start(v, c.Sample, c.Length, c.Period, c.AudVolume); return -1; }
      // the next tick: the loop part follows the wave
      out.queue(v, r.LoopStart, r.LoopLength);
    }
    out.set(v, c.Period, c.AudVolume);
    return 0;
  }

  // ---- Synthesis technique (Ida.tiny's gypsy and dream2) ----
  const FILTER_CURVE = [0x8000,0x7683,0x6dba,0x6597,0x5e10,0x5717,0x50a2,0x4aa8,0x451f,0x4000,0x3b41,0x36dd,0x32cb,0x2f08,0x2b8b,0x2851,
    0x2554,0x228f,0x2000,0x1da0,0x1b6e,0x1965,0x1784,0x15c5,0x1428,0x12aa,0x1147,0x1000,0x0ed0,0x0db7,0x0cb2,0x0bc2,
    0x0ae2,0x0a14,0x0955,0x08a3,0x0800,0x0768,0x06db,0x0659,0x05e1,0x0571,0x050a,0x04aa,0x0451,0x0400,0x03b4,0x036d,
    0x032c,0x02f0,0x02b8,0x0285,0x0255,0x0228,0x0200,0x01da,0x01b6,0x0196,0x0178,0x015c,0x0142,0x012a,0x0114,0x0100];
  const T_VOL = 0x190, T_EGFLAG = 0x192, T_VLFO = 0x194, T_PORTA = 0x196, T_FLFO = 0x198, T_FFREQ = 0x19A, T_FEG = 0x19C,
        T_FILTLFO = 0x19E, T_LFOSPEED = 0x1A0, T_LFOSYNC = 0x1A2, T_LFODELAY = 0x1A4, T_PSPEED = 0x1A6, T_PDEPTH = 0x1A8,
        T_EGLEVELS = 0x1AA, T_EGRATES = 0x1B2;
  const sv = [0,1,2,3].map(() => ({Pitch:0, GlideCount:0, GlideStep:0, BufferHalf:0, Shift:0, EGPhase:0, EGLevel:0,
    LFOPhase:0, LFODelay:0, LFOValue:0, PhaseAcc:0, PhaseDir:0}));
  const w8 = (a, v) => { mem[a] = v & 0xFF; };
  function setFilter(ins){
    let dst = r32(ins + 4); const wave = ins + 8;
    let velocity = 0, position = s16(s8(r8(wave + 127)) << 7);
    for (let row = 0; row < 64; row++){
      let cutoff = s16(FILTER_CURVE[row]);
      const damping = s16(Math.floor(u16(0x8000 - cutoff) * 0xE666 / 65536));
      cutoff = s16(u16(cutoff) >> 1);
      for (let i = 0; i < 128; i++){
        const x = s16(s16(s8(r8(wave + i)) << 7) - position);
        velocity = s16(velocity + (Math.imul(x * cutoff, 4) >> 16));
        position = s16(position + velocity);
        w8(dst++, position >> 7);
        velocity = s16(Math.imul(velocity * damping, 2) >> 16);
      }
    }
  }
  function synthStart(v){
    // every tick the freshly built wave half follows the one playing; a new note starts it
    const c = vc[v];
    const restart = c.Restart; c.Restart = 0;
    if (restart) out.start(v, c.Sample, c.Length, c.Period, c.AudVolume);
    else { out.queue(v, c.Sample, c.Length); out.set(v, c.Period, c.AudVolume); }
    return restart;
  }
  function synthLFO(ins, s){
    if (s16(s.LFODelay) < 0) return;
    if (s.LFODelay){ s.LFODelay = s16(s.LFODelay - 1); return; }
    const phase = s.LFOPhase + u16(Math.floor(mulu(r16(ins + T_LFOSPEED), tb.TickLength) / 1024));
    if (phase > 0xFFFF && s16(r16(ins + T_LFOSYNC)) > 0){ s.LFODelay = -1; return; }
    s.LFOPhase = u16(phase);
    s.LFOValue = s8(r8(ins + 0x88 + (u16(phase) >> 8)));
  }
  function synthNote(ins, c, s){
    let note = c.Pitch & 0xFF;
    if (note < 0x24 || note >= 0x6C) return 0;
    note -= 0x24;
    if (c.State === IDLE) s.EGLevel = 0;
    if (c.State !== PLAYING) s.EGPhase = 0;
    let period = u16(Math.floor(0xD5C8 * SEMI[note % 12] / Math.pow(2, Math.floor(note / 12) + 17)));
    if (s.Pitch){
      let count = u16(Math.floor((r16(ins + T_PORTA) * 32768) / tb.TickLength));
      count = (count >> 3) + 1;
      s.GlideCount = s16(count);
      const step = s16(Math.trunc(s16(u16(period - s.Pitch)) / s16(count)));
      s.GlideStep = step;
      period = u16(period - step * count);
    } else s.GlideCount = 0;
    s.Pitch = period;
    s.PhaseDir = 1;
    if (!r16(ins + T_PSPEED)) s.PhaseAcc = 0;
    s.LFODelay = 0;
    if (s16(r16(ins + T_LFOSYNC)) !== 0){
      s.LFOPhase = 0;
      s.LFODelay = s16(Math.floor((r16(ins + T_LFODELAY) * 32768) / tb.TickLength) >>> 2);
      s.LFOValue = s8(r8(ins + 0x88));
    }
    c.Restart = 0xFFFF;
    return 1;
  }
  function synthVolume(ins, c, s){
    let volume = u16(r16(ins + T_VOL) + (s16(Math.imul(-s.LFOValue, s16(r16(ins + T_VLFO)))) >> 8));
    if (r16(ins + T_EGFLAG)) volume = u16(volume * (s.EGLevel >>> 16)) >> 8;
    else if (s.EGPhase === 6) volume = 0;
    volume = (volume & 0xFF) + 1;
    volume = (u16(volume * tb.Volume) >> 8) + 1;
    volume = (u16(volume * c.Velocity) >> 8) + 1;
    return volume >> 2;
  }
  function synthStretch(src, from, n, dst){
    const whole = Math.floor(64 / n), part = 64 % n;
    let frac = 0;
    for (let i = n; i; i--){
      w8(dst++, r8(src + s16(from)));
      let carry = frac < part ? 1 : 0;
      frac = u16(frac - part);
      if (carry){ carry = (frac + n) > 0xFFFF ? 1 : 0; frac = u16(frac + n); }
      from = u16(from + whole + carry);
    }
    return dst;
  }
  function synthMix(ins, c, s, src, dst){
    const stride = 1 << s.Shift;
    s.PhaseAcc = s16(s.PhaseAcc + Math.floor(mulu(r16(ins + T_PSPEED), tb.TickLength) / 8192));
    let offset = u16(s.PhaseAcc) >> 9;
    let copy = src + offset;
    offset >>= s.Shift;
    let n = u16((c.Length << 1) - 1 - offset);
    do { w8(dst++, (s8(r8(src)) + s8(r8(copy))) >> 1); src += stride; copy += stride; } while (n-- !== 0);
    copy -= 128;
    for (n = offset; n; n--){ w8(dst++, (s8(r8(src)) + s8(r8(copy))) >> 1); src += stride; copy += stride; }
  }
  function synthWarp(ins, c, s, src, dst){
    const swing = s16(Math.imul(s16(u16(Math.floor(mulu(r16(ins + T_PSPEED), tb.TickLength) / 2048))), s.PhaseDir));
    let acc = swing + s.PhaseAcc;
    if (acc > 32767 || acc < -32768){
      if (s16(acc) === -32768) acc += s.PhaseDir;
      s.PhaseDir = -s.PhaseDir;
      acc = -acc;
    }
    s.PhaseAcc = s16(acc);
    const offset = s16(Math.floor(s.PhaseAcc * s16(r16(ins + T_PDEPTH)) / Math.pow(2, 17 + s.Shift)));
    if (u16(c.Length + offset)) dst = synthStretch(src, 0, u16(c.Length + offset), dst);
    if (u16(c.Length - offset)) synthStretch(src, 64, u16(c.Length - offset), dst);
  }
  function synthUpdate(v){
    const c = vc[v], ins = c.Instrument, s = sv[v];
    switch (c.Request){
      case REQ_START:
        if (!synthNote(ins, c, s)){ c.Request = 0; if (c.State === IDLE) return 0; }
        break;
      case REQ_RELEASE: s.EGPhase = 6; break;
      case REQ_STOP: voiceOff(v); return 0;
    }
    synthLFO(ins, s);
    envelope(ins + T_EGLEVELS, ins + T_EGRATES, s);
    let period = s.Pitch;
    if (s.GlideCount){ s.GlideCount--; s.Pitch = period = u16(period + s.GlideStep); }
    let shift;
    for (shift = 5; s16(period) > 0x1AC; shift--) period >>= 1;
    s.Shift = shift;
    c.Length = 0x40 >> shift;
    const f = u16((s16(Math.imul(s.LFOValue, s16(r16(ins + T_FLFO)))) >> 7) - s16(tb.Tune - 0x80) + 0x1000);
    c.Period = u16(Math.floor(period * f / 4096));
    c.AudVolume = synthVolume(ins, c, s);
    let row = u16((r16(ins + T_FFREQ) ^ 0xFF) - (u16(r16(ins + T_FEG) * (s.EGLevel >>> 16)) >> 8));
    row = u16(row + (s16(Math.imul(s.LFOValue, s16(r16(ins + T_FILTLFO)))) >> 8));
    row = ((row & 0xFF) >> 2) << 7;
    let src = r32(ins + 4);
    if (src) src += s16(row); else src = ins + 8;
    s.BufferHalf ^= 0x80;
    let dst = CHIP + s.BufferHalf + 0x100 * v;
    c.Sample = dst;
    if (!r16(ins + T_PSPEED)){
      const stride = 1 << shift; let n = 128 >> shift;
      do { w8(dst++, r8(src)); src += stride; } while (--n);
    } else if (!r16(ins + T_PDEPTH)) synthMix(ins, c, s, src, dst);
    else synthWarp(ins, c, s, src, dst);
    return 0;
  }
  // the envelope of both techniques (sonix.c Envelope)
  function envelope(levels, rates, st){
    const target = r16(levels + st.EGPhase) * 65536, rate = r16(rates + st.EGPhase);
    const step = Math.floor(wrap32(wrap32(((rate & 0x1F) + 0x21) * tb.TickLength) * 8) / Math.pow(2, (rate >> 5) ^ 7));
    const distance = Math.abs(target - st.EGLevel);
    if (distance <= step){ st.EGLevel = target; if (st.EGPhase < 4) st.EGPhase += 2; }
    else if (st.EGLevel < target) st.EGLevel += step;
    else st.EGLevel -= step;
  }
  const update = v => { const t = techOf(vc[v].Instrument); return t === 'rff' ? rffUpdate(v) : t === 'synth' ? synthUpdate(v) : 0; };
  const start = v => { const t = techOf(vc[v].Instrument); return t === 'rff' ? rffStart(v) : t === 'synth' ? synthStart(v) : 0; };

  // ---- voices ----
  function startNote(ins, v, pitch, vol){
    if (!ins) return -1;
    v = s8(v);
    if (v < 0) return -1;                         // allocation: unused by the game
    const c = vc[v];
    if (c.State !== IDLE && techOf(ins) !== techOf(c.Instrument)) stopNote(v);
    c.Instrument = ins; c.Pitch = pitch & 0xFF; c.Velocity = vol & 0xFF; c.Request = REQ_START;
    return v;
  }
  function releaseNote(v){ const c = vc[v]; c.Request = 0; if (c.State === PLAYING) c.Request = REQ_RELEASE; }
  function stopNote(v){
    const c = vc[v]; c.Request = 0;
    if (c.State === IDLE) return;
    c.Request = REQ_STOP;
    if (c.Instrument) update(v);
    c.State = IDLE; c.Request = 0;
  }
  function voiceTick(){
    let off = 0;
    for (let v = 0; v < 4; v++){
      const c = vc[v];
      if (c.Request || c.State !== IDLE){
        if (!c.Instrument){ c.State = IDLE; c.Request = 0; continue; }
        if (update(v) !== 0) off |= 1 << v;
      }
      if (c.Request === REQ_START) c.State = PLAYING;
      else if (c.Request === REQ_RELEASE) c.State = RELEASED;
      c.Request = 0;
    }
    for (let v = 0; v < 4; v++) if (vc[v].State !== IDLE) start(v);
  }

  // ---- score ----
  function seekScore(score, startStep){
    for (let t = 0; t < 4; t++){
      tb.StartPos[t] = 0; tb.StartInstr[t] = 0; tb.StartSkip[t] = 0;
      const off = r32(score + 0x30 + 4 * t); if (!off) continue;
      let p = score + off, left = startStep;
      for (;;){
        tb.StartPos[t] = p; if (left <= 0) break;
        const w = r16(p); p += 2;
        if (w === 0) continue; if (w === 0xFFFF) break; if (w >= 0x8200) continue;
        if (w >= 0x8100){ tb.StartInstr[t] = ((w & 0xFF) + 1) & 0xFF; continue; }
        left -= (w & 0xFF); if (left < 0) tb.StartSkip[t] = (-left) & 0xFF;
      }
    }
  }
  function rewindScore(score){
    tb.Count = tb.Start;
    for (let t = 0; t < 4; t++){
      tb.TrackPos[t] = tb.StartPos[t];
      if (tb.TrackOn[t] !== 0) releaseNote(t);
      tb.TrackHold[t] = 0;
      tb.TrackWait[t] = (tb.StartSkip[t] + 1) & 0xFF;
      tb.TrackInstr[t] = tb.StartInstr[t] ? r32(score + 4 * t + 0x40 + 2 * (tb.StartInstr[t] - 1)) : 0;
    }
  }
  function endScore(){ if (tb.PlayMode === 0) return; tb.PlayMode = 0; for (let t = 0; t < 4; t++) if (tb.TrackOn[t] !== 0) releaseNote(t); }
  function stopScore(){ tb.Flags &= ~1; endScore(); }
  function rampVolume(time, target){
    tb.RampStep = 0; time = u16(time);
    if (time === 0){ tb.Volume = u16(target); return; }
    const lvl = u16(tb.Volume << 8); tb.RampLevel = lvl;
    const tgt = u16(target << 8);
    let dist = u16(lvl - tgt); if (lvl < tgt) dist = u16(-dist);
    const step = Math.floor(dist / time) & 0xFFFF;
    tb.RampTarget = tgt; tb.RampStep = step || 1;
  }
  function playScore(score, st, end, count, time){
    stopScore();
    if (!score) return;
    if (u32(end) <= u32(st)) return;
    tb.Start = st; tb.End = end;
    for (let t = 0; t < 4; t++) tb.TrackOn[t] = r32(score + 0x20 + 4 * t);
    seekScore(score, st); rewindScore(score);
    tb.StepTimer = 0; tb.Score = score; tb.Volume = 0;
    tb.Tempo = r16(score + 2); tb.Tune = r16(score + 6);
    rampVolume(time, r16(score));
    tb.PlayMode = s16(count);
  }
  function volumeTick(){
    if (tb.RampStep === 0) return;
    const p = mulu(tb.RampStep, tb.TickLength);
    let reached = p >= 0x80000000;
    if (!reached){
      const d0 = (p >>> 15) & 0xFFFF;
      let d3 = d0, d1 = tb.RampLevel, d2 = u16(tb.RampTarget - d1);
      if (tb.RampTarget < d1){ d3 = u16(-d3); d2 = u16(-d2); }
      if (d0 >= d2) reached = true;
      else { d1 = u16(d1 + d3); tb.RampLevel = d1; tb.Volume = d1 >> 8; return; }
    }
    const d1 = tb.RampTarget;
    if (d1 === 0 && (tb.Flags & 1)){ tb.Flags &= ~1; endScore(); }
    else if (d1 === 0) tb.Flags &= ~1;
    tb.RampStep = 0; tb.Volume = d1 >> 8;
  }
  function scoreTick(){
    if (tb.StepTimer !== 0){ tb.StepTimer = u16(tb.StepTimer - 1); if (tb.StepTimer !== 0) return; }
    const idx = tb.Tempo >> 1;
    if (idx !== tb.TempoIndex){
      tb.TempoIndex = idx;
      const T = TEMPO[idx], tps = T >> 12;
      tb.TicksPerStep = tps;
      tb.TickLength = u16(Math.floor((T * 0x8000) / (tps << 12)));
      const cnt = Math.floor(mulu(tb.TickLength, 0x2E9C) / 32768);
      out.timer(cnt);
    }
    if (tb.PlayMode === 0) return;
    tb.StepTimer = tb.TicksPerStep;
    const score = tb.Score;
    let ended = 0;
    for (;;){
      for (let t = 0; t < 4; t++){
        if (tb.TrackHold[t] !== 0){
          tb.TrackHold[t]--;
          if (tb.TrackHold[t] === 0 && tb.TrackOn[t] !== 0) releaseNote(t);
          continue;
        }
        if (tb.TrackWait[t] !== 0){ tb.TrackWait[t]--; if (tb.TrackWait[t] !== 0) continue; }
        let p = tb.TrackPos[t]; if (!p){ ended++; continue; }
        for (;;){
          const w = r16(p); p += 2;
          if (w === 0) continue;
          if (w === 0xFFFF){ ended++; break; }
          tb.TrackPos[t] = p;
          const cmd = w >> 8, arg = w & 0xFF;
          if (cmd < 0x80){
            if (tb.TrackOn[t] === 0){ tb.TrackWait[t] = arg; break; }
            const ins = tb.TrackInstr[t] || r32(score + 0x0C);
            if (!ins){ tb.TrackWait[t] = arg; break; }
            const pitch = u16(u16(s16(r16(score + 4)) >> 4) - 8 + cmd);
            let vel = r32(score + 0x10 + 4 * t) & 0xFFFF;
            if ((tb.TrackOn[t] & 0xFFFF) !== 1) vel >>= 1;
            startNote(ins, t, pitch, vel);
            const hold = (arg * 0xC000) >>> 16;
            tb.TrackHold[t] = hold; tb.TrackWait[t] = arg - hold;
            break;
          }
          if (cmd === 0x80){ tb.TrackWait[t] = arg; break; }
          if (cmd === 0x81){ tb.TrackInstr[t] = r32(score + 0x40 + 4 * arg); continue; }
        }
      }
      const old = tb.Count; tb.Count = (tb.Count + 1) | 0;
      const atEnd = tb.End >= 0 ? old === tb.End : ended === 4;
      if (!atEnd) return;
      if (tb.PlayMode >= 0){ tb.PlayMode--; if (tb.PlayMode === 0) return; }
      rewindScore(score); ended++;
    }
  }
  return {
    tb, vc, rf,
    startSonix(){
      tb.LastVoice = 0x3F; tb.TickLength = 0x8000; tb.Volume = 255; tb.Tempo = 0x80; tb.Tune = 0x80;
      out.timer(0x2E9C);
    },
    initInstrument(ins, data){
      const t = r32(ins);
      if (t === 1){ w32(ins + 4, data); if (data && mem[data] === 0x80) setFilter(ins); tech.set(ins, 'synth'); }
      else if (t === 2){ w32(ins + 4, data); tech.set(ins, 'rff'); }
      else if (t === 3) tech.set(ins, 'iff');
    },
    playScore, stopScore, startNote, releaseNote, stopNote, rampVolume,
    stopSound(){ tb.PlayMode = 0; for (let v = 3; v >= 0; v--) stopNote(v); },
    releaseSound(){ tb.PlayMode = 0; for (let v = 3; v >= 0; v--) releaseNote(v); },
    stealTrack(t){ t &= 0xFF; if ((tb.TrackOn[t] & 0xFFFF) === 0) return; stopNote(s8(t)); tb.TrackOn[t] = u32(tb.TrackOn[t] & 0xFFFF0000); },
    resumeTrack(t){ t &= 0xFF; tb.TrackOn[t] = u32((tb.TrackOn[t] & 0xFFFF0000) | (r32(tb.Score + 0x20 + 4 * t) & 0xFFFF)); },
    setVolume(v){ tb.Volume = v & 0xFFFF; },
    tick(){ volumeTick(); scoreTick(); voiceTick(); },
  };
}
