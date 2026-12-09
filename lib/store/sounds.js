// lib/store/sounds.js: builds E.store.sounds from data/sounds.js and the WAV files in assets/sounds/.

export function build(data, io) {
  const byPath = new Map();
  for (const [p, entry] of Object.entries(data.SOUNDS)) {
    const { rate, samples } = io.wav(entry.wav);
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    byPath.set(p.toLowerCase(), {
      path: p,
      rate,
      period: entry.period,
      length: entry.length,
      samples: bytes,
    });
  }
  return {
    sample(path) {
      return byPath.get(String(path).toLowerCase()) || null;
    },
    paths() {
      return [...byPath.keys()];
    },
  };
}
