// tools/extract/music.js: extracts Sonix scores (Desert1:SCORES), instrument definitions (.rff/.synth from
// Desert1:INSTS and Desert1:sfx/o.rff), and instrument samples (.ss from Desert1:INSTS and Desert1:sfx/o.ss).
// Each .ss file's 62-byte Sonix header is stored in data/music.js and its signed 8-bit PCM body as a WAV under
// assets/music/.

const RFF_HEADER = 62;
const SAMPLE_RATE = 8363; // nominal Amiga C-2 rate for WAV container

function readArchiveMember(archiveBytes, member) {
  return archiveBytes.subarray(member.offset, member.offset + member.length);
}

export async function extract(ctx) {
  const A = ctx.oracle().E.assets;
  const SCORES = {};
  const INSTS = {};
  const SAMPLES = {};

  const scoresBytes = ctx.raw.files["Desert1:SCORES"];
  for (const m of A.members("Desert1:SCORES") || []) {
    SCORES[m.name.toLowerCase()] = Array.from(readArchiveMember(scoresBytes, m));
  }

  const instsBytes = ctx.raw.files["Desert1:INSTS"];
  const addInstFile = (name, bytes) => {
    const key = name.toLowerCase();
    if (key.endsWith(".ss")) {
      const header = Array.from(bytes.subarray(0, RFF_HEADER));
      const body = bytes.subarray(RFF_HEADER);
      const samples = new Int8Array(body.buffer, body.byteOffset, body.byteLength);
      const wav = ctx.emit.wav(`music/${key.replace(/\.ss$/, "")}.wav`, samples, SAMPLE_RATE);
      SAMPLES[key] = { header, wav };
    } else {
      INSTS[key] = Array.from(bytes);
    }
  };

  for (const m of A.members("Desert1:INSTS") || []) {
    addInstFile(m.name, readArchiveMember(instsBytes, m));
  }
  if (ctx.raw.files["Desert1:sfx/o.rff"]) addInstFile("o.rff", ctx.raw.files["Desert1:sfx/o.rff"]);
  if (ctx.raw.files["Desert1:sfx/o.ss"]) addInstFile("o.ss", ctx.raw.files["Desert1:sfx/o.ss"]);

  ctx.emit.module("music", { SCORES, INSTS, SAMPLES }, [
    "Sonix music: .tiny scores, .rff/.synth instruments, and .ss sample headers + WAV paths.",
  ]);
  return `${Object.keys(SCORES).length} scores, ${Object.keys(INSTS).length} insts, ${Object.keys(SAMPLES).length} samples`;
}
