// src/scene.js - port of src/c/scene.c (CODE $057BA-$060F0).
//
// Backdrops and the location visit: set_back_disk (which BACKS archive),
// ShowBackGround (undraw the old backdrop, load and draw the new one, the
// front door of Home Base, music and palette), ScriptTick (the "!SCN"
// movie's tick: the whole visit), clear_backdrops, VisitLocation (one
// visit, from game.js), DrawTWin / LoadTWin / SlideTWin (the text
// window), show_frame (one frame) and slide_image (phone.js).
//
// Owns no DATA: TWinBrush, TWinUp, PlaceOutdoors, Outdoors are game.js's;
// the backdrop state (DoorWait .. BackName) and BacksName are commons
// (vars.js). BackName is a char[6] buffer: if vars.js leaves it 0, it is
// allocated here on first use.
//
// @sync: clear_backdrops. Everything else draws frames and is async.
// Positions given to Command are 16.16 longs ("<< 16" as in C).
//
// Not ported faithfully:
// - ShowBackGround reads scene->backGround through a null scene for
//   scene_no < 0; the value is not used on that path. Here it reads 0.
// - ViewRunStrip gets the async ScriptTick: view.js must await the tick.
import { C, G, cbuf, cstr, defineUnit, os, pchar, s8, u16 } from "../runtime/core.js";

defineUnit('scene', () => {
  // MovE commands (MOVE.H)
  const CM_DRAW = 1;
  const CM_UNDRAW = 2;
  const CM_PALETTE = 12;
  const CM_PALETTE_VALUE = 23;

  const NUMLOCS = 39;

  // locations
  const HOME_BASE = 23;
  const HOSPITAL = 29;

  // backdrops
  const BACK_FRONT_DOOR = 17;
  const BACK_HOME_BASE = 28;
  const BACK_GEEZ_MAP = 0x63;    // 'c': 99, Geez's map; the cast is freed
  const BACK_NO_MUSIC = 50;

  // events
  const EV_LAST_DAY = 197;
  const EV_ANT_WAR = 233;
  const EV_COLLAPSED = 252;

  // depths
  const FORE_DEPTH = 4;
  const DOOR_DEPTH = 8;
  const FRONT_DEPTH = 7;
  const TWIN_DEPTH = 8;

  const TWIN_X = 160;
  const TWIN_Y = 155;
  const TWIN_Y_HIDDEN = 245;
  const TWIN_Y_GONE = 275;

  const DOOR_FRAMES = 20;

  const S_BACKS1 = cstr('Desert3:BACKS1');
  const S_BACKS = cstr('Desert2:BACKS');
  const S_BFMT = cstr('!B%02d');
  const S_FOR = cstr('For');
  const S_DOOR1 = cstr('DOOR1');
  const S_DOOR = cstr('DOOR');
  const S_DBAK = cstr('DBAK');
  const S_DESERT2 = cstr('Desert2:');
  const S_DESERTDAT = cstr('desert.dat');
  const S_SCN = cstr('!SCN');
  const S_TWIN = cstr('TWIN');

  /*
   * $057BA: open the archive that holds backdrop `backdrop' (8-11,
   * 30-35, 98 and 99 on Desert3:BACKS1, the others on Desert2:BACKS) and
   * remember its name in BacksName.
   */
  async function set_back_disk(backdrop){
    if (backdrop > 7 && backdrop < 12 || backdrop > 29 && backdrop < 36
        || backdrop > 97)
      G.BacksName = S_BACKS1;
    else
      G.BacksName = S_BACKS;
    await C.OpenNewDos(G.BacksName);
  }

  /*
   * $05824: show the backdrop of scene scene_no (or the place's own,
   * MapLocs[].locType, for scene_no < 0 or a scene without one) on disp.
   * Returns 0, without drawing, the first time a scene with dialogue
   * wants the front door while the player is inside Home Base; else 1.
   */
  async function ShowBackGround(disp, scene_no){
    let scene;
    let backdrop;
    let unused;

    G.DoorWait = 0;
    scene = await C.FindScene(scene_no);
    G.CmdDLE = disp;
    G.OKToSetColors = 0;
    backdrop = scene ? s8(scene.backGround) : 0;
    if (!backdrop || scene_no < 0)
      backdrop = s8(G.MapLocs[G.CurrMapLoc].locType);
    await set_back_disk(backdrop);
    if (G.CurrBackGround == BACK_GEEZ_MAP) {
      await C.ClearPeople(disp);
      await C.FreeAllBrushes();
      await C.ResetPeople();
    }
    if (G.CurrMapLoc == HOME_BASE) {
      if (G.CurrBackGround == BACK_HOME_BASE) {
        if (backdrop == BACK_FRONT_DOOR && !G.DoorAnswered) {
          if (await C.SceneHasDilog(scene_no)) {
            G.DoorAnswered = 1;
            return 0;
          }
        }
      } else
        G.DoorAnswered = 0;
    }
    G.NewBackGround = 0;
    if (backdrop != G.CurrBackGround) {
      // a different backdrop: take the old one down
      G.FadedOut = 0;
      await SlideTWin(disp, 1);
      G.CmdDLE = disp;
      G.NewBackGround = 1;
      G.GSDLoaded = 0;
      if (G.BackBrush)
        await C.Command(CM_UNDRAW, G.BackBrush, 0);
      if (G.DoorBackBrush)
        await C.Command(CM_UNDRAW, G.DoorBackBrush, 0);
      if (G.BackStrip)
        await C.Command(CM_UNDRAW, G.BackStrip, 0);
      if (G.ForeStrip)
        await C.Command(CM_UNDRAW, G.ForeStrip, 0);
      if (G.DoorStrip)
        await C.Command(CM_UNDRAW, G.DoorStrip, 0);
      if (G.GamePaused) {
        // clear the "Game Paused" line from both screens
        await C.ClearReqScreen();
        await C.FlipAniDisplay();
        await C.ClearReqScreen();
      }
      clear_backdrops();
      G.CurrBackGround = backdrop;
      if (!G.BackName) G.BackName = cbuf(6);
      os.sprintf(G.BackName, S_BFMT, backdrop);
      // the big ant game's scene draws its own screen
      if (scene && !scene.numBranches && scene.menu.numresp < 2
          && pchar(scene.menu.firstItem.text) == 0x26 /* '&' */)
        return 1;
      // load and draw the new backdrop
      if ((G.BackStrip = await C.LoadMovE(G.BackName))) {
        // an animated backdrop: main strip at 0, its "For" strip at 4
        await C.ReadyObjects();
        await C.Command(CM_DRAW, G.BackStrip, 0, 0, 0, 0);
        G.ForeStrip = await C.FindStrip(S_FOR);
        await C.Command(CM_DRAW, G.ForeStrip, 0, 0, 0, FORE_DEPTH << 16);
        G.CastYOff = 0;
        G.CastXOff = 0;
      } else {
        // a still picture
        G.DoorBackBrush = 0;
        G.BackBrush = await C.FindBrush(G.BackName);
        if (!G.BackBrush)
          G.BackBrush = await C.NewBrush(G.BackName);
        if (await C.AnimsLoadBrush(G.BackBrush)) {
          await C.Command(CM_PALETTE, G.BackBrush, 0);
          if (backdrop == BACK_FRONT_DOOR) {
            // Home Base's front door: DOOR opens the first time, then DOOR1
            if (G.DoorOpen)
              G.DoorStrip = await C.LoadMovE(S_DOOR1);
            else {
              G.DoorStrip = await C.LoadMovE(S_DOOR);
              G.DoorOpen = 1;
              G.DoorWait = DOOR_FRAMES;
            }
            // the hall seen through the doorway
            if (!(G.DoorBackBrush = await C.FindBrush(S_DBAK))) {
              G.DoorBackBrush = await C.NewBrush(S_DBAK);
              await C.AnimsLoadBrush(G.DoorBackBrush);
            }
            await C.ReadyObjects();
            await C.Command(CM_DRAW, G.DoorBackBrush, 0, 110 << 16, 14 << 16, 0);
            // the visitor stands 30 lines higher, in the door
            G.CastXOff = 0;
            G.CastYOff = -30;
            G.BackDepth = FRONT_DEPTH;
            await C.Command(CM_DRAW, G.DoorStrip, 0, 0, 0, DOOR_DEPTH << 16);
          } else {
            // an ordinary backdrop needs no mask
            await C.FreeBrushMask(G.BackBrush);
            G.BackDepth = 0;
            G.CastYOff = 0;
            G.CastXOff = 0;
          }
        }
        await C.Command(CM_DRAW, G.BackBrush, 0, 0, 0, G.BackDepth << 16);
      }
      await C.LocationMusic();
    } else {
      // the same backdrop: draw its parts again
      if (G.BackStrip && !G.FadedOut) {
        await C.Command(CM_DRAW, G.BackStrip, 0, 0, 0, 0);
        await C.Command(CM_DRAW, G.ForeStrip, 0, 0, 0, FORE_DEPTH << 16);
      } else {
        if (G.DoorBackBrush)
          await C.Command(CM_DRAW, G.DoorBackBrush, 0, 110 << 16, 14 << 16, 0);
        await C.Command(CM_DRAW, G.BackBrush, 0, 0, 0, G.BackDepth << 16);
      }
    }
    if (G.scene_redraw && !G.FadedOut) {
      // a fade-in follows: every colour black first
      G.CmdDLE = disp;
      await C.Command(CM_PALETTE_VALUE, 0, 0, 0, 0, 0);
      await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
    }
    await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
    if (G.NewBackGround && G.CurrBackGround < BACK_NO_MUSIC) {
      G.Outdoors = G.PlaceOutdoors[G.CurrMapLoc];
      await C.SetDayCMap();
    }
    return 1;
  }

  /*
   * $05C9E: the tick routine of the "!SCN" movie: its first tick runs
   * the whole visit; the 1 returned ends the movie.
   */
  async function ScriptTick(disp){
    await C.RunScenes(disp);
    return 1;
  }

  /* $05CB2: forget the parts of the backdrop. */
  function clear_backdrops(){   /* @sync */
    G.DoorStrip = 0;
    G.ForeStrip = 0;
    G.BackStrip = 0;
    G.DoorBackBrush = 0;
    G.BackBrush = 0;
  }

  /*
   * $05CCE: one visit to the current location (from game.js's main loop):
   * reset the visit, maybe send an exhausted player to hospital, set the
   * last-days flags, load the script (a pending universal section, or
   * today's record), play "!SCN" (ScriptTick), then free what it used.
   */
  async function VisitLocation(){
    let unused;
    let uloc;
    let movie;

    G.DoorAnswered = 0;
    G.DayOver = 0;
    G.DoorOpen = 0;
    await C.WaitRelease();
    await C.ResetPeople();
    G.CurrBackGround = 0;
    clear_backdrops();
    if (G.Exhausted && G.CurrMapLoc != HOSPITAL)
      await C.SetHospital(EV_COLLAPSED);
    await C.CountEvidence();
    if (!G.DDay)
      await C.SetEvent(EV_LAST_DAY);
    if (u16(G.DDay) < 5)
      await C.SetEvent(EV_ANT_WAR);
    await C.FreeNewDos();
    await C.CheckRead(S_DESERT2, S_DESERTDAT, 1);
    if (G.UniversalFlag) {
      uloc = await C.NthULoc(G.section_index);
      await C.LoadLocation(S_DESERTDAT, uloc.fileOffset);
    } else
      await C.LoadLocation(S_DESERTDAT,
                           G.LocTable[G.DDay][G.CurrMapLoc].fileOffset);
    G.InScene = 1;
    await C.OpenNewDos(S_BACKS);
    movie = await C.LoadMovE(S_SCN);
    await C.ViewRunStrip(movie, ScriptTick);
    await C.FreeAllStrips();
    G.OKToSetColors = 0;
    await C.FreeLocation();
    G.InScene = 0;
    if (!G.keep_display) {
      await C.UnloadSong();
      G.MapMusicPending = 1;
      await C.FreeAllBrushes();
    }
    await C.FreeNewDos();
  }

  /* $05E24: draw TWIN in place, in front of the scene (one frame, unshown). */
  async function DrawTWin(disp){
    G.CmdDLE = disp;
    await C.Command(CM_DRAW, G.TWinBrush, 0, TWIN_X << 16, TWIN_Y << 16,
                    TWIN_DEPTH << 16);
    await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
  }

  /*
   * $05E6C: find or load the TWIN picture (reopening the backdrop archive
   * if it must come from disk). Returns 0 if it cannot be read.
   */
  async function LoadTWin(){
    G.TWinBrush = await C.FindBrush(S_TWIN);
    if (G.BrushFromDisk)
      await C.OpenNewDos(G.BacksName);
    if (!await C.AnimsLoadBrush(G.TWinBrush))
      return 0;
    return 1;
  }

  /*
   * $05EAC: slide TWIN up into place (dir -1) or down off the screen
   * (dir 1), accelerating a line per frame. TWinUp follows.
   */
  async function SlideTWin(disp, dir){
    let y;
    let unused;
    let speed;

    if (dir == 1 && !G.TWinUp)
      return;
    if (dir == -1) {
      if (!await LoadTWin())
        return;
      if (G.TWinUp) {
        await DrawTWin(disp);
        return;
      }
      y = TWIN_Y_HIDDEN;
    } else
      y = TWIN_Y;
    speed = 1;
    while (y > TWIN_Y - 1 && y < TWIN_Y_GONE) {
      G.CmdDLE = disp;
      await C.Command(CM_DRAW, G.TWinBrush, 0, TWIN_X << 16, y << 16,
                      TWIN_DEPTH << 16);
      await show_frame(disp);
      y += dir * speed;
      speed++;
    }
    if (dir == -1) {
      // in place, on both screens of the double buffer
      await DrawTWin(disp);
      await C.FlipAniDisplay();
      await DrawTWin(disp);
      G.TWinUp = 1;
    } else {
      G.CmdDLE = disp;
      await C.Command(CM_UNDRAW, G.TWinBrush, 0);
      await show_frame(disp);
      await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
      G.TWinUp = 0;
    }
  }

  /* $05FBE: draw the draw list of disp and show it: one frame. */
  async function show_frame(disp){
    await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
    await C.FlipAniDisplay();
  }

  /*
   * $05FE0: slide incarnation id of object at depth from (x, y) to
   * (to_x, to_y), accelerating (speed times the frame number), then two
   * more frames to leave it on both screens. Whole pixels.
   */
  async function slide_image(object, id, x, y, to_x, to_y, depth, disp, speed){
    let frame;
    let moving;

    frame = 1;
    moving = 2;
    while (moving) {
      moving = 2;
      G.CmdDLE = disp;
      await C.Command(CM_DRAW, object, id, x << 16, y << 16, depth << 16);
      await show_frame(disp);
      if (x != to_x) {
        x += speed * frame;
        if (speed < 0 && x < to_x || speed > 0 && x > to_x)
          x = to_x;
      } else
        moving--;
      if (y != to_y) {
        y += speed * frame;
        if (speed < 0 && y < to_y || speed > 0 && y > to_y)
          y = to_y;
      } else
        moving--;
      frame++;
    }
    await show_frame(disp);
    await show_frame(disp);
  }

  return { set_back_disk, ShowBackGround, ScriptTick, clear_backdrops, VisitLocation,
           DrawTWin, LoadTWin, SlideTWin, show_frame, slide_image };
});
