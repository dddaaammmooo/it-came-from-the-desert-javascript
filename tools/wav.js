// tools/wav.js: a WAV encoder for the extraction tool (Node): mono 8-bit PCM, the format closest to the Amiga's own
// signed 8-bit samples (WAV's 8-bit samples are unsigned, so each is stored plus 128).

/**
 * A mono 8-bit PCM WAV file.
 * @param {Int8Array} samples @param {number} rate samples per second
 * @returns {Buffer}
 */
export function encodeWav(samples, rate) {
  const pad = samples.length & 1;                 // RIFF chunks are word-aligned
  const out = Buffer.alloc(44 + samples.length + pad);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + samples.length + pad, 4);
  out.write("WAVE", 8, "latin1");
  out.write("fmt ", 12, "latin1");
  out.writeUInt32LE(16, 16);                      // PCM format chunk size
  out.writeUInt16LE(1, 20);                       // PCM
  out.writeUInt16LE(1, 22);                       // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate, 28);                    // bytes per second: one byte a sample
  out.writeUInt16LE(1, 32);                       // block align
  out.writeUInt16LE(8, 34);                       // bits per sample
  out.write("data", 36, "latin1");
  out.writeUInt32LE(samples.length, 40);
  for (let i = 0; i < samples.length; i++) out[44 + i] = (samples[i] + 128) & 0xff;
  return out;
}
