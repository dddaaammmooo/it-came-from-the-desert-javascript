// src/script.js - port of src/c/script.c (CODE $0169A-$01EE6).
//
// The scene chooser: which scene of the loaded desert.dat record plays
// (events, hours, "seen today" bits, exclusions, the default branch), and
// RunScenes, the loop that plays one scene after another until the player
// leaves a place (called from scene.js's ScriptTick inside "!SCN").
// No DATA of its own; RepeatScene and Exclusives[] are vars.js commons.
//
// @sync: BranchScene, TakeBranch, ClearExclusives, AddExclusives,
//        CheckExclusive, OutOfHours, SceneForHour, LocOkToClose.
// Async: CheckSceneEvents, ChooseScene (CheckEvent / FindScene through C),
//        LoadUniversalLoc, RunScenes.
//
// Structures (built by dbload.js): DScene {sceneNum, numBranches,
// firstBranch, menu, nextScene, cast, backGround, startHour, endHour,
// eventToSet, numEvents, firstEvent}, Event {event, bInfo, nextEvent},
// BranchInfo {branchNum, day, loc, scen} (signed chars), DesertLoc
// {fileOffset, visitFlag, uVisitFlag, scenario, evidence}. Visit bits are
// u32 (>>> 0).
//
// Not ported faithfully:
// - RunScenes reads s->numBranches, startHour, endHour through a null s
//   (NOSCENE / WEWEREHERE); the 68000 reads low memory there. Here a null
//   s reads 0 for all three (the first longword of chip RAM is 0, and the
//   hours read are never used on those paths).
import { C, G, cstr, defineUnit, s8, u16 } from "../runtime/core.js";

defineUnit('script', () => {
  // scene numbers that are not scenes (DESERT.H)
  const NOSCENE = -100;        // nothing to play
  const WEWEREHERE = -101;     // universal scenes used up: keep the display
  const ABNORMALSCENE = -102;  // a branch moved the player elsewhere

  // BranchInfo.branchNum values below 0
  const BRANCH_NONE = -1;
  const BRANCH_GOLOC = -2;
  const BRANCH_UNIV = -3;

  const ALWAYS_EVENT = 0xFF;   // Event.event: never taken, scene repeatable
  const NUMEXCLUSIVES = 20;
  const NUMLOCS = 39;

  // locations (index into MapLocs[])
  const NUM_MINES = 5;
  const LOC_ORE_PLANT = 11;
  const LOC_MINE_TUNNEL = 15;
  const LOC_HILBERS_FIELD = 20;
  const LOC_ARMORY = 21;
  const LOC_PLATT_LAB = 25;
  const LOC_MAIN_STREET = 34;
  const LOC_MAIN_STREET_EAST = 37;

  // story flags
  const EV_ARMORY_WARNED = 40;
  const EV_ANT_WAR = 0xE9;
  const EV_ALERT_ASKED = 21;
  const HOSP_CLUBBED = 0xF7;
  const EV_WELLS_OUT = 53;

  const DAY_ARMORY = 8;
  const BG_FORCE_REDRAW = s8(0x80);  // a CurrBackGround no backdrop has

  // 1L << n as the 68000 computes it (LSL.L: counts 32..63 give 0)
  const lbit = n => n >= 0 && n < 32 ? (1 << n) >>> 0 : 0;

  /* $0169A: the scene a branch names (NOSCENE for BRANCH_NONE). */
  function BranchScene(bi){   /* @sync */
    let scene;

    scene = bi.branchNum;      // a signed char, widened to int
    if (scene == BRANCH_NONE)
      scene = NOSCENE;
    return scene;
  }

  /*
   * $016C0: take a branch: return the scene it names, or perform a jump
   * (CurrMapLoc, AutoLoc; for a universal block section_index and
   * UniversalFlag) and return ABNORMALSCENE. BRANCH_NONE gives NOSCENE.
   */
  function TakeBranch(bi){   /* @sync */
    let scene, op;

    scene = op = bi.branchNum;
    if (op == BRANCH_GOLOC || op == BRANCH_UNIV) {
      G.CurrMapLoc = bi.loc;
      G.AutoLoc = 1;
      scene = ABNORMALSCENE;
    }
    if (op == BRANCH_UNIV) {
      G.section_index = bi.day;
      G.UniversalFlag = 1;
      scene = ABNORMALSCENE;
    }
    if (op == BRANCH_NONE)
      scene = NOSCENE;
    // never true: CurrMapLoc is unsigned (TST.W/BCC)
    if (u16(G.CurrMapLoc) < 0)
      G.CurrMapLoc = G.last_location;
    return scene;
  }

  /* $01742: empty the exclusion list (-1 marks a free slot). */
  function ClearExclusives(){   /* @sync */
    let i;

    for (i = 0; i < NUMEXCLUSIVES; i++)
      G.Exclusives[i] = -1;
  }

  /*
   * $0176C: append every scene an event of scene s branches to (they are
   * reached only through their event). No check against NUMEXCLUSIVES.
   */
  function AddExclusives(s){   /* @sync */
    let n, i, MapTarget;
    let ev;

    n = s.numEvents;
    ev = s.firstEvent;
    i = 0;
    while (G.Exclusives[i] != -1)
      i++;
    while (n--) {
      MapTarget = BranchScene(ev.bInfo);
      if (MapTarget >= 0)
        G.Exclusives[i++] = MapTarget;
      ev = ev.nextEvent;
    }
  }

  /* $017F0: scene n, or -1 if it is on the exclusion list. */
  function CheckExclusive(n){   /* @sync */
    let i;

    for (i = 0; i < NUMEXCLUSIVES; i++)
      if (G.Exclusives[i] == n)
        return -1;
    return n;
  }

  /*
   * $01826: the first event of s whose flag is set is taken (TakeBranch);
   * with none, the scene itself, or -1 if excluded. An ALWAYS_EVENT only
   * sets RepeatScene.
   */
  async function CheckSceneEvents(s){
    let unused1, unused2;     // never used; keep the frame size
    let n, scene, unused3;
    let ev;

    scene = s.sceneNum;
    n = s.numEvents;
    ev = s.firstEvent;
    unused3 = 0;
    while (n--) {
      if (ev.event == ALWAYS_EVENT)
        G.RepeatScene = 1;
      else if (await C.CheckEvent(ev.event)) {
        scene = TakeBranch(ev.bInfo);
        return scene;
      }
      ev = ev.nextEvent;
    }
    return CheckExclusive(scene);
  }

  /* $018BA: 1 when DHour is outside [first, last). */
  function OutOfHours(first, last){   /* @sync */
    if (first > G.DHour || last <= G.DHour)
      return 1;
    return 0;
  }

  /*
   * $018DC: the number of s if it plays at this hour, else of the first
   * later scene that does; NOSCENE if none or s is null.
   */
  function SceneForHour(s){   /* @sync */
    if (s) {
      if (OutOfHours(s.startHour, s.endHour)) {
        while (s) {
          if (s.startHour <= G.DHour && s.endHour > G.DHour)
            return s.sceneNum;
          s = s.nextScene;
        }
      } else
        return s.sceneNum;
    }
    return NOSCENE;
  }

  /* $01954: the okToClose flag of the current location. */
  function LocOkToClose(){   /* @sync */
    if (G.MapLocs[G.CurrMapLoc].okToClose)
      return 1;
    return 0;
  }

  /*
   * $01974: choose the scene to play, starting at s. check: 1 on
   * arrival (hours checked, the scene recorded as seen today), 0 when
   * following a menu's result. Returns a scene number, NOSCENE,
   * WEWEREHERE or ABNORMALSCENE. See script.c for the details.
   */
  async function ChooseScene(s, check){
    let bit, seen;
    let scene, asked, searching;

    if (!s)
      return NOSCENE;
    scene = NOSCENE;
    searching = 1;
    while (s && searching) {
      AddExclusives(s);
      scene = await CheckSceneEvents(s);
      if (scene == ABNORMALSCENE)
        return ABNORMALSCENE;
      // on arrival the scene must play at this hour
      if (check && scene > -1) {
        asked = scene;
        s = await C.FindScene(scene);
        scene = SceneForHour(s);
        if (asked != scene) {
          scene = CheckExclusive(scene);
          if (scene < 0)
            scene = NOSCENE;
        }
      }
      if (scene == NOSCENE)
        searching = 0;
      else if (scene > -1) {
        bit = lbit(scene);
        if (G.UniversalFlag)
          seen = G.LocTable[G.DDay][G.CurrMapLoc].uVisitFlag;
        else
          seen = G.LocTable[G.DDay][G.CurrMapLoc].visitFlag;
        if ((seen & bit) >>> 0)
          scene = NOSCENE;
        else
          searching = 0;
      }
      // (FindScene may have given null for a scene number the record
      // lacks: the 68000 reads low memory; the search has stopped anyway)
      s = s ? s.nextScene : 0;
    }
    if (scene < 0)
      scene = NOSCENE;
    // nothing to play: the location's own default branch decides
    if (scene == NOSCENE) {
      scene = TakeBranch(G.DefaultBInfo);
      if (scene == ABNORMALSCENE)
        return ABNORMALSCENE;
      if (G.UniversalFlag) {
        if (LocOkToClose() || scene == NOSCENE) {
          G.keep_display = 1;
          return WEWEREHERE;
        }
      }
    }
    // record the scene as seen today (not a repeatable one)
    if (scene != NOSCENE && check && !G.RepeatScene) {
      bit = lbit(scene);
      const loc = G.LocTable[G.DDay][G.CurrMapLoc];
      if (G.UniversalFlag) {
        if (LocOkToClose())
          loc.uVisitFlag = (loc.uVisitFlag | bit) >>> 0;
      } else
        loc.visitFlag = (loc.visitFlag | bit) >>> 0;
    }
    return scene;
  }

  /*
   * $01B68: replace the scenes in memory with universal location
   * section_index and have RunScenes choose again.
   */
  async function LoadUniversalLoc(){
    let uloc;

    ClearExclusives();
    uloc = await C.NthULoc(G.section_index);
    await C.FreeLocation();
    await C.CheckRead(cstr('Desert2:'), cstr('desert.dat'), 1);
    await C.LoadLocation(cstr('desert.dat'), uloc.fileOffset);
    G.RestartScenes = 1;
  }

  /*
   * $01BD2: a visit to the current location, on the "!SCN" display disp.
   * The gotos of the original (jumped, done) are kept as labelled blocks.
   */
  async function RunScenes(disp){
    let unused, first;
    let s;
    let scene;

    ClearExclusives();
    G.talk_active = 0;
    G.RepeatScene = 0;
    G.RestartScenes = 1;
    G.last_location = G.CurrMapLoc;
    first = 1;
    G.talk_state = 1;
    G.LabBattleWon = 0;
    await C.chicken_aftermath();
    while (G.RestartScenes) {
      G.RestartScenes = 0;
      done: {
        jumped: {
          G.CmdDLE = disp;
          await C.ClearPeople(disp);
          // the Armory on June 7: the MPs club a returning player
          if (G.CurrMapLoc == LOC_ARMORY && G.DDay == DAY_ARMORY &&
              await C.CheckEvent(EV_ARMORY_WARNED) && !await C.CheckEvent(EV_ANT_WAR)) {
            await C.SetEvent(EV_ALERT_ASKED);
            await C.SetEvent(HOSP_CLUBBED);
          }
          scene = await ChooseScene(G.FirstScene, 1);
          if (scene == ABNORMALSCENE)
            break jumped;
          s = await C.FindScene(scene);
          // s may be null here (see the header): reads 0
          if (G.CurrMapLoc == LOC_PLATT_LAB && !(s ? s.numBranches : 0))
            break done;
          G.SceneStartHour = s ? s.startHour : 0;
          G.SceneEndHour = s ? s.endHour : 0;
          G.InUniversalLoc = 0;
          if (G.UniversalFlag) {
            G.InUniversalLoc = 1;
            G.SceneEndHour = G.DHour + 1;
          }
          G.UniversalFlag = 0;
          G.AutoLoc = 0;
          if (scene == WEWEREHERE)
            return;
          if (scene == NOSCENE) {
            if (G.CurrMapLoc == LOC_PLATT_LAB)
              break done;
            if (G.CurrMapLoc == LOC_HILBERS_FIELD && G.FlightTaken) {
              G.keep_display = 1;
              break done;
            }
            await C.StartUniversalLoc();
            break jumped;
          }
          if (first) {
            first = 0;
            await C.UnloadSong();
            await C.FreeAllBrushes();
          }
          // the conversation
          while (scene > -1) {
            G.last_location = G.CurrMapLoc;
            await C.FadeInView();
            if (!await C.ShowBackGround(disp, scene)) {
              // someone at the front door of Home Base
              if (!await C.HomeMenu(disp, 1) || G.DayOver)
                break done;
            } else {
              scene = await C.DoScene(scene, disp);
              scene = await C.DoMenuAction(disp, scene, 1);
              if (G.DayOver || scene < 0)
                break done;
            }
            scene = await ChooseScene(await C.FindScene(scene), 0);
          }
        }
        // jumped:
        if (G.UniversalFlag && G.CurrMapLoc == G.last_location)
          await LoadUniversalLoc();
      }
      // done:
      if (G.CurrMapLoc < LOC_MAIN_STREET || G.CurrMapLoc > LOC_MAIN_STREET_EAST)
        await C.SlideTWin(disp, 1);
      if (G.BattleDone) {
        G.BattleDone = 0;
        if (G.CurrMapLoc < NUM_MINES) {
          await C.StartUniversalLoc();
          await LoadUniversalLoc();
          G.CurrBackGround = BG_FORCE_REDRAW;
        } else
          G.AutoLoc = 1;
      } else if (G.CurrMapLoc < NUM_MINES || G.CurrMapLoc == LOC_MINE_TUNNEL) {
        if (!G.AutoLoc && !G.UniversalFlag)
          G.CurrMapLoc = LOC_ORE_PLANT;
        else {
          await C.FadeOutScene(disp);
          G.FadedOut = 1;
        }
      }
    }
    // Main Street: the look menu, unless the street battle was fought
    if (G.CurrMapLoc > LOC_MAIN_STREET - 1 && G.CurrMapLoc < LOC_MAIN_STREET_EAST + 1
        && !G.StreetBattle) {
      await C.ShowBackGround(disp, -1);
      await C.LookMenu(disp);
      await C.SlideTWin(disp, 1);
    }
    // back at the Ore Plant from a mine: the town map follows
    if (G.CurrMapLoc == LOC_ORE_PLANT && u16(G.last_location) < NUM_MINES) {
      G.AutoLoc = 0;
      G.UniversalFlag = 0;
    }
    // the lab: Dr. Wells's evidence talk
    if (G.CurrMapLoc == LOC_PLATT_LAB && !await C.CheckEvent(EV_WELLS_OUT) && !G.LabBattleWon) {
      await C.ShowBackGround(disp, -1);
      await C.VisitWells(disp);
    }
    if (G.DayOver)
      G.AutoLoc = 1;
  }

  return { BranchScene, TakeBranch, ClearExclusives, AddExclusives, CheckExclusive,
           CheckSceneEvents, OutOfHours, SceneForHour, LocOkToClose, ChooseScene,
           LoadUniversalLoc, RunScenes };
});
