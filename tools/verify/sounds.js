// tools/verify/sounds.js: checks every sound in E.store.sounds against ReadIFFSample on the raw disk files.
import { ref } from "../../runtime/core.js";

export async function verify(ctx) {
  const { C, E } = ctx.oracle();
  const failures = [];
  let checked = 0;
  for (const key of ctx.store.sounds.paths()) {
    const s = ctx.store.sounds.sample(key);
    const period = ref(0), length = ref(0);
    const addr = await C.ReadIFFSample(s.path, period, length);
    checked++;
    if (!addr) { failures.push(`${s.path}: oracle ReadIFFSample returned 0`); continue; }
    const raw = E.audio.heap.slice(addr, addr + length.v);
    E.audio.free(addr, length.v);
    if (period.v !== s.period) failures.push(`${s.path}: period ${s.period} != ${period.v}`);
    if (length.v !== s.length || raw.length !== s.samples.length) {
      failures.push(`${s.path}: length ${s.length} != ${length.v}`);
      continue;
    }
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] !== s.samples[i]) {
        failures.push(`${s.path}: byte ${i} differs (${s.samples[i]} != ${raw[i]})`);
        break;
      }
    }
  }
  return { checked, failures };
}
