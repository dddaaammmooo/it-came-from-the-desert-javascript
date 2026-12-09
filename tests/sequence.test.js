'use strict';
// node tests/sequence.test.js - the MovE strip interpreter (sequence.js,
// objects.js): a small strip run frame by frame through UpdateDrawList;
// checks drawn positions (16.16 motion, CM_MOVE, CM_SEND's float divide,
// CM_WAIT timing), CM_UNDRAW, the finished flag, priority order of NewDLE,
// CM_JUMP / CM_REPEAT and CM_UNTIL; make_view's screen description.
const {load, check, done} = require('./move_harness');
const X = load();
const {G, C, E, ref} = X;
const FX = v => Math.round(v * 65536);
const L = (Command, Object, a0 = 0, a1 = 0, a2 = 0) => ({Object, Incarnation: 0, Command, Arg: [FX(a0), FX(a1), FX(a2)]});

(async () => {
  G.text_top = 200; G.DrawDepth = 5; G.FrameCount = 0;
  G.OffBitMap = Object.assign(E.gfx.bitmap(320, 200), {BytesPerRow: 40, Rows: 200, Depth: 5});
  const brush = await C.FindBrush('B');
  brush.Info = {header: {w: 16, h: 2, masking: 2, transparentColor: 0}, grabx: 0, graby: 0,
    bitmap: Object.assign(E.gfx.bitmap(16, 2), {BytesPerRow: 2, Rows: 2, Depth: 1, Flags: 0, pad: 1, mask: new Uint8Array(32).fill(1)}),
    SrcDstMap: 0xCCCCCCC0, colors: 0};
  const strip = await C.FindStrip('MAIN');
  strip.Lines = [L(1, brush, 10, 20, 0), L(4, brush, 1.5, 0), L(8, 0, 3),
    L(5, brush, 100, 20, 3), L(8, 0, 3), L(2, brush)];
  strip.NumLines = strip.Lines.length;
  const list = ref(0);
  const root = await C.NewDLE(list, strip, 0, 0);
  const xs = [], fin = [];
  for (let f = 1; f <= 7; f++) {
    fin.push(await C.UpdateDrawList(list.v, 0, 0, 0));
    xs.push(root.HeadDLE ? root.HeadDLE.DrwX : null);
  }
  check(xs.slice(0, 6).join() === '10,12,13,15,43,72', `positions ${xs}`);
  check(root.HeadDLE === 0, 'UNDRAW emptied the list');
  check(fin.join() === '0,0,0,0,0,0,1', `finished flags ${fin}`);

  // priorities: NewDLE keeps a list sorted (equal priorities: newest last)
  const l2 = ref(0);
  for (const p of [5, 1, 9, 5, -3]) await C.NewDLE(l2, brush, p & 0xFF, p);
  const pr = []; for (let d = l2.v; d; d = d.Next) pr.push(d.Priority);
  check(pr.join() === '-3,1,5,5,9', `priority order ${pr}`);
  check(C.FindDLE(l2.v, brush, 9).Priority === 9 && C.FindDLE(l2.v, brush, 7) === 0, 'FindDLE');
  await C.RemoveDLE(l2, brush, 1);
  pr.length = 0; for (let d = l2.v; d; d = d.Next) pr.push(d.Priority);
  check(pr.join() === '-3,5,5,9', `RemoveDLE ${pr}`);

  // CM_JUMP and CM_UNTIL
  const s2 = await C.FindStrip('J');
  s2.Lines = [L(9, 0, 3), L(8, 0, 1), L(22, 0, 0)];   // UNTIL frame 3, WAIT 1, JUMP 0
  s2.NumLines = 3;
  const l3 = ref(0), d3 = await C.NewDLE(l3, s2, 0, 0);
  const runs = [];
  for (let f = 1; f <= 5; f++) { G.FrameCount = f; await C.UpdateDrawList(l3.v, 0, 0, 0); runs.push(d3.Timer); }
  // 1: UNTIL -> 2; 2: 1; 3: 0, WAIT 1 -> 1; 4: 0, JUMP, UNTIL 3-4 -> -1;
  // 5: -1 is not counted down, so the strip runs: WAIT 1 -> 1
  check(runs.join() === '2,1,1,-1,1', `UNTIL timers ${runs}`);
  // make_view: the 320x200 display centred like the original (canvas 32, 44)
  const bmv = Object.assign(E.gfx.bitmap(336, 216), {BytesPerRow: 42, Rows: 216, Depth: 5});
  const v = await C.make_view(bmv, 320, 200, 0);
  check(v && v.View === v && v.x === 32 && v.y === 44 && v.width === 320 && v.height === 200 &&
    v.buffer === bmv && v.NumCRegs === 32 && v.CRegL === v.palette && v.DxOffset === 0x81 &&
    v.DyOffset === 0x48 && v.ViewPort.RasInfo.BitMap === bmv, 'make_view');
  const pv = ref(v); await C.free_view(pv);
  check(pv.v === 0, 'free_view');
  done('sequence');
})();
