// src/util.js - port of src/c/util.c (CODE $0330E-$0355E): waits for the
// fire button, fades in and out of views, brush and strip helpers.
//
//   WaitButton         $0330E  press and release, with debounce delays
//   WaitRelease        $0334A
//   AnimateUntilClick  $0335A  keep the scene animating until a click
//   FadeOutView        $03398  post a 15-step fade to black
//   FadeOutViewWait    $033D8  dead code
//   FadeInView         $033F4  post a 20-step fade up to OnCMap
//   UtilLoadBrush      $03456
//   FreeNewBrushes     $03482  dead code
//   LoadAllBrushes     $034BC
//   ShowAllStrips      $0350A
//   ReadyObjects       $03532  JT_013
//   FadeOutScene       $0353E  JT_014 fade to black and wait
//
// Owns DATA FadedOut (set below).
//
// @sync: none (no function here is called from an interrupt).
//
// Port notes:
//  - Busy loops on a flag the VBI sets (`while (!FireDown);`,
//    `while (fading);`) wait a frame per test (E.clock.nextFrame).
//  - The debounce loops `for (delay = 0; delay < 25000; delay++);` take
//    25000 x (ADDQ.L #1,-4(A5) 24 + CMPI.L #$61A8,-4(A5) 24 + BLT.S 10)
//    = 1,450,000 CPU cycles = 10.2 PAL frames on a 7.09 MHz 68000 (see
//    the disassembly at $0331E); they charge that time (E.clock.spend), so
//    the next wait resumes after it.
//  - A flag set by a frame task (FireDown, fading) is read, and a request
//    to a frame task (UpdateColors' fade) is made, only after
//    E.clock.sync(): when the program's charged work has run ahead of the
//    clock, the test happens at the program's time, not before it.
//  - Command(CM_FADE_VALUE, 0L, 0, BLACK, FIX(n), FIX(1)) keeps the 16.16
//    arguments.
import { C, E, G, defineUnit } from "../runtime/core.js";

defineUnit('util', () => {
  const OBF_HIDE = 1 << 1, OBF_NEWB = 1 << 4;
  const CM_FADE_VALUE = 24;
  const FIX = n => n * 65536;
  const BLACK = 0, NUM_COLOURS = 32;
  const DEBOUNCE_FRAMES = 25000 * 58 / (2 * 71051);	/* 25000 rounds of the delay loop */
  const FIRST_SPECIAL_BACK = 50;

  G.FadedOut = 0;			/* D_21F8A */

  function delayLoop(){
    E.clock.spend(DEBOUNCE_FRAMES);
  }

  // $0330E
  async function WaitButton(){
    await E.clock.sync();			/* read FireDown at the program's time */
    while (!G.FireDown)
      await E.clock.nextFrame();
    delayLoop();
    await E.clock.sync();			/* the debounce is over before the next test */
    while (G.FireDown)
      await E.clock.nextFrame();
    delayLoop();
  }

  // $0334A
  async function WaitRelease(){
    await E.clock.sync();
    while (G.FireDown)
      await E.clock.nextFrame();
  }

  // $0335A
  async function AnimateUntilClick(OffView){
    let running, pressed;

    running = 1;
    pressed = 0;
    while (running) {
      await C.show_frame(OffView);
      if (G.FireDown)
        pressed = 1;
      if (pressed && !G.FireDown)
        return;
    }
  }

  // $03398
  async function FadeOutView(OffView){
    G.CmdDLE = OffView;
    await C.Command(CM_FADE_VALUE, 0, 0, BLACK, FIX(15), FIX(1));
    await C.SlideTWin(OffView, 1);
    G.scene_redraw = 1;
  }

  // $033D8: dead code
  async function FadeOutViewWait(OffView){
    let unused;

    await FadeOutView(OffView);
    await E.clock.sync();			/* hand the fade to the VBI at the program's time */
    await C.UpdateColors();
    while (G.fading)
      await E.clock.nextFrame();
  }

  // $033F4
  async function FadeInView(){
    let i;

    if (G.CurrBackGround < FIRST_SPECIAL_BACK && G.scene_redraw === 1) {
      for (i = 0; i < NUM_COLOURS; i++)
        G.DestCMap[i] = G.OnCMap[i];
      G.fade_mode = 1;
      G.fade_on = 1;
      G.FadeSteps = 20;
      G.FadeDelay = 1;
      G.scene_redraw = 0;
    }
  }

  // $03456
  async function UtilLoadBrush(name){
    let brush;

    brush = await C.FindBrush(name);
    if (!(await C.AnimsLoadBrush(brush)))
      return 0;
    return brush;
  }

  // $03482: dead code
  async function FreeNewBrushes(){
    let brush, next;

    brush = G.BrushList;
    while (brush) {
      next = brush.Next;
      if (brush.Flags & OBF_NEWB)
        await C.FreeBrush(brush);
      brush = next;
    }
  }

  // $034BC
  async function LoadAllBrushes(){
    let brush;

    brush = G.BrushList;
    while (brush) {
      await C.AnimsLoadBrush(brush);
      if (G.BrushFromDisk)
        brush.Flags |= OBF_NEWB;
      else
        brush.Flags &= ~OBF_NEWB;
      brush.Flags &= ~OBF_HIDE;
      brush = brush.Next;
    }
  }

  // $0350A
  async function ShowAllStrips(){
    let strip;

    strip = G.StripList;
    while (strip) {
      strip.Flags &= ~OBF_HIDE;
      strip = strip.Next;
    }
  }

  // $03532 (JT_013)
  async function ReadyObjects(){
    await LoadAllBrushes();
    await ShowAllStrips();
  }

  // $0353E (JT_014)
  async function FadeOutScene(OffView){
    if (G.FadedOut)
      return;
    G.CmdDLE = OffView;
    await C.Command(CM_FADE_VALUE, 0, 0, BLACK, FIX(30), FIX(1));
    await E.clock.sync();			/* hand the fade to the VBI at the program's time */
    await C.UpdateColors();
    while (G.fading)
      await E.clock.nextFrame();
  }

  return {WaitButton, WaitRelease, AnimateUntilClick, FadeOutView, FadeOutViewWait, FadeInView,
    UtilLoadBrush, FreeNewBrushes, LoadAllBrushes, ShowAllStrips, ReadyObjects, FadeOutScene};
});
