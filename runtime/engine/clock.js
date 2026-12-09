// runtime/engine/clock.js - E.clock: the game's time base and pacing
// (ENGINE.md "E.clock"). Replaces hw.clock.
//
// Time is counted in PAL frames (vertical blanks): 313 lines x 227 colour
// clocks = 71051 colour clocks at 3546895 Hz, i.e. 49.9204 frames a second
// (ENGINE.md and CONTRACT.md say 49.9201; 3546895 / 71051 = 49.92041).
// E.clock.frame is the number of the frame being (or last) processed.
//
// FRAMES. runUntil(seconds) (called by runtime/boot.js from
// requestAnimationFrame, with the audio clock's or performance.now()'s time
// in seconds) processes every frame due, in order. For each frame:
//   1. the onFrame hooks (engine: input sampling, presenter latch),
//   2. the every() tasks, highest priority first - what the game's
//      vertical-blank interrupt servers did; they are synchronous,
//   3. the waiters due at this frame are resumed, and the game code runs
//      until it waits again (yieldTask).
// If the page falls more than maxFrames behind (tab in the background),
// the missed time is dropped, the order of events is kept.
//
// PACING. The game code itself takes no real time, but the A500's CPU did:
// a main loop costing 2.3 frames of work did not run every frame. The main
// program has a time position `pos` (in frames, fractional): spend(f)
// charges f frames of CPU work (pos = max(pos, frame) + f); nextFrame()
// resolves at the first frame boundary after pos, so overrunning loops slip
// frames as on the hardware. When resumed, the program's position is the
// start of that frame. blit(f) charges blitter work: it starts when the
// blitter is free and runs alongside the CPU; waitBlit() moves the CPU to
// its end (WaitBlit / OwnBlitter). E.gfx's drawing calls use blit().
//
// API
//   frame, FPS, CC, VBL           frame count; 49.92041; colour clock Hz; CC per frame
//   nextFrame()                   promise: the next frame after the program's position
//   wait(n)                       promise: n frames from the program's position (dos
//                                 Delay(n): resolves at frame floor(pos) + n; n <= 0
//                                 returns at once)
//   sync()                        promise: the CPU has reached the time its work took.
//                                 Resolves at frame floor(pos), after that frame's
//                                 every() tasks (at once if floor(pos) <= frame), and
//                                 leaves pos unchanged. For flags handed to a frame
//                                 task: spend(cost); await sync(); G.Flag = 1; while
//                                 (G.Flag) await nextFrame(); - the flag is set at the
//                                 program's time, so the next frame's task sees it.
//   every(fn, pri = 0) -> h       run fn(frame) synchronously every frame
//   stopEvery(h)
//   onFrame(fn)                   engine hook, runs before the tasks
//   spend(frames), spendCC(cc)    charge CPU time
//   blit(frames), waitBlit()      charge blitter time
//   pos                           the program's time position (frames)
//   seconds()                     emulated time of the current frame, in seconds
//   frameTime(n)                  time of frame n, in seconds
//   now()                         the program's position in seconds:
//                                 seconds() + (pos - frame) / FPS (audio time stamps)
//   setSource(fn | null)          the time source runUntil() follows when called
//                                 without an argument: fn() in seconds (E.audio passes
//                                 the AudioContext's currentTime); null: performance.now()
//   time()                        the source's current time, in seconds
//   setBase(seconds)              align frame `frame` with this time
//   runUntil(seconds, maxFrames = 8)   process every frame due by `seconds`
//   step(n = 1)                   process n frames now (tests, headless runs)
// Nothing here runs at load time except building the object.
import { E, yieldTask } from "../core.js";

E.clock = (() => {
  const CC = 3546895, VBL = 313 * 227, FPS = CC / VBL;
  let k = 0;                          // frame number
  let base = 0;                       // seconds at frame 0
  let pos = 0;                        // main program position, frames
  let blitDone = 0;                   // when the blitter finishes, frames
  let running = false;
  const tasks = [];                   // {fn, pri}, highest pri first (stable)
  const hooks = [];
  let waiters = [];                   // {target, r, keep}: keep = sync(), pos unchanged
  let source = null;                  // time source for runUntil(), seconds

  const now = () => Math.max(pos, k);

  async function processFrame(){
    k++;
    for (const f of hooks) f(k);
    for (const t of tasks.slice()) if (!t.stopped) t.fn(k);
    const due = waiters.filter(w => w.target <= k);
    if (due.length) {
      waiters = waiters.filter(w => w.target > k);
      if (due.some(w => !w.keep)) pos = k;   // woken by a frame: the code starts at it
      for (const w of due) w.r(k);
    }
    await yieldTask();
  }

  const clock = {
    CC, VBL, FPS,
    get frame(){ return k; },
    get pos(){ return now(); },
    seconds(){ return base + k / FPS; },
    frameTime(n){ return base + n / FPS; },
    now(){ return base + now() / FPS; },
    setSource(fn){ source = typeof fn === 'function' ? fn : null; },
    time(){
      if (source) return source();
      return typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000;
    },
    sync(){
      const target = Math.floor(now());
      if (target <= k) return Promise.resolve(k);
      return new Promise(r => waiters.push({target, r, keep: true}));
    },
    setBase(sec){ base = sec - k / FPS; },
    nextFrame(){
      const target = Math.max(k + 1, Math.floor(now()) + 1);
      return new Promise(r => waiters.push({target, r}));
    },
    wait(n){
      n = Math.floor(n);
      if (!(n > 0)) return Promise.resolve(k);
      const target = Math.max(k + 1, Math.floor(now()) + n);
      return new Promise(r => waiters.push({target, r}));
    },
    every(fn, pri = 0){
      const t = {fn, pri, stopped: false};
      let i = 0;
      while (i < tasks.length && tasks[i].pri >= pri) i++;
      tasks.splice(i, 0, t);
      return t;
    },
    stopEvery(t){
      const i = tasks.indexOf(t);
      if (i >= 0) { tasks.splice(i, 1); t.stopped = true; }
    },
    onFrame(fn){ hooks.push(fn); },
    spend(f){ pos = now() + f; },
    spendCC(cc){ pos = now() + cc / VBL; },
    blit(f){ const start = Math.max(now(), blitDone); pos = start; blitDone = start + f; },
    waitBlit(){ pos = Math.max(now(), blitDone); },
    async runUntil(sec, maxFrames = 8){
      if (sec === undefined) sec = clock.time();
      if (running) return;
      running = true;
      try {
        let n = 0;
        while (base + (k + 1) / FPS <= sec && n++ < maxFrames) await processFrame();
        if (base + (k + 1) / FPS <= sec) base = sec - k / FPS;   // fell behind: drop time
      } finally { running = false; }
    },
    async step(n = 1){
      for (let i = 0; i < n; i++) await processFrame();
    },
  };
  return clock;
})();
