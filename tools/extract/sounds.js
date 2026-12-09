// tools/extract/sounds.js: extracts every IFF 8SVX sound effect (Desert*:sfx/*) to mono 8-bit WAV under
// assets/sounds/ and writes data/sounds.js with each sound's path, WAV path, rate, Paula period and byte length.
import { ref } from "../../runtime/core.js";

const is8SVX = (b) => b.length >= 12 &&
  b[0] === 0x46 && b[1] === 0x4f && b[2] === 0x52 && b[3] === 0x4d &&
  b[8] === 0x38 && b[9] === 0x53 && b[10] === 0x56 && b[11] === 0x58;

function vhdrRate(bytes) {
  let at = 12;
  while (at + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const len = ((bytes[at + 4] << 24) | (bytes[at + 5] << 16) | (bytes[at + 6] << 8) | bytes[at + 7]) >>> 0;
    if (id === "VHDR") return (bytes[at + 8 + 12] << 8) | bytes[at + 8 + 13];
    at += 8 + len + (len & 1);
  }
  return 0;
}

export async function extract(ctx) {
  const { C, E } = ctx.oracle();
  const SOUNDS = {};
  let totalBytes = 0;
  for (const [p, bytes] of Object.entries(ctx.raw.files)) {
    if (!is8SVX(bytes)) continue;
    const period = ref(0), length = ref(0);
    const addr = await C.ReadIFFSample(p, period, length);
    if (!addr || !length.v) throw new Error(`sounds: ReadIFFSample failed for ${p}`);
    const samples = new Int8Array(E.audio.heap.slice(addr, addr + length.v).buffer);
    E.audio.free(addr, length.v);
    const rate = vhdrRate(bytes);
    const [vol, rest] = p.split(":");
    const rel = `sounds/${vol.toLowerCase()}_${rest.replace(/^sfx\//i, "").toLowerCase()}.wav`;
    const wav = ctx.emit.wav(rel, samples, rate);
    SOUNDS[p] = { wav, rate, period: period.v, length: length.v };
    totalBytes += length.v;
  }
  ctx.emit.module("sounds", { SOUNDS }, [
    "IFF 8SVX sound effects (ReadIFFSample): WAV path, sample rate, Paula period and byte length.",
  ]);
  return `${Object.keys(SOUNDS).length} sounds, ${(totalBytes / 1024).toFixed(1)} KB`;
}
