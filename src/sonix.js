// src/sonix.js - sonix.asm (CODE $0EE78-$101DE): Mark Riley's Sonix 2.0b "tiny"
// driver. The driver itself runs in the audio worklet (hw/worklet/sonix-core.js,
// verified write-for-write against these bytes with tests/sonix/sonixrig.py);
// this unit is its C entry points (EZSONIX.H's vector table at $F026), each
// forwarded to the worklet as a call stamped with the current emulated time.
// All @sync.
import { E, G, defineUnit } from "../runtime/core.js";
defineUnit('sonix', () => {
  const call = (fn, ...a) => E.audio.music(fn, ...a.map(x => (typeof x === 'number' ? x : 0) | 0));
  return {
    StopSonix: () => call('StopSonix'),
    StartSonix: (chip) => call('StartSonix', chip),
    PlayScore: (score, start, end, count, time) => {
      // tb_Score as the driver holds it: set here for a non-null score, never cleared
      if (score) G.SonixScoreAddr = score;
      call('PlayScore', score, start, end, count, time);
    },
    ReleaseScore: (time) => call('ReleaseScore', time),
    StopScore: () => call('StopScore'),
    StartNote: (ins, track, pitch, vol) => call('StartNote', ins, track, pitch, vol),
    ReleaseNote: (t) => call('ReleaseNote', t),
    StopNote: (t) => call('StopNote', t),
    ReleaseSound: () => call('ReleaseSound'),
    StopSound: () => call('StopSound'),
    RampVolume: (time, vol) => call('RampVolume', time, vol),
    StealTrack: (t) => call('StealTrack', t),
    ResumeTrack: (t) => call('ResumeTrack', t),
    InitInstrument: (ins, data) => call('InitInstrument', ins, data),
    QuitInstrument: () => {},
    SetFilter: () => {},
  };
});
