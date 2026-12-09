// lib/wav.js: reads the WAV files of assets/ back into the signed 8-bit samples the Amiga played. The audio worklet
// (runtime/engine/audio-worklet.js) plays each sound itself at the period the game asks for, holding every sample as
// Paula's converter does, so it needs the exact samples: decodeAudioData would resample them to the output's rate.

import { FormatError } from "./errors.js";

/**
 * The samples and rate of a mono 8-bit PCM WAV file.
 * @param {Uint8Array} bytes the whole file
 * @returns {{rate:number, samples:Int8Array}}
 */
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new FormatError("not a WAV file");
  let at = 12, rate = 0, samples = null;
  while (at + 8 <= bytes.length) {
    const id = tag(at), len = view.getUint32(at + 4, true), body = at + 8;
    if (id === "fmt ") {
      const format = view.getUint16(body, true), channels = view.getUint16(body + 2, true);
      const bits = view.getUint16(body + 14, true);
      if (format !== 1 || channels !== 1 || bits !== 8) {
        throw new FormatError(`WAV format ${format}, ${channels} channel(s), ${bits} bits: only mono 8-bit PCM`);
      }
      rate = view.getUint32(body + 4, true);
    } else if (id === "data") {
      samples = Int8Array.from(bytes.subarray(body, body + len), (b) => b - 128);
    }
    at = body + len + (len & 1);                  // chunks are word-aligned
  }
  if (!rate || !samples) throw new FormatError("a WAV file without its fmt or data chunk");
  return { rate, samples };
}
