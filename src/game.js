// src/game.js - port of src/c/game.c (CODE $00006-$002F4, DATA $21E18-$21F50).
//
// The game's start-up and main loop (PlayGame, JT_001, called once by
// main.c) and the shell's initialised game-state globals: the saved block
// SaveStart .. SaveEnd (DDay, DHour, game_minutes, ...), Outdoors, the ant
// tables AntMapData / AntsAtLocs / AntDirs, TileBitMap and ammo. The
// commons ($2686C-$269DE: Events, ResEvent, ... ElapseDays) are vars.js's.
//
// @sync: none (PlayGame waits; NoRequesters is a closure-local helper).
//
// C strings are runtime/core.js pointers {buf, off} (cstr, pchar, padd).
// Byte data the original addresses as char arrays (alive_lists, HourDim,
// PhonePlaces, PlaceOutdoors) are typed arrays; AntMapData, AntDirs and
// AntsAtLocs hold pointers like any char *.
//
// Not ported faithfully:
// - alive_lists, written in #asm in the code segment, is a Uint8Array;
//   its -1 terminators are stored as 0xFF (sign-extend when read as char).
// - The unreachable cleanup after the main loop is kept as dead code.
// - Engine (ENGINE.md): NoRequesters and the freeing of the Workbench
//   screen's planes drove AmigaOS; they are empty here (no Workbench, no
//   requesters, no chip memory).
import { C, E, G, cstr, defineUnit } from "../runtime/core.js";

defineUnit('game', () => {
  // how a new game starts
  const HOME_BASE = 23;     // place number (locdata.c) the player starts at
  const FIRST_DAY = 14;     // DDay counts the days left: 14 is June 1st
  const START_HOUR = 9;     // 9 a.m.
  const TEXT_FONT_SIZE = 7; // newnem.font/7, the game's text font
  const NO_ABORT = 1;       // CheckRead: the player may not cancel
  const SCENARIO_A = 'A'.charCodeAt(0);  // CreateLocTable: index scenario A

  // ---- DATA $21E18: the saved block (SaveStart .. SaveEnd) ----
  G.SaveStart = [0, 0, 4];        // D_21E18: nothing reads these three words
  G.DDay = FIRST_DAY;             // days left, 14 (June 1st) .. 0 (June 15th)
  G.unused_21E20 = 52;            // never used
  G.DHour = START_HOUR;           // hour of the day, 0..23 (clock.c)
  G.game_minutes = 0;             // minutes past the hour (clock.c)
  G.PauseClock = 0;               // set while a disk requester is up
  G.GamePaused = 0;               // clock.c: stops the clock's time checks
  G.last_location = 1000;         // script.c: the place of the previous scene
  G.AutoLoc = 0;                  // a scene moved the player: skip the map once
  G.index_reset = 1;              // dbload.c: 1 until the first ClearLocTable
  G.TiredState = 1;               // map.c's fatigue messages
  G.scene_redraw = 0;             // scene.c, util.c: redraw the backdrop
  G.intro_skip = 0;               // locmenu.c
  // night-time darkening for each hour 0..24 (sleep.c)
  G.HourDim = Uint8Array.from([
    4, 4, 4, 3, 3, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 2, 3, 3, 4, 4,
  ]);
  // the place each phone book entry rings (phone.c), -1 after the last
  G.PhonePlaces = Int8Array.from([20, 23, 25, 27, 31, 32, -1]);
  G.ants_seen = 0;                // map.c: the first ant warning was shown
  G.keep_display = 0;             // script.c, scene.c, map.c: keep the scene
  G.unused_21E5A = 0;             // never used
  // 1 for each place that is out of doors (scene.c, sleep.c)
  G.PlaceOutdoors = Int8Array.from([
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0,
    1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 0, 0, 0, 1, 1, 1, 1, 0, 0, 1, 63,
  ]);
  G.last_day = -1;                // locmenu.c, evidence.c
  G.FuelBatches = 0;              // flags.c: Elmer's fuel batches
  G.TWinBrush = 0;                // scene.c: the "TWIN" curtain image
  G.TWinUp = 0;                   // scene.c: the curtain is up
  G.SaveEnd = 0;                  // D_21E90: end of the saved block

  G.Outdoors = 0;                 // PlaceOutdoors[] of the current place

  // The ant war, indexed by DDay (ants.c): where each group goes, as a
  // place number + 1; the last group of every day is the nest (9).
  G.AntMapData = [
    [1, 2, 28, 35, 9],            // 0: Mines 1, 2, KBUG Radio, Main Street
    [1, 2, 12, 14, 25, 9],        // 1: Mines 1, 2, Ore Plant, Pump 2, Springs
    [1, 2, 14, 23, 24, 26, 9],    // 2: Mines 1, 2, Pump 2, Fortune Teller, Home Base, Lab
    [1, 2, 8, 16, 12, 21, 9],     // 3: Mines 1, 2, Dairy, Mine Tunnel, Ore Plant, Hilbers Field
    [18, 9],                      // 4: S.W. Volcanic Cone
    [1, 2, 7, 20, 22, 9],         // 5: Mines 1, 2, J.D.'s Farm, Quarry, Armory
    [1, 2, 6, 18, 20, 9],         // 6: Mines 1, 2, Cook's, S.W. Cone, Quarry
    [],
    [],
    [1, 6, 18, 9],                // 9: Mine 1, Cook's, S.W. Cone
    [1, 16, 9],                   // 10: Mine 1, Mine Tunnel
    [1, 9],                       // 11: Mine 1
    [1, 6, 9],                    // 12: Mine 1, Cook's Stud Farm
    [1, 18, 40, 9],               // 13: Mine 1, S.W. Cone, the wrecked car
    [18, 7, 9],                   // 14: S.W. Volcanic Cone, J.D.'s Farm
  ].map(a => ({buf: Uint8Array.from(a.concat(0)), off: 0}));
  // AntsAtLocs: how many ants of each group are left; $FF-terminated byte
  // lists in the code segment (alive_lists), written at run time.
  G.alive_lists = Uint8Array.from([
    40, 40, 40, 75, 120, -1,          // day 0
    40, 40, 40, 25, 25, 120, -1,      // day 1
    40, 40, 25, 25, 25, 25, 120, -1,  // day 2
    35, 35, 25, 25, 40, 25, 120, -1,  // day 3
    25, 120, -1,                      // day 4
    25, 25, 15, 15, 25, 120, -1,      // day 5
    25, 15, 25, 25, 10, 120, -1,      // day 6
    -1,                               // day 7: no ants
    -1,                               // day 8: no ants
    25, 25, 25, 120, -1,              // day 9
    25, 15, 120, -1,                  // day 10
    25, 120, -1,                      // day 11
    15, 15, 120, -1,                  // day 12
    10, 10, 10, 120, -1,              // day 13
    10, 10, 120, -1,                  // day 14
    0,                                // ds 0: even up
  ], v => v & 0xFF);
  // AntsAtLocs[day]: the start of that day's list in alive_lists
  G.AntsAtLocs = [0, 6, 13, 21, 29, 32, 39, 46, 47, 48, 53, 57, 60, 64, 69]
    .map(off => ({buf: G.alive_lists, off}));
  // the side each group comes from (ants.c)
  G.AntDirs = [
    'NSWNZ', 'SSWSNZ', 'NEAESWZ', 'WEANBNZ', 'AZ', 'SEACWZ', 'NAESCZ',
    '', '', 'ENSZ', 'WNZ', 'NZ', 'AAZ', 'SENZ', 'SSZ',
  ].map(cstr);
  G.TileBitMap = 0;               // struct BitMap *: the war game's tiles
  G.ammo = 12;                    // bigant.c: shots the player has at the queen

  /*
   * $000E4 (JT_001): play the game. Never returns. See game.c for the
   * whole story; the set-up resets every subsystem, frees the Workbench
   * screen's planes, opens the display and font, plays the opening and
   * offers to load a game, then loops: visit -> CheckWinLose -> town map.
   */
  async function PlayGame(){
    const spare = new Uint8Array(60);   // never used
    let resumed;                        // a game was just loaded or saved

    G.SoundOn = 1;
    resumed = 0;

    NoRequesters();

    // A new game: every subsystem forgets what a previous game left.
    await C.ClearEvents();          // flags.c: all 256 story flags off
    G.CurrMapLoc = HOME_BASE;       // start at Home Base ...
    G.DDay = FIRST_DAY;             // ... on June 1st ...
    G.DHour = START_HOUR;           // ... at 9 a.m.
    G.TotalAntsKilled = 0;
    await C.ForgetCalls();          // phone.c: no conversations heard
    await C.ResetArmy();            // map.c: army units all in reserve
    await C.reset_chicken();        // car.c: no game of chicken played
    await C.InitResFlags();         // items.c: all evidence findable
    await C.InitRandom();           // wrandom.c: seed from beam and clock
    await C.InitEvidence();         // evidence.c: nothing handed in
    await C.AllocSilence();         // sfx.c: silent chip buffer for Paula
    await C.ResetMusic();           // songsel.c: music on, none loaded
    await C.ClearLocTable();        // dbload.c: every scene unplayed
    await C.InitMap();              // map.c: travel-time table rows
    await C.InitScreenMap();        // wio.c: the war game's desert tiles
    await C.PickMazes();            // maze.c: which mazes the nest uses
    await C.InitSleep();            // sleep.c: rested and awake
    G.Flights = 0;                  // outcome.c: plane flights made
    G.WEvidence = 0;                // ant evidence found in the war game
    G.FirePressed = 0;              // joystick state as joy.c keeps it
    G.JoyY = 0;
    G.JoyX = 0;
    G.FireDown = 0;

    // The original now freed the Workbench screen's bitplanes for chip
    // memory: GfxBase->ActiView->ViewPort->RasInfo->BitMap's Depth set to
    // 0, LoadView, then FreeMem of each plane, last to first. The engine
    // has no Workbench screen and no chip memory: nothing to do (ENGINE.md).

    await C.OpenAniDisplay();       // view.c: the double-buffered game display
    await C.open_font(cstr('newnem.font'), TEXT_FONT_SIZE);  // text.c
    if (!G._pendingLoadSlot)
      await C.PlayOpening();          // opening.c: the title sequence
    resumed = await C.LoadGame();   // wsave.c: 1 if a saved game was loaded
    G.game_state = 0;               // action games: 0 = set up on first frame
    G.night_flag = 0;               // never read
    G.MapActive = 1;                // run the loop below

    for (;;) {
      // new_game: reached at the start and again after every save.
      await C.StartClockVBI();
      G.ReadUnivLocs = 1;     // CreateLocTable also lists the universal records
      await C.CheckRead(cstr('Desert2:'), cstr('desert.dat'), NO_ABORT);
      await C.CreateLocTable(cstr('desert.dat'), SCENARIO_A);
      G.ReadUnivLocs = 0;
      // Port: on the Amiga CheckRead and CreateLocTable (the whole of
      // desert.dat read from Desert2:) took many vertical blanks, in which
      // the ClockVBI just started ran PollJoystick, so TownMap's first
      // MapTick saw the button as it was then. Here they take no frame:
      // one frame lets ClockVBIServer poll the stick once, else FireDown
      // still holds the press on the save sign (latched while the clock
      // was stopped for SaveGame, or loaded with the saved block) and
      // MapTick takes it as a trip. Only after a load or a save, so a new
      // game keeps its timing.
      if (resumed)
        await E.clock.nextFrame();

      // One turn: a visit to a place, then the town map.
      while (G.MapActive) {
        if ((!resumed || G._resumeAtLocation) && !G.WinLoseFlag) {
          G._resumeAtLocation = 0;
          G._inLocation = 1;
          await C.VisitLocation();
          G._inLocation = 0;
        }
        resumed = 0;
        await C.CheckWinLose();
        if (G.MapActive) {
          if (G.AutoLoc)
            G.AutoLoc = 0;
          else
            await C.TownMap();
        }
      }

      // The save-game sign: stop music and clock, save, back to the map.
      await C.UnloadSong();
      await C.StopClockVBI();
      await C.SaveGame();
      resumed = 1;
      G.MapActive = 1;
      continue;   // goto new_game
    }

    // Never reached: the cleanup a game that could be quit would do.
    await C.CloseAniDisplay();
    await C.close_font();
    await C.FreeNewDos();
    await C.FreeSilence();
    await C.FreeULocs();
    await C.shutdown(0);
  }

  /*
   * $002C8: no AmigaDOS requesters for this process (pr_WindowPtr = -1);
   * set twice, through two FindTask calls, as the original does.
   */
  function NoRequesters(){
    // FindTask(0L)->pr_WindowPtr = NO_REQUESTERS, twice. The engine has no
    // DOS requesters (ENGINE.md: no volumes or requesters): nothing to do.
  }

  return { PlayGame };
});
