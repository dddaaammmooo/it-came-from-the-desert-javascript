// src/wgamer.js - port of src/c/wgamer.c (CODE $106AC-$10BEC), Cinemaware's
// WGAMER.C: the war game's pause box (PauseBoxText, PauseBox,
// CheckTilePause) and its main loop WGame.
//
// WGame loads a battle (screens, tiles, map, dude, bars, explosions and the
// shapes of each force from Desert3:WANI), starts the copper list and the
// "WGameVBI" server, runs the frame loop until a unit sets GameOver, tears
// everything down and settles the result (dead defenders, the maze, the
// ending). CheckTilePause is the pause of the tile games (also maze.c and
// hosp.c).
//
// Owns BSS D_2A540-D_2A555: WGameFlag, DudeDead, GameOver, KeyDir, KeyVal,
// VBIWait, PlaneFlag, ShadOff, JetsOn, NestFlag, ExpPer.
//
// @sync: none.
//
// ENGINE.md v2 and PACING
// The frame loop keeps the original handshake with the vertical-blank task
// (WCopint, wcopint.js, an E.clock.every task): FlipFlag = 1, the ants'
// logic, wait until WCopint has flipped, VBIWait = 1, wait one more frame.
// On the A500 that handshake ran slower than its 2-frame design because
// the 68000 took time. Measured in FS-UAE (cycle-exact A500, KS 1.3; 273
// iterations over 7 battles, scratchpad pacing-spec.md), with D = draw time
// (release -> FlipFlag = 1) and A = DoAntLogic time, in frames from the
// release vblank R:
//     flip at F = R + floor(D) + 1,  next release R' = max(F, R + floor(D + A)) + 1
// (at least 2). Game logic takes no time in JS, so WGame computes D and A
// from the measured model and places the two handshake events at those
// program times: it waits until frame R + floor(D) before FlipFlag = 1 (so
// the flip lands in F exactly) and until R + floor(D + A) before VBIWait = 1.
// Everything else (what is drawn, one scroll step per flip, the order) is
// the original's, so motion slows per loop as on the A500 while the game
// clock and the music keep real time.
// The model (least-squares fit of the measurements):
//   A = 0.98 + 0.0286 * ants alive (not AWAY) over the whole map: DoAntLogic
//       walks all MaxAnts ants, visible or not; 0 without ANTSON
//   D = 1.2 with the ants alone, 1.17 for the plane flight, + 0.45 when
//       the jets take part (measured 1.48-1.72), + 0.5 with the tanks (2.15
//       with jets and tanks)
// which reproduces the measured table: flight with 20 ants alive 3 frames a
// loop; 30 ants 4 (3.92); jets and 40 ants 4; 50 ants 5 (4.79); 60 ants 5;
// jets, tanks and 40 ants 5. Not measured (the hero did not move): the
// extra cost of scrolling (SetTMap + BlitNewMap on a tile crossing) and of
// more brushes on screen; they are not charged. E.clock.spend is not used:
// the flip must happen at a vblank the VBI task sees, which needs the
// explicit waits above rather than a deferred charge.
//
// E.gfx.charging is off while the frame loop runs (the model covers the
// drawing) and restored before the teardown, OutcomeText and the death scene.
//
// Not ported literally:
//  - The busy waits become waits for the next frame; CheckTilePause's
//    polling loops wait a frame per pass (input is sampled per frame).
//  - WaitBlit: the blits are synchronous; nothing to wait for.
import { C, E, G, cdiv, defineUnit, gref, u16 } from "../runtime/core.js";

defineUnit('wgamer', () => {
  // WGame's flag word (WGAME.H)
  const JETSON = 1, ANTSON = 2, PLANEON = 4, TANKSON = 8;
  const NUMLOCS = 39, NUMMENKINDS = 4, MENPERTANK = 10, DEFAULTMEN = 10;
  const LOC_MAIN_STREET = 34, BACK_CRASH_SITE = 34, EXTRA_POS = 39, LAST_DAYS = 2;
  const EV_ANT_WAR = 233, HOSP_BURNED = 249, HOSP_PLAIN = 0;
  const WL_WON = 1, WL_NEST_DEATH = 2;
  const PAUSE_PEN = 14, MUSIC_VOLUME = 155;
  const EXP_CHANNEL1 = 3, EXP_CHANNEL2 = 2, EXP_PERIOD1 = 1100, EXP_PERIOD2 = 1000;
  const EXP_VOLUME = 63, EXP_GAP = 5, EXP_RING = 150;
  const HIGH_FLIGHT = 3;     // ShadOff from which the plane is drawn over the ants

  // ---- pacing: the A500's CPU time, measured (see the header) ----
  const RELEASE_LINE = 18 / 313;    // the loop resumes ~line 18 of the release frame
  function CostDraw(flag){
    if (flag & PLANEON) return 1.17;               // the plane flight (no jets, no tanks)
    return 1.2 + ((flag & JETSON) ? 0.45 : 0) + ((flag & TANKSON) ? 0.5 : 0);
  }
  function CostAnts(flag){
    if (!(flag & ANTSON)) return 0;
    let alive = 0;
    for (let i = 0; i < (G.MaxAnts | 0); i++){
      const a = G.Ants[i];
      if (a && a.wait > -1) alive++;              // not AWAY
    }
    return 0.98 + 0.0286 * alive;
  }
  async function waitUntil(t){
    while (E.clock.frame < Math.floor(t)) await E.clock.nextFrame();
  }

  // BSS D_2A540-D_2A555
  G.WGameFlag = 0; G.DudeDead = 0; G.GameOver = 0; G.KeyDir = 0; G.KeyVal = 0;
  G.VBIWait = 0; G.PlaneFlag = 0; G.ShadOff = 0; G.JetsOn = 0; G.NestFlag = 0;
  G.ExpPer = 0;


  // $106AC: the pause box into the drawing BitMap
  async function PauseBoxText(color){
    await C.OutlineBox(color, 92, 90, 227, 110);
    await C.DPrint("Game paused. Press left", 95, 98, color);
    await C.DPrint("mouse button to continue", 95, 108, color);
  }

  // $10736: draw it into both buffers
  async function PauseBox(color){
    await PauseBoxText(color);
    await C.FlipBitMaps();
    await PauseBoxText(color);
    await C.FlipBitMaps();
  }

  // $1075A (JT_052): the pause of the tile games, once a frame
  async function CheckTilePause(color){
    if (G.MouseButt){
      G.PauseClock = 1;
      while (G.MouseButt){ await E.clock.nextFrame(); await C.ReadJoystick(); }
      await PauseBox(color);
      while (!G.MouseButt){ await E.clock.nextFrame(); await C.ReadJoystick(); }
      while (G.MouseButt){ await E.clock.nextFrame(); await C.ReadJoystick(); }
      G.PauseClock = 0;
    }
    G.LeftMouseButt = G.GamePaused = 0;
  }

  // $107A6 (JT_053): one battle on the overhead map
  async function WGame(flag){
    let i, currLoc, setColors, menHere;

    await C.FreeAllBrushes();
    setColors = 0;
    G.GameOver = G.Success = 0;
    menHere = 0;

    if (G.CurrBackGround === BACK_CRASH_SITE)
      currLoc = EXTRA_POS;
    else {
      currLoc = u16(G.CurrMapLoc);
      for (i = 0; i < NUMMENKINDS; i++)
        menHere = u16(menHere + G.AMenAtLoc[currLoc][i]);
      menHere = cdiv(menHere, MENPERTANK);
    }
    if (u16(G.CurrMapLoc) === LOC_MAIN_STREET && G.DDay < LAST_DAYS)
      menHere = DEFAULTMEN;

    if (await C.CheckEvent(EV_ANT_WAR)){
      flag |= JETSON;
      if (menHere) flag |= TANKSON;
    }
    if (flag & PLANEON)
      flag &= ~(TANKSON + JETSON);
    G.WGameFlag = flag;
    await C.InitRandom();

    G.StartXPos = cdiv(G.BigMapData[currLoc].x, 16);
    G.StartYPos = cdiv(G.BigMapData[currLoc].y, 10);

    await C.OpenNewDos("Desert3:WANI");
    await C.InitWScreen();
    await C.LoadWTiles();
    await C.WLoadTMap();
    await C.LoadDude();
    await C.InitRBar();
    await C.InitWRP();
    await C.LoadRockArrow();
    await C.InitExplode();
    if (flag & JETSON)
      await C.LoadJets();
    if (flag & ANTSON){
      await C.LoadAnt(flag & TANKSON, currLoc);
      await C.LoadNest();
    }
    if (flag & PLANEON)
      await C.LoadPlane();
    await C.InitPlane();
    if (flag & TANKSON)
      await C.LoadTanks(menHere);
    await C.InitTanks();
    await C.FreeNewDos();
    await C.LoadWSamples(flag);
    await C.LoadSong(G.OverSong);

    await C.WInit();
    await C.WNewCopList();
    await C.StartWVBI();
    await C.BlitTileMap();
    await C.PlaySong(-1);
    G.SonixBase.tb_Volume = MUSIC_VOLUME;
    G.KeyVal = G.KeyDir = G.DudeDead = 0;
    G.TrigRelease = G.JoyTrig = 0;

    let R = E.clock.frame + RELEASE_LINE, D = 0;    // pacing: release time, draw cost
    // the loop's cost is the model's: no per-draw charges inside it (E.gl bar text/boxes)
    const charging = E.gfx.charging !== undefined ? E.gfx.charging : true;
    E.gfx.charging = false;
    while (!G.GameOver){
      await waitUntil(R + D);                       // the drawing took D frames
      G.FlipFlag = 1;
      if (flag & ANTSON)
        await C.DoAntLogic();
      while (G.FlipFlag)
        await E.clock.nextFrame();
      await waitUntil(R + D + CostAnts(flag));      // DoAntLogic took A frames
      G.VBIWait = 1;
      while (G.VBIWait)
        await E.clock.nextFrame();
      R = E.clock.frame + RELEASE_LINE;
      if (setColors === 1)
        await C.WInitColors();
      if (setColors < 2)
        setColors++;
      await C.ReadJoystick();
      await CheckTilePause(PAUSE_PEN);
      if (G.SetTMFlag){
        await C.SetTMap();
        await C.BlitNewMap();
        G.SetTMFlag = 0;
      } else
        await C.BlitScreen();
      await C.DrawRockArrow();
      if (G.PlaneFlag)
        await C.DoPBar();
      else
        await C.DoRBar();
      if (flag & ANTSON){
        await C.DrawNest();
        await C.DrawDeadAnts();
      }
      if (G.DudeFlag)
        await C.DrawDude();
      if (flag & PLANEON){
        if (!G.PlaneFlag)
          await C.WaitingPlane();
      }
      if (flag & TANKSON)
        await C.DoTanks();
      if (G.PlaneFlag)
        await C.PlaneShadow();
      if (G.PlaneFlag && G.ShadOff < HIGH_FLIGHT)
        await C.DrawPlane();
      if (flag & ANTSON)
        await C.DrawAnts();
      await C.DoExplode();
      if (G.PlaneFlag && G.ShadOff >= HIGH_FLIGHT)
        await C.DrawPlane();
      if (G.JetsOn)
        await C.DrawJets();
      // WaitBlit(): the blits are synchronous
      D = CostDraw(flag);
    }

    E.gfx.charging = charging;                      // the outcome and death scenes charge normally
    G.AltJFlag = 0;
    await C.TurnOffRBar();
    await C.FreeBlitter();
    await C.UnloadSong();
    await C.StopAllSound();
    await C.OutcomeText();
    await C.StopWVBI();
    await C.WCleanCopList();
    await C.WFreeTMap();
    await C.FreeRBar();
    await C.FreePics();
    await C.FreeWScreen();
    await C.Outcome();
    await C.ClearSamples();

    if (!G.Success && currLoc < NUMLOCS)
      for (i = 0; i < NUMMENKINDS; i++)
        G.AMenAtLoc[currLoc][i] = 0;

    if (G.NestFlag){
      G.NestFlag = 0;
      await C.UnderGame();
      G.BattleDone = G.AutoLoc = G.UniversalFlag = 0;
      if (G.KillDude === 1){
        await C.SetHospital(HOSP_BURNED);
        return;
      }
      if (G.KillDude || G.Success){
        await C.CheckRead("Desert1:sfx", "exp", 1);
        G.ExpSample = await C.ReadIFFSample("Desert1:sfx/exp", gref('ExpPer'), gref('ExpSize'));
        await C.PlaySample(G.ExpSample, EXP_PERIOD1, G.ExpSize, EXP_CHANNEL1, EXP_VOLUME);
        await E.clock.wait(EXP_GAP);
        await C.PlaySample(G.ExpSample, EXP_PERIOD2, G.ExpSize, EXP_CHANNEL2, EXP_VOLUME);
        await E.clock.wait(EXP_RING);
        if (G.Success)
          G.WinLoseFlag = WL_WON;
        else
          G.WinLoseFlag = WL_NEST_DEATH;
        await C.CheckWinLose();
      }
      if (G.GaveUp)
        return;
      await C.SetHospital(HOSP_PLAIN);
    }
  }

  return { CheckTilePause, WGame };
});
