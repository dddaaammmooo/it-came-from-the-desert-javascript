// src/vars.js - port of src/c/vars.c: the program's uninitialised globals
// ("commons"), DATA/BSS $2686C-$2D545, in address order.
//
// vars.c holds no code and no initialised data: it defines all 834
// commons, in the order ln laid them out. Here each one becomes G.<name>,
// with its zero value:
//   int/short/long/char ...      0
//   any pointer                  0 (NULL is 0 throughout the port)
//   numeric arrays               typed arrays of the declared element type
//                                (int/short: Int16Array, unsigned: Uint16Array,
//                                long: Int32Array); [n][m] arrays are n
//                                subarray views of one n*m buffer, so they
//                                stay contiguous as in C
//   char / unsigned char arrays  charArray(n) (Int8Array / Uint8Array that
//                                is also a byte pointer: .buf, .off), so both
//                                G.Events[i] and os.strcpy(G.BackName, ..),
//                                jstr(G.VolumeName), pchar(..) work; [n][m]:
//                                charArray2, rows of one buffer. Plain JS
//                                memory, nothing in any emulated RAM
//   struct X                     a JS object with X's field names (zeroed)
//   arrays of pointers/structs   JS arrays
// Wider typed arrays are NOT byte pointers (their bytes are little-endian);
// code that reads one as bytes must convert.
//
// Several units (game.c's DATA block, lz.c, archive.c ...) also define
// some of these; the units' own initial values are set in their factories.
// VARS_LAYOUT at the end lists every variable with its original address
// and C type, which wsave.js needs for the saved block (flags_start up to
// flags_end); VARS_STRUCTS the field lists of the structures used by value.
//
// The comments are vars.c's own, kept per variable; see vars.c for the
// long notes. No @sync functions (no functions at all). Deviations: none
// in content; the addresses are no longer real (layout is in VARS_LAYOUT).
import { G, defineUnit } from "../runtime/core.js";

defineUnit('vars', () => {
  // C char arrays: indexable (a[i], Int8Array or Uint8Array) and C string
  // pointers at once (.buf/.off, so jstr, pchar, padd and os/clib take them)
  function charArray(n, unsigned = false){
    const a = unsigned ? new Uint8Array(n) : new Int8Array(n);
    a.buf = new Uint8Array(a.buffer); a.off = 0;
    return a;
  }
  function charArray2(n, m, unsigned = false){
    const ab = new ArrayBuffer(n * m), whole = new Uint8Array(ab), T = unsigned ? Uint8Array : Int8Array;
    return Array.from({length: n}, (_, i) => { const r = new T(ab, i * m, m); r.buf = whole; r.off = i * m; return r; });
  }
  // zero values of the structures declared by value (fields as in vars.c)
  const DesertLoc = () => ({fileOffset: 0, visitFlag: 0, uVisitFlag: 0, scenario: 0, evidence: 0});
  const BranchInfo = () => ({branchNum: 0, day: 0, loc: 0, scen: 0});
  const AniObject = () => ({x: 0, y: 0, oldx: 0, oldy: 0, dx: 0, dy: 0, wait: 0, currframe: 0, framecnt: 0, dir: 0, oldir: 0, framedir: 0, follow: 0, active: 0, collide: 0, onScreen: 0});
  const TextAttr = () => ({ta_Name: 0, ta_YSize: 0, ta_Style: 0, ta_Flags: 0});
  const Node = () => ({ln_Succ: 0, ln_Pred: 0, ln_Type: 0, ln_Pri: 0, ln_Name: 0});
  const Interrupt = () => ({is_Node: Node(), is_Data: 0, is_Code: 0});
  const Coords = () => ({x: 0, y: 0});
  const RastPort = () => ({Layer: 0, BitMap: 0, AreaPtrn: 0, TmpRas: 0, AreaInfo: 0, GelsInfo: 0, Mask: 0, FgPen: 0, BgPen: 0, AOlPen: 0, DrawMode: 0, AreaPtSz: 0, linpatcnt: 0, dummy: 0, Flags: 0, LinePtrn: 0, cp_x: 0, cp_y: 0, minterms: charArray(8, true), PenWidth: 0, PenHeight: 0, Font: 0, AlgoStyle: 0, TxFlags: 0, TxHeight: 0, TxWidth: 0, TxBaseline: 0, TxSpacing: 0, RP_User: 0, longreserved: new Uint32Array(2), wordreserved: new Uint16Array(7), reserved: charArray(8, true)});
  const DateStamp = () => ({ds_Days: 0, ds_Minute: 0, ds_Tick: 0});
  const BitMap = () => ({BytesPerRow: 0, Rows: 0, Flags: 0, Depth: 0, pad: 0, Planes: new Array(8).fill(0)});
  const AreaInfo = () => ({VctrTbl: 0, VctrPtr: 0, FlagTbl: 0, FlagPtr: 0, Count: 0, MaxCount: 0, FirstX: 0, FirstY: 0});
  const TmpRas = () => ({RasPtr: 0, Size: 0});
  const CRange = () => ({count: 0, rate: 0, flags: 0, low: 0, high: 0});
  const SmashHeader = () => ({body_size: 0, w: 0, h: 0, grabx: 0, graby: 0, depth: 0, masking: 0, transparentColor: 0, SrcDstMap: 0, flags: 0});
  const carray2 = (T, n, m) => { const b = new T(n * m); return Array.from({length: n}, (_, i) => b.subarray(i * m, (i + 1) * m)); };

  G.flags_start = 0;  /* D_2686C: first byte of the saved block (address only) */

  /* clock.c: the game clock */
  /*
   * The clock runs from a vertical-blank server: every TicksPerMinute frames
   * it advances the game minute. Since an interrupt server does not run with
   * the program's A4, clock.c saves A4 in A4Holder and passes it in is_Data.
   */
  G.Hour12 = 0;  /* D_26870: DHour on a 12-hour dial */
  G.AmPm = 0;  /* D_26872: "a.m." or "p.m." */
  G.ClockVBI = 0;  /* D_26876: the ClockVBI server */
  G.A4Holder = 0;  /* D_2687A: the program's A4, for the clock interrupt */
  G.TicksPerMinute = 0;  /* D_2687E: frames per game minute */
  G.TickCount = 0;  /* D_26880: frames this minute */
  G.DayOver = 0;  /* D_26882: the day is over: go to sleep */
  G.LeftMouseButt = 0;  /* D_26884: left mouse button is down */

  /* game.c */
  G.MapActive = 0;  /* D_26886: 0 = leave the map loop and save */
  G.SoundOn = 0;  /* D_26888: set at start, never read */
  G.unused_2688A = 0;  /* D_2688A */

  /* opening.c */
  G.SpinTicks = 0;  /* D_2688E: length of a busy-wait; never set */

  /* joy.c: the joystick as the shell reads it */
  G.JoyX = 0;  /* D_26892: -1/0/+1, left/right */
  G.JoyY = 0;  /* D_26894: -1/0/+1, up/down */
  G.FireDown = 0;  /* D_26896: fire held down */
  G.FirePressed = 0;  /* D_26898: fire went down (latched) */

  /* flags.c: story flags */
  G.Events = charArray(256);  /* D_2689A: event flags (SetEvent, CheckEvent) */
  G.ResEvent = 0;  /* D_2699A: last resource flag (240-243) met in a test */
  G.RandomEventDone = 0;  /* D_2699C: the day-8 random event has fired */

  /* locmenu.c */
  G.talk_state = 0;  /* D_2699E: set as a visit starts, cleared by a */
          /* scene's talk (evidence.c tests it) */

  /* script.c: running a location's scenes */
  G.RepeatScene = 0;  /* D_269A0: an ALWAYS_EVENT was met: run the scene again */
  G.RestartScenes = 0;  /* D_269A2: keep running RunScenes' loop */
  G.InUniversalLoc = 0;  /* D_269A4: the scene came from a universal location */
  G.SceneStartHour = 0;  /* D_269A6: first hour of the current scene */
  G.SceneEndHour = 0;  /* D_269A8: end hour of the current scene */
  G.Exclusives = new Int16Array(20);  /* D_269AA: [NUMEXCLUSIVES] excluded scenes */

  /* locmenu.c: the location menu */
  G.cur_menu = 0;  /* D_269D2: the menu being shown */
  G.menu_action = 0;  /* D_269D6: action of the chosen item (PHONECALL ..) */
  G.FightEvent = 0;  /* D_269D8: event set by the KNIFEFIGHT choice */
  G.menu_choice = 0;  /* D_269DA: index of the chosen item */
  G.ElapseDays = 0;  /* D_269DC: days an ELAPSETIME choice skips */

  /* dbload.c: the scene database */
  G.FileBuffer = 0;  /* D_269DE: next byte to read */
  G.FBuffEnd = 0;  /* D_269E2: end of the file in memory */
  G.LocTable = Array.from({length: 15}, () => Array.from({length: 39}, () => DesertLoc()));  /* D_269E6: [NUMDAYS][NUMLOCS]: [DDay][CurrMapLoc] */
  G.LocCount = 0;  /* D_289E4: records in the file */
  G.UnivLocs = 0;  /* D_289E6: the "*" (universal location) records */
  G.FileOff = 0;  /* D_289EA: file offset of FileBuffer */
  G.ReadUnivLocs = 0;  /* D_289EE: build UnivLocs too */
  G.NumScenes = 0;  /* D_289F0: DESERT.H DLocation of the record: its scenes, */
  G.FirstScene = 0;  /* D_289F2: the first of them, */
  G.DefaultBInfo = BranchInfo();  /* D_289F6: and where it leads by default */
  G.LocFileOff = 0;  /* D_289FA: file offset of the record; 0: none */

  /* evidence.c */
  G.WellsVisits = 0;  /* D_289FE: visits to the Wells */
  G.EvidenceGiven = new Int16Array(16);  /* D_28A00: items handed in, by DDay */
  G.EvidenceSeen = new Int16Array(5);  /* D_28A20: findings told, by item */
  G.AntInfoChoice = 0;  /* D_28A2A: "Want ant info?" choice in the Wells menu */
  G.NextAntInfo = 0;  /* D_28A2C: next ant-info scene, 13..16 (17: none left) */

  /* map.c: the town map */
  G.LBoxBrush = 0;  /* D_28A2E: "LBOX" location box */
  G.LocBrush = 0;  /* D_28A32: "LOC x" name brush */
  G.MapBrush = 0;  /* D_28A36: "MMAP" the map itself */
  G.CurrMapLoc = 0;  /* D_28A3A: the player's location (index into the places) */
  G.MapFirst = 0;  /* D_28A3C: set up on the next frame */
  G.MapResult = 0;  /* D_28A3E: MapTick's result */
  G.LBoxY = 0;  /* D_28A40: y of the location box */
  G.MapTarget = 0;  /* D_28A42: location under the arrow */
  G.TravelTime = 0;  /* D_28A44: minutes to drive there */
  G.LocBlink = 0;  /* D_28A46: blink counter of the location frame */
  G.CursorMaxY = 0;  /* D_28A48: the arrow's lowest y */
  G.LBoxHomeY = 0;  /* D_28A4A: home y of the location box */
  G.MapX = 0;  /* D_28A4C: scroll position of the map */
  G.MapY = 0;  /* D_28A50 */
  G.CursorX = 0;  /* D_28A54: the arrow's position on screen */
  G.CursorY = 0;  /* D_28A58 */
  G.MapMinY = 0;  /* D_28A5C: lowest scroll y */
  G.WokeUp = 0;  /* D_28A60: the player has just slept: show the wake-up text */
  G.MapMusicPending = 0;  /* D_28A62: start the map music on the next map */
  G.unused_28A64 = charArray(20);  /* D_28A64 */

  /* songsel.c: music */
  G.MusicOff = 0;  /* D_28A78: PlaySong plays nothing (never set) */
  G.MusicVolume = 0;  /* D_28A7A: Sonix volume for the next song */

  /* map.c (also sleep.c) */
  G.DayCMap = new Uint16Array(32);  /* D_28A7C: the scene's undimmed palette, shaded per hour */

  /* phone.c: phone calls */
  G.PhoneSize = 0;  /* D_28ABC: bytes of PHONE.DAT */
  G.PhoneText = 0;  /* D_28AC0: PHONE.DAT in memory */
  G.FromHour = 0;  /* D_28AC4: "@from/to" hours of a call */
  G.ToHour = 0;  /* D_28AC6 */
  G.NextHeard = 0;  /* D_28AC8: next free entry of CallsHeard */
  G.CallsHeard = new Int16Array(32);  /* D_28ACA: offsets of the calls heard today */

  /* items.c */
  G.NumEvidence = 0;  /* D_28B0A: items carried */

  /* game.c */
  G.night_flag = 0;  /* D_28B0C: cleared, never read */

  /* scene.c: backgrounds, doors and strips of a location */
  G.DoorWait = 0;  /* D_28B0E: frames the door gets before the speaker talks */
  G.CurrBackGround = 0;  /* D_28B10: backdrop now shown (BG_FORCE_REDRAW: none) */
  G.NewBackGround = 0;  /* D_28B12: the backdrop changed */
  G.InScene = 0;  /* D_28B14: a scene's movie is running */
  G.DoorOpen = 0;  /* D_28B16: the door is open */
  G.DoorAnswered = 0;  /* D_28B18: the knock was answered */
  G.BackBrush = 0;  /* D_28B1A: the backdrop picture */
  G.DoorBackBrush = 0;  /* D_28B1E: DBAK, behind the door */
  G.unused_28B22 = 0;  /* D_28B22 */
  G.BackStrip = 0;  /* D_28B26: a "!Bnn" movie */
  G.ForeStrip = 0;  /* D_28B2A: its "For" strip */
  G.DoorStrip = 0;  /* D_28B2E: DOOR or DOOR1 */
  G.BackDepth = 0;  /* D_28B32: depth of the backdrop picture */
  G.CastXOff = 0;  /* D_28B36: cast offset x */
  G.CastYOff = 0;  /* D_28B3A: cast offset y */
  G.BackName = charArray(6);  /* D_28B3E: "!Bnn", the backdrop's name */

  /* songsel.c: the donkey's bray */
  G.donkey_sound = 0;  /* D_28B44: the donkey sample, its length and period */
  G.donkey_length = 0;  /* D_28B48 */
  G.donkey_period = 0;  /* D_28B4C */

  /* sleep.c: sleep and fatigue */
  G.Fatigue = 0;  /* D_28B4E: +1 per game hour (Tire), -3 per hour */
          /* slept (Rest); over 24: Exhausted */
  G.SleepHours = 0;  /* D_28B50: hours of the last sleep */
  G.Exhausted = 0;  /* D_28B52: so tired the player collapses */
  G.JustWoke = 0;  /* D_28B54: the player has just woken */
  G.DreamState = 0;  /* D_28B56: 0 nightmare to come, 2 dreaming the ant, 1 done */

  /* map.c: the ant war on the map */
  G.AMenAtLoc = charArray2(39, 4);  /* D_28B58: [NUMLOCS][4]: ants at each place, by kind */
  G.destroyed = charArray(39);  /* D_28BF4: places the ants destroyed */
  G.ant_mode = 0;  /* D_28C1C: the map is the army deployment screen */
  G.ant_stock = new Int16Array(4);  /* D_28C1E: units of each kind left to post */
  G.ant_sel = 0;  /* D_28C26: the selected unit kind, or MENU_DONE */

  /* people.c: the cast of a scene */
  G.PeopleMoves = new Array(10).fill(0);  /* D_28C28: [SPKRSINSCENE] portraits: their MovE start strips, */
  G.PeopleNames = charArray2(10, 10);  /* D_28C50: their names; "" = free */
  G.NumPeople = 0;  /* D_28CB4: entries in use */
  G.CurrPerson = 0;  /* D_28CB6: last found or loaded */
  G.speaker = 0;  /* D_28CB8: the one talking, or -1 */
  G.PersonDX = 0;  /* D_28CBA: x shift of the next draw */
  G.NewPeople = 0;  /* D_28CBE: portraits newly loaded */
  G.GSDLoaded = 0;  /* D_28CC0: GSD loaded: keep it */
  G.SkipCast = 0;  /* D_28CC2: GDE shown alone */
  G.PlacingCast = 0;  /* D_28CC4: drawing the cast */
  G.SceneHasSpeaker = 0;  /* D_28CC6: the scene has dialogue */

  /* text.c: dialogue text */
  G.text_y = 0;  /* D_28CC8: y of the next line */
  G.LineLen = 0;  /* D_28CCA: characters that fit on the line */
  G.LastMessage = 0;  /* D_28CCE: text of the last message shown */
  G.text_width = 0;  /* D_28CD2: width of the line */

  /* the scrolling playfield (scrollvbi.c, wcopint.c, blitter.c, scrollmap.c) */
  /*
   * The war game, the nest maze and the hospital show a map built of tiles
   * that scrolls under the joystick. The screen is double buffered: one set
   * of bitplanes is shown while the next frame is drawn into the other, and
   * the vertical-blank code swaps them (FlipFlag) and sets the hardware's
   * fine scroll (0..15 pixels) through the copper list.
   */
  G.SXCount = 0;  /* D_28CD4: fine scroll, 0..15 */
  G.SYCount = 0;  /* D_28CD6: lines into the 10-line tile row */
  G.SYOff = 0;  /* D_28CD8: line offset of the bitplane pointers */
  G.SXSpeed = 0;  /* D_28CDC: scroll speed, pixels across */
  G.SYSpeed = 0;  /* D_28CDE: and lines down */
  G.FlipFlag = 0;  /* D_28CE0: swap the shown and drawn buffers at the next frame */
  G.OldJDir = 0;  /* D_28CE2: last joystick direction */
  G.unused_28CE4 = charArray(64);  /* D_28CE4 */
  G.ScrWidth = 0;  /* D_28D24: bytes per row of the screen */
  G.ScrHeight = 0;  /* D_28D26: rows of the screen */
  G.LOff = 0;  /* D_28D28: bytes cut off the left column */
  G.ROff = 0;  /* D_28D2A: bytes cut off the right column */
  G.UOff = 0;  /* D_28D2C: rows cut off the top tiles */
  G.DOff = 0;  /* D_28D2E: rows cut off the bottom tiles */
  G.BPCount = 0;  /* D_28D30: BlitBackTiles' plane counter */
  G.LOffA = 0;  /* D_28D32: source offset for LOff */
  G.UOffA = 0;  /* D_28D36: source offset for UOff */
  G.StartTile = 0;  /* D_28D3A: byte offset of the first tile in TMap */
  G.NTOff = 0;  /* D_28D3E: TMap bytes from one column to the next */

  /* wio.c: the war game's tile map */
  G.TileW = 0;  /* D_28D42: tile width in words */
  G.TileH = 0;  /* D_28D44: tile height in lines */
  G.TMapW = 0;  /* D_28D46: map width, in tiles */
  G.TMapH = 0;  /* D_28D48: map height, in tiles */
  G.STMapW = 0;  /* D_28D4A: bytes per row of the tile sheet */
  G.STMapH = 0;  /* D_28D4C: rows of tiles in the tile sheet */
  G.TMap = 0;  /* D_28D4E: the map's tile numbers, column by column */
  G.StartYPos = 0;  /* D_28D52: view origin on the map, in tile rows */
  G.StartXPos = 0;  /* D_28D54: and tile columns */
  G.STPlanes = new Array(5).fill(0);  /* D_28D56: the tile sheet's planes */
  G.TileOffs = 0;  /* D_28D6A: offset of each tile in the sheet */
  G.ObsDat = 0;  /* D_28D6E: obstacle type of each tile (obs.dat) */
  G.TOLen = 0;  /* D_28D72: bytes of TileOffs */
  G.ObsLen = 0;  /* D_28D76: bytes of ObsDat */

  /* the playfield's bitplanes (wscreene.c, wcopint.c, blitter.c) */
  G.SetTMFlag = 0;  /* D_28D7A: the main loop must redraw the tiles */
  G.DPlanes = new Array(5).fill(0);  /* D_28D7C: planes being shown */
  G.DPlanes1 = new Array(5).fill(0);  /* D_28D90: planes being drawn */
  G.BackPlanes = new Array(5).fill(0);  /* D_28DA4: the clean background blitter.c restores from */
  G.BckBckPlanes = new Array(5).fill(0);  /* D_28DB8: the allocated planes (freed through these) */

  /* maze.c */
  G.maze_order = new Int16Array(3);  /* D_28DCC: the nest's two levels, chosen per game */

  /* ants.c: the ant columns of the war game */
  G.Ants = Array.from({length: 100}, () => AniObject());  /* D_28DD2: [MAXANTS * MAXDESTS] */
  G.AntBMaps = new Array(32).fill(0);  /* D_2966A: the war game's ant shapes */
  G.DAntBMaps = new Array(8).fill(0);  /* D_296EA: dead-ant shapes */
  G.DeadAntX = new Int16Array(30);  /* D_2970A: dead ants left on the ground */
  G.DeadAntY = new Int16Array(30);  /* D_29746 */
  G.DeadAntFrame = charArray(30);  /* D_29782 */
  G.DeadAntCnt = 0;  /* D_297A0: dead ants on the ground */
  G.GetRecording = 0;  /* D_297A2: the plane brings back the ants' recording */

  /* samples.c */
  G.AntSample = 0;  /* D_297A4: the ants' sound: sample, period and length */
  G.AntPer = 0;  /* D_297A8 */
  G.AntSize = 0;  /* D_297AA */

  /* ants.c */
  G.MaxAnts = 0;  /* D_297AE: ants in play */
  G.NumAntDests = 0;  /* D_297B0: ant groups (destinations) in this battle */
  G.StartAnt = 0;  /* D_297B2: the current group: its first ant, */
  G.EndAnt = 0;  /* D_297B4: its last, */
  G.CloseAnt = 0;  /* D_297B6: the ant nearest the hero */
  G.CurrAntGroup = 0;  /* D_297B8: the group that moves even off screen */
  G.DriveEmOff = 0;  /* D_297BA: all ants run from the hero */
  G.AntLeaveWait = 0;  /* D_297BC: frames until the battle is won */
  G.AllAntsDead = 0;  /* D_297BE */
  G.AntsToDrive = 0;  /* D_297C0: ants still to be driven off */
  G.unused_297C2 = charArray(18);  /* D_297C2 */
  G.NestAnts = 0;  /* D_297D4: ants left in the nest */
  G.NestGroup = 0;  /* D_297D6: the nest's group */
  G.TotalAntsKilled = 0;  /* D_297D8 */

  /* dude.c: the hero in the war game */
  G.DudeFlag = 0;  /* D_297DA: the hero is on foot (DrawDude runs) */
  G.unused_297DC = 0;  /* D_297DC */
  G.DudeStranded = 0;  /* D_297DE: the hero is stranded in the desert */
  G.RealDudeX = 0;  /* D_297E0: the hero's position on the map */
  G.RealDudeY = 0;  /* D_297E2 */
  G.StartDudeX = 0;  /* D_297E4: his map position at the start of a walk */
  G.StartDudeY = 0;  /* D_297E6 */
  G.DudeOff = 0;  /* D_297E8: first frame of the current direction */
  G.DudeCnt = 0;  /* D_297EA: walk frame 0,1,2,3,2,1,0.. */
  G.DudeDir = 0;  /* D_297EC */
  G.DudeX = 0;  /* D_297EE: the hero's position on screen */
  G.DudeY = 0;  /* D_297F0 */
  G.ScrollDir = 0;  /* D_297F2: direction the view scrolls */
  G.TWPix = 0;  /* D_297F4: Level 9 DUDE.C, never used */
  G.DudeDlay = 0;  /* D_297F6: frames to the next walk frame */
  G.GXOff = 0;  /* D_297F8: step of the thrown weapon per frame */
  G.GYOff = 0;  /* D_297FA */
  G.ArmX = 0;  /* D_297FC: the thrown weapon: position, */
  G.ArmY = 0;  /* D_297FE */
  G.ArmCount = 0;  /* D_29800: frames of the throw (0: none), */
  G.ArmType = 0;  /* D_29802: GRENADE or dynamite */

  /* plane.c */
  G.Flights = 0;  /* D_29804: plane flights made (outcome.c) */

  /* car.c */
  G.chicken_count = 0;  /* D_29806: runs of chicken so far */

  /* dude.c */
  G.GrenadeCount = 0;  /* D_29808: grenades left */
  G.DynaCount = 0;  /* D_2980A: dynamite left */
  G.DudeBMaps = new Array(32).fill(0);  /* D_2980C: the hero's shapes */

  /* car.c: the showdown with Ice */
  G.ShowdownDue = 0;  /* D_2988C: a run is over: the showdown is due at the Drive-In */
  G.IceBeaten = 0;  /* D_2988E: Ice was beaten in the showdown: no more runs */

  /* game.c: end of the block saved with a game */
  G.flags_end = 0;  /* D_29890: the byte after the saved block (address only) */
  G.unused_29892 = 0;  /* D_29892 */

  /* outcome.c */
  G.WEvidence = 0;  /* D_29894: ant evidence picked up in the war game */

  /* shared by the action scenes (fight.c, fire.c, bigant.c) */
  G.game_state = 0;  /* D_29896: 0 on an action scene's first frame */

  /* diskreq.c: the disk requester */
  G.SavedColors = new Int16Array(5);  /* D_29898: pens 0-4 under the requester */
  G.DiskLock = 0;  /* D_298A2: lock on the path, now the current directory */
  G.VolumeName = charArray(40);  /* D_298A6: the path's volume, without ':' */
  G.DiskState = 0;  /* D_298CE: last id_DiskState seen */

  /* palette.c */
  G.colours = new Uint16Array(32);  /* D_298D2: the colours on screen */

  /* locmenu.c */
  G.talk_active = 0;  /* D_29912: dialogue was shown during this visit (evidence.c) */

  /* sequence.c */
  G.CmdDLE = 0;  /* D_29914: the DrawListEntry whose strip runs */

  /* text.c */
  G.LeftMargin = 0;  /* D_29918: text margins */
  G.RightMargin = 0;  /* D_2991A */

  /* car.c */
  G.ShowdownFight = 0;  /* D_2991C: the knife fight is the showdown with Ice */

  /* result of every action scene (Level 9's VARS.C: BOOL Success) */
  G.Success = 0;  /* D_2991E: the scene was won */

  /* bigant.c */
  G.AntWalkedAway = 0;  /* D_29920: the ant walked off unharmed */

  /* palette.c: fades */
  G.fading = 0;  /* D_29922: the interrupt is fading (FadeTick) */
  G.OnCMap = new Uint16Array(32);  /* D_29924: the picture's colours (Level 9 VARS.C) */
  G.DestCMap = new Uint16Array(32);  /* D_29964: colours to fade to (VARS.C) */
  G.fade_mode = 0;  /* D_299A4: a fade was requested */
  G.fade_on = 0;  /* D_299A6: and has not started yet */
  G.FadeSteps = 0;  /* D_299A8: steps of a fade (VARS.C) */
  G.FadeDelay = 0;  /* D_299AA: frames per fade step (VARS.C) */

  /* map.c: the ant war on the map */
  G.dist_rows = new Array(39).fill(0);  /* D_299AC: per place, the travel times to the others */
  G.ArmyDoneState = 0;  /* D_29A48: DONE armed (1), pressed (2) */
  G.ant_anims = new Array(4).fill(0);  /* D_29A4A: the army unit brushes, by kind */
  G.sant_anim = 0;  /* D_29A5A: the ant brush */
  G.xmark_anim = 0;  /* D_29A5E: the X on a destroyed place */

  /* text.c: the text box */
  G.SmallBox = 0;  /* D_29A62: the text box is the small one */
  G.text_attr = TextAttr();  /* D_29A64 */
  G.box_left = 0;  /* D_29A6C: the text box's edges */
  G.box_right = 0;  /* D_29A70 */

  /* scene.c */
  G.BacksName = 0;  /* D_29A74: the backdrops' directory (Level 9 VARS.C) */

  /* bigant.c: the giant ant */
  G.AntSite = 0;  /* D_29A78: SiteNames index */
  G.ScenerySP = new Array(7).fill(0);  /* D_29A7A: SPn.win scenery pieces, or 0 */
  G.SceneryX = new Int32Array(7);  /* D_29A96: top left of each piece */
  G.SceneryY = new Int32Array(8);  /* D_29AB2 */
  G.ShotStrip = 0;  /* D_29AD2: "AntBlows" strip */
  G.HandBrush = 0;  /* D_29AD6: "PistolHand.win" */
  G.HandFlash = 0;  /* D_29ADA: "PistolFlash.win" */
  G.AntPriority = 0;  /* D_29ADE: the ant's priority in the draw list */
  G.HandX = 0;  /* D_29AE0: the hand's hot spot */
  G.HandY = 0;  /* D_29AE2 */
  G.HandDX = 0;  /* D_29AE4: its speed */
  G.HandDY = 0;  /* D_29AE6 */
  G.ShotLive = new Int16Array(5);  /* D_29AE8: a bullet hits this frame */
  G.ShotX = new Int16Array(5);  /* D_29AF2: where it lands */
  G.ShotY = new Int16Array(5);  /* D_29AFC */
  G.AntDLE = 0;  /* D_29B06: set, never read */
  G.HitBrush = 0;  /* D_29B0A: the brush BigantFindBrush found */
  G.HitAntenna = 0;  /* D_29B0E: its incarnation */
  G.HitX = 0;  /* D_29B10: its hot spot, 0 if absent */
  G.HitY = 0;  /* D_29B12 */
  G.AntStartBig = 0;  /* D_29B14: 1: the ant starts with the charge */
  G.AntVariant = 0;  /* D_29B16: 2: the ant turns to face the player */
  G.AntAction = 0;  /* D_29B18: AntStripNames index */
  G.ant_x = new Int16Array(8);  /* D_29B1A: [0] the ant's strip */
  G.ant_y = new Int16Array(8);  /* D_29B2A */
  G.AntActionLen = 0;  /* D_29B3A: length of the action */
  G.ant_timer = new Int16Array(8);  /* D_29B3C: [0] frames left in it */
  G.AntScript = 0;  /* D_29B4C: AntScripts row */
  G.AntScriptPos = 0;  /* D_29B4E: and position in it */
  G.AntStrips = new Array(16).fill(0);  /* D_29B50: AntStripNames' strips */
  G.AntennaWin = new Array(35).fill(0);  /* D_29B90: AntennaNames' brushes */
  G.AntennaTipWin = new Array(35).fill(0);  /* D_29C1C: AntennaTipNames' brushes */
  G.AntennaAlive = new Int16Array(2);  /* D_29CA8: each antenna still there */
  G.ant_state = new Int16Array(8);  /* D_29CAC: [0] PASSING .. DEAD */
  G.AntVolume = 0;  /* D_29CBC: of the ant's sound */
  G.ShotsFired = 0;  /* D_29CBE: compared with the ammunition */
  G.ant_done = 0;  /* D_29CC0: ends the scene */
  G.SaidEmpty = 0;  /* D_29CC2: "the gun clicked" was told */
  G.BigAntSound = 0;  /* D_29CC4: the ants' and the gun's samples: */
  G.GunSound = 0;  /* D_29CC8: Desert3:sfx/gunshot */
  G.AntSoundPer = 0;  /* D_29CCC: periods, */
  G.GunSoundPer = 0;  /* D_29CCE */
  G.AntSoundLen = 0;  /* D_29CD0: lengths */
  G.GunSoundLen = 0;  /* D_29CD4 */

  /* sleep.c */
  G.OffCMap = new Uint16Array(33);  /* D_29CD8: [NCOLOURS + 1] the scene's palette */

  /* opening.c: the opening's samples */
  G.VoiceSample = 0;  /* D_29D1A: the opening's samples: voice, metal, explosion; */
  G.MetalSample = 0;  /* D_29D1E */
  G.OpenExpSample = 0;  /* D_29D22 */
  G.VoicePer = 0;  /* D_29D26: periods (OpenExpPer unused), */
  G.MetalPer = 0;  /* D_29D28 */
  G.OpenExpPer = 0;  /* D_29D2A: period, unused (EXP_PERIOD) */
  G.VoiceSize = 0;  /* D_29D2C: lengths */
  G.MetalSize = 0;  /* D_29D30 */
  G.ExpSize = 0;  /* D_29D34: length of ExpSample */
  G.FirstTick = 0;  /* D_29D38: the next callback is the scene's first */

  /* sfx.c: sound channels */
  G.ChannelBusy = new Int16Array(4);  /* D_29D3A: set by StartSample */
  G.Silence = 0;  /* D_29D42: SILENCE_SIZE zeroed chip bytes */

  /* songsel.c: the radio */
  G.RadioPeriod = 0;  /* D_29D46: the radio sample's period */
  G.RadioLength = 0;  /* D_29D48: and length */

  /* fight.c: the knife fight */
  G.hero_drip = 0;  /* D_29D4C: "HDrip", set up but never drawn */
  G.rival_drip = 0;  /* D_29D50: "ODrip", likewise */
  G.FightBack = 0;  /* D_29D54: "FightBack.pic", likewise */
  G.drip_a = 0;  /* D_29D58: cleared, never read */
  G.drip_b = 0;  /* D_29D5A: cleared, never read */
  G.drip_spare = 0;  /* D_29D5C: never referenced */
  G.hero_seq = new Array(16).fill(0);  /* D_29D60: the hero's strips by state */
  G.rival_seq = new Array(16).fill(0);  /* D_29DA0: the opponent's body strips */
  G.rival_hat_seq = new Array(16).fill(0);  /* D_29DE0: and his hat strips */
  G.rival_x = 0;  /* D_29E20: the opponent's position */
  G.rival_y = 0;  /* D_29E22 */
  G.HeroState = 0;  /* D_29E24: the hero's state (BOBBING ...) */
  G.rival_state = 0;  /* D_29E26: the opponent's state */
  G.RivalRoutine = 0;  /* D_29E28: routine in rival_moves[FightLevel] */
  G.RivalStep = 0;  /* D_29E2A: step in that routine */
  G.StandoffTimer = 0;  /* D_29E2C: standoff frames left at the start */
  G.hero_damage = 0;  /* D_29E2E: damage taken: sets the bleeding rate */
  G.rival_damage = 0;  /* D_29E30 */
  G.HeroDrain = 0;  /* D_29E32: frames to the next health point lost */
  G.RivalDrain = 0;  /* D_29E34 */
  G.hero_health = 0;  /* D_29E36: 0..FULL_HEALTH */
  G.rival_health = 0;  /* D_29E38 */
  G.snd_data = new Array(5).fill(0);  /* D_29E3A: 8SVX samples: data, */
  G.snd_period = new Int16Array(5);  /* D_29E4E: period, */
  G.snd_len = new Int32Array(5);  /* D_29E58: and length */
  G.RivalKind = 0;  /* D_29E6C: USUAL_RIVAL or DRIVE_IN_RIVAL */

  /* fire.c: the fire game */
  G.FireStrips = new Array(6).fill(0);  /* D_29E6E: FireA..FireE by size */
  G.FireTotal = 0;  /* D_29E86: sum of the burning sizes */
  G.FireAlive = new Int16Array(8);  /* D_29E88: site is burning */
  G.FireSize = new Int16Array(8);  /* D_29E98: its size, 1..MAX_SIZE */
  G.FireTimer = new Int16Array(8);  /* D_29EA8: frames until it grows */
  G.SpreadTimer = 0;  /* D_29EB8: intro, then spread timer */
  G.EndDelay = 0;  /* D_29EBA: frames left after the end */
  G.FireSample = 0;  /* D_29EBC: crackling flames (8SVX) */
  G.FireSamplePer = 0;  /* D_29EC0: its period */
  G.FireSampleSize = 0;  /* D_29EC2: its length in bytes */

  /* maze.c: the ant nest maze (the hospital escape shares the view and hero variables) */
  G.cam_x = 0;  /* D_29EC6: map pixel at the view's left */
  G.cam_y = 0;  /* D_29EC8: and top */
  G.mask_buffer = 0;  /* D_29ECA: BlitBehind's work mask (chip) */
  G.hero_state = 0;  /* D_29ECE: HERO_WALK, HERO_DOWN, HERO_UP */
  G.hero_x = 0;  /* D_29ED0: map position, at his feet */
  G.hero_y = 0;  /* D_29ED2 */
  G.HeroSpeedX = 0;  /* D_29ED4: pixels per joystick step */
  G.HeroSpeedY = 0;  /* D_29ED6 */
  G.HeroStep = 0;  /* D_29ED8: walk frame 0-3 (0-7 going down) */
  G.step_dir = 0;  /* D_29EDA: +1/-1: walk frames go 0-3-0 */
  G.HeroFacing = 0;  /* D_29EDC: facing 0-15, clockwise from up */
  G.WantFacing = 0;  /* D_29EDE: facing the joystick asks for */
  G.HeroShape = 0;  /* D_29EE0: shape number in HeroBMaps */
  G.hero_count = 0;  /* D_29EE2: set to 1, read by the hospital */
  G.FireCount = 0;  /* D_29EE4: frames the hero has stood in fire */
  G.ant_hit_x = new Int16Array(8);  /* D_29EE6: where the flame caught each ant */
  G.ant_hit_y = new Int16Array(8);  /* D_29EF6 */
  G.ant_dir = new Int16Array(8);  /* D_29F06: 0-15 */
  G.ant_frame = new Int16Array(8);  /* D_29F16 */
  G.ant_live = new Int16Array(8);  /* D_29F26: set to 1, never read */
  G.QueenFrame = 0;  /* D_29F36: queen frame 0-2, */
  G.QueenFrameDir = 0;  /* D_29F38: and its direction */
  G.FlameDir = 0;  /* D_29F3A: HeroFacing as the flame is drawn */
  G.FlamePower = 0;  /* D_29F3C: flame size 0-5 */
  G.FlameShape = 0;  /* D_29F3E: shape in FlameBMaps */
  G.FireballShape = new Int16Array(4);  /* D_29F40: fireballs: shape (0 = free), */
  G.FireballX = new Int16Array(4);  /* D_29F48: map position, */
  G.FireballY = new Int16Array(4);  /* D_29F50 */
  G.FireballLife = new Int16Array(4);  /* D_29F58: frames left */
  G.fire_held = 0;  /* D_29F60: frames of steady firing */
  G.BurnState = new Int16Array(64);  /* D_29F62: burning cells: 1 = burning, */
  G.BurnKind = new Int16Array(64);  /* D_29FE2: index in burnable, */
  G.BurnCell = new Int16Array(64);  /* D_2A062: TMap index, */
  G.BurnTimer = new Int16Array(64);  /* D_2A0E2: frames left burning */
  G.PushX = 0;  /* D_2A162: push out of walls, -1..1 */
  G.PushY = 0;  /* D_2A164: and FindWheelSpot() */
  G.maze_num = 0;  /* D_2A166: index in maze_files */
  G.MazeLevel = 0;  /* D_2A168: TOP_LEVEL or QUEEN_LEVEL */
  G.NextMazeLevel = 0;  /* D_2A16A: level to change to */
  G.QuakeTime = 0;  /* D_2A16C: frames since the quake began */
  G.RumbleDelay = 0;  /* D_2A16E: frames to the next rumble */
  G.maze_over = 0;  /* D_2A170: counts to FINISH_FRAMES */
  G.CollapseTime = 0;  /* D_2A172: frames since the collapse began */
  G.KillDude = 0;  /* D_2A174: KILL_FIRE or KILL_COLLAPSE */
  G.AntDelay = 0;  /* D_2A176: frames before the ants come */
  G.ClickSample = 0;  /* D_2A178: the quake's rumble */
  G.CompairSample = 0;  /* D_2A17C: the flame thrower's hiss */
  G.ClickPer = 0;  /* D_2A180: their periods, */
  G.CompairPer = 0;  /* D_2A182 */
  G.ClickSize = 0;  /* D_2A184: and lengths */
  G.CompairSize = 0;  /* D_2A188 */
  G.FadeInDelay = 0;  /* D_2A18C: frames before the colours go on */
  G.air = 0;  /* D_2A18E: air left (the bar) */
  G.HatchChance = 0;  /* D_2A190: an ant hatches one time in n */
  G.air_supply = 0;  /* D_2A192: air at the start */
  G.GaveUp = 0;  /* D_2A194: cleared; wgamer.c tests it */
  G.map_width = 0;  /* D_2A196: view size for scrollmap.c */
  G.map_height = 0;  /* D_2A198 */
  G.map_depth = 0;  /* D_2A19A */
  G.map_bytes = 0;  /* D_2A19C: bytes of one plane */
  G.ScrollYStep = 0;  /* D_2A1A0: lines per vertical scroll step */
  G.BlankTile = 0;  /* D_2A1A2: tile of an empty cell */
  G.SXPos = 0;  /* D_2A1A4: view position, in 16-pixel columns */
  G.SYPos = 0;  /* D_2A1A6: and ScrollYStep rows */
  G.HeroBMaps = new Array(43).fill(0);  /* D_2A1A8: UHRO shapes */
  G.MazeAntBMaps = new Array(41).fill(0);  /* D_2A254: UANT shapes */
  G.FlameBMaps = new Array(66).fill(0);  /* D_2A2F8: UFLM shapes */
  G.spr_x = new Int16Array(13);  /* D_2A400: sprite slots: position, */
  G.spr_y = new Int16Array(13);  /* D_2A41A */
  G.spr_shape = new Array(13).fill(0);  /* D_2A434: and shape */

  /* hospvbi.c */
  G.hosp_copper = 0;  /* D_2A468: the copper list of the maze and the hospital */

  /* blitter.c */
  G.OldSX = 0;  /* D_2A46C: view position BackPlanes shows */
  G.OldSY = 0;  /* D_2A46E */

  /* scrollmap.c */
  G.TMapLen = 0;  /* D_2A470: bytes of TMap */

  /* music.c: songs and the Sonix driver */
  /*
   * Music is a Sonix score plus its instruments and samples. The player
   * (docs/sonix.md) runs from a CIA-A timer A interrupt, the 8520 chip's
   * programmable timer, so it keeps tempo independent of the frame rate.
   */
  G.score_size = 0;  /* D_2A474: bytes of the score, */
  G.inst_size = new Int32Array(10);  /* D_2A478: of each instrument, */
  G.ss_size = new Int32Array(10);  /* D_2A4A0: and of each sample; */
  G.ss_data = new Array(10).fill(0);  /* D_2A4C8: the samples (chip memory) */
  G.inst_data = new Array(10).fill(0);  /* D_2A4F0: and instruments */
  G.arc_length = 0;  /* D_2A518: set by arc_open */
  G.SonixInt = Interrupt();  /* D_2A51C: the CIA-A timer A server that runs Sonix */
  G.SonixBuffer = 0;  /* D_2A532: 1032 chip bytes for the driver */
  G.SonixDriver = 0;  /* D_2A536: driver base, 0 = not running */
  G.CiaaBase = 0;  /* D_2A53A: ciaa.resource */

  /* wsave.c */
  G.NextBulletinHour = 0;  /* D_2A53E: hour of the next news bulletin */

  /* wgamer.c: the war game */
  G.WGameFlag = 0;  /* D_2A540: WGame's flag word, for the units */
  G.DudeDead = 0;  /* D_2A542: the ants got the hero */
  G.GameOver = 0;  /* D_2A544: ends WGame's frame loop */
  G.KeyDir = 0;  /* D_2A546: keyboard direction */
  G.KeyVal = 0;  /* D_2A548: last key read */
  G.VBIWait = 0;  /* D_2A54A: cleared by every vertical blank */
  G.PlaneFlag = 0;  /* D_2A54C: the hero is in the plane */
  G.ShadOff = 0;  /* D_2A54E: the plane's altitude */
  G.JetsOn = 0;  /* D_2A550: an air strike is flying */
  G.NestFlag = 0;  /* D_2A552: the hero walked into the nest */
  G.ExpPer = 0;  /* D_2A554: explosion sample's period */

  /* wscreene.c */
  G.OffBKup = 0;  /* D_2A556: OffBitMap and OnBitMap, saved */
  G.OnBKup = 0;  /* D_2A55A */

  /* wio.c */
  G.TileScreens = new Array(184).fill(0);  /* D_2A55E: [NUMTSCREENS] tile numbers of each screen type */

  /* blitter.c */
  G.BlitSize = 0;  /* D_2A83E: BLTSIZE of one tile */
  G.TPerCol = 0;  /* D_2A840: tiles per screen column, less one */
  G.TCols = 0;  /* D_2A842: tile columns on the screen, less one */
  G.TOff = 0;  /* D_2A844: TMap bytes from a column's last tile to the next column */

  /* joystick.c */
  G.AltJX = 0;  /* D_2A848: the joystick as latched by ReadJoystick */
  G.AltJY = 0;  /* D_2A84A: by ReadJoystick while AltJFlag is set */
  G.AltJDir = 0;  /* D_2A84C */
  G.AltJTrig = 0;  /* D_2A84E */

  /* wcopint.c: the war game's copper interrupt */
  G.RealSXPos = 0;  /* D_2A850: view's left edge on the map, pixels */
  G.RealSYPos = 0;  /* D_2A852: and top edge, lines */
  G.FlipState = 0;  /* D_2A854: toggles on every page flip */
  G.VBI = 0;  /* D_2A856: the "WGameVBI" server */

  /* wcoplist.c: the war game's copper list */
  G.WCL = 0;  /* D_2A85A: the war game's copper list (chip) */
  G.CPlanes = new Array(5).fill(0);  /* D_2A85E: shown planes */
  G.CPlanes1 = new Array(5).fill(0);  /* D_2A872: drawn planes */
  G.WaitVBI = 0;  /* D_2A886: cleared, never read */
  G.OldCL = 0;  /* D_2A888: the View's own list, for WCleanCopList */
  G.OldMC = 0;  /* D_2A88C: and its MaxCount */
  G.RBarPlanes = new Array(5).fill(0);  /* D_2A88E: the resource bar's planes */

  /* dude.c */
  G.DudeStart = 0;  /* D_2A8A2: the hero walks out slowly */

  /* explode.c: explosions and smoke */
  G.ExpBMaps = new Array(6).fill(0);  /* D_2A8A4: GREN: [0] tank shell, [1..5] blast */
  G.ExpX = new Int16Array(30);  /* D_2A8BC: burst centre on the map */
  G.ExpY = new Int16Array(30);  /* D_2A8F8 */
  G.ExpDir = new Int16Array(30);  /* D_2A934: +1 growing, -1 shrinking */
  G.ExpCount = new Int16Array(30);  /* D_2A970: current frame; -1: slot free */
  G.ExpMaxFrame = new Int16Array(30);  /* D_2A9AC: frame at which the burst turns */
  G.ExpWait = new Int16Array(30);  /* D_2A9E8: frames before it starts */
  G.ExpType = new Int16Array(30);  /* D_2AA24: EXPLOSION or SMOKE */
  G.ExpW = new Int16Array(30);  /* D_2AA60: KillAnt margins: < 0 widens the */
  G.ExpH = new Int16Array(30);  /* D_2AA9C: ant's hit box, > 0 narrows it */
  G.CurrExp = 0;  /* D_2AAD8: next slot Explosion() fills */
  G.ExpOn = 0;  /* D_2AADA: a burst is alive this frame */
  G.DudeFried = 0;  /* D_2AADC: the hero died in a blast */
  G.SmokeBMaps = new Array(12).fill(0);  /* D_2AADE: SMOK shapes (plane.c) */
  G.TankFlag = 0;  /* D_2AB0E: the hero is in a tank */

  /* ants.c */
  G.AntSwarm = 0;  /* D_2AB10: respawned ants come from anywhere */
  G.TanksAreHere = 0;  /* D_2AB12: the tanks' flag passed to LoadAnt; never read */
  G.CurrAntLoc = 0;  /* D_2AB14: the war-game location (destination index) */
  G.CurrAntDir = 0;  /* D_2AB16: FROM_*: where its ants come from */
  G.AntsHere = 0;  /* D_2AB18: ants to fight here */
  G.AntsLoc = 0;  /* D_2AB1A: this location's group in the day's tables */

  /* samples.c */
  G.AntSoundOn = 0;  /* D_2AB1C: start the ants' sound */

  /* plane.c: the plane */
  G.PlaneFlown = 0;  /* D_2AB1E: the plane has flown */
  G.PlaneOff = 0;  /* D_2AB20: PLAN shape (PLN_...) */
  G.PlaneDir = 0;  /* D_2AB22: JDir bits of the heading */
  G.PlaneMove = 0;  /* D_2AB24: distance moved this frame */
  G.PlaneDly = 0;  /* D_2AB26: throttle step counter */
  G.ShadDly = 0;  /* D_2AB28: climb/descent step counter */
  G.PDirCnt = 0;  /* D_2AB2A: heading 0-7, index into DirTab */
  G.WaitPX = 0;  /* D_2AB2C: the parked plane: map tile, */
  G.WaitPY = 0;  /* D_2AB2E: map tile y */
  G.WaitPXX = 0;  /* D_2AB30: and pixel inside it */
  G.WaitPYY = 0;  /* D_2AB32: pixel y inside the tile */
  G.PlaneX = 0;  /* D_2AB34: heading: -1, 0 or 1 */
  G.PlaneY = 0;  /* D_2AB36 */
  G.CrashPlane = 0;  /* D_2AB38: 0, or frames since the crash */
  G.PlaneBMaps = new Array(13).fill(0);  /* D_2AB3A: PLAN shapes */
  G.PXMax = 0;  /* D_2AB6E: top speed */
  G.PYMax = 0;  /* D_2AB70 */
  G.PX1 = Array.from({length: 4}, () => Coords());  /* D_2AB72: Level 9: WORD PX1, PY1 .. PX4, PY4 */
  G.TakeOff = 0;  /* D_2AB82: frames per throttle step */
  G.SmokeCount = 0;  /* D_2AB84: puffs of the current trail */
  G.PuffCount = 0;  /* D_2AB86: smoke trails left */
  G.PFuel = 0;  /* D_2AB88: fuel, START_FUEL down to 0 */
  G.PFuelCount = 0;  /* D_2AB8A: fuel used towards the next unit */
  G.PFuelDlay = 0;  /* D_2AB8C: fuel used per unit */
  G.PlanePer = 0;  /* D_2AB8E: engine sample: period, */
  G.PlaneSize = 0;  /* D_2AB90: length */
  G.SmokeFlag = 0;  /* D_2AB94: a trail is being released */
  G.PlaneCrash = 0;  /* D_2AB96: out of fuel: forced descent */
  G.SmokeOK = 0;  /* D_2AB98: fire released since the last trail */
  G.PFuelFlag = 0;  /* D_2AB9A: "out of gas" told (rbar.c DoPBar) */
  G.GoodLanding = 0;  /* D_2AB9C: outcome of the flight (outcome.c) */
  G.PlaneStranded = 0;  /* D_2AB9E */
  G.AtAirport = 0;  /* D_2ABA0 */
  G.PlaneMoved = 0;  /* D_2ABA2: the throttle was ever opened */

  /* jets.c: the jet strikes */
  G.JetOff = 0;  /* D_2ABA4: JetBMaps index: the shape for JetDir */
  G.JetXSpeed = 0;  /* D_2ABA6: movement per frame, map pixels */
  G.JetYSpeed = 0;  /* D_2ABA8 */
  G.JetDir = 0;  /* D_2ABAA: flight direction (JRIGHT.. bits) or NO_DIR */
  G.OldJetDir = 0;  /* D_2ABAC: JetDir of the last frame drawn */
  G.JetX = new Int16Array(3);  /* D_2ABAE: positions on the map */
  G.JetY = new Int16Array(3);  /* D_2ABB4 */
  G.JetsToUse = 0;  /* D_2ABBA: jets in a strike (always MAXJETS) */
  G.JetCount = 0;  /* D_2ABBC: strikes left this battle */
  G.WCursX = 0;  /* D_2ABBE: crosshair position on screen */
  G.WCursY = 0;  /* D_2ABC0 */
  G.WCurSpd = 0;  /* D_2ABC2: crosshair speed, grows while held */
  G.JetBMaps = new Array(8).fill(0);  /* D_2ABC4: JETS shapes */
  G.WCursor = 0;  /* D_2ABE4: the WCRS crosshair */
  G.JetDirChosen = 0;  /* D_2ABE8: fire released: the jets are flying */
  G.JetNoise = 0;  /* D_2ABEA: the roar is playing */
  G.JetSampPer = 0;  /* D_2ABEC: the roar's period and length */
  G.JetSampSize = 0;  /* D_2ABEE */

  /* tanks.c: the tanks */
  G.ChkX = 0;  /* D_2ABF2: driven tank's collision box */
  G.ChkY = 0;  /* D_2ABF4 */
  G.TankBMaps = new Array(8).fill(0);  /* D_2ABF6: TANK: hulls, by frame */
  G.TnkGunBMaps = new Array(9).fill(0);  /* D_2AC16: TCAN: turrets, by frame */
  G.TankX = new Int16Array(4);  /* D_2AC3A: map position of each tank */
  G.TankY = new Int16Array(4);  /* D_2AC42 */
  G.TankDir = new Int16Array(4);  /* D_2AC4A: hull direction, stick encoding */
  G.TankCounter = new Int16Array(4);  /* D_2AC52: hull heading 0..7 */
  G.TankOff = new Int16Array(4);  /* D_2AC5A: hull frame */
  G.OldTankDir = new Int16Array(4);  /* D_2AC62: TankDir when the frame was set */
  G.TankDead = new Int16Array(4);  /* D_2AC6A */
  G.TankDeadCnt = new Int16Array(4);  /* D_2AC72: ant touches so far */
  G.FireXOff = new Int16Array(4);  /* D_2AC7A: shell step per frame */
  G.FireYOff = new Int16Array(4);  /* D_2AC82 */
  G.TankGunOff = new Int16Array(4);  /* D_2AC8A: turret frame */
  G.TankGunDir = new Int16Array(4);  /* D_2AC92: turret heading 0..7 */
  G.CurrTank = 0;  /* D_2AC9A: tank the hero drives, or -1 */
  G.TankDly = 0;  /* D_2AC9C: frames to the next hull turn step */
  G.GunDlay = new Int16Array(4);  /* D_2AC9E: frames to the next turret step */
  G.TankButtCnt = 0;  /* D_2ACA6: frames the button has been held */
  G.TankFireCnt = new Int16Array(4);  /* D_2ACA8: shell frames left; <= 0: reload */
  G.TankShotX = new Int16Array(4);  /* D_2ACB0: shell position */
  G.TankShotY = new Int16Array(4);  /* D_2ACB8 */
  G.NoGunTurn = 0;  /* D_2ACC0: the turret is not being swung */
  G.TankFire = new Int16Array(4);  /* D_2ACC2: fire a shell this frame */
  G.TXSpd = 0;  /* D_2ACCA: driven tank's last step */
  G.TYSpd = 0;  /* D_2ACCC */
  G.TankSound = 0;  /* D_2ACCE: the engine sample is playing */
  G.TurretLimit = new Int16Array(4);  /* D_2ACD0: turret swing, -MAXTURRET..MAXTURRET */
  G.TurretDir = new Int16Array(4);  /* D_2ACD8: guard sweep direction, 1 or -1 */
  G.AntsInRange = new Int16Array(4);  /* D_2ACE0: an ant is near */
  G.TankSample = 0;  /* D_2ACE8: engine and idle samples: */
  G.TankIdle = 0;  /* D_2ACEC: "tankidle" sample (samples) */
  G.TankPer = 0;  /* D_2ACF0: periods, */
  G.TankIPer = 0;  /* D_2ACF2 */
  G.TankSize = 0;  /* D_2ACF4: lengths */
  G.TankISize = 0;  /* D_2ACF8 */
  G.ActiveTanks = 0;  /* D_2ACFC: tanks in this battle */
  G.TankCount = 0;  /* D_2ACFE: tanks still alive */
  G.unused_2AD00 = 0;  /* D_2AD00 */

  /* wterrain.asm */
  G.ObsTile = 0;  /* D_2AD02: tile found by the last CheckMapObs */
  G.NewTileC = 0;  /* D_2AD04: ShowRubble's new tiles: centre, */
  G.NewTileE = 0;  /* D_2AD06: east, */
  G.NewTileW = 0;  /* D_2AD08: west, */
  G.NewTileS = 0;  /* D_2AD0A: south, */
  G.unused_2AD0C = 0;  /* D_2AD0C */
  G.NewTileN = 0;  /* D_2AD0E: north, */
  G.NewTileSE = 0;  /* D_2AD10: south-east, */
  G.NewTileNE = 0;  /* D_2AD12: north-east, */
  G.NewTileSW = 0;  /* D_2AD14: south-west, */
  G.NewTileNW = 0;  /* D_2AD16: north-west */
  G.unused_2AD18 = 0;  /* D_2AD18 */

  /* rbar.c: the resource bar */
  G.RBar = 0;  /* D_2AD1C: the RBAR picture: weapon menu */
  G.PBar = 0;  /* D_2AD20: the PBAR picture: plane bar */
  G.RBarPlaneSize = 0;  /* D_2AD24: bytes in each of RBarPlanes */
  G.RBarXNum = 0;  /* D_2AD28: selected item, ITEM_* */
  G.RBarDly = 0;  /* D_2AD2A: frames until the menu moves again */
  G.OldPuffCnt = 0;  /* D_2AD2C: PuffCount last shown on PBAR */
  G.MaxRBarItems = 0;  /* D_2AD2E: items available in this war game */
  G.RBarOn = 0;  /* D_2AD30: the menu is open */
  G.RBarFirst = 0;  /* D_2AD32: draw the menu on its first frame */
  G.NewBar = 0;  /* D_2AD34: the bar was just shown: redraw it */

  /* wtext.c */
  G.WRP = RastPort();  /* D_2AD36: draws into WBitMap */

  /* loadsmas.c: shapes from Smash pictures */
  G.TransColor = 0;  /* D_2AD9A: transparent colour of the last picture */
  G.PicWidth = 0;  /* D_2AD9E: width in pixels of the last picture */
  G.BrushPSize = 0;  /* D_2ADA2: never used */
  G.TBMap = 0;  /* D_2ADA6: the last shape LoadSmshBMap made */
  G.TColMask = 0;  /* D_2ADAA: never used */

  /* wrandom.c */
  G.Date = DateStamp();  /* D_2ADAE: the system date InitRandom seeds from */

  /* wtext.c */
  G.WBitMap = BitMap();  /* D_2ADBA: the bar panel, for WRP */

  /* outcome.c */
  G.TickWait = 0;  /* D_2ADE2: frames the death animation runs */
  G.Scream = 0;  /* D_2ADE4: the "Screeeems" sample, */
  G.ScreamSize = 0;  /* D_2ADE8: its length */
  G.ScreamPer = 0;  /* D_2ADEC: and period */

  /* nest.c: the ant nest in the war game */
  G.NestBMaps = new Array(8).fill(0);  /* D_2ADEE: NEST frames, closed to open to closed */
  G.RockArrow = 0;  /* D_2AE0E: the RARW arrow */
  G.NestOff = 0;  /* D_2AE12: current frame, 0..NEST_LAST */
  G.NestDly = 0;  /* D_2AE14: frames left before the next step */
  G.NestWait = 0;  /* D_2AE16: closed frames left before the next opening */
  G.NestOpenWait = 0;  /* D_2AE18: frames the nest stays open; 0: cannot enter */
  G.NestAntStart = 0;  /* D_2AE1A: an ant is due at the next open frame */
  G.NoNest = 0;  /* D_2AE1C: no nest in this battle, or no longer active */

  /* scrollvbi.c */
  G.ScrollShiftX = 0;  /* D_2AE1E: +-16 on a column step */
  G.ScrollShiftY = 0;  /* D_2AE20: -rows on a row step */
  G.SYLimit = 0;  /* D_2AE22: scroll limit, set by scrollmap.c */

  /* hosp.c: the hospital escape */
  G.CellX = new Int16Array(12);  /* D_2AE24: corridor cells: tile column, */
  G.CellY = new Int16Array(12);  /* D_2AE3C: tile row, */
  G.CellLinks = carray2(Int16Array, 12, 3);  /* D_2AE54: [NEWINTERS] linked cells */
  G.RoomX0 = new Int16Array(23);  /* D_2AE9C: rooms: left, */
  G.RoomY0 = new Int16Array(23);  /* D_2AECA: top, */
  G.RoomX1 = new Int16Array(23);  /* D_2AEF8: right (exclusive), */
  G.RoomY1 = new Int16Array(23);  /* D_2AF26: bottom (exclusive), */
  G.RoomDoor = new Int16Array(23);  /* D_2AF54: door tile, row << 4 | column */
  G.PathX = carray2(Int16Array, 23, 12);  /* D_2AF82: [PATHS] route inside each room: x (0 ends it), */
  G.PathY = carray2(Int16Array, 23, 12);  /* D_2B1AA: y, */
  G.PathWait = carray2(Int16Array, 23, 12);  /* D_2B3D2: frames to wait there */
  G.DoorKind = new Int16Array(23);  /* D_2B5FA: doors: kind, */
  G.DoorX = new Int16Array(23);  /* D_2B628: position */
  G.DoorY = new Int16Array(23);  /* D_2B656: door y */
  G.FurnKind = new Int16Array(22);  /* D_2B684: furniture: kind (OBJ_), */
  G.FurnX = new Int16Array(22);  /* D_2B6B0: position */
  G.FurnY = new Int16Array(22);  /* D_2B6DC: furniture y */
  G.HeroCell = 0;  /* D_2B708: cell the hero was last on */
  G.HeroRoom = 0;  /* D_2B70A: room the hero is in, or -1 */
  G.HideX = 0;  /* D_2B70C: furniture the hero uses: position, */
  G.HideY = 0;  /* D_2B70E */
  G.HideKind = 0;  /* D_2B710: kind, */
  G.HideFrame = 0;  /* D_2B712: first HideShapes frame */
  G.DoorSlow = 0;  /* D_2B714: speed lost in a door with the wheelchair */
  G.DoorChase = 0;  /* D_2B716: staff in DOORCHASE this frame */
  G.MedsNear = 0;  /* D_2B718: staff within NEAR, weighted by type */
  G.CaughtTime = 0;  /* D_2B71A: frames cornered */
  G.WheelX = new Int16Array(1);  /* D_2B71C: [WHEELS] parked wheelchair (x -1 while ridden) */
  G.WheelY = new Int16Array(1);  /* D_2B71E */
  G.LiftState = 0;  /* D_2B720: LIFTSHUT, LIFTCALLED or LIFTMOVING */
  G.LiftOpen = 0;  /* D_2B722: door opening, 0..LIFTOPEN pixels */
  G.LiftDelay = 0;  /* D_2B724: frames of ride left */
  G.MedType = new Int16Array(12);  /* D_2B726: [MEDS] staff: ORDERLY, DOCTOR or NURSE, */
  G.MedX = new Int16Array(12);  /* D_2B73E: position, */
  G.MedY = new Int16Array(12);  /* D_2B756 */
  G.MedHomeX = new Int16Array(12);  /* D_2B76E: where DUTY began (never read), */
  G.MedHomeY = new Int16Array(12);  /* D_2B786 */
  G.staff_u1 = new Int16Array(12);  /* D_2B79E: cleared, never read */
  G.staff_u2 = new Int16Array(12);  /* D_2B7B6: cleared, never read */
  G.MedGoalX = new Int16Array(12);  /* D_2B7CE: goal, */
  G.MedGoalY = new Int16Array(12);  /* D_2B7E6 */
  G.MedDodge = new Int16Array(12);  /* D_2B7FE: frames of swerving round the wheelchair, */
  G.MedDodgeX = new Int16Array(12);  /* D_2B816: goal while swerving, */
  G.MedDodgeY = new Int16Array(12);  /* D_2B82E */
  G.MedLastRoom = new Int16Array(12);  /* D_2B846: RoomDoor of the last room visited, */
  G.MedRoute = new Int16Array(12);  /* D_2B85E: room being visited, */
  G.MedStep = new Int16Array(12);  /* D_2B876: next waypoint of its route, */
  G.MedWait = new Int16Array(12);  /* D_2B88E: DUTY: frames at the waypoint; CHASEINT: time left, */
  G.MedTimer = new Int16Array(12);  /* D_2B8A6: DUTY: frames left to reach the waypoint, */
  G.MedShape = new Int16Array(12);  /* D_2B8BE: staff_frames index, */
  G.MedFrame = new Int16Array(12);  /* D_2B8D6: walking frame 0..4, */
  G.MedFrameStep = new Int16Array(12);  /* D_2B8EE: +1 or -1, */
  G.MedDir = new Int16Array(12);  /* D_2B906: JRIGHT.. bits of the last step, */
  G.staff_u3 = new Int16Array(12);  /* D_2B91E: set to 99, never read */
  G.MedState = new Int16Array(12);  /* D_2B936: STROLL..GUARD, */
  G.MedCell = new Int16Array(12);  /* D_2B94E: cell it is heading for, */
  G.MedPrevCell = new Int16Array(12);  /* D_2B966: cell it came from, */
  G.MedNextCell = new Int16Array(12);  /* D_2B97E: cell to take next when chasing, or -1 */
  G.CurrFloor = 0;  /* D_2B996: floor the hero is on */
  G.NewFloor = 0;  /* D_2B998: floor to go to; differs while fading */
  G.RoomsTaken = 0;  /* D_2B99A: bit per room being visited on DUTY */
  G.Alarm = 0;  /* D_2B99E: the hero has been missed */
  G.SafeNum = 0;  /* D_2B9A0: Range(SAFEMAX); these four are never read */
  G.hosp_r1 = 0;  /* D_2B9A2 */
  G.hosp_r2 = 0;  /* D_2B9A4 */
  G.hosp_r3 = 0;  /* D_2B9A6 */
  G.NurseCall = 0;  /* D_2B9A8: send the nurses back (never set) */
  G.DoorShapes = new Array(8).fill(0);  /* D_2B9AA: HDOR: door kinds, then the lift */
  G.HideShapes = new Array(23).fill(0);  /* D_2B9CA: HIDE, by HideFrame */
  G.WheelShapes = new Array(17).fill(0);  /* D_2BA26: HWHL: 8 chairs, 8 wheels, empty */

  /* hospmap.c: the hospital's shapes and voices */
  G.doctor_shapes = new Array(40).fill(0);  /* D_2BA6A: MDOC */
  G.nurse_shapes = new Array(40).fill(0);  /* D_2BB0A: MDOC, recoloured */
  G.costume_shapes = new Array(40).fill(0);  /* D_2BBAA: MCST, the costumes */
  G.safe_shapes = new Array(16).fill(0);  /* D_2BC4A: HSAF */
  G.sfx_there = 0;  /* D_2BC8A: "That's the guy" */
  G.sfx_get_him = 0;  /* D_2BC8E: "Get him" */
  G.sfx_goes = 0;  /* D_2BC92: "There he goes" */
  G.sfx_thats_him = 0;  /* D_2BC96: "That's him" */
  G.sfx_bell = 0;  /* D_2BC9A: the lift bell */
  G.sfx_scream = 0;  /* D_2BC9E: a patient's scream */
  G.ThereGuyPeriod = 0;  /* D_2BCA2: their periods */
  G.GetHimPeriod = 0;  /* D_2BCA4 */
  G.GoesPeriod = 0;  /* D_2BCA6 */
  G.ThatsHimPeriod = 0;  /* D_2BCA8 */
  G.BellPeriod = 0;  /* D_2BCAA */
  G.ScreamPeriod = 0;  /* D_2BCAC */
  G.sfx_there_size = 0;  /* D_2BCAE: and lengths */
  G.sfx_get_him_size = 0;  /* D_2BCB2 */
  G.sfx_goes_size = 0;  /* D_2BCB6 */
  G.sfx_thats_him_size = 0;  /* D_2BCBA */
  G.sfx_bell_size = 0;  /* D_2BCBE */
  G.sfx_scream_size = 0;  /* D_2BCC2 */
  G.unused_2BCC6 = 0;  /* D_2BCC6 */

  /* car.c: the game of chicken */
  /*
   * The chicken run draws the road with graphics.library's area fill into
   * car_bitmap (hence the RastPort, AreaInfo and TmpRas) and shows it under
   * a scrolling mountain playfield through its own copper list; car_int is
   * the vertical-blank server that scrolls and flips them each frame.
   */
  G.swerve = 0;  /* D_2BCCA: the player's swerve, +-15 */
  G.swerve_shift = 0;  /* D_2BCCC: mountain scroll while swerving */
  G.swerve_time = 0;  /* D_2BCCE: frames since the player swerved */
  G.run_done = 0;  /* D_2BCD0: ends the main loop */
  G.rod_frame = 0;  /* D_2BCD2: Ice's car: 17 far .. 0 near, -1 gone */
  G.IceSwerved = 0;  /* D_2BCD4: Ice swerved: the player won */
  G.car_int = 0;  /* D_2BCD6: the vertical blank server */
  G.scroll_reg = 0;  /* D_2BCDA: BPLCON1 of the mountains */
  G.stripe_phase = 0;  /* D_2BCDC: 0..15, road band movement */
  G.speed = 0;  /* D_2BCDE: 0..9 */
  G.bpl_offset = 0;  /* D_2BCE0: road BPL1PTH value in the list */
  G.scroll_offset = 0;  /* D_2BCE4: mountain BPL1PTH value */
  G.mtns_bm = 0;  /* D_2BCE8: playfield 1 */
  G.mtns1_bm = 0;  /* D_2BCEC: playfield 2 */
  G.car_bitmap = BitMap();  /* D_2BCF0: the road drawing buffer */
  G.ShakeDown = 0;  /* D_2BD18: the picture is shaken down */
  G.roof_pal = new Int16Array(32);  /* D_2BD1A: palettes: roof, mountains, dashboard */
  G.mtns_pal = new Int16Array(32);  /* D_2BD5A */
  G.dash_pal = new Int16Array(32);  /* D_2BD9A */
  G.roof_bm = 0;  /* D_2BDDA: the pictures: roof, */
  G.hood = 0;  /* D_2BDDE: hood ornament, */
  G.dash_bm = 0;  /* D_2BDE2: dashboard */
  G.copper_base = 0;  /* D_2BDE6: the copper list */
  G.crash_sample = 0;  /* D_2BDEA: samples: crash, engine, skid; */
  G.idle_sample = 0;  /* D_2BDEE: the engine */
  G.skid_sample = 0;  /* D_2BDF2 */
  G.CrashPeriod = 0;  /* D_2BDF6: periods, */
  G.IdlePeriod = 0;  /* D_2BDF8: period */
  G.SkidPeriod = 0;  /* D_2BDFA: period */
  G.CrashLength = 0;  /* D_2BDFC: lengths */
  G.IdleLength = 0;  /* D_2BE00: length in bytes */
  G.SkidLength = 0;  /* D_2BE04: length in bytes */
  G.car_rp = RastPort();  /* D_2BE08: draws into car_bitmap */
  G.area_info = AreaInfo();  /* D_2BE6C: for the road's AreaFill */
  G.tmp_ras = TmpRas();  /* D_2BE84 */
  G.area_buf = charArray(500);  /* D_2BE8C: AREA_VERTICES * 5 */
  G.tmpras_buf = 0;  /* D_2C080: TMPRAS_SIZE of chip memory */
  G.last_steer = 0;  /* D_2C084: last stick x while moving */
  G.road_pad = 0;  /* D_2C086: cleared, never used */
  G.road_ly = 0;  /* D_2C088: row where the left edge meets x 0 */
  G.road_ry = 0;  /* D_2C08C: row where the right edge meets x 367 */
  G.road_lx = 0;  /* D_2C090: left edge column (crash) */
  G.road_rx = 0;  /* D_2C094: right edge column (crash) */
  G.road_cx = 0;  /* D_2C098: centre line at the bottom */
  G.road_vx = 0;  /* D_2C09C: vanishing point, at the top */
  G.road_crash = 0;  /* D_2C0A0: 0, or frames of running off */
  G.rod_shapes = new Array(18).fill(0);  /* D_2C0A2: HROD: Ice's car, far to near */
  G.swerve_shapes = new Array(2).fill(0);  /* D_2C0EA: his car swerving */
  G.rod_delay = 0;  /* D_2C0F2: frames until the next step */
  G.rod_steps = 0;  /* D_2C0F4: steps taken, never read */
  G.rod_x = 0;  /* D_2C0F6: x of Ice's car */
  G.swerve_frame = 0;  /* D_2C0F8: Ice's swerve: frame, */
  G.swerve_x = 0;  /* D_2C0FA: position, */
  G.swerve_y = 0;  /* D_2C0FC */
  G.swerve_dx = 0;  /* D_2C0FE: step */
  G.hit_left = 0;  /* D_2C100: the window the centre line */
  G.hit_right = 0;  /* D_2C102: must be in for Ice to swerve */
  G.chicken_done = charArray(6);  /* D_2C104: [NCHICKEN] runs already played */

  /* view.c: the animation display */
  G.DrawDepth = 0;  /* D_2C10A: planes MovE draws */
  G.FrameCount = 0;  /* D_2C10C: frames since the start */
  G.palette_dirty = 0;  /* D_2C110: OffCMap changed */
  G.FrameTicks = 0;  /* D_2C112: vblanks per frame */
  G.FrameWait = 0;  /* D_2C114: reloaded every frame, never read */

  /* palette.c: fades and colour cycling */
  /*
   * A fade moves each colour's red, green and blue (4 bits each on the
   * Amiga) a step at a time. FadeLevel keeps them in 4.12 fixed point (the
   * top 4 bits are the colour level, the low 12 a fraction) so all colours
   * arrive together; the vertical blank applies the steps (FadeTick).
   */
  G.FadeEndCMap = new Uint16Array(32);  /* D_2C116: DestCMap as the fade started */
  G.FadeLevel = carray2(Uint16Array, 32, 3);  /* D_2C156: per gun: current level, 4.12 */
  G.FadeDelta = carray2(Int16Array, 32, 3);  /* D_2C216: per gun: change per step */
  G.CycleCMap = new Uint16Array(32);  /* D_2C2D6: colours permuted by CycleMap */
  G.Cycling = 0;  /* D_2C316: the interrupt cycles colours (CycleColors) */
  G.CycleOn = 0;  /* D_2C318: cycling requested (CM_CYCLEON) */
  G.FadeCount = 0;  /* D_2C31A: fade steps left */
  G.FadeReload = 0;  /* D_2C31C: frames per fade step */
  G.FadeTimer = 0;  /* D_2C31E: frames until the next step */
  G.CycleMap = charArray(32);  /* D_2C320: byte offset into colours per register */
  G.CRanges = Array.from({length: 4}, () => CRange());  /* D_2C340: [MAXNCYCS] CRNG ranges of the picture */

  /* movefile.c */
  G.ObjCount = 0;  /* D_2C360: running index into the object table */
  G.NameLen = 0;  /* D_2C362: length of the name being read */
  G.NameBuf = charArray(256);  /* D_2C364: [NAME_MAX] the name being read */

  /* inhand.c: the input handler */
  G.mouse_dx = 0;  /* D_2C464: summed RAWMOUSE movement */
  G.mouse_dy = 0;  /* D_2C466: summed RAWMOUSE ie_Y */
  G.unused_2C468 = charArray(6);  /* D_2C468 */

  /* main.c */
  G.StartDirLock = 0;  /* D_2C46E: lock on the start directory */
  G.MoveCalls = new Array(16).fill(0);  /* D_2C472: [NUM_MOVECALL] routines CM_CALL runs */

  /* mblit.c: blitter registers for the next blit */
  /*
   * The blitter combines up to three sources (A, B, C) into a destination
   * (D). The first/last word masks trim the edges of a shape that does not
   * start or end on a 16-pixel boundary; each modulo is the bytes to skip
   * from the end of one row of the rectangle to the start of the next.
   */
  G.blt_flags = 0;  /* D_2C4B2: high byte, bit 0: cut at the right edge */
  G.blt_afwm = 0;  /* D_2C4B4: BLTAFWM, BLTALWM */
  G.blt_alwm = 0;  /* D_2C4B6 */
  G.blt_amod = 0;  /* D_2C4B8: BLTxMOD */
  G.blt_bmod = 0;  /* D_2C4BA */
  G.blt_cmod = 0;  /* D_2C4BC */
  G.blt_dmod = 0;  /* D_2C4BE */

  /* picload.c: Smash pictures */
  G.SmashHasColors = 0;  /* D_2C4C0: the last picture had a colour block */
  G.SmashHdr = SmashHeader();  /* D_2C4C2: header of the last picture read */
  G.LZWBuff = 0;  /* D_2C4D8: lz.c's stream read pointer */
  G.unused_2C4DC = charArray(80);  /* D_2C4DC */

  /* sequence.c */
  G.StripRunning = 0;  /* D_2C52C: a strip runs this frame */

  /* archive.c: the archive files */
  G.arc_active = 0;  /* D_2C52E: an archive is open: arc_open/arc_close divert */
  G.arc_fh = 0;  /* D_2C530: its file handle (BPTR), shared by the members */
  G.arc_dir = 0;  /* D_2C534: its directory, read whole */
  G.arc_name = charArray(50);  /* D_2C538: "Volume:NAME" of the open archive, or "" */
  G.arc_dir_size = 0;  /* D_2C56A: size of arc_dir */
  G.arc_count = 0;  /* D_2C56E: members in the directory */

  /* lz.c: the LZW decoder */
  /*
   * Pictures and animations are packed with LZW: codes of 9 to 12 bits,
   * each naming a string in a dictionary built while decoding. A string is
   * stored as prefix code plus last byte, so decoding it walks back through
   * prefix_code and pushes the bytes on decode_stack in reverse order.
   */
  G.nbits = 0;  /* D_2C570: current code width, 9-12 */
  G.extra_bits = 0;  /* D_2C572: nbits - 8; set, never read */
  G.max_value = 0;  /* D_2C574: (1 << nbits) - 1: end-of-data code */
  G.max_free = 0;  /* D_2C576: max_value - 2: the packer's last free code */
  G.flush_code = 0;  /* D_2C578: max_value - 1: widen codes, new dictionary */
  G.next_code = 0;  /* D_2C57A: next dictionary code to assign */
  G.prefix_code = 0;  /* D_2C57C: [TABLE_SIZE] code of each string's prefix */
  G.oldcode = 0;  /* D_2C580: previous code read */
  G.incode = 0;  /* D_2C582: code just read */
  G.append_character = 0;  /* D_2C584: [TABLE_SIZE] last byte of each string */
  G.unused_2C588 = 0;  /* D_2C588 */
  G.decode_stack = charArray(4000);  /* D_2C58C: a string's bytes, last one first */
  G.input_bit_count = 0;  /* D_2D52C: valid bits at the top of input_bit_buffer */
  G.input_bit_buffer = 0;  /* D_2D52E: bits not yet used, MSB first */
  G.LZWFileSize = 0;  /* D_2D532: bytes read from the file */
  G.LZWDataSize = 0;  /* D_2D536: size of the unpacked data */
  G.inbuff = 0;  /* D_2D53A: read pointer into the packed codes */
  G.LZWInBuf = 0;  /* D_2D53E: the file as read, freed after unpacking */
  G.finchar = 0;  /* D_2D542: first byte of the last string output */
  G.lz_running = 0;  /* D_2D544: the decode loop runs while set (only ever 1) */


  return {};
});

// [name, address (hex, from the D_xxxxx comment), C type] in vars.c order, for wsave.c
// (flags_start .. flags_end is the saved block) and debugging.
export const VARS_LAYOUT = [
  ["flags_start", 0x2686C, "long "],
  ["Hour12", 0x26870, "int "],
  ["AmPm", 0x26872, "char *"],
  ["ClockVBI", 0x26876, "struct Interrupt *"],
  ["A4Holder", 0x2687A, "long "],
  ["TicksPerMinute", 0x2687E, "int "],
  ["TickCount", 0x26880, "int "],
  ["DayOver", 0x26882, "int "],
  ["LeftMouseButt", 0x26884, "int "],
  ["MapActive", 0x26886, "int "],
  ["SoundOn", 0x26888, "int "],
  ["unused_2688A", 0x2688A, "long "],
  ["SpinTicks", 0x2688E, "long "],
  ["JoyX", 0x26892, "short "],
  ["JoyY", 0x26894, "short "],
  ["FireDown", 0x26896, "short "],
  ["FirePressed", 0x26898, "short "],
  ["Events", 0x2689A, "char [256]"],
  ["ResEvent", 0x2699A, "int "],
  ["RandomEventDone", 0x2699C, "int "],
  ["talk_state", 0x2699E, "int "],
  ["RepeatScene", 0x269A0, "int "],
  ["RestartScenes", 0x269A2, "int "],
  ["InUniversalLoc", 0x269A4, "int "],
  ["SceneStartHour", 0x269A6, "int "],
  ["SceneEndHour", 0x269A8, "int "],
  ["Exclusives", 0x269AA, "int [20]"],
  ["cur_menu", 0x269D2, "struct DMenu *"],
  ["menu_action", 0x269D6, "unsigned "],
  ["FightEvent", 0x269D8, "int "],
  ["menu_choice", 0x269DA, "int "],
  ["ElapseDays", 0x269DC, "unsigned "],
  ["FileBuffer", 0x269DE, "char *"],
  ["FBuffEnd", 0x269E2, "char *"],
  ["LocTable", 0x269E6, "struct DesertLoc [15][39]"],
  ["LocCount", 0x289E4, "int "],
  ["UnivLocs", 0x289E6, "struct UniversalLoc *"],
  ["FileOff", 0x289EA, "long "],
  ["ReadUnivLocs", 0x289EE, "int "],
  ["NumScenes", 0x289F0, "int "],
  ["FirstScene", 0x289F2, "struct DScene *"],
  ["DefaultBInfo", 0x289F6, "struct BranchInfo "],
  ["LocFileOff", 0x289FA, "long "],
  ["WellsVisits", 0x289FE, "short "],
  ["EvidenceGiven", 0x28A00, "short [16]"],
  ["EvidenceSeen", 0x28A20, "short [5]"],
  ["AntInfoChoice", 0x28A2A, "short "],
  ["NextAntInfo", 0x28A2C, "short "],
  ["LBoxBrush", 0x28A2E, "struct Brush *"],
  ["LocBrush", 0x28A32, "struct Brush *"],
  ["MapBrush", 0x28A36, "struct Brush *"],
  ["CurrMapLoc", 0x28A3A, "unsigned "],
  ["MapFirst", 0x28A3C, "int "],
  ["MapResult", 0x28A3E, "int "],
  ["LBoxY", 0x28A40, "int "],
  ["MapTarget", 0x28A42, "int "],
  ["TravelTime", 0x28A44, "int "],
  ["LocBlink", 0x28A46, "int "],
  ["CursorMaxY", 0x28A48, "int "],
  ["LBoxHomeY", 0x28A4A, "int "],
  ["MapX", 0x28A4C, "long "],
  ["MapY", 0x28A50, "long "],
  ["CursorX", 0x28A54, "long "],
  ["CursorY", 0x28A58, "long "],
  ["MapMinY", 0x28A5C, "long "],
  ["WokeUp", 0x28A60, "int "],
  ["MapMusicPending", 0x28A62, "int "],
  ["unused_28A64", 0x28A64, "char [20]"],
  ["MusicOff", 0x28A78, "short "],
  ["MusicVolume", 0x28A7A, "unsigned short "],
  ["DayCMap", 0x28A7C, "unsigned short [32]"],
  ["PhoneSize", 0x28ABC, "long "],
  ["PhoneText", 0x28AC0, "char *"],
  ["FromHour", 0x28AC4, "short "],
  ["ToHour", 0x28AC6, "short "],
  ["NextHeard", 0x28AC8, "short "],
  ["CallsHeard", 0x28ACA, "short [32]"],
  ["NumEvidence", 0x28B0A, "int "],
  ["night_flag", 0x28B0C, "int "],
  ["DoorWait", 0x28B0E, "short "],
  ["CurrBackGround", 0x28B10, "char "],
  ["NewBackGround", 0x28B12, "short "],
  ["InScene", 0x28B14, "short "],
  ["DoorOpen", 0x28B16, "short "],
  ["DoorAnswered", 0x28B18, "short "],
  ["BackBrush", 0x28B1A, "struct Brush *"],
  ["DoorBackBrush", 0x28B1E, "struct Brush *"],
  ["unused_28B22", 0x28B22, "long "],
  ["BackStrip", 0x28B26, "struct Strip *"],
  ["ForeStrip", 0x28B2A, "struct Strip *"],
  ["DoorStrip", 0x28B2E, "struct Strip *"],
  ["BackDepth", 0x28B32, "long "],
  ["CastXOff", 0x28B36, "long "],
  ["CastYOff", 0x28B3A, "long "],
  ["BackName", 0x28B3E, "char [6]"],
  ["donkey_sound", 0x28B44, "char *"],
  ["donkey_length", 0x28B48, "long "],
  ["donkey_period", 0x28B4C, "int "],
  ["Fatigue", 0x28B4E, "int "],
  ["SleepHours", 0x28B50, "int "],
  ["Exhausted", 0x28B52, "int "],
  ["JustWoke", 0x28B54, "int "],
  ["DreamState", 0x28B56, "int "],
  ["AMenAtLoc", 0x28B58, "char [39][4]"],
  ["destroyed", 0x28BF4, "char [39]"],
  ["ant_mode", 0x28C1C, "int "],
  ["ant_stock", 0x28C1E, "int [4]"],
  ["ant_sel", 0x28C26, "int "],
  ["PeopleMoves", 0x28C28, "struct Strip *[10]"],
  ["PeopleNames", 0x28C50, "char [10][10]"],
  ["NumPeople", 0x28CB4, "int "],
  ["CurrPerson", 0x28CB6, "int "],
  ["speaker", 0x28CB8, "int "],
  ["PersonDX", 0x28CBA, "long "],
  ["NewPeople", 0x28CBE, "int "],
  ["GSDLoaded", 0x28CC0, "int "],
  ["SkipCast", 0x28CC2, "int "],
  ["PlacingCast", 0x28CC4, "int "],
  ["SceneHasSpeaker", 0x28CC6, "int "],
  ["text_y", 0x28CC8, "short "],
  ["LineLen", 0x28CCA, "unsigned long "],
  ["LastMessage", 0x28CCE, "char *"],
  ["text_width", 0x28CD2, "short "],
  ["SXCount", 0x28CD4, "int "],
  ["SYCount", 0x28CD6, "int "],
  ["SYOff", 0x28CD8, "unsigned long "],
  ["SXSpeed", 0x28CDC, "int "],
  ["SYSpeed", 0x28CDE, "int "],
  ["FlipFlag", 0x28CE0, "int "],
  ["OldJDir", 0x28CE2, "int "],
  ["unused_28CE4", 0x28CE4, "char [64]"],
  ["ScrWidth", 0x28D24, "int "],
  ["ScrHeight", 0x28D26, "int "],
  ["LOff", 0x28D28, "int "],
  ["ROff", 0x28D2A, "int "],
  ["UOff", 0x28D2C, "int "],
  ["DOff", 0x28D2E, "int "],
  ["BPCount", 0x28D30, "int "],
  ["LOffA", 0x28D32, "long "],
  ["UOffA", 0x28D36, "long "],
  ["StartTile", 0x28D3A, "long "],
  ["NTOff", 0x28D3E, "long "],
  ["TileW", 0x28D42, "unsigned "],
  ["TileH", 0x28D44, "unsigned "],
  ["TMapW", 0x28D46, "unsigned "],
  ["TMapH", 0x28D48, "unsigned "],
  ["STMapW", 0x28D4A, "unsigned "],
  ["STMapH", 0x28D4C, "unsigned "],
  ["TMap", 0x28D4E, "unsigned short *"],
  ["StartYPos", 0x28D52, "unsigned "],
  ["StartXPos", 0x28D54, "unsigned "],
  ["STPlanes", 0x28D56, "unsigned char *[5]"],
  ["TileOffs", 0x28D6A, "unsigned short *"],
  ["ObsDat", 0x28D6E, "unsigned char *"],
  ["TOLen", 0x28D72, "unsigned long "],
  ["ObsLen", 0x28D76, "unsigned long "],
  ["SetTMFlag", 0x28D7A, "int "],
  ["DPlanes", 0x28D7C, "unsigned char *[5]"],
  ["DPlanes1", 0x28D90, "unsigned char *[5]"],
  ["BackPlanes", 0x28DA4, "unsigned char *[5]"],
  ["BckBckPlanes", 0x28DB8, "unsigned char *[5]"],
  ["maze_order", 0x28DCC, "short [3]"],
  ["Ants", 0x28DD2, "struct AniObject [100]"],
  ["AntBMaps", 0x2966A, "struct BitMap *[32]"],
  ["DAntBMaps", 0x296EA, "struct BitMap *[8]"],
  ["DeadAntX", 0x2970A, "short [30]"],
  ["DeadAntY", 0x29746, "short [30]"],
  ["DeadAntFrame", 0x29782, "char [30]"],
  ["DeadAntCnt", 0x297A0, "short "],
  ["GetRecording", 0x297A2, "int "],
  ["AntSample", 0x297A4, "char *"],
  ["AntPer", 0x297A8, "int "],
  ["AntSize", 0x297AA, "long "],
  ["MaxAnts", 0x297AE, "short "],
  ["NumAntDests", 0x297B0, "short "],
  ["StartAnt", 0x297B2, "short "],
  ["EndAnt", 0x297B4, "short "],
  ["CloseAnt", 0x297B6, "short "],
  ["CurrAntGroup", 0x297B8, "short "],
  ["DriveEmOff", 0x297BA, "short "],
  ["AntLeaveWait", 0x297BC, "short "],
  ["AllAntsDead", 0x297BE, "short "],
  ["AntsToDrive", 0x297C0, "short "],
  ["unused_297C2", 0x297C2, "char [18]"],
  ["NestAnts", 0x297D4, "short "],
  ["NestGroup", 0x297D6, "short "],
  ["TotalAntsKilled", 0x297D8, "short "],
  ["DudeFlag", 0x297DA, "int "],
  ["unused_297DC", 0x297DC, "int "],
  ["DudeStranded", 0x297DE, "int "],
  ["RealDudeX", 0x297E0, "int "],
  ["RealDudeY", 0x297E2, "int "],
  ["StartDudeX", 0x297E4, "int "],
  ["StartDudeY", 0x297E6, "int "],
  ["DudeOff", 0x297E8, "unsigned short "],
  ["DudeCnt", 0x297EA, "short "],
  ["DudeDir", 0x297EC, "short "],
  ["DudeX", 0x297EE, "short "],
  ["DudeY", 0x297F0, "short "],
  ["ScrollDir", 0x297F2, "short "],
  ["TWPix", 0x297F4, "int "],
  ["DudeDlay", 0x297F6, "short "],
  ["GXOff", 0x297F8, "short "],
  ["GYOff", 0x297FA, "short "],
  ["ArmX", 0x297FC, "short "],
  ["ArmY", 0x297FE, "short "],
  ["ArmCount", 0x29800, "short "],
  ["ArmType", 0x29802, "short "],
  ["Flights", 0x29804, "int "],
  ["chicken_count", 0x29806, "int "],
  ["GrenadeCount", 0x29808, "short "],
  ["DynaCount", 0x2980A, "short "],
  ["DudeBMaps", 0x2980C, "struct BitMap *[32]"],
  ["ShowdownDue", 0x2988C, "int "],
  ["IceBeaten", 0x2988E, "int "],
  ["flags_end", 0x29890, "char "],
  ["unused_29892", 0x29892, "int "],
  ["WEvidence", 0x29894, "int "],
  ["game_state", 0x29896, "int "],
  ["SavedColors", 0x29898, "short [5]"],
  ["DiskLock", 0x298A2, "long "],
  ["VolumeName", 0x298A6, "char [40]"],
  ["DiskState", 0x298CE, "long "],
  ["colours", 0x298D2, "unsigned short [32]"],
  ["talk_active", 0x29912, "int "],
  ["CmdDLE", 0x29914, "struct DrawListEntry *"],
  ["LeftMargin", 0x29918, "short "],
  ["RightMargin", 0x2991A, "short "],
  ["ShowdownFight", 0x2991C, "int "],
  ["Success", 0x2991E, "int "],
  ["AntWalkedAway", 0x29920, "int "],
  ["fading", 0x29922, "int "],
  ["OnCMap", 0x29924, "unsigned short [32]"],
  ["DestCMap", 0x29964, "unsigned short [32]"],
  ["fade_mode", 0x299A4, "int "],
  ["fade_on", 0x299A6, "int "],
  ["FadeSteps", 0x299A8, "int "],
  ["FadeDelay", 0x299AA, "int "],
  ["dist_rows", 0x299AC, "char *[39]"],
  ["ArmyDoneState", 0x29A48, "int "],
  ["ant_anims", 0x29A4A, "struct Brush *[4]"],
  ["sant_anim", 0x29A5A, "struct Brush *"],
  ["xmark_anim", 0x29A5E, "struct Brush *"],
  ["SmallBox", 0x29A62, "short "],
  ["text_attr", 0x29A64, "struct TextAttr "],
  ["box_left", 0x29A6C, "long "],
  ["box_right", 0x29A70, "long "],
  ["BacksName", 0x29A74, "char *"],
  ["AntSite", 0x29A78, "short "],
  ["ScenerySP", 0x29A7A, "struct Brush *[7]"],
  ["SceneryX", 0x29A96, "long [7]"],
  ["SceneryY", 0x29AB2, "long [8]"],
  ["ShotStrip", 0x29AD2, "struct Strip *"],
  ["HandBrush", 0x29AD6, "struct Brush *"],
  ["HandFlash", 0x29ADA, "struct Brush *"],
  ["AntPriority", 0x29ADE, "short "],
  ["HandX", 0x29AE0, "short "],
  ["HandY", 0x29AE2, "short "],
  ["HandDX", 0x29AE4, "short "],
  ["HandDY", 0x29AE6, "short "],
  ["ShotLive", 0x29AE8, "short [5]"],
  ["ShotX", 0x29AF2, "short [5]"],
  ["ShotY", 0x29AFC, "short [5]"],
  ["AntDLE", 0x29B06, "struct DrawListEntry *"],
  ["HitBrush", 0x29B0A, "struct Brush *"],
  ["HitAntenna", 0x29B0E, "short "],
  ["HitX", 0x29B10, "short "],
  ["HitY", 0x29B12, "short "],
  ["AntStartBig", 0x29B14, "short "],
  ["AntVariant", 0x29B16, "short "],
  ["AntAction", 0x29B18, "short "],
  ["ant_x", 0x29B1A, "short [8]"],
  ["ant_y", 0x29B2A, "short [8]"],
  ["AntActionLen", 0x29B3A, "short "],
  ["ant_timer", 0x29B3C, "short [8]"],
  ["AntScript", 0x29B4C, "short "],
  ["AntScriptPos", 0x29B4E, "short "],
  ["AntStrips", 0x29B50, "struct Strip *[16]"],
  ["AntennaWin", 0x29B90, "struct Brush *[35]"],
  ["AntennaTipWin", 0x29C1C, "struct Brush *[35]"],
  ["AntennaAlive", 0x29CA8, "short [2]"],
  ["ant_state", 0x29CAC, "short [8]"],
  ["AntVolume", 0x29CBC, "short "],
  ["ShotsFired", 0x29CBE, "short "],
  ["ant_done", 0x29CC0, "short "],
  ["SaidEmpty", 0x29CC2, "short "],
  ["BigAntSound", 0x29CC4, "char *"],
  ["GunSound", 0x29CC8, "char *"],
  ["AntSoundPer", 0x29CCC, "short "],
  ["GunSoundPer", 0x29CCE, "short "],
  ["AntSoundLen", 0x29CD0, "long "],
  ["GunSoundLen", 0x29CD4, "long "],
  ["OffCMap", 0x29CD8, "unsigned short [33]"],
  ["VoiceSample", 0x29D1A, "char *"],
  ["MetalSample", 0x29D1E, "char *"],
  ["OpenExpSample", 0x29D22, "char *"],
  ["VoicePer", 0x29D26, "short "],
  ["MetalPer", 0x29D28, "short "],
  ["OpenExpPer", 0x29D2A, "short "],
  ["VoiceSize", 0x29D2C, "long "],
  ["MetalSize", 0x29D30, "long "],
  ["ExpSize", 0x29D34, "long "],
  ["FirstTick", 0x29D38, "short "],
  ["ChannelBusy", 0x29D3A, "short [4]"],
  ["Silence", 0x29D42, "char *"],
  ["RadioPeriod", 0x29D46, "short "],
  ["RadioLength", 0x29D48, "long "],
  ["hero_drip", 0x29D4C, "struct Strip *"],
  ["rival_drip", 0x29D50, "struct Strip *"],
  ["FightBack", 0x29D54, "struct Brush *"],
  ["drip_a", 0x29D58, "short "],
  ["drip_b", 0x29D5A, "short "],
  ["drip_spare", 0x29D5C, "long "],
  ["hero_seq", 0x29D60, "struct Strip *[16]"],
  ["rival_seq", 0x29DA0, "struct Strip *[16]"],
  ["rival_hat_seq", 0x29DE0, "struct Strip *[16]"],
  ["rival_x", 0x29E20, "short "],
  ["rival_y", 0x29E22, "short "],
  ["HeroState", 0x29E24, "short "],
  ["rival_state", 0x29E26, "short "],
  ["RivalRoutine", 0x29E28, "short "],
  ["RivalStep", 0x29E2A, "short "],
  ["StandoffTimer", 0x29E2C, "short "],
  ["hero_damage", 0x29E2E, "short "],
  ["rival_damage", 0x29E30, "short "],
  ["HeroDrain", 0x29E32, "short "],
  ["RivalDrain", 0x29E34, "short "],
  ["hero_health", 0x29E36, "short "],
  ["rival_health", 0x29E38, "short "],
  ["snd_data", 0x29E3A, "char *[5]"],
  ["snd_period", 0x29E4E, "short [5]"],
  ["snd_len", 0x29E58, "long [5]"],
  ["RivalKind", 0x29E6C, "short "],
  ["FireStrips", 0x29E6E, "struct Strip *[6]"],
  ["FireTotal", 0x29E86, "int "],
  ["FireAlive", 0x29E88, "short [8]"],
  ["FireSize", 0x29E98, "short [8]"],
  ["FireTimer", 0x29EA8, "short [8]"],
  ["SpreadTimer", 0x29EB8, "int "],
  ["EndDelay", 0x29EBA, "int "],
  ["FireSample", 0x29EBC, "char *"],
  ["FireSamplePer", 0x29EC0, "short "],
  ["FireSampleSize", 0x29EC2, "long "],
  ["cam_x", 0x29EC6, "int "],
  ["cam_y", 0x29EC8, "int "],
  ["mask_buffer", 0x29ECA, "char *"],
  ["hero_state", 0x29ECE, "int "],
  ["hero_x", 0x29ED0, "int "],
  ["hero_y", 0x29ED2, "int "],
  ["HeroSpeedX", 0x29ED4, "int "],
  ["HeroSpeedY", 0x29ED6, "int "],
  ["HeroStep", 0x29ED8, "int "],
  ["step_dir", 0x29EDA, "int "],
  ["HeroFacing", 0x29EDC, "int "],
  ["WantFacing", 0x29EDE, "int "],
  ["HeroShape", 0x29EE0, "int "],
  ["hero_count", 0x29EE2, "int "],
  ["FireCount", 0x29EE4, "int "],
  ["ant_hit_x", 0x29EE6, "short [8]"],
  ["ant_hit_y", 0x29EF6, "short [8]"],
  ["ant_dir", 0x29F06, "short [8]"],
  ["ant_frame", 0x29F16, "short [8]"],
  ["ant_live", 0x29F26, "short [8]"],
  ["QueenFrame", 0x29F36, "int "],
  ["QueenFrameDir", 0x29F38, "int "],
  ["FlameDir", 0x29F3A, "int "],
  ["FlamePower", 0x29F3C, "int "],
  ["FlameShape", 0x29F3E, "int "],
  ["FireballShape", 0x29F40, "short [4]"],
  ["FireballX", 0x29F48, "short [4]"],
  ["FireballY", 0x29F50, "short [4]"],
  ["FireballLife", 0x29F58, "short [4]"],
  ["fire_held", 0x29F60, "int "],
  ["BurnState", 0x29F62, "short [64]"],
  ["BurnKind", 0x29FE2, "short [64]"],
  ["BurnCell", 0x2A062, "short [64]"],
  ["BurnTimer", 0x2A0E2, "short [64]"],
  ["PushX", 0x2A162, "int "],
  ["PushY", 0x2A164, "int "],
  ["maze_num", 0x2A166, "int "],
  ["MazeLevel", 0x2A168, "int "],
  ["NextMazeLevel", 0x2A16A, "int "],
  ["QuakeTime", 0x2A16C, "int "],
  ["RumbleDelay", 0x2A16E, "int "],
  ["maze_over", 0x2A170, "int "],
  ["CollapseTime", 0x2A172, "int "],
  ["KillDude", 0x2A174, "int "],
  ["AntDelay", 0x2A176, "int "],
  ["ClickSample", 0x2A178, "char *"],
  ["CompairSample", 0x2A17C, "char *"],
  ["ClickPer", 0x2A180, "int "],
  ["CompairPer", 0x2A182, "int "],
  ["ClickSize", 0x2A184, "long "],
  ["CompairSize", 0x2A188, "long "],
  ["FadeInDelay", 0x2A18C, "int "],
  ["air", 0x2A18E, "int "],
  ["HatchChance", 0x2A190, "int "],
  ["air_supply", 0x2A192, "int "],
  ["GaveUp", 0x2A194, "int "],
  ["map_width", 0x2A196, "int "],
  ["map_height", 0x2A198, "int "],
  ["map_depth", 0x2A19A, "int "],
  ["map_bytes", 0x2A19C, "long "],
  ["ScrollYStep", 0x2A1A0, "int "],
  ["BlankTile", 0x2A1A2, "int "],
  ["SXPos", 0x2A1A4, "int "],
  ["SYPos", 0x2A1A6, "int "],
  ["HeroBMaps", 0x2A1A8, "struct BitMap *[43]"],
  ["MazeAntBMaps", 0x2A254, "struct BitMap *[41]"],
  ["FlameBMaps", 0x2A2F8, "struct BitMap *[66]"],
  ["spr_x", 0x2A400, "short [13]"],
  ["spr_y", 0x2A41A, "short [13]"],
  ["spr_shape", 0x2A434, "char *[13]"],
  ["hosp_copper", 0x2A468, "short *"],
  ["OldSX", 0x2A46C, "int "],
  ["OldSY", 0x2A46E, "int "],
  ["TMapLen", 0x2A470, "unsigned long "],
  ["score_size", 0x2A474, "long "],
  ["inst_size", 0x2A478, "long [10]"],
  ["ss_size", 0x2A4A0, "long [10]"],
  ["ss_data", 0x2A4C8, "char *[10]"],
  ["inst_data", 0x2A4F0, "char *[10]"],
  ["arc_length", 0x2A518, "long "],
  ["SonixInt", 0x2A51C, "struct Interrupt "],
  ["SonixBuffer", 0x2A532, "char *"],
  ["SonixDriver", 0x2A536, "long "],
  ["CiaaBase", 0x2A53A, "long "],
  ["NextBulletinHour", 0x2A53E, "int "],
  ["WGameFlag", 0x2A540, "short "],
  ["DudeDead", 0x2A542, "short "],
  ["GameOver", 0x2A544, "short "],
  ["KeyDir", 0x2A546, "short "],
  ["KeyVal", 0x2A548, "short "],
  ["VBIWait", 0x2A54A, "short "],
  ["PlaneFlag", 0x2A54C, "short "],
  ["ShadOff", 0x2A54E, "short "],
  ["JetsOn", 0x2A550, "short "],
  ["NestFlag", 0x2A552, "short "],
  ["ExpPer", 0x2A554, "short "],
  ["OffBKup", 0x2A556, "struct BitMap *"],
  ["OnBKup", 0x2A55A, "struct BitMap *"],
  ["TileScreens", 0x2A55E, "unsigned short *[184]"],
  ["BlitSize", 0x2A83E, "unsigned short "],
  ["TPerCol", 0x2A840, "unsigned short "],
  ["TCols", 0x2A842, "unsigned short "],
  ["TOff", 0x2A844, "long "],
  ["AltJX", 0x2A848, "short "],
  ["AltJY", 0x2A84A, "short "],
  ["AltJDir", 0x2A84C, "short "],
  ["AltJTrig", 0x2A84E, "short "],
  ["RealSXPos", 0x2A850, "int "],
  ["RealSYPos", 0x2A852, "int "],
  ["FlipState", 0x2A854, "int "],
  ["VBI", 0x2A856, "struct Interrupt *"],
  ["WCL", 0x2A85A, "short *"],
  ["CPlanes", 0x2A85E, "unsigned char *[5]"],
  ["CPlanes1", 0x2A872, "unsigned char *[5]"],
  ["WaitVBI", 0x2A886, "short "],
  ["OldCL", 0x2A888, "short *"],
  ["OldMC", 0x2A88C, "short "],
  ["RBarPlanes", 0x2A88E, "unsigned char *[5]"],
  ["DudeStart", 0x2A8A2, "short "],
  ["ExpBMaps", 0x2A8A4, "struct BitMap *[6]"],
  ["ExpX", 0x2A8BC, "short [30]"],
  ["ExpY", 0x2A8F8, "short [30]"],
  ["ExpDir", 0x2A934, "short [30]"],
  ["ExpCount", 0x2A970, "short [30]"],
  ["ExpMaxFrame", 0x2A9AC, "short [30]"],
  ["ExpWait", 0x2A9E8, "short [30]"],
  ["ExpType", 0x2AA24, "short [30]"],
  ["ExpW", 0x2AA60, "short [30]"],
  ["ExpH", 0x2AA9C, "short [30]"],
  ["CurrExp", 0x2AAD8, "short "],
  ["ExpOn", 0x2AADA, "short "],
  ["DudeFried", 0x2AADC, "short "],
  ["SmokeBMaps", 0x2AADE, "struct BitMap *[12]"],
  ["TankFlag", 0x2AB0E, "short "],
  ["AntSwarm", 0x2AB10, "short "],
  ["TanksAreHere", 0x2AB12, "short "],
  ["CurrAntLoc", 0x2AB14, "short "],
  ["CurrAntDir", 0x2AB16, "short "],
  ["AntsHere", 0x2AB18, "short "],
  ["AntsLoc", 0x2AB1A, "short "],
  ["AntSoundOn", 0x2AB1C, "short "],
  ["PlaneFlown", 0x2AB1E, "int "],
  ["PlaneOff", 0x2AB20, "int "],
  ["PlaneDir", 0x2AB22, "int "],
  ["PlaneMove", 0x2AB24, "int "],
  ["PlaneDly", 0x2AB26, "int "],
  ["ShadDly", 0x2AB28, "int "],
  ["PDirCnt", 0x2AB2A, "int "],
  ["WaitPX", 0x2AB2C, "unsigned "],
  ["WaitPY", 0x2AB2E, "unsigned "],
  ["WaitPXX", 0x2AB30, "int "],
  ["WaitPYY", 0x2AB32, "int "],
  ["PlaneX", 0x2AB34, "int "],
  ["PlaneY", 0x2AB36, "int "],
  ["CrashPlane", 0x2AB38, "int "],
  ["PlaneBMaps", 0x2AB3A, "struct BitMap *[13]"],
  ["PXMax", 0x2AB6E, "unsigned "],
  ["PYMax", 0x2AB70, "unsigned "],
  ["PX1", 0x2AB72, "struct Coords [4]"],
  ["TakeOff", 0x2AB82, "int "],
  ["SmokeCount", 0x2AB84, "int "],
  ["PuffCount", 0x2AB86, "int "],
  ["PFuel", 0x2AB88, "int "],
  ["PFuelCount", 0x2AB8A, "int "],
  ["PFuelDlay", 0x2AB8C, "int "],
  ["PlanePer", 0x2AB8E, "int "],
  ["PlaneSize", 0x2AB90, "long "],
  ["SmokeFlag", 0x2AB94, "int "],
  ["PlaneCrash", 0x2AB96, "int "],
  ["SmokeOK", 0x2AB98, "int "],
  ["PFuelFlag", 0x2AB9A, "int "],
  ["GoodLanding", 0x2AB9C, "int "],
  ["PlaneStranded", 0x2AB9E, "int "],
  ["AtAirport", 0x2ABA0, "int "],
  ["PlaneMoved", 0x2ABA2, "int "],
  ["JetOff", 0x2ABA4, "int "],
  ["JetXSpeed", 0x2ABA6, "int "],
  ["JetYSpeed", 0x2ABA8, "int "],
  ["JetDir", 0x2ABAA, "int "],
  ["OldJetDir", 0x2ABAC, "int "],
  ["JetX", 0x2ABAE, "short [3]"],
  ["JetY", 0x2ABB4, "short [3]"],
  ["JetsToUse", 0x2ABBA, "int "],
  ["JetCount", 0x2ABBC, "int "],
  ["WCursX", 0x2ABBE, "int "],
  ["WCursY", 0x2ABC0, "int "],
  ["WCurSpd", 0x2ABC2, "int "],
  ["JetBMaps", 0x2ABC4, "struct BitMap *[8]"],
  ["WCursor", 0x2ABE4, "struct BitMap *"],
  ["JetDirChosen", 0x2ABE8, "int "],
  ["JetNoise", 0x2ABEA, "int "],
  ["JetSampPer", 0x2ABEC, "int "],
  ["JetSampSize", 0x2ABEE, "long "],
  ["ChkX", 0x2ABF2, "short "],
  ["ChkY", 0x2ABF4, "short "],
  ["TankBMaps", 0x2ABF6, "struct BitMap *[8]"],
  ["TnkGunBMaps", 0x2AC16, "struct BitMap *[9]"],
  ["TankX", 0x2AC3A, "short [4]"],
  ["TankY", 0x2AC42, "short [4]"],
  ["TankDir", 0x2AC4A, "short [4]"],
  ["TankCounter", 0x2AC52, "short [4]"],
  ["TankOff", 0x2AC5A, "short [4]"],
  ["OldTankDir", 0x2AC62, "short [4]"],
  ["TankDead", 0x2AC6A, "short [4]"],
  ["TankDeadCnt", 0x2AC72, "short [4]"],
  ["FireXOff", 0x2AC7A, "short [4]"],
  ["FireYOff", 0x2AC82, "short [4]"],
  ["TankGunOff", 0x2AC8A, "short [4]"],
  ["TankGunDir", 0x2AC92, "short [4]"],
  ["CurrTank", 0x2AC9A, "short "],
  ["TankDly", 0x2AC9C, "short "],
  ["GunDlay", 0x2AC9E, "short [4]"],
  ["TankButtCnt", 0x2ACA6, "short "],
  ["TankFireCnt", 0x2ACA8, "short [4]"],
  ["TankShotX", 0x2ACB0, "short [4]"],
  ["TankShotY", 0x2ACB8, "short [4]"],
  ["NoGunTurn", 0x2ACC0, "short "],
  ["TankFire", 0x2ACC2, "short [4]"],
  ["TXSpd", 0x2ACCA, "short "],
  ["TYSpd", 0x2ACCC, "short "],
  ["TankSound", 0x2ACCE, "short "],
  ["TurretLimit", 0x2ACD0, "short [4]"],
  ["TurretDir", 0x2ACD8, "short [4]"],
  ["AntsInRange", 0x2ACE0, "short [4]"],
  ["TankSample", 0x2ACE8, "char *"],
  ["TankIdle", 0x2ACEC, "char *"],
  ["TankPer", 0x2ACF0, "short "],
  ["TankIPer", 0x2ACF2, "short "],
  ["TankSize", 0x2ACF4, "long "],
  ["TankISize", 0x2ACF8, "long "],
  ["ActiveTanks", 0x2ACFC, "short "],
  ["TankCount", 0x2ACFE, "short "],
  ["unused_2AD00", 0x2AD00, "int "],
  ["ObsTile", 0x2AD02, "short "],
  ["NewTileC", 0x2AD04, "short "],
  ["NewTileE", 0x2AD06, "short "],
  ["NewTileW", 0x2AD08, "short "],
  ["NewTileS", 0x2AD0A, "short "],
  ["unused_2AD0C", 0x2AD0C, "int "],
  ["NewTileN", 0x2AD0E, "short "],
  ["NewTileSE", 0x2AD10, "short "],
  ["NewTileNE", 0x2AD12, "short "],
  ["NewTileSW", 0x2AD14, "short "],
  ["NewTileNW", 0x2AD16, "short "],
  ["unused_2AD18", 0x2AD18, "long "],
  ["RBar", 0x2AD1C, "struct BitMap *"],
  ["PBar", 0x2AD20, "struct BitMap *"],
  ["RBarPlaneSize", 0x2AD24, "long "],
  ["RBarXNum", 0x2AD28, "int "],
  ["RBarDly", 0x2AD2A, "int "],
  ["OldPuffCnt", 0x2AD2C, "int "],
  ["MaxRBarItems", 0x2AD2E, "int "],
  ["RBarOn", 0x2AD30, "int "],
  ["RBarFirst", 0x2AD32, "int "],
  ["NewBar", 0x2AD34, "int "],
  ["WRP", 0x2AD36, "struct RastPort "],
  ["TransColor", 0x2AD9A, "unsigned long "],
  ["PicWidth", 0x2AD9E, "unsigned long "],
  ["BrushPSize", 0x2ADA2, "unsigned long "],
  ["TBMap", 0x2ADA6, "struct BitMap *"],
  ["TColMask", 0x2ADAA, "char **"],
  ["Date", 0x2ADAE, "struct DateStamp "],
  ["WBitMap", 0x2ADBA, "struct BitMap "],
  ["TickWait", 0x2ADE2, "short "],
  ["Scream", 0x2ADE4, "char *"],
  ["ScreamSize", 0x2ADE8, "long "],
  ["ScreamPer", 0x2ADEC, "short "],
  ["NestBMaps", 0x2ADEE, "struct BitMap *[8]"],
  ["RockArrow", 0x2AE0E, "struct BitMap *"],
  ["NestOff", 0x2AE12, "int "],
  ["NestDly", 0x2AE14, "int "],
  ["NestWait", 0x2AE16, "int "],
  ["NestOpenWait", 0x2AE18, "int "],
  ["NestAntStart", 0x2AE1A, "int "],
  ["NoNest", 0x2AE1C, "int "],
  ["ScrollShiftX", 0x2AE1E, "short "],
  ["ScrollShiftY", 0x2AE20, "short "],
  ["SYLimit", 0x2AE22, "short "],
  ["CellX", 0x2AE24, "short [12]"],
  ["CellY", 0x2AE3C, "short [12]"],
  ["CellLinks", 0x2AE54, "short [12][3]"],
  ["RoomX0", 0x2AE9C, "short [23]"],
  ["RoomY0", 0x2AECA, "short [23]"],
  ["RoomX1", 0x2AEF8, "short [23]"],
  ["RoomY1", 0x2AF26, "short [23]"],
  ["RoomDoor", 0x2AF54, "short [23]"],
  ["PathX", 0x2AF82, "short [23][12]"],
  ["PathY", 0x2B1AA, "short [23][12]"],
  ["PathWait", 0x2B3D2, "short [23][12]"],
  ["DoorKind", 0x2B5FA, "short [23]"],
  ["DoorX", 0x2B628, "short [23]"],
  ["DoorY", 0x2B656, "short [23]"],
  ["FurnKind", 0x2B684, "short [22]"],
  ["FurnX", 0x2B6B0, "short [22]"],
  ["FurnY", 0x2B6DC, "short [22]"],
  ["HeroCell", 0x2B708, "int "],
  ["HeroRoom", 0x2B70A, "int "],
  ["HideX", 0x2B70C, "int "],
  ["HideY", 0x2B70E, "int "],
  ["HideKind", 0x2B710, "int "],
  ["HideFrame", 0x2B712, "int "],
  ["DoorSlow", 0x2B714, "int "],
  ["DoorChase", 0x2B716, "int "],
  ["MedsNear", 0x2B718, "int "],
  ["CaughtTime", 0x2B71A, "int "],
  ["WheelX", 0x2B71C, "short [1]"],
  ["WheelY", 0x2B71E, "short [1]"],
  ["LiftState", 0x2B720, "int "],
  ["LiftOpen", 0x2B722, "int "],
  ["LiftDelay", 0x2B724, "int "],
  ["MedType", 0x2B726, "short [12]"],
  ["MedX", 0x2B73E, "short [12]"],
  ["MedY", 0x2B756, "short [12]"],
  ["MedHomeX", 0x2B76E, "short [12]"],
  ["MedHomeY", 0x2B786, "short [12]"],
  ["staff_u1", 0x2B79E, "short [12]"],
  ["staff_u2", 0x2B7B6, "short [12]"],
  ["MedGoalX", 0x2B7CE, "short [12]"],
  ["MedGoalY", 0x2B7E6, "short [12]"],
  ["MedDodge", 0x2B7FE, "short [12]"],
  ["MedDodgeX", 0x2B816, "short [12]"],
  ["MedDodgeY", 0x2B82E, "short [12]"],
  ["MedLastRoom", 0x2B846, "short [12]"],
  ["MedRoute", 0x2B85E, "short [12]"],
  ["MedStep", 0x2B876, "short [12]"],
  ["MedWait", 0x2B88E, "short [12]"],
  ["MedTimer", 0x2B8A6, "short [12]"],
  ["MedShape", 0x2B8BE, "short [12]"],
  ["MedFrame", 0x2B8D6, "short [12]"],
  ["MedFrameStep", 0x2B8EE, "short [12]"],
  ["MedDir", 0x2B906, "short [12]"],
  ["staff_u3", 0x2B91E, "short [12]"],
  ["MedState", 0x2B936, "short [12]"],
  ["MedCell", 0x2B94E, "short [12]"],
  ["MedPrevCell", 0x2B966, "short [12]"],
  ["MedNextCell", 0x2B97E, "short [12]"],
  ["CurrFloor", 0x2B996, "int "],
  ["NewFloor", 0x2B998, "int "],
  ["RoomsTaken", 0x2B99A, "long "],
  ["Alarm", 0x2B99E, "int "],
  ["SafeNum", 0x2B9A0, "int "],
  ["hosp_r1", 0x2B9A2, "int "],
  ["hosp_r2", 0x2B9A4, "int "],
  ["hosp_r3", 0x2B9A6, "int "],
  ["NurseCall", 0x2B9A8, "int "],
  ["DoorShapes", 0x2B9AA, "struct BitMap *[8]"],
  ["HideShapes", 0x2B9CA, "struct BitMap *[23]"],
  ["WheelShapes", 0x2BA26, "struct BitMap *[17]"],
  ["doctor_shapes", 0x2BA6A, "struct BitMap *[40]"],
  ["nurse_shapes", 0x2BB0A, "struct BitMap *[40]"],
  ["costume_shapes", 0x2BBAA, "struct BitMap *[40]"],
  ["safe_shapes", 0x2BC4A, "struct BitMap *[16]"],
  ["sfx_there", 0x2BC8A, "char *"],
  ["sfx_get_him", 0x2BC8E, "char *"],
  ["sfx_goes", 0x2BC92, "char *"],
  ["sfx_thats_him", 0x2BC96, "char *"],
  ["sfx_bell", 0x2BC9A, "char *"],
  ["sfx_scream", 0x2BC9E, "char *"],
  ["ThereGuyPeriod", 0x2BCA2, "short "],
  ["GetHimPeriod", 0x2BCA4, "short "],
  ["GoesPeriod", 0x2BCA6, "short "],
  ["ThatsHimPeriod", 0x2BCA8, "short "],
  ["BellPeriod", 0x2BCAA, "short "],
  ["ScreamPeriod", 0x2BCAC, "short "],
  ["sfx_there_size", 0x2BCAE, "long "],
  ["sfx_get_him_size", 0x2BCB2, "long "],
  ["sfx_goes_size", 0x2BCB6, "long "],
  ["sfx_thats_him_size", 0x2BCBA, "long "],
  ["sfx_bell_size", 0x2BCBE, "long "],
  ["sfx_scream_size", 0x2BCC2, "long "],
  ["unused_2BCC6", 0x2BCC6, "long "],
  ["swerve", 0x2BCCA, "int "],
  ["swerve_shift", 0x2BCCC, "int "],
  ["swerve_time", 0x2BCCE, "int "],
  ["run_done", 0x2BCD0, "int "],
  ["rod_frame", 0x2BCD2, "int "],
  ["IceSwerved", 0x2BCD4, "int "],
  ["car_int", 0x2BCD6, "struct Interrupt *"],
  ["scroll_reg", 0x2BCDA, "int "],
  ["stripe_phase", 0x2BCDC, "int "],
  ["speed", 0x2BCDE, "int "],
  ["bpl_offset", 0x2BCE0, "long "],
  ["scroll_offset", 0x2BCE4, "long "],
  ["mtns_bm", 0x2BCE8, "struct BitMap *"],
  ["mtns1_bm", 0x2BCEC, "struct BitMap *"],
  ["car_bitmap", 0x2BCF0, "struct BitMap "],
  ["ShakeDown", 0x2BD18, "int "],
  ["roof_pal", 0x2BD1A, "short [32]"],
  ["mtns_pal", 0x2BD5A, "short [32]"],
  ["dash_pal", 0x2BD9A, "short [32]"],
  ["roof_bm", 0x2BDDA, "struct BitMap *"],
  ["hood", 0x2BDDE, "struct BitMap *"],
  ["dash_bm", 0x2BDE2, "struct BitMap *"],
  ["copper_base", 0x2BDE6, "short *"],
  ["crash_sample", 0x2BDEA, "char *"],
  ["idle_sample", 0x2BDEE, "char *"],
  ["skid_sample", 0x2BDF2, "char *"],
  ["CrashPeriod", 0x2BDF6, "int "],
  ["IdlePeriod", 0x2BDF8, "int "],
  ["SkidPeriod", 0x2BDFA, "int "],
  ["CrashLength", 0x2BDFC, "long "],
  ["IdleLength", 0x2BE00, "long "],
  ["SkidLength", 0x2BE04, "long "],
  ["car_rp", 0x2BE08, "struct RastPort "],
  ["area_info", 0x2BE6C, "struct AreaInfo "],
  ["tmp_ras", 0x2BE84, "struct TmpRas "],
  ["area_buf", 0x2BE8C, "char [500]"],
  ["tmpras_buf", 0x2C080, "char *"],
  ["last_steer", 0x2C084, "int "],
  ["road_pad", 0x2C086, "int "],
  ["road_ly", 0x2C088, "long "],
  ["road_ry", 0x2C08C, "long "],
  ["road_lx", 0x2C090, "long "],
  ["road_rx", 0x2C094, "long "],
  ["road_cx", 0x2C098, "long "],
  ["road_vx", 0x2C09C, "long "],
  ["road_crash", 0x2C0A0, "int "],
  ["rod_shapes", 0x2C0A2, "struct BitMap *[18]"],
  ["swerve_shapes", 0x2C0EA, "struct BitMap *[2]"],
  ["rod_delay", 0x2C0F2, "int "],
  ["rod_steps", 0x2C0F4, "int "],
  ["rod_x", 0x2C0F6, "int "],
  ["swerve_frame", 0x2C0F8, "int "],
  ["swerve_x", 0x2C0FA, "int "],
  ["swerve_y", 0x2C0FC, "int "],
  ["swerve_dx", 0x2C0FE, "int "],
  ["hit_left", 0x2C100, "int "],
  ["hit_right", 0x2C102, "int "],
  ["chicken_done", 0x2C104, "char [6]"],
  ["DrawDepth", 0x2C10A, "unsigned "],
  ["FrameCount", 0x2C10C, "long "],
  ["palette_dirty", 0x2C110, "int "],
  ["FrameTicks", 0x2C112, "int "],
  ["FrameWait", 0x2C114, "int "],
  ["FadeEndCMap", 0x2C116, "unsigned short [32]"],
  ["FadeLevel", 0x2C156, "unsigned short [32][3]"],
  ["FadeDelta", 0x2C216, "short [32][3]"],
  ["CycleCMap", 0x2C2D6, "unsigned short [32]"],
  ["Cycling", 0x2C316, "int "],
  ["CycleOn", 0x2C318, "int "],
  ["FadeCount", 0x2C31A, "int "],
  ["FadeReload", 0x2C31C, "int "],
  ["FadeTimer", 0x2C31E, "int "],
  ["CycleMap", 0x2C320, "char [32]"],
  ["CRanges", 0x2C340, "struct CRange [4]"],
  ["ObjCount", 0x2C360, "int "],
  ["NameLen", 0x2C362, "int "],
  ["NameBuf", 0x2C364, "char [256]"],
  ["mouse_dx", 0x2C464, "int "],
  ["mouse_dy", 0x2C466, "int "],
  ["unused_2C468", 0x2C468, "char [6]"],
  ["StartDirLock", 0x2C46E, "long "],
  ["MoveCalls", 0x2C472, "int (*)()[16]"],
  ["blt_flags", 0x2C4B2, "short "],
  ["blt_afwm", 0x2C4B4, "unsigned short "],
  ["blt_alwm", 0x2C4B6, "unsigned short "],
  ["blt_amod", 0x2C4B8, "short "],
  ["blt_bmod", 0x2C4BA, "short "],
  ["blt_cmod", 0x2C4BC, "short "],
  ["blt_dmod", 0x2C4BE, "short "],
  ["SmashHasColors", 0x2C4C0, "int "],
  ["SmashHdr", 0x2C4C2, "struct SmashHeader "],
  ["LZWBuff", 0x2C4D8, "char *"],
  ["unused_2C4DC", 0x2C4DC, "char [80]"],
  ["StripRunning", 0x2C52C, "short "],
  ["arc_active", 0x2C52E, "int "],
  ["arc_fh", 0x2C530, "long "],
  ["arc_dir", 0x2C534, "char *"],
  ["arc_name", 0x2C538, "char [50]"],
  ["arc_dir_size", 0x2C56A, "long "],
  ["arc_count", 0x2C56E, "unsigned "],
  ["nbits", 0x2C570, "short "],
  ["extra_bits", 0x2C572, "short "],
  ["max_value", 0x2C574, "short "],
  ["max_free", 0x2C576, "short "],
  ["flush_code", 0x2C578, "short "],
  ["next_code", 0x2C57A, "short "],
  ["prefix_code", 0x2C57C, "short *"],
  ["oldcode", 0x2C580, "short "],
  ["incode", 0x2C582, "short "],
  ["append_character", 0x2C584, "char *"],
  ["unused_2C588", 0x2C588, "long "],
  ["decode_stack", 0x2C58C, "char [4000]"],
  ["input_bit_count", 0x2D52C, "short "],
  ["input_bit_buffer", 0x2D52E, "long "],
  ["LZWFileSize", 0x2D532, "long "],
  ["LZWDataSize", 0x2D536, "long "],
  ["inbuff", 0x2D53A, "char *"],
  ["LZWInBuf", 0x2D53E, "char *"],
  ["finchar", 0x2D542, "char "],
  ["lz_running", 0x2D544, "short "],
];
export const VARS_STRUCTS = {"Node": [["ln_Succ", "struct Node", true, []], ["ln_Pred", "struct Node", true, []], ["ln_Type", "unsigned char", false, []], ["ln_Pri", "char", false, []], ["ln_Name", "char", true, []]], "Interrupt": [["is_Node", "struct Node", false, []], ["is_Data", "char", true, []], ["is_Code", "void", true, []]], "BitMap": [["BytesPerRow", "unsigned short", false, []], ["Rows", "unsigned short", false, []], ["Flags", "unsigned char", false, []], ["Depth", "unsigned char", false, []], ["pad", "unsigned short", false, []], ["Planes", "unsigned char", true, [8]]], "AreaInfo": [["VctrTbl", "short", true, []], ["VctrPtr", "short", true, []], ["FlagTbl", "char", true, []], ["FlagPtr", "char", true, []], ["Count", "short", false, []], ["MaxCount", "short", false, []], ["FirstX", "short", false, []], ["FirstY", "short", false, []]], "TmpRas": [["RasPtr", "char", true, []], ["Size", "long", false, []]], "RastPort": [["Layer", "struct Layer", true, []], ["BitMap", "struct BitMap", true, []], ["AreaPtrn", "unsigned short", true, []], ["TmpRas", "struct TmpRas", true, []], ["AreaInfo", "struct AreaInfo", true, []], ["GelsInfo", "struct GelsInfo", true, []], ["Mask", "unsigned char", false, []], ["FgPen", "char", false, []], ["BgPen", "char", false, []], ["AOlPen", "char", false, []], ["DrawMode", "char", false, []], ["AreaPtSz", "char", false, []], ["linpatcnt", "char", false, []], ["dummy", "char", false, []], ["Flags", "unsigned short", false, []], ["LinePtrn", "unsigned short", false, []], ["cp_x", "short", false, []], ["cp_y", "short", false, []], ["minterms", "unsigned char", false, [8]], ["PenWidth", "short", false, []], ["PenHeight", "short", false, []], ["Font", "struct TextFont", true, []], ["AlgoStyle", "unsigned char", false, []], ["TxFlags", "unsigned char", false, []], ["TxHeight", "unsigned short", false, []], ["TxWidth", "unsigned short", false, []], ["TxBaseline", "unsigned short", false, []], ["TxSpacing", "short", false, []], ["RP_User", "char", true, []], ["longreserved", "unsigned long", false, [2]], ["wordreserved", "unsigned short", false, [7]], ["reserved", "unsigned char", false, [8]]], "TextAttr": [["ta_Name", "char", true, []], ["ta_YSize", "unsigned short", false, []], ["ta_Style", "unsigned char", false, []], ["ta_Flags", "unsigned char", false, []]], "DateStamp": [["ds_Days", "long", false, []], ["ds_Minute", "long", false, []], ["ds_Tick", "long", false, []]], "BranchInfo": [["branchNum", "char", false, []], ["day", "char", false, []], ["loc", "char", false, []], ["scen", "char", false, []]], "DesertLoc": [["fileOffset", "unsigned long", false, []], ["visitFlag", "unsigned long", false, []], ["uVisitFlag", "unsigned long", false, []], ["scenario", "unsigned char", false, []], ["evidence", "unsigned char", false, []]], "CRange": [["count", "short", false, []], ["rate", "short", false, []], ["flags", "short", false, []], ["low", "unsigned char", false, []], ["high", "unsigned char", false, []]], "SmashHeader": [["body_size", "unsigned long", false, []], ["w", "short", false, []], ["h", "short", false, []], ["grabx", "short", false, []], ["graby", "short", false, []], ["depth", "char", false, []], ["masking", "char", false, []], ["transparentColor", "short", false, []], ["SrcDstMap", "unsigned long", false, []], ["flags", "unsigned short", false, []]], "AniObject": [["x", "unsigned short", false, []], ["y", "unsigned short", false, []], ["oldx", "unsigned short", false, []], ["oldy", "unsigned short", false, []], ["dx", "unsigned short", false, []], ["dy", "unsigned short", false, []], ["wait", "char", false, []], ["currframe", "char", false, []], ["framecnt", "char", false, []], ["dir", "char", false, []], ["oldir", "char", false, []], ["framedir", "char", false, []], ["follow", "char", false, []], ["active", "char", false, []], ["collide", "char", false, []], ["onScreen", "char", false, []]], "Coords": [["x", "short", false, []], ["y", "short", false, []]]};
