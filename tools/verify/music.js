// tools/verify/music.js: checks every score, instrument and sample in E.store.music against the raw disk files.

function eq(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export async function verify(ctx) {
  const A = ctx.oracle().E.assets;
  const M = ctx.store.music;
  const failures = [];
  let checked = 0;

  const scoresBytes = ctx.raw.files["Desert1:SCORES"];
  for (const m of A.members("Desert1:SCORES") || []) {
    checked++;
    const raw = scoresBytes.subarray(m.offset, m.offset + m.length);
    if (!eq(M.score(m.name), raw)) failures.push(`score ${m.name} differs`);
  }

  const instsBytes = ctx.raw.files["Desert1:INSTS"];
  for (const m of A.members("Desert1:INSTS") || []) {
    checked++;
    const raw = instsBytes.subarray(m.offset, m.offset + m.length);
    const got = m.name.toLowerCase().endsWith(".ss") ? M.sample(m.name) : M.inst(m.name);
    if (!eq(got, raw)) failures.push(`inst/sample ${m.name} differs`);
  }

  checked++;
  if (!eq(M.inst("o.rff"), ctx.raw.files["Desert1:sfx/o.rff"])) failures.push("inst o.rff differs");
  checked++;
  if (!eq(M.sample("o.ss"), ctx.raw.files["Desert1:sfx/o.ss"])) failures.push("sample o.ss differs");

  return { checked, failures };
}
