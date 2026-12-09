// src/sfx.js - sfx.c (CODE $09942-$09CAE): sound effects on Paula.
//
// ReadIFFSample loads a FORM 8SVX file into the sound heap (E.audio) and returns
// its handle. PlaySample, Quiet, RealQuiet, StopAllSound and SetSampVals were
// #asm routines writing Paula's registers; the port says what those writes did:
//   PlaySample  start the sound (a voice already sounding takes it up when its
//               current pass ends; period and volume change at once)
//   Quiet       queue 4 bytes of silence: the current pass finishes first
//   RealQuiet   Quiet, and volume 0 at once
//   StopAllSound  Quiet all four, then stop them
// @sync: PlaySample, RealQuiet, Quiet, StopAllSound, SetSampVals, StartSample,
// ReleaseChannels (no waiting; safe from interrupt code).
import { C, E, G, defineUnit, ref, s16, s32, u32 } from "../runtime/core.js";
defineUnit('sfx', () => {
  const NUM_CHANNELS = 4, SILENCE_SIZE = 8;
  const MODE_OLDFILE = 1005, OFFSET_CURRENT = 0, CLOCK_NTSC = 3579545;
  const FormID = {buf: new Uint8Array(5), off: 0};    // char *FormID = "    "
  const ChunkID = {buf: new Uint8Array(5), off: 0};
  G.ChannelBusy = [0, 0, 0, 0];
  G.Silence = 0;
  const id4 = p => String.fromCharCode(p.buf[p.off], p.buf[p.off + 1], p.buf[p.off + 2], p.buf[p.off + 3]);

  function AllocSilence(){ G.Silence = E.audio.alloc(SILENCE_SIZE); E.audio.sync(G.Silence, SILENCE_SIZE); }
  function FreeSilence(){ E.audio.free(G.Silence, SILENCE_SIZE); StopAllSound(); }

  async function ReadIFFSample(name, period, length){
    if (E.store && E.store.sounds) {
      const s = E.store.sounds.sample(E.assets.resolve(name));
      if (!s) return 0;
      length.v = s.length;
      const data = E.audio.alloc(length.v);
      if (data) {
        E.audio.heap.set(s.samples, data);
        E.audio.sync(data, length.v);
      } else length.v = 0;
      period.v = s16(s.period);
      return data;
    }
    let fh;
    const chunk_size = ref(0);
    const vhdr = {buf: new Uint8Array(20), off: 0};    // struct Voice8Header
    let data = 0;
    if ((fh = await C.arc_open(name, MODE_OLDFILE))){
      fail: {
        await E.assets.read(fh, FormID, 4);
        if (id4(FormID) !== 'FORM') break fail;          // strcmp(FormID, "FORM")
        await E.assets.read(fh, FormID, 4);                    // FORM size, ignored
        await E.assets.read(fh, FormID, 4);
        if (id4(FormID) !== '8SVX') break fail;
        await FindChunk('VHDR', fh);
        await E.assets.read(fh, chunk_size, 4);
        await E.assets.read(fh, vhdr, 20);
        await FindChunk('BODY', fh);
        await E.assets.read(fh, length, 4);
        if ((data = E.audio.alloc(length.v))){
          await E.assets.read(fh, E.audio.ptr(data), length.v);
          E.audio.sync(data, length.v);
        } else length.v = 0;
        await C.arc_close(fh);
        const samplesPerSec = (vhdr.buf[12] << 8) | vhdr.buf[13];   // UWORD at +12
        chunk_size.v = Math.trunc(CLOCK_NTSC / samplesPerSec);
        period.v = s16(chunk_size.v);
        return data;
      }
      await C.arc_close(fh);                              // InitFailed
    }
    return 0;
  }

  async function FindChunk(id, fh){
    const chunk_size = ref(0);
    let more = 1;                                         // the original reads stack garbage, non-zero
    while (more){
      more = (await E.assets.read(fh, ChunkID, 4)) === 4;
      if (id4(ChunkID) === id) return 1;
      more = (await E.assets.read(fh, chunk_size, 4)) === 4;
      await E.assets.seek(fh, s32(chunk_size.v), OFFSET_CURRENT);
    }
  }

  function PlaySample(data, period, length, channel, volume){
    E.audio.start(channel, data, u32(length) & 0x1FFFE, period, volume);
  }
  function RealQuiet(channel){
    Quiet(channel);
    E.audio.set(channel, {vol: 0});
  }
  function Quiet(channel){
    E.audio.queue(channel, G.Silence, 4);
  }
  function StopAllSound(){
    Quiet(0); Quiet(1); Quiet(2); Quiet(3);
    for (let ch = 0; ch < NUM_CHANNELS; ch++) E.audio.stop(ch);
  }
  function SetSampVals(channel, period, volume){
    E.audio.set(channel, {period, vol: volume});
  }
  function StartSample(data, period, length, channel, volume){
    G.ChannelBusy[channel] = 1;
    PlaySample(data, period, length, channel, volume);
  }
  function ReleaseChannels(){
    for (let ch = 0; ch < NUM_CHANNELS; ch++)
      if (G.ChannelBusy[ch]){ G.ChannelBusy[ch] = 0; Quiet(ch); }
  }
  return {AllocSilence, FreeSilence, ReadIFFSample, FindChunk, PlaySample, RealQuiet, Quiet,
          StopAllSound, SetSampVals, StartSample, ReleaseChannels};
});
