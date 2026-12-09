// src/locmenu.js - port of src/c/locmenu.c (CODE $01EE6-$0330E,
// DATA D_21F5C-D_21F89).
//
// Playing a location's scene: the dialogue (DoDilog) and narration
// (DoThought) of a scene (DoScene), the location menu (DoMenu), the Main
// Street look menu (LookMenu), the home menu (HomeMenu), sending the
// player to hospital (SetHospital) and carrying out a menu choice's action,
// subgames included (DoMenuAction).
//
// Owns DATA: nobody_msgs, nobody_index, StreetBattle, LabBattleWon,
// FlightTaken, look_names, BattleDone (set in the factory).
//
// @sync: FindScene, has_text (closure-local), StartUniversalLoc is async
// (FindULoc through C), SetHospital async.
//
// Structures and strings: see script.js; strings are runtime/core.js pointers. A menu built on
// the stack (HomeMenu) is a DMenu {numresp, firstItem} of MenuInfo
// {text, bInfo, nextItem, eventToSet}.
//
// Not ported faithfully:
// - DoMenu's selection walk reads empty[sel] one slot outside the list
//   (stack garbage on the Amiga); here such a slot reads as 0/undefined.
//   The clamp that follows gives the same selection either way.
// - HomeMenu leaves bInfo and door.eventToSet uninitialised (stack
//   garbage, which DoMenu acts on); here they are 0 (branch 0, event 0).
// - (Faithful, but note) DoDilog's '@' "jingle" wait is TST.W 6(A0) on
//   SonixBase: the HIGH WORD of tb_Score, the address of the last score
//   PlayScore started (sonix.asm writes tb_Score only there; nothing
//   clears it). It is not "until the jingle ends": the loop runs while
//   that score lies at $10000 or above, i.e. forever, or not at all. See
//   the comment in DoDilog. Ported as that test on the numeric address.
import { C, E, G, cbuf, cstr, defineUnit, os, padd, pchar, s8, u16 } from "../runtime/core.js";

defineUnit('locmenu', () => {
  const DILOG = 0x64;            // 'd'

  const NO_BRANCH = -1;
  const GOTO_LOC = -2;
  const GOTO_ULOC = -3;

  // MovE commands (MOVE.H)
  const CM_DRAW = 1;
  const CM_UNDRAW = 2;
  const CM_PALETTE = 12;

  // Menu and scene actions (DESERT.H)
  const NO_ACTION = 0;
  const PHONECALL = 1;
  const GOMAP = 2;
  const KNIFEFIGHT = 3;
  const SLEEPER = 4;
  const ESCAPEGAME = 6;
  const ANSWERDOOR = 7;
  const HOMEMENU = 8;
  const FLIGHTGAME = 9;
  const USERESOURCE = 10;
  const FIREGAME = 11;
  const BIGANTGAME = 12;
  const ELAPSETIME = 14;
  const SITMAP = 15;

  // The first character of a menu choice's text
  const KEY_GOMAP = 0x7C;        // '|'
  const KEY_PHONECALL = 0x7E;    // '~'
  const KEY_ANSWERDOOR = 0x3D;   // '='
  const KEY_ELAPSETIME = 0x2F;   // '/' followed by a digit: days
  const KEY_KNIFEFIGHT = 0x25;   // '%'
  const KEY_ESCAPEGAME = 0x7D;   // '}'
  const KEY_FLIGHTGAME = 0x7B;   // '{'
  const KEY_FIREGAME = 0x60;     // '`'
  const KEY_BIGANTGAME = 0x26;   // '&'
  const KEY_BLINK = 0x40;        // '@' blinks and is preselected
  const KEY_HOMEMENU = 0x5C;     // '\\'
  const KEY_IF = 0x5E;           // '^' conditional (ParseEvents)
  const KEY_JINGLE = 0x40;       // '@' before a speech: commercial first

  const MAX_ITEMS = 10;

  const NORMAL = 0;
  const HIGHLIGHT = 8;

  const TALK_LEFT = 4;
  const TALK_RIGHT = 313;
  const TEXT_LEFT = 19;
  const TEXT_RIGHT = 300;
  const TALK_BOTTOM = 197;
  const NO_TALK_TOP = 200;
  const MENU_TOP = 150;
  const TALK_LINES = 4;
  const THOUGHT_LINES = 5;
  const MOUTH_DEPTH = 0x50000;

  // Pacing (ENGINE.md E.clock.spend): the 68000 work of one pass of the
  // shell's text loops, measured on the original (scratchpad
  // pacing-spec.md, "Narration in a scene" / "Menu in a scene"): the
  // draw list redrawn and the text page reprinted every pass. Drawing is
  // not charged per call inside these loops (E.gfx.charging = false).
  const NARRATION_PASS_COST = 5.6;   // DoThought: 6.0-6.98 vblanks a pass
  const MENU_PASS_COST = 5.1;        // DoMenu, LookMenu: 5.0 and 6.0 vblanks

  // Locations
  const LOC_MINE_2 = 1;
  const LOC_STUD_FARM = 5;
  const LOC_ORE_PLANT = 11;
  const LOC_MINE_TUNNEL = 15;
  const LOC_SW_VOLCANO = 17;
  const LOC_ARMORY = 21;
  const LOC_HOME = 23;
  const LOC_LAB = 25;
  const LOC_HOSPITAL = 29;
  const LOC_POLICE = 31;
  const LOC_MAIN_NORTH = 34;
  const LOC_MAIN_EAST = 37;
  const NUMLOCS = 39;

  const LOOK_ITEMS = 5;
  const LOOK_MAP = 4;

  const BACK_CRASH_SITE = 34;

  // Event flags
  const EV_FLEW = 0x27;
  const EV_ARMORY_WARNED = 0x28;
  const EV_WELLS_SAVED = 0x24;
  const EV_ELMER_SAVED = 0x25;
  const EV_IDA_SAVED = 0x26;
  const EV_MINES_WON = 0x36;
  const EV_ARMORY_WON = 0x37;
  const EV_ARMORY_DEFEAT = 0x39;
  const EV_SAW_GIANT_ANT = 0xDC;
  const EV_ANT_WAR = 0xE9;
  const EV_CARRIED = 0xEB;
  const STARTRESFLAG = 0xF0;
  const EV_HOSP_KNIFE = 0xF5;
  const EV_HOSP_FIRE = 0xF9;
  const EV_HOSP_ESCAPE = 0xFD;
  const EV_NONE = 0;

  const WAR_ANTS = 2;
  const WAR_FLIGHT = 6;

  const MINS_PER_DAY = 1440;
  const HOURS_PER_DAY = 24;
  const MORNING = 7;

  // string literals (code segment)
  const S_COMJINGLE = cstr('COMJINGLE');
  const S_MOUTH_FMT = cstr('%sMouth');
  const S_PCT_D = cstr('%d');
  const S_SLEEP = cstr('Sleep');
  const S_SITMAP = cstr('Situation Map');
  const S_GOTOMAP = cstr('Go to Map');
  const S_CALL = cstr('Make a Call');
  const S_DOOR = cstr('Answer the Door');
  const S_FIGHT = cstr('Fight');
  const S_ESCAPE = cstr('Escape Hospital');
  const S_FLIGHT = cstr('Take a Flight');
  const S_FIREGAME = cstr('Fire Game');
  const S_30 = cstr('30');
  const S_DESERT2 = cstr('Desert2:');
  const S_DESERTDAT = cstr('desert.dat');
  const S_BAR = cstr('|');
  const S_TILDE = cstr('~');
  const S_EQ = cstr('=');

  // DATA D_21F5C: what a location says when no scene plays there
  G.nobody_msgs = [
    "There's no one around.",
    "Nothing's happening here.",
    "No one's home.",
    "Everyone's out at the moment.",
  ].map(cstr);
  G.nobody_index = 0;
  G.StreetBattle = 0;      // the ant battle was on Main Street
  G.LabBattleWon = 0;      // a won battle at the Lab: skip Dr. Wells
  G.FlightTaken = 0;       // the flight game was played (cleared at midnight)

  /*
   * $01F44: the scene numbered id in the loaded section, or 0 (also for
   * a negative id).
   */
  function FindScene(id){   /* @sync */
    let scene;

    if (id < 0)
      return 0;
    scene = G.FirstScene;
    while (scene) {
      if (scene.sceneNum == id)
        return scene;
      scene = scene.nextScene;
    }
    return 0;
  }

  /* $01F84: 1 if s holds a character above a space. */
  function has_text(s){
    let c;
    while ((c = s8(pchar(s)))) {
      s = padd(s, 1);
      if (c > 0x20)
        return 1;
    }
    return 0;
  }

  /*
   * $01FAA: a dialogue branch: the speaker's portrait (and the scene's
   * cast), then the text TALK_LINES lines a page, the "<name>Mouth"
   * strip moving one frame per character, each page held until a click.
   */
  async function DoDilog(disp, speaker, text, scene){
    let mouth;
    let portrait;
    let frames;
    let pages;
    const strip = cbuf(20);
    let actor;

    await C.WaitRelease();
    if (pchar(text) == KEY_JINGLE) {
      text = padd(text, 1);       // (sic) *text++
      // "COMJINGLE" is passed where a struct DScore * is expected:
      // LoadSong returns at once if a song is loaded (the place's music,
      // which PlaySong(1) then restarts to play once); with none loaded
      // (Home Base inside, the radio at KBUG and the Pub) it stops all
      // sound and takes the bytes "COMJ" as scoreName (a wild pointer,
      // $4F4D4A on the 24-bit bus): the open fails, PlayScore(0) only
      // stops the score, and tb_Score keeps the last score's address.
      await C.PlayNewSong(S_COMJINGLE, 1);
      // TST.W 6(A0): the high word of tb_Score (D_23C5E->+6). Never
      // changed by show_frame; 0 only if that score sits below $10000
      // (plausible on a 512K A500 once PlayGame has freed the Workbench
      // planes in low chip RAM; never with slow RAM at $C00000, where the
      // loop would not end). desert.dat has 5 such lines: 3-21A (L),
      // 5-7A (F1), 13-29A (PA, the Pub), *26 scenes 11 and 12 (DWL).
      {
        // tb_Score: the score address as the music driver (lead) reports it
        const hi = () => (G.SonixBase.tb_Score >>> 16) & 0xFFFF;   // re-read each time
        while (hi())
          await C.show_frame(disp);
      }
    }
    G.LeftMargin = TALK_LEFT;
    G.RightMargin = TALK_RIGHT;
    mouth = 0;
    G.talk_state = 0;
    if (await C.PersonRemovable(speaker))
      await C.ClearPeople(disp);
    portrait = await C.ShowPerson(speaker, disp);
    if (scene)
      await C.PlaceCast(scene, disp, speaker);
    await C.SlideTWin(disp, 1);
    await C.DonkeyBray(speaker);
    // let the door open first (scene.c sets the timer)
    while (G.DoorWait) {
      await C.show_frame(disp);
      G.DoorWait--;
    }
    if (portrait) {
      // wait for the portrait's entrance to reach its pause
      actor = await C.FindDLE(disp.HeadDLE, portrait, 0);
      await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
      while (actor.Timer > 1)
        await C.show_frame(disp);
    }
    pages = await C.SplitPages(text, TALK_LINES);
    while (pages--) {
      G.talk_active = 1;
      frames = os.strlen(text);
      if (has_text(text)) {
        os.sprintf(strip, S_MOUTH_FMT, speaker);
        mouth = await C.FindStrip(strip);
        G.text_top = TALK_BOTTOM - await C.ParaHeight(text);
        // into both screens of the double buffer
        await C.ScreenPrint(text, HIGHLIGHT);
        await C.show_frame(disp);
        await C.ScreenPrint(text, HIGHLIGHT);
        G.CmdDLE = disp;
        if (mouth)
          await C.Command(CM_DRAW, mouth, 0, G.CastXOff << 16,
                          G.CastYOff << 16, MOUTH_DEPTH);
        // talk; the fire button cuts the animation short
        while (frames) {
          frames--;
          await C.show_frame(disp);
          if (G.FireDown)
            frames = 0;
        }
        G.CmdDLE = disp;
        await C.Command(CM_UNDRAW, mouth, 0);
        await C.AnimateUntilClick(disp);
        G.text_top = NO_TALK_TOP;
      }
      if (pages)
        text = await C.NextPage(text);
    }
    G.LeftMargin = TEXT_LEFT;
    G.RightMargin = TEXT_RIGHT;
    await C.FreeDonkey();
  }

  /*
   * $02218: a thought branch: narration in the menu box, THOUGHT_LINES
   * lines a page, each page held until a click. Skipped once if
   * intro_skip is set.
   */
  async function DoThought(disp, text){
    let pages;

    if (G.intro_skip) {
      G.intro_skip = 0;
      return;
    }
    G.talk_state = 0;
    pages = await C.SplitPages(text, THOUGHT_LINES);
    await C.SlideTWin(disp, -1);
    while (pages--) {
      if (has_text(text)) {
        E.gfx.charging = false;
        while (!G.FireDown) {
          G.text_y = MENU_TOP;
          await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
          await C.PrintPara(text, NORMAL);
          E.clock.spend(NARRATION_PASS_COST);
          await C.FlipAniDisplay();
        }
        E.gfx.charging = true;
        await C.WaitRelease();
      }
      if (pages)
        text = await C.NextPage(text);
    }
  }

  /*
   * $022BA: play scene id: its people, any wake-up message, each branch
   * (skipped when its ParseEvents condition fails), then its menu.
   * Returns DoMenu's result, or -1 if there is no scene id.
   */
  async function DoScene(id, disp){
    let scene;
    let branch;
    let dilog;
    let thought;
    let unused;
    let count;
    let text;

    await C.SetUpPeople(disp, id);
    await C.WakeUp(disp);
    scene = FindScene(id);
    if (scene) {
      if (G.JustWoke) {
        G.JustWoke = 0;
        if (G.CurrMapLoc == LOC_HOME && G.InUniversalLoc)
          G.intro_skip = 1;
      }
      branch = scene.firstBranch;
      count = scene.numBranches;
      while (count--) {
        await C.WaitRelease();
        if (branch.branchType == DILOG) {
          dilog = branch.branchPtr;
          if ((text = await C.ParseEvents(dilog.speakText)))
            await DoDilog(disp, dilog.speaker, text, scene);
          branch = dilog.nextBranch;
        } else {
          thought = branch.branchPtr;
          if ((text = await C.ParseEvents(thought.text)))
            await DoThought(disp, text);
          branch = thought.nextBranch;
        }
      }
      return await DoMenu(scene.menu, disp);
    }
    return -1;
  }

  /*
   * $023D8: if desert.dat has a universal location named after the
   * current location's number (1-based), make it the pending section.
   */
  async function StartUniversalLoc(){
    const name = cbuf(6);

    os.sprintf(name, S_PCT_D, u16(G.CurrMapLoc + 1));
    if ((G.section_index = await C.FindULoc(name)) >= 0)
      G.UniversalFlag = 1;
  }

  /* $02414: map.c: no scene here: the next "nobody here" message. */
  async function NobodyHere(disp){
    await C.MapMessage(G.nobody_msgs[G.nobody_index], disp);
    G.nobody_index++;
    if (G.nobody_index > 3)
      G.nobody_index = 0;
  }

  // LookMenu's choices; 0..3 is also the offset from LOC_MAIN_NORTH
  G.look_names = [
    'Look North',
    'Look South',
    'Look West',
    'Look East',
    'Go to Map',
  ].map(cstr);

  /*
   * $0247A: run a menu: draw its choices under the picture, move the
   * selection with the stick, return the chosen bInfo.branchNum when the
   * button is pressed (a one-choice menu is taken at once). Sets
   * menu_choice, menu_action, and for jumps CurrMapLoc, AutoLoc,
   * UniversalFlag, section_index. See locmenu.c for the details.
   */
  async function DoMenu(menu, disp){
    let i;
    let count;
    let sel;
    let pen;
    let unused;
    let visible;            // counted, never read
    let dir;
    const branch = new Array(MAX_ITEMS).fill(0);
    const dest = new Array(MAX_ITEMS).fill(0);
    const event = new Array(MAX_ITEMS).fill(0);
    const uloc = new Array(MAX_ITEMS).fill(0);
    const action = new Array(MAX_ITEMS).fill(0);
    let item;
    let label;
    let running;
    let LocBlink;
    let interactive;
    let add_sleep;
    const empty = new Array(MAX_ITEMS).fill(0);
    let first;
    let add_sitmap;

    G.ElapseDays = 0;
    await C.WaitRelease();
    G.UniversalFlag = 0;
    G.AutoLoc = 0;
    G.cur_menu = menu;
    G.menu_choice = 0;
    sel = 0;
    G.menu_action = NO_ACTION;
    first = 1;
    running = 1;
    LocBlink = 0;
    interactive = 1;
    count = menu.numresp;
    add_sleep = 0;
    add_sitmap = 0;
    // Sleep at Home Base, the Situation Map at the Police in the war
    if (G.CurrMapLoc == LOC_HOME && count > 1 &&
        G.CurrBackGround != BACK_CRASH_SITE) {
      count++;
      add_sleep = 1;
    }
    if (G.CurrMapLoc == LOC_POLICE && await C.CheckEvent(EV_ANT_WAR)) {
      count++;
      add_sitmap = 1;
    }
    if (count == 1)
      interactive = 0;
    else {
      await C.SlideTWin(disp, -1);
      G.talk_state = 0;
    }
    E.gfx.charging = false;
    while (running) {
      item = menu.firstItem;
      G.text_y = MENU_TOP;
      await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
      visible = count;
      for (i = 0; i < count; i++) {
        branch[i] = item.bInfo.branchNum;
        uloc[i] = item.bInfo.day;
        dest[i] = item.bInfo.loc;
        event[i] = item.eventToSet;
        action[i] = NO_ACTION;
        if (i == sel)
          pen = HIGHLIGHT;
        else
          pen = NORMAL;
        empty[i] = 0;
        label = item.text;
        // (&& before ||: with the Situation Map every choice loses its
        // branch and event, not only the added one)
        if (add_sleep && i >= count - 1 || add_sitmap) {
          branch[i] = NO_BRANCH;
          event[i] = EV_NONE;
          if (count - 1 == i) {
            if (add_sleep) {
              label = S_SLEEP;
              action[i] = SLEEPER;
            } else {
              label = S_SITMAP;
              action[i] = SITMAP;
            }
          }
        }
        switch (pchar(label)) {
        case KEY_GOMAP:
          await C.PrintPara(S_GOTOMAP, pen);
          action[i] = GOMAP;
          break;
        case KEY_PHONECALL:
          await C.PrintPara(S_CALL, pen);
          action[i] = PHONECALL;
          branch[i] = NO_BRANCH;
          break;
        case KEY_ANSWERDOOR:
          // blinks, and is selected when the menu opens
          if (LocBlink || pen)
            pen = HIGHLIGHT;
          else
            pen = NORMAL;
          LocBlink ^= 1;
          await C.PrintPara(S_DOOR, pen);
          action[i] = ANSWERDOOR;
          branch[i] = NO_BRANCH;
          if (first)
            sel = i;
          break;
        case KEY_ELAPSETIME:
          // "/2Accept Treatment": the digit is the days
          label = padd(label, 1);
          G.ElapseDays = u16(s8(pchar(label)) - 0x30);
          label = padd(label, 1);
          await C.PrintPara(label, pen);
          action[i] = ELAPSETIME;
          break;
        case KEY_KNIFEFIGHT:
          await C.PrintPara(S_FIGHT, pen);
          action[i] = KNIFEFIGHT;
          G.FightEvent = event[i];
          break;
        case KEY_ESCAPEGAME:
          await C.PrintPara(S_ESCAPE, pen);
          action[i] = ESCAPEGAME;
          break;
        case KEY_FLIGHTGAME:
          await C.PrintPara(S_FLIGHT, pen);
          action[i] = FLIGHTGAME;
          break;
        case KEY_FIREGAME:
          await C.PrintPara(S_FIREGAME, pen);
          action[i] = FIREGAME;
          break;
        case KEY_BIGANTGAME:
          await C.PrintPara(S_FIGHT, pen);
          action[i] = BIGANTGAME;
          break;
        case KEY_BLINK:
          if (LocBlink || pen)
            pen = HIGHLIGHT;
          else
            pen = NORMAL;
          LocBlink ^= 1;
          label = padd(label, 1);
          await C.PrintPara(label, pen);
          if (first)
            sel = i;
          break;
        case KEY_HOMEMENU:
          label = padd(label, 1);
          await C.PrintPara(label, pen);
          action[i] = HOMEMENU;
          break;
        case 0:
          // no label: a hidden slot the cursor skips
          visible--;
          empty[i] = 1;
          break;
        case KEY_IF:
          // "^ +243 Make a Plaster Cast": shown only if the condition holds
          if (!(label = await C.ParseEvents(label))) {
            visible--;
            empty[i] = 1;
            branch[i] = NO_BRANCH;
            break;
          }
          action[i] = USERESOURCE;
          // and print what follows the condition (falls through)
        default:
          await C.PrintPara(label, pen);
          break;
        }
        // at the end of the list item stays on the last record
        if (item.nextItem)
          item = item.nextItem;
      }
      first = 0;
      E.clock.spend(MENU_PASS_COST);
      E.input?.declare?.('menu', {sel, count, empty});   // port: the mouse (runtime/mouse/menu.js)
      if (interactive)
        await C.FlipAniDisplay();
      if (G.FireDown || !interactive) {
        E.gfx.charging = true;
        await C.WaitRelease();
        G.menu_choice = sel;
        G.menu_action = action[sel];
        // resource flag 240+n becomes "item n carried", 235+n
        if (G.menu_action == USERESOURCE && G.ResEvent)
          await C.SetEvent(G.ResEvent - (STARTRESFLAG - EV_CARRIED));
        if (branch[sel] == GOTO_LOC) {
          G.CurrMapLoc = dest[sel];
          G.AutoLoc = 1;
        }
        if (branch[sel] == GOTO_ULOC) {
          G.CurrMapLoc = dest[sel];
          G.UniversalFlag = 1;
          G.section_index = uloc[sel];
          G.AutoLoc = 1;
        }
        await C.SetEvent(event[sel]);
        return branch[sel];
      }
      // move, stepping over empty choices (down when the stick is centred)
      dir = G.JoyY;
      sel += G.JoyY;
      while (empty[sel]) {
        if (!dir)
          dir = 1;
        sel += dir;
      }
      if (sel < 0)
        sel = 0;
      if (sel >= count)
        sel = count - 1;
    }
  }

  /*
   * $02B7C: Main Street's look menu: the other three directions or the
   * map. A direction sets CurrMapLoc and AutoLoc. Always returns -1.
   */
  async function LookMenu(disp){
    let running;
    let sel;
    let pen;
    let i;
    let here;
    let dir;

    G.AutoLoc = 0;
    sel = 0;
    running = 1;
    await C.WaitRelease();
    await C.SlideTWin(disp, -1);
    here = G.CurrMapLoc - LOC_MAIN_NORTH;
    E.gfx.charging = false;
    while (running) {
      dir = G.JoyY;
      sel += dir;
      if (sel < 0)
        sel = 0;
      if (sel > LOOK_MAP)
        sel = LOOK_MAP;
      if (sel == here) {
        if (!here)
          sel++;
        else
          sel += dir;
      }
      G.text_y = MENU_TOP;
      await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
      for (i = 0; i < LOOK_ITEMS; i++) {
        if (i == sel)
          pen = HIGHLIGHT;
        else
          pen = NORMAL;
        if (here != i)
          await C.PrintPara(G.look_names[i], pen);
      }
      E.clock.spend(MENU_PASS_COST);
      E.input?.declare?.('menu', {sel, count: LOOK_ITEMS, skip: here});   // port: the mouse
      await C.FlipAniDisplay();
      if (G.FireDown) {
        E.gfx.charging = true;
        await C.WaitRelease();
        if (sel != LOOK_MAP) {
          G.AutoLoc = 1;
          G.CurrMapLoc = sel + LOC_MAIN_NORTH;
        }
        return -1;
      }
    }
  }

  /*
   * $02C92 (Level 9: SetHospital): set flag (the reason) and go to the
   * Hospital's universal location "30".
   */
  async function SetHospital(flag){
    await C.SetEvent(flag);
    G.section_index = await C.FindULoc(S_30);
    G.AutoLoc = 1;
    G.UniversalFlag = 1;
    G.CurrMapLoc = LOC_HOSPITAL;
  }

  // Level 9: BattleDone: a won ant battle at Mine 1, Mine 2 or the Ore Plant
  G.BattleDone = 0;

  /*
   * $02CC8: carry out menu_action, the action of the choice DoMenu just
   * returned. result: DoMenu's result; again: run the menu again after
   * an action that comes back (phone, sleep, situation map). Returns -1
   * when the scene is over, else the next scene. See locmenu.c.
   */
  async function DoMenuAction(disp, result, again){
    let loop;

    loop = 1;
    while (loop) {
      switch (G.menu_action) {
      case GOMAP:
        await C.SlideTWin(disp, 1);
        return -1;
      case ANSWERDOOR:
        await C.SlideTWin(disp, 1);
        return -1;
      case PHONECALL:
        await C.SlideTWin(disp, 1);
        await C.PhoneCall(disp);
        break;
      case SLEEPER:
        await C.Sleeper(disp);
        await C.FadeInView(disp);
        if (G.DayOver)
          return -1;
        if (await C.OutOfHours(G.SceneStartHour, G.SceneEndHour) ||
            G.SceneStartHour < MORNING && G.DHour >= MORNING) {
          G.RestartScenes = 1;
          if (G.InUniversalLoc) {
            await C.FreeLocation();
            await C.CheckRead(S_DESERT2, S_DESERTDAT, 1);
            await C.LoadLocation(S_DESERTDAT,
                                 G.LocTable[G.DDay][G.CurrMapLoc].fileOffset);
          }
          return -1;
        }
        await C.WakeUp(disp);
        break;
      case SITMAP:
        await C.SlideTWin(disp, 1);
        await C.SitMap();
        await C.ShowBackGround(disp, result);
        G.CmdDLE = disp;
        await C.Command(CM_PALETTE, G.BackBrush, 0);
        await C.UpdateDrawList(disp.HeadDLE, 0, 0, 0);
        await C.SetDayCMap();
        break;
      case HOMEMENU:
        await HomeMenu(disp, 0);
        return -1;
      case KNIFEFIGHT:
        await C.SlideTWin(disp, 1);
        await C.FreeAllBrushes();
        await C.UnloadSong();
        await C.KnifeFight();
        if (G.ShowdownFight) {
          G.ShowdownFight = 0;
          if (G.Success) {
            G.IceBeaten = 1;
            G.AutoLoc = 0;
          } else
            await SetHospital(EV_HOSP_KNIFE);
        } else {
          if (G.Success) {
            if (await C.CheckEvent(G.FightEvent))
              await C.SetEvent(G.FightEvent + 1);
          } else
            await C.SetEvent(EV_HOSP_KNIFE);
          G.AutoLoc = 1;
        }
        return -1;
      case FIREGAME:
        await C.SlideTWin(disp, 1);
        await C.FreeAllBrushes();
        await C.UnloadSong();
        await C.FireGame();
        if (!G.Success)
          await SetHospital(EV_HOSP_FIRE);
        return -1;
      case ESCAPEGAME:
        G.BattleDone = 0;
        await C.SlideTWin(disp, 1);
        await C.FadeOutScene(disp);
        await C.FreeAllBrushes();
        await C.UnloadSong();
        await C.HospGame();
        if (!G.Success) {
          // caught: ElapseDays days pass (0 unless set)
          await C.TimePenalty(u16(G.ElapseDays * MINS_PER_DAY));
          await C.Rest(u16(G.ElapseDays * HOURS_PER_DAY));
          G.DHour = 8;
          G.DayOver = 0;
          await SetHospital(EV_HOSP_ESCAPE);
        } else {
          G.AutoLoc = 0;
          G.UniversalFlag = 0;
        }
        if (!G.last_day)
          G.last_day = G.DDay;
        return -1;
      case FLIGHTGAME:
        await C.SlideTWin(disp, 1);
        await C.FadeOutScene(disp);
        await C.FreeAllBrushes();
        await C.UnloadSong();
        await C.WGame(WAR_FLIGHT);
        await C.SetEvent(EV_FLEW);
        G.FlightTaken = 1;
        return -1;
      case BIGANTGAME:
        if (G.CurrMapLoc != LOC_HOME && !await C.AntsAtLoc(G.CurrMapLoc))
          return -1;
        await C.SlideTWin(disp, 1);
        if (G.NewPeople)
          await C.AntAttack(disp);
        await C.FreeAllBrushes();
        await C.UnloadSong();
        if (G.DDay < 5 && G.CurrMapLoc != LOC_MINE_TUNNEL ||
            G.DDay == 13 && G.CurrMapLoc == LOC_SW_VOLCANO) {
          G.AntWalkedAway = 0;
          await C.FadeOutScene(disp);
        } else {
          await C.BigAntGame();
          await C.FreeAllBrushes();
          if (G.last_day < 0)
            G.last_day = 0;
          await C.SetEvent(EV_SAW_GIANT_ANT);
          await C.FadeOutScene(disp);
          if (!G.Success) {
            await SetHospital(EV_NONE);
            return -1;
          }
        }
        // on June 12th (DDay 3) the tunnel leads on to Mine 2
        if (G.CurrMapLoc == LOC_MINE_TUNNEL && G.DDay == 3) {
          G.AutoLoc = 1;
          G.CurrMapLoc = LOC_MINE_2;
        }
        if (!G.AntWalkedAway && G.CurrMapLoc != LOC_MINE_TUNNEL) {
          G.BattleDone = 0;
          await C.WGame(WAR_ANTS);
          if (G.CurrMapLoc > LOC_MAIN_NORTH - 1 &&
              G.CurrMapLoc < LOC_MAIN_EAST + 1)
            G.StreetBattle = 1;
          else
            G.StreetBattle = 0;
          if (G.Success) {
            if (G.CurrMapLoc == LOC_ORE_PLANT ||
                G.CurrMapLoc < LOC_MINE_2 + 1)
              await C.SetEvent(EV_MINES_WON);
            if (G.CurrMapLoc == LOC_LAB)
              G.LabBattleWon = 1;
            if (G.CurrMapLoc == LOC_STUD_FARM && G.DDay == 6)
              await C.SetEvent(EV_WELLS_SAVED);
            if (G.CurrMapLoc == LOC_SW_VOLCANO && G.DDay == 6)
              await C.SetEvent(EV_ELMER_SAVED);
            if (G.CurrMapLoc == LOC_SW_VOLCANO && G.DDay == 4)
              await C.SetEvent(EV_IDA_SAVED);
            if (G.CurrMapLoc == LOC_ARMORY && G.DDay == 5) {
              await C.SetEvent(EV_ARMORY_WON);
              await C.ClearEvent(EV_ARMORY_WARNED);
            }
            if (G.CurrMapLoc < LOC_MINE_2 + 1 ||
                G.CurrMapLoc == LOC_ORE_PLANT)
              G.BattleDone = 1;
            else {
              G.UniversalFlag = 0;
              G.AutoLoc = 0;
            }
          } else {
            if (G.CurrMapLoc == LOC_ARMORY && G.DDay == 5) {
              await C.SetEvent(EV_ARMORY_DEFEAT);
              await C.ClearEvent(EV_ARMORY_WARNED);
            }
            await SetHospital(EV_NONE);
          }
        }
        return -1;
      case ELAPSETIME:
        // the choice's digit: that many days pass
        G.WokeUp = 1;
        await C.TimePenalty(u16(G.ElapseDays * MINS_PER_DAY));
        await C.Rest(u16(G.ElapseDays * HOURS_PER_DAY));
        G.DHour = 8;
        G.DayOver = 0;
        if (!G.last_day)
          G.last_day = G.DDay;
        // and on to the scene the choice leads to (falls through)
      default:
        if (!result)
          return -1;
        return result;
      }
      // back after a phone call, sleep or the situation map
      if (G.DayOver)
        return -1;
      if (again)
        result = await DoMenu(G.cur_menu, disp);
      loop = again;
    }
    return result;
  }

  /*
   * $03264: the home menu: "Go to Map", "Make a Call" and, with_door,
   * a blinking "Answer the Door". Returns 1 if the door was answered.
   * The menu is built "on the stack" (bInfo and the door's eventToSet
   * uninitialised in the original; 0 here).
   */
  async function HomeMenu(disp, with_door){
    const bi = () => ({branchNum: 0, day: 0, loc: 0, scen: 0});
    const menu = {pad: 0, numresp: 0, firstItem: 0};
    const map = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    const call = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    const door = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    let r;

    map.text = S_BAR;
    map.eventToSet = EV_NONE;
    map.nextItem = call;
    call.text = S_TILDE;
    call.eventToSet = EV_NONE;
    if (with_door) {
      call.nextItem = door;
      door.text = S_EQ;
      door.nextItem = 0;
      menu.numresp = 3;
    } else {
      call.nextItem = 0;
      menu.numresp = 2;
    }
    menu.firstItem = map;
    r = 1;
    while (r > 0) {
      await DoMenu(menu, disp);
      r = await DoMenuAction(disp, 1, 0);
      if (G.DayOver)
        r = 0;
    }
    if (G.menu_action == ANSWERDOOR)
      return 1;
    return 0;
  }

  return { FindScene, DoDilog, DoThought, DoScene, StartUniversalLoc, NobodyHere,
           DoMenu, LookMenu, SetHospital, DoMenuAction, HomeMenu };
});
