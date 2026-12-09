// src/clock.js - port of src/c/clock.c, the game clock (CODE $05406-$057BA).
//
// ClockVBI, a vertical-blank server (priority -60), polls the joystick every
// frame, advances the game clock one minute every TicksPerMinute (80) frames
// and turns the pause line (the left mouse button on the Amiga) into a pause
// request (GamePaused).
// AdvanceClock runs the hourly rules (ShadeCMap, Tire, ClearEvent(53),
// AntBattle) and the midnight rules (DestroyLocs, DDay--, DayOver,
// FlightTaken, ForgetCalls, RandomDayEvent). TimePenalty charges minutes in
// bulk, PrintDate prints "June d, 1951 - hh:mm a.m.", LocClosed tells whether
// a place is closed and PauseGame is the "Game Paused" screen.
//
// Time (engine v2): the original added ClockVBIServer to exec's vertical-
// blank server chain at priority -60 (AddIntServer, an Interrupt node with
// A4Holder as is_Data). The port runs it as an E.clock.every task at
// priority -60, once per PAL frame (49.92 Hz), with the same arithmetic, so
// one game minute = 80 frames, the original rate. The left mouse button,
// read from CIA-A PRA bit 6 ($BFE001) in #asm, is the port's pause line
// E.input.pause (P, Pause, pad Start, or a left click while paused).
//
// @sync: AdvanceClock, ClockVBIServer, LocClosed, TimePenalty (and
// StartClockVBI / StopClockVBI, which never wait). AdvanceClock is called from
// the interrupt, so everything it calls must be @sync too: C.ShadeCMap,
// C.Tire, C.AntBattle, C.DestroyLocs (storyB), C.ClearEvent, C.ForgetCalls,
// C.RandomDayEvent (storyA), and C.PollJoystick (gfx) from the server.
//
// Not ported literally: the #asm interrupt glue (MOVEM, A4 from is_Data,
// CLR.L D0) is gone; A4Holder is kept but holds nothing useful. ClockVBI
// holds the E.clock task handle instead of an AllocMem'd Interrupt node.
// PauseGame's LoadView(OnView) + WaitBOVP is E.screen.show(OnView) (taking
// effect at the next frame, as LoadView did) + view.js's C.waitBeam, the
// same beam wait FlipAniDisplay uses. AmPm points
// at the C strings 'a.m.' / 'p.m.' (the literals at $054C7 / $054C2;
// wsave.js maps them to those addresses in a save). Busy-wait
// loops on LeftMouseButt (set by the server) wait one vblank per turn.
import { C, E, G, cbuf, cstr, defineUnit, os, s16, s8 } from "../runtime/core.js";

defineUnit('clock', () => {
  const CLOCK_PRI = -60;
  const PM = cstr('p.m.'), AM = cstr('a.m.');   // the literals at $054C2, $054C7
  const TICKS_PER_MINUTE = 80;
  const MINUTES_PER_HOUR = 60, HOURS_PER_DAY = 24, NOON = 12;
  const LAST_JUNE = 15;
  const EV_WELLS_OUT = 53;
  const TOWN_LOST = 3;
  const PEN_SCENE = 8, PEN_MAP = 27, TEXT_LINE = 199;

  /* $05406: one more game minute (plus whatever TimePenalty added). @sync */
  function AdvanceClock(){
    if (!G.PauseClock){
      G.game_minutes = s16(G.game_minutes + 1);
      // a loop: TimePenalty may have added many hours' worth of minutes
      while (G.game_minutes > MINUTES_PER_HOUR - 1){
        /* hourly rules */
        C.ShadeCMap();
        C.Tire();
        C.ClearEvent(EV_WELLS_OUT);
        C.AntBattle();
        G.game_minutes = s16(G.game_minutes - MINUTES_PER_HOUR);
        G.DHour = s16(G.DHour + 1);
        if (G.DHour === HOURS_PER_DAY){
          /* midnight: a new day begins */
          C.DestroyLocs();
          G.DDay = s16(G.DDay - 1);
          if (G.DDay < 0){
            /* past June 15: the ants have won */
            G.WinLoseFlag = TOWN_LOST;
            G.DDay = 0;
          }
          G.DayOver = 1;
          G.FlightTaken = 0;
          C.ForgetCalls();
          C.RandomDayEvent();
          G.DHour = 0;
        }
      }
      // 24-hour DHour to the 12-hour dial PrintDate shows
      G.Hour12 = G.DHour;
      if (G.DHour >= NOON && G.DHour < HOURS_PER_DAY){
        if (G.DHour > NOON)
          G.Hour12 = G.DHour - NOON;
        G.AmPm = PM;
      } else {
        G.AmPm = AM;
        if (!G.Hour12)
          G.Hour12 = NOON;
      }
    }
  }

  /* $054CC: the "ClockVBI" server, every vertical blank. @sync */
  function ClockVBIServer(){
    C.PollJoystick();
    if (!G.GamePaused){
      /* count frames; every TicksPerMinute-th one is a game minute */
      G.TickCount = s16(G.TickCount + 1);
      if (G.TickCount === G.TicksPerMinute){
        G.TickCount = 0;
        AdvanceClock();
      }
    }
    /* clear first, set below only while the button is down */
    G.LeftMouseButt = 0;
    // #asm: move.b $bfe001,d0; btst #6,d0 (CIA-A PRA bit 6, low = pressed):
    // the left mouse button. The port reads its pause line there: the left
    // button itself in the original control scheme, plus P, Pause and pad
    // Start (E.input; the mouse scheme frees the button for play)
    if (E.input.pause){
      G.GamePaused = 1;
      G.LeftMouseButt = 1;
    }
    return 0;                         // Z set: go on with the server chain
  }

  /* $0551C: install ClockVBI, which starts the game clock. */
  function StartClockVBI(){
    G.A4Holder = 0;                   // move.l a4,_A4Holder: no A4 in JS
    G.TicksPerMinute = TICKS_PER_MINUTE;
    G.TickCount = 0;
    // AllocMem'd Interrupt "ClockVBI" (NT_INTERRUPT, pri -60, is_Data
    // &A4Holder, is_Code ClockVBIServer) + AddIntServer(INTB_VERTB):
    // from the next frame on, ClockVBIServer runs every frame
    G.ClockVBI = E.clock.every(ClockVBIServer, CLOCK_PRI);
  }

  /* $05596: take ClockVBI out of the chain and free its node. */
  function StopClockVBI(){
    // RemIntServer(INTB_VERTB, ClockVBI); FreeMem(ClockVBI, ...)
    E.clock.stopEvery(G.ClockVBI);
  }

  /* $055BA: "June 3, 1951 - 09:05 a.m." centred on (x, y) in pen. */
  async function PrintDate(x, y, pen){
    const text = cbuf(50);
    os.sprintf(text, 'June %d, 1951 - %02d:%02d %s', LAST_JUNE - G.DDay,
      G.Hour12, G.game_minutes, G.AmPm);
    await C.DPrintCentred(text, x, y, pen);
  }

  /* $0561C: 1 if place loc is CLOSED at the current hour. @sync */
  function LocClosed(loc){
    const open = s8(G.MapLocs[loc].open);   // char open, close
    const close = s8(G.MapLocs[loc].close);
    let closed = 0;
    if (close < open){
      /* hours wrap past midnight: closed only from close to open */
      if (G.DHour >= close && G.DHour < open)
        closed = 1;
    } else if (G.DHour < open || G.DHour >= close)
      closed = 1;
    return closed;
  }

  /* $056A0 (JT_019): the pause screen, from FlipAniDisplay. */
  async function PauseGame(){
    let swap, pen;
    /* the click that asked for the pause must end first */
    while (G.LeftMouseButt)
      await E.clock.nextFrame();
    G.PauseClock = 1;
    const saved_message = G.LastMessage;
    if (G.InScene)
      pen = PEN_SCENE;
    else
      pen = PEN_MAP;
    await C.ScreenPrint(cstr('Game Paused. Press left mouse button to continue.'), pen);
    await C.UpdateColors();
    /* swap the pages by hand: the hidden one, with the message, is shown */
    swap = G.OffBitMap;
    G.OffBitMap = G.OnBitMap;
    G.OnBitMap = swap;
    swap = G.OffView;
    G.OffView = G.OnView;
    G.OnView = swap;
    while (G.InputToSystem)
      await E.clock.nextFrame();                // WaitTOF()
    // LoadView(OnView); WaitBOVP(*OffView): shown from the next frame,
    // then the beam wait FlipAniDisplay also does (view.js's waitBeam)
    E.screen.show(G.OnView);
    await C.waitBeam();
    /* wait for a press, then for its release */
    while (!G.LeftMouseButt)
      await E.clock.nextFrame();
    while (G.LeftMouseButt)
      await E.clock.nextFrame();
    G.GamePaused = 0;
    G.PauseClock = 0;
    if (G.text_top < TEXT_LINE){
      G.LastMessage = saved_message;
      await C.ScreenPrint(G.LastMessage, pen);
      await C.FlipAniDisplay();
      await C.ScreenPrint(G.LastMessage, pen);
    }
  }

  /* $0579C (JT_020): charge minutes of game time at once (costs minutes + 1). @sync */
  function TimePenalty(minutes){
    G.GamePaused = 1;
    G.game_minutes = s16(G.game_minutes + minutes);
    AdvanceClock();
    G.GamePaused = 0;
  }

  return { AdvanceClock, ClockVBIServer, StartClockVBI, StopClockVBI,
           PrintDate, LocClosed, PauseGame, TimePenalty };
});
