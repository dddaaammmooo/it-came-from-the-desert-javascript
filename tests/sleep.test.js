'use strict';
// node tests/sleep.test.js - sleep.js: the hour palette (ShadeCMap), fatigue
// (Tire/Rest), the sleep screen's hour picker and the nightmare's conditions.
const assert = require('assert');
const ctx = require('./storyb_harness.js')(['src/vars.js', 'src/game.js', 'src/sleep.js']);
const { G, C, os } = ctx;

(async () => {
  // ---- ShadeCMap ----
  for (let i = 0; i < 32; i++) G.OffCMap[i] = 0x0ADF;
  G.OffCMap[8] = 0x0123;
  G.Outdoors = 1; G.DHour = 12;
  C.SetDayCMap();
  assert.strictEqual(G.OKToSetColors, 1);
  assert.strictEqual(G.NewCMap, 1);
  assert.strictEqual(G.OnCMap[0], 0x0ADF);               // noon: no dimming
  G.DHour = 0;                                            // HourDim 4
  C.ShadeCMap();
  assert.strictEqual(G.OnCMap[0], 0x069B);
  assert.strictEqual(G.OnCMap[8], 0x0123);                // never dimmed
  assert.strictEqual(G.OnCMap[28], 0x0013);               // (4+2)*2 = 12 steps
  assert.strictEqual(G.OnCMap[30], 0x0013);
  G.Outdoors = 0; C.ShadeCMap();
  assert.strictEqual(G.OnCMap[0], 0x08BD);                // indoors: half (2)
  assert.strictEqual(G.OnCMap[28], 0x0013);               // 28/30 are not halved
  G.DHour = 6; C.ShadeCMap();                             // HourDim 1: indoors 0
  assert.strictEqual(G.OnCMap[0], 0x0ADF);
  assert.strictEqual(G.OnCMap[28], 0x0479);               // (1+2)*2 = 6
  G.OKToSetColors = 0; G.NewCMap = 0; G.DHour = 0; C.ShadeCMap();
  assert.strictEqual(G.NewCMap, 0);
  G.OKToSetColors = 1;

  // ---- fatigue ----
  C.InitSleep();
  for (let h = 0; h < 25; h++) C.Tire();
  assert.deepStrictEqual([G.Fatigue, G.Exhausted], [25, 1]);
  C.Rest(2); assert.deepStrictEqual([G.Fatigue, G.Exhausted], [19, 1]);
  C.Rest(1); assert.deepStrictEqual([G.Fatigue, G.Exhausted], [16, 0]);
  C.Rest(24); assert.strictEqual(G.Fatigue, 0);

  // ---- Sleeper: stick right 30 frames clamps at 24; charge and rest ----
  const log = [];
  let frames = 0;
  for (const n of ['SlideTWin', 'WaitRelease', 'UpdateDrawList', 'DPrintCentred', 'PrintDate', 'FadeOutView',
    'ShowBackGround', 'FreeAllBrushes', 'UnloadSong', 'BigAntGame', 'FadeOutScene', 'DoThought'])
    C[n] = (...a) => { log.push(n); };
  C.FlipAniDisplay = () => { frames++; G.JoyX = frames <= 30 ? 1 : -1; if (frames === 33) G.FireDown = 1; };
  C.TimePenalty = m => { log.push('TimePenalty' + m); for (let h = 0; h < m / 60; h++) C.Tire(); };
  let ev = 0; C.CheckEvent = () => ev;
  G.FireDown = 0; G.JoyX = 0; G.DDay = 13; G.DreamState = 0; G.Fatigue = 20;
  await C.Sleeper({ HeadDLE: 0 });
  assert.strictEqual(G.SleepHours, 21);                  // up to 24 (clamped), then 3 frames back
  assert(log.includes('TimePenalty1260'));
  assert(log.includes('BigAntGame'));                     // DDay 13: the nightmare
  assert.deepStrictEqual([G.DreamState, G.DayOver, G.CurrBackGround, ctx.jstr(G.BackName)], [1, 1, 0x7F, '!B35']);
  assert.strictEqual(G.Fatigue, Math.max(0, 20 + 21 - 21 * 3));
  // WakeUp: a long sleep
  let thought; C.DoThought = (d, m) => { thought = ctx.jstr(m); };
  await C.WakeUp({});
  assert(/much needed sleep/.test(thought));
  assert.deepStrictEqual([G.SleepHours, G.JustWoke], [0, 1]);
  console.log('sleep.test.js: all passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
