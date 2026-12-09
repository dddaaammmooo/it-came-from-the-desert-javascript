'use strict';
// tests/clock.engine.test.js - runtime/engine/clock.js (E.clock): frames,
// nextFrame/wait, every() priority order and stopEvery, pacing with spend()
// (a loop costing 2.3 frames runs every 3rd frame), blit/waitBlit, runUntil
// with real time and the fall-behind rule.
const {load, tester} = require('./os.harness.js');
const t = tester('E.clock');
const {E, G} = load([]);
const c = E.clock;

(async () => {
  const keep = setInterval(() => {}, 1000);
  t.ok(Math.abs(c.FPS - 49.92041) < 1e-5, 'FPS = 3546895 / 71051 = 49.92041');

  // every(): priority order, before waiting code resumes
  const log = [];
  const h1 = c.every(k => log.push('lo' + k), -5);
  const h2 = c.every(k => log.push('hi' + k), 10);
  const p = c.nextFrame().then(k => log.push('main' + k));
  await c.step(1);
  await p;
  t.eq(log.join(), 'hi1,lo1,main1', 'tasks by priority, then waiters');
  c.stopEvery(h1); c.stopEvery(h2);
  log.length = 0;
  await c.step(1);
  t.eq(log.length, 0, 'stopEvery');

  // wait(n) = Delay(n)
  let start = c.frame, done = -1;
  c.wait(5).then(k => { done = k; });
  for (let i = 0; i < 6 && done < 0; i++) await c.step(1);
  t.eq(done - start, 5, 'wait(5) resolves 5 frames later');
  t.eq(await c.wait(0), c.frame, 'wait(0) returns at once');

  // pacing: a loop that spends 2.3 frames per pass
  const frames = [];
  const loop = (async () => {
    for (let i = 0; i < 5; i++) { c.spend(2.3); frames.push(await c.nextFrame()); }
  })();
  for (let i = 0; i < 20; i++) await c.step(1);
  await loop;
  const gaps = frames.slice(1).map((f, i) => f - frames[i]);
  t.eq(gaps.join(), '3,3,3,3', 'a 2.3-frame loop runs every 3rd frame');

  // a light loop (0.4 frames) runs every frame
  const f2 = [];
  const loop2 = (async () => { for (let i = 0; i < 4; i++) { c.spend(0.4); f2.push(await c.nextFrame()); } })();
  for (let i = 0; i < 8; i++) await c.step(1);
  await loop2;
  t.eq(f2.slice(1).map((f, i) => f - f2[i]).join(), '1,1,1', 'a 0.4-frame loop runs every frame');

  // blitter: runs alongside the CPU; waitBlit moves the CPU to its end
  const f0 = c.frame;
  c.blit(1.5);
  t.ok(c.pos - f0 < 0.01, 'blit does not stop the CPU');
  c.waitBlit();
  t.ok(Math.abs(c.pos - (f0 + 1.5)) < 1e-9, 'waitBlit waits for the blitter');

  // sync(): spend 2.5 at frame 10 -> resolves at frame 12 after its tasks;
  // a flag set then is first seen by frame 13's task
  {
  const fresh = load([]), c = fresh.E.clock, G = fresh.G;
  while (c.frame < 10) await c.step(1);
  const seen = [];
  G.Flag = 0;
  const ht = c.every(k => { seen.push(k + ':' + G.Flag); if (G.Flag) G.Flag = 0; }, 5);
  let synced = -1, posAfter = -1;
  const prog = (async () => { c.spend(2.5); synced = await c.sync(); posAfter = c.pos; G.Flag = 1;
    while (G.Flag) await c.nextFrame(); })();
  for (let i = 0; i < 5; i++) await c.step(1);
  await prog;
  t.eq(synced, 12, 'sync resolves at frame floor(pos)');
  t.eq(posAfter, 12.5, 'sync leaves pos unchanged');
  t.eq(seen.filter(x => x.endsWith(':1')).join(), '13:1', 'the flag is first seen by frame 13');
  t.ok(seen.includes('12:0'), "frame 12's task ran before sync resolved");
  c.stopEvery(ht);
  t.eq(await c.sync(), c.frame, 'sync at once when pos <= frame');
  // now() and frameTime()
  c.setBase(0);
  const f = c.frame;   // fresh clock: no spent time yet at this frame
  t.ok(Math.abs(c.frameTime(f)) < 1e-12 && Math.abs(c.frameTime(f + 50) - 50 / c.FPS) < 1e-12 && Math.abs(c.now()) < 1e-12, 'setBase(0): this frame is t = 0; now() at the frame');
  c.spend(0.5);
  t.ok(Math.abs(c.now() - 0.5 / c.FPS) < 1e-12, 'now() includes spent time');
  await c.step(1);
  c.setSource(() => 123);
  t.eq(c.time(), 123, 'setSource');
  c.setSource(null);
  }

  // runUntil with seconds
  c.setBase(100);
  const k0 = c.frame;
  await c.runUntil(100 + 3 / c.FPS + 1e-9);
  t.eq(c.frame - k0, 3, 'runUntil processes the frames due');
  await c.runUntil(100 + 1000);                       // far behind: at most 8, then drop
  t.eq(c.frame - k0, 11, 'at most maxFrames per call');
  await c.runUntil(100 + 1000 + 1 / c.FPS + 1e-6);
  t.eq(c.frame - k0, 12, 'missed time dropped, order kept');
  clearInterval(keep);
  t.done();
})().catch(e => { console.log(e); process.exit(1); });
