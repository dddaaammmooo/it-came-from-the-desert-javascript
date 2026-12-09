// lib/store/music.js: builds E.store.music from data/music.js and the WAV files in assets/music/.

export function build(data, io) {
  const scores = new Map();
  for (const [k, arr] of Object.entries(data.SCORES)) {
    scores.set(k.toLowerCase(), Uint8Array.from(arr));
  }
  const insts = new Map();
  for (const [k, arr] of Object.entries(data.INSTS)) {
    insts.set(k.toLowerCase(), Uint8Array.from(arr));
  }
  const samples = new Map();
  for (const [k, entry] of Object.entries(data.SAMPLES)) {
    const { samples: pcm } = io.wav(entry.wav);
    const body = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const full = new Uint8Array(entry.header.length + body.length);
    full.set(entry.header, 0);
    full.set(body, entry.header.length);
    samples.set(k.toLowerCase(), full);
  }
  return {
    score(name) {
      return scores.get(String(name).toLowerCase()) || null;
    },
    inst(name) {
      return insts.get(String(name).toLowerCase()) || null;
    },
    sample(name) {
      return samples.get(String(name).toLowerCase()) || null;
    },
    scoreNames() { return [...scores.keys()]; },
    instNames() { return [...insts.keys()]; },
    sampleNames() { return [...samples.keys()]; },
  };
}
