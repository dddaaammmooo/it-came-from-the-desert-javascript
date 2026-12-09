'use strict';
// node tests/opening.test.js - opening.js's cue sheet (sound events on their
// frames, 478 frames, fire skips) and ending.js's scene choice and first tick.
const assert = require('assert');
const ctx = require('./storyb_harness.js')(['src/opening.js', 'src/ending.js']);
const { G, C, os } = ctx;

(async () => {
  const log = [];
  let frame = 0, fireAt = -1;
  const rec = n => (...a) => { log.push([frame, n, ...a]); return 0; };
  for (const n of ['PlaySong', 'Command', 'UpdateDrawList', 'RampVolume', 'StealTrack', 'PlaySample', 'Quiet',
    'ResumeTrack', 'StopAllSound', 'CheckRead', 'LoadSong', 'OpenNewDos', 'FreeNewDos', 'UnloadSong',
    'FlipAniDisplay', 'MessageWait', 'PlayNewSong', 'FreeAllBrushes', 'FreeAllStrips'])
    C[n] = rec(n);
  C.FindStrip = n => ({ strip: n });
  C.ReadJoystick = () => { G.JoyTrig = frame === fireAt ? 1 : 0; };
  let addr = 0x1000;
  C.ReadIFFSample = (name, per, size) => { per.v = 300; size.v = 1000; return addr += 0x1000; };
  const freed = [];
  os.FreeMem = (p, n) => freed.push([p, n]);
  C.PlayScene = async (dir, ev, name, tick) => {
    log.push([0, 'PlayScene', ctx.jstr(name)]);
    for (frame = 0; frame < 2000; frame++) if (await tick({ HeadDLE: 0 }, 0, 0, 0)) return frame;
  };
  G.SpinTicks = 0;

  await C.PlayOpening();
  const cues = log.filter(e => !['UpdateDrawList', 'Command'].includes(e[1]) && e[0] > 0).map(e => e[0] + ':' + e[1] + (e[2] !== undefined ? '(' + e[2] + ')' : ''));
  assert.deepStrictEqual(cues.filter(c => !/PlayScene/.test(c)), [
    '160:RampVolume(110)', '200:StealTrack(3)', '202:PlaySample(8192)', '204:Quiet(3)', '310:RampVolume(400)',
    '379:StealTrack(2)', '379:PlaySample(12288)', '381:PlaySample(12288)', '389:PlaySample(16384)',
    '391:PlaySample(16384)', '394:Quiet(2)', '394:Quiet(3)', '400:ResumeTrack(2)', '400:ResumeTrack(3)',
    '477:StopAllSound', '477:FreeNewDos', '477:UnloadSong']);
  const exp = log.find(e => e[0] === 389 && e[1] === 'PlaySample');
  assert.deepStrictEqual(exp.slice(1), ['PlaySample', 16384, 900, 1000, 3, 63]);   // EXP_PERIOD, not the file's
  assert.strictEqual(log.filter(e => e[1] === 'UpdateDrawList').length, 478);
  assert.strictEqual(freed.length, 0);           // engine assets: the FreeMem calls are gone
  assert.deepStrictEqual([G.VoicePer, G.VoiceSize, G.ExpSize], [300, 1000, 1000]);

  // fire skips: the frame it is seen is the last
  log.length = 0; freed.length = 0; fireAt = 50;
  await C.PlayOpening();
  assert.strictEqual(log.filter(e => e[1] === 'UpdateDrawList').length, 51);

  // ---- ending ----
  let scene = null, text = null;
  C.PlayScene = async (dir, ev, name, tick) => { scene = ctx.jstr(name); for (let f = 0; f < 3; f++) assert.strictEqual(await tick({ HeadDLE: 0 }), 0); };
  C.MessageWait = (t, pen) => { text = [ctx.jstr(t), pen]; };
  G.WinLoseFlag = 0; await C.CheckWinLose(); assert.strictEqual(scene, null);
  G.WinLoseFlag = 1; await C.CheckWinLose(); assert.strictEqual(scene, '!WIN'); assert(/ant queen was dead/.test(text[0])); assert.strictEqual(text[1], 13);
  G.WinLoseFlag = 2; await C.CheckWinLose(); assert.strictEqual(scene, '!LOS'); assert(/dynamite/.test(text[0]));
  G.WinLoseFlag = 3; text = null; await C.CheckWinLose(); assert.strictEqual(scene, '!LOS'); assert(/demolished the town/.test(text[0]));
  assert.strictEqual(G.OKToSetColors, 0);
  console.log('opening.test.js: all passed');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
