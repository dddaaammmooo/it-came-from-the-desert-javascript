// src/sleep.js - port of src/c/sleep.c, night and day, sleep and fatigue
// (CODE $08CBC-$090DC).
//
// SetDayCMap/ShadeCMap darken the picture's palette (DayCMap -> OnCMap) by
// HourDim[DHour]; Sleeper is the sleep screen (menu action 4), WakeUp the
// waking narration, Tire/Rest the fatigue rules, Nightmare the giant-ant
// dream (bigant.c played as a dream).
//
// @sync: SetDayCMap, ShadeCMap, InitSleep, Tire, Rest (ShadeCMap and Tire run
// inside ClockVBI through clock.js's AdvanceClock).
//
// OffCMap, DayCMap, Fatigue .. DreamState are vars.c commons (vars.js).
// Everything is ported literally.
import { C, G, cbuf, cdiv, cstr, defineUnit, os, s16, u16 } from "../runtime/core.js";

defineUnit('sleep', () => {
  const NCOLOURS = 32;
  const UNDIMMED_COLOUR = 8;
  const DARK_COLOUR_1 = 28, DARK_COLOUR_2 = 30;
  const MAX_SLEEP = 24, LONG_SLEEP = 4;
  const EXHAUSTED_AT = 24, RESTED_BELOW = 18, REST_PER_HOUR = 3;
  const FIRST_DAY = 14;
  const EV_SAW_GIANT_ANT = 220;
  const DREAM_NOT_YET = 0, DREAM_DONE = 1, DREAM_RUNNING = 2;
  const NIGHTMARE_BACK = 0x23;       // '#'
  const NO_BACKDROP = 0x7F;
  const CENTRE_X = 160;

  /* $08CBC: the picture just loaded (OffCMap) becomes the day palette. @sync */
  function SetDayCMap(){
    let i;
    G.OKToSetColors = 0;
    for (i = 0; i < NCOLOURS; i++)
      G.DayCMap[i] = G.OffCMap[i];
    G.OKToSetColors = 1;
    ShadeCMap();
  }

  /* $08CFE: DayCMap darkened for the hour into OnCMap; NewCMap = 1. @sync */
  function ShadeCMap(){
    let i, dim, r, g, b;
    if (G.OKToSetColors){
      for (i = 0; i < NCOLOURS; i++){
        /* colour 8 keeps its daytime value */
        if (i === UNDIMMED_COLOUR){
          G.OnCMap[i] = G.DayCMap[i];
          continue;
        }
        dim = G.HourDim[G.DHour];
        if ((i === DARK_COLOUR_1 || i === DARK_COLOUR_2) && dim)
          dim = (dim + 2) << 1;
        else if (!G.Outdoors)
          dim = cdiv(dim, 2);
        /* split $0RGB into its three 4-bit guns */
        r = G.DayCMap[i] >> 8;
        g = G.DayCMap[i] >> 4 & 15;
        b = G.DayCMap[i] & 15;
        r -= dim;
        g -= dim;
        b -= dim;
        if (r < 0) r = 0;
        if (g < 0) g = 0;
        if (b < 0) b = 0;
        G.OnCMap[i] = u16((r << 8) + (g << 4) + b);
      }
      G.NewCMap = 1;
    }
  }

  /* $08E3A: new game: rested, awake, the nightmare still to come. @sync */
  function InitSleep(){
    G.SleepHours = 0;
    G.Fatigue = 0;
    G.JustWoke = 0;
    G.Exhausted = 0;
    G.DreamState = DREAM_NOT_YET;
  }

  /* $08E56: the sleep screen (SLEEPER). OffView: the location's draw list. */
  async function Sleeper(OffView){
    const text = cbuf(50);
    await C.SlideTWin(OffView, -1);
    await C.WaitRelease();
    G.SleepHours = 0;
    /* one frame per turn until the player presses the button */
    while (!G.FireDown){
      await C.UpdateDrawList(OffView.HeadDLE, 0, 0, 0);
      os.sprintf(text, 'Sleep for %d hours.', G.SleepHours);
      await C.DPrintCentred(text, CENTRE_X, 160, 0);
      await C.PrintDate(CENTRE_X, 170, 0);
      await C.FlipAniDisplay();
      /* stick left/right: one hour less/more, kept to 0..24 */
      G.SleepHours = s16(G.SleepHours + G.JoyX);
      if (G.SleepHours < 0)
        G.SleepHours = 0;
      if (G.SleepHours > MAX_SLEEP)
        G.SleepHours = MAX_SLEEP;
    }
    if (G.SleepHours){
      await C.FadeOutView(OffView);
      if (G.DDay < FIRST_DAY && G.DreamState === DREAM_NOT_YET)
        await Nightmare(OffView);
    }
    /* run the clock on by the hours slept, then take off the rest */
    await C.TimePenalty(s16(G.SleepHours * 60));
    Rest(G.SleepHours);
    await C.ShowBackGround(OffView, -1);
  }

  /* $08F54: after a sleep, narrate the waking. */
  async function WakeUp(OffView){
    let msg;
    if (G.SleepHours){
      if (G.SleepHours >= LONG_SLEEP)
        msg = cstr('I woke up from a much needed sleep and pondered my next move.');
      else
        msg = cstr('I woke up from my short nap. As my head cleared I thought about my next move.');
      await C.DoThought(OffView, msg);
      G.SleepHours = 0;
      G.JustWoke = 1;
    }
  }

  /* $09020: one game hour more of fatigue. @sync */
  function Tire(){
    G.Fatigue = s16(G.Fatigue + 1);
    if (G.Fatigue > EXHAUSTED_AT)
      G.Exhausted = 1;
  }

  /* $0903A: hours of sleep take 3 fatigue points each. @sync */
  function Rest(hours){
    G.Fatigue = s16(G.Fatigue - s16(hours * REST_PER_HOUR));
    if (G.Fatigue < 0)
      G.Fatigue = 0;
    if (G.Fatigue < RESTED_BELOW)
      G.Exhausted = 0;
  }

  /* $09064: the giant-ant nightmare, unless the real ant was met. */
  async function Nightmare(OffView){
    if (await C.CheckEvent(EV_SAW_GIANT_ANT))
      return;
    await C.FreeAllBrushes();
    await C.SlideTWin(OffView, 1);
    G.CurrBackGround = NIGHTMARE_BACK;
    os.strcpy(G.BackName, '!B35');
    G.DreamState = DREAM_RUNNING;
    G.OKToSetColors = 0;
    await C.UnloadSong();
    await C.BigAntGame();
    G.OKToSetColors = 1;
    await C.FadeOutScene(OffView);
    G.DreamState = DREAM_DONE;
    G.CurrBackGround = NO_BACKDROP;
    G.DayOver = 1;
  }

  return { SetDayCMap, ShadeCMap, InitSleep, Sleeper, WakeUp, Tire, Rest, Nightmare };
});
