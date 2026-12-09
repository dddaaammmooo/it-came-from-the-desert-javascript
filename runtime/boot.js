// runtime/boot.js - starts the game: units, sound, the frame clock.
// The frame clock (E.clock) is slaved to the audio clock (the AudioContext's sample
// clock, in seconds) so that pictures and sound share one timeline; before audio exists,
// or if it fails, performance.now() stands in. requestAnimationFrame only decides how
// often we catch up: every frame due is processed in order, then the screen shows the
// latest one.
import { C, E, G, GameExit, cstr, startUnits } from "./core.js";
export const BOOT = (() => {
  let aligned = false, running = false;
  function seconds(){
    const a = E.audio.seconds();
    return a !== null ? a : performance.now() / 1000;
  }
  async function frame(){
    try {
      const t = seconds();
      if (!aligned){ E.clock.setBase(t); aligned = true; }
      await E.clock.runUntil(t);
      E.audio.flush();
      E.screen.present();                       // copy the last rendered frame to the canvas
    } catch (e) { fatal(e); return; }
    if (running) requestAnimationFrame(frame);
  }
  function fatal(e){
    running = false;
    console.error(e);
    const el = document.getElementById('fatal');
    if (el){
      // the first frames of the stack name the routine, so a report pins down the spot
      const at = (e && e.stack || '').split('\n').slice(1, 4).map(l => (l.match(/at (?:async )?(?:Object\.)?([\w$.]+)/) || [])[1]).filter(Boolean);
      el.hidden = false; el.textContent = 'The game stopped: ' + (e && e.message || e) + (at.length ? ' (in ' + at.join(' < ') + ')' : '');
    }
  }
  async function launchMinigame(mode){
    C.InitSonix();
    await C.InitNewDos();
    await C.AllocLZWTables();
    G.GfxBase = G.LayersBase = G.IntuitionBase = 1;
    if (!(await C.OpenInputHandler())) return;
    await C.StartVBI();
    for (let slot = 0; slot < 16; slot++) G.MoveCalls[slot] = 0;
    G.SoundOn = 1;
    await C.ClearEvents();
    G.CurrMapLoc = 2;
    G.DDay = 5;
    G.DHour = 9;
    G.TotalAntsKilled = 0;
    await C.ForgetCalls();
    await C.ResetArmy();
    await C.reset_chicken();
    await C.InitResFlags();
    await C.InitRandom();
    await C.InitEvidence();
    await C.AllocSilence();
    await C.ResetMusic();
    await C.ClearLocTable();
    await C.InitMap();
    await C.InitScreenMap();
    await C.PickMazes();
    await C.InitSleep();
    G.Flights = 0;
    G.WEvidence = 0;
    G.FirePressed = G.JoyY = G.JoyX = G.FireDown = 0;
    await C.OpenAniDisplay();
    await C.open_font(cstr('newnem.font'), 7);
    G.game_state = 0;
    G.night_flag = 0;
    await C.StartClockVBI();
    G.BattleDone = 0;
    if (mode === 'hospital') await C.HospGame();
    else if (mode === 'chicken') await C.ChickenRun();
    else if (mode === 'flight') await C.WGame(6);
    else if (mode === 'town') { G.CurrMapLoc = 11; await C.WGame(2); }
    else if (mode === 'bigant') {
      G.CurrMapLoc = 0;
      G.CurrBackGround = 1;
      G.BackName = cstr('!B01');
      G.DreamState = 0;
      await C.BigAntGame();
    }
    else if (mode === 'nightmare') {
      G.CurrBackGround = 35;
      G.BackName = cstr('!B35');
      G.DreamState = 1;
      await C.BigAntGame();
    }
    else if (mode === 'knife') await C.KnifeFight();
    else if (mode === 'fire') await C.FireGame();
    else if (mode === 'maze') await C.UnderGame();
    await C.UnloadSong();
    await C.FreeAllBrushes();
    running = false;
    if (typeof location !== 'undefined') location.reload();
  }
  const SLOT_PREFIX = 'icftd.slot.';
  const b64enc = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
  const b64dec = (s) => { const bin = atob(s), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
  function readBag() {
    try { return window.name && window.name.startsWith('{"icftd') ? JSON.parse(window.name) : {}; } catch { return {}; }
  }
  function kvGet(k) {
    try { return localStorage.getItem(k); } catch { return readBag()[k] ?? null; }
  }
  function kvSet(k, v) {
    try { localStorage.setItem(k, v); return true; } catch {
      try { const b = readBag(); b[k] = v; window.name = JSON.stringify(b); return true; } catch (e) { console.error('save failed', e); return false; }
    }
  }
  function kvDel(k) {
    try { localStorage.removeItem(k); } catch {
      try { const b = readBag(); delete b[k]; window.name = JSON.stringify(b); } catch {}
    }
  }
  const SAVE_COMMENTS = {
    SaveStart: 'Save block header marker (3 ints)',
    DDay: 'Current day of June (min 1, max 15; 1=June 1, 15=June 15)',
    DHour: 'Current hour of day (min 0, max 23; 24-hour clock)',
    game_minutes: 'Current minute within the hour (min 0, max 59)',
    CurrMapLoc: 'Current town map location ID (min 0, max 40; see Location ID Reference above)',
    last_location: 'Previous town map location ID visited (min 0, max 40)',
    AutoLoc: 'Auto-enter next location without returning to map (0=no, 1=yes)',
    index_reset: 'Reset scene index on next load (0=no, 1=yes)',
    PauseClock: 'In-game clock paused flag (0=running, 1=paused)',
    GamePaused: 'Game paused flag (0=no, 1=yes)',
    TiredState: 'Player fatigue tier (min 0, max 2; 0=normal, 1=tired, 2=exhausted)',
    scene_redraw: 'Force current scene background redraw (0=no, 1=yes)',
    intro_skip: 'Skip intro sequence flag (0=no, 1=yes)',
    ants_seen: 'Whether player has encountered giant ants (0=no, 1=yes)',
    keep_display: 'Keep current display open across scene transition (0=no, 1=yes)',
    Fatigue: 'Current fatigue points (min 0, max 24; 0=rested, <18=rested, >=24=exhausted; sleep recovers 3/hr)',
    Exhausted: 'Exhausted flag (0=no, 1=yes; triggers at Fatigue >= 24)',
    DreamState: 'Giant-ant nightmare state (0=not yet, 1=done, 2=running)',
    TotalAntsKilled: 'Total giant ants killed in the campaign (min 0)',
    ammo: 'Pistol rounds remaining for Giant Ant encounters (min 0, max 12; default 12)',
    Flights: 'Number of biplane flights taken at Hilbers Field (min 0)',
    WEvidence: 'Ant evidence points found in overhead war game (min 0)',
    FuelBatches: 'Fuel batches available for flights/equipment (min 0)',
    last_day: 'Last day recorded for hospital/ant events (min 0, max 15)',
    HourDim: 'Daylight/sky darkening per hour of day (25 entries; min 0=brightest midday, max 8=darkest night)',
    PhonePlaces: 'Phone directory place flags (7 entries; 0=not yet called, 1=called)',
    PlaceOutdoors: 'Outdoors flag per location ID 0-41 (0=indoors, 1=outdoors; controls day/night sky shading)',
    TWinBrush: 'Internal pointer handle to text window brush (0=none)',
    TWinUp: 'Text window open state (0=closed, 1=open)',
    WinLoseFlag: 'Campaign end state (0=playing, 1=won, 2-3=lost)',
    SoundOn: 'Sound enabled flag (0=off, 1=on)',
    StreetBattle: 'Whether last battle was a downtown street battle (0=no, 1=yes)',
    LabBattleWon: 'University Lab ant battle won flag (0=no, 1=yes)',
    IceBeaten: 'Knife fight showdown with Ice won flag (0=no, 1=yes)',
    ShowdownDue: 'Knife fight showdown with Ice pending (0=no, 1=yes)',
    FlightTaken: 'Biplane flight taken flag (0=no, 1=yes)',
    DayOver: 'End-of-day flag (0=no, 1=yes)',
    chicken_count: 'Number of Chicken minigame runs played (min 0)',
    GrenadeCount: 'Grenades remaining in overhead war game (min 0)',
    DynaCount: 'Dynamite sticks remaining for ant nest/war game (min 0)',
    maze_order: 'Randomized order of the 3 underground ant nest mazes (3 entries)',
    NestAnts: 'Number of ants remaining in the underground nest (min 0)',
    NestGroup: 'Current ant group index in the underground nest (min 0)',
    AllAntsDead: 'All ants eliminated in current war battle (0=no, 1=yes)',
    AntsToDrive: 'Remaining ants to drive off in current battle (min 0)',
    DudeStranded: 'Player stranded in desert after crash/battle (0=no, 1=yes)',
    Events: '256 story/world event flags (0=off, 1=on)',
    LineLen: 'Current text line length in characters',
    LastMessage: 'Pointer/ID of the last status message shown',
    text_width: 'Current text column width in pixels',
    SXCount: 'Horizontal scroll step counter in overhead map',
    SYCount: 'Vertical scroll step counter in overhead map',
    SYOff: 'Vertical scroll pixel offset in overhead map',
    SXSpeed: 'Horizontal scroll speed in pixels per frame',
    SYSpeed: 'Vertical scroll speed in pixels per frame',
    FlipFlag: 'Double-buffer display flip toggle (0 or 1)',
    OldJDir: 'Previous frame joystick direction (0-8)',
    ScrWidth: 'Active tilemap viewport width in pixels',
    ScrHeight: 'Active tilemap viewport height in pixels',
    LOff: 'Left tilemap scroll boundary offset',
    ROff: 'Right tilemap scroll boundary offset',
    UOff: 'Top tilemap scroll boundary offset',
    DOff: 'Bottom tilemap scroll boundary offset',
    BPCount: 'Bitplane count of active bitmap (1-5)',
    LOffA: 'Adjusted left scroll offset for ant spawning',
    UOffA: 'Adjusted top scroll offset for ant spawning',
    StartTile: 'Starting tile index for current overhead map',
    NTOff: 'Next tile row offset in tilemap renderer',
    TileW: 'Tile width in pixels (16)',
    TileH: 'Tile height in pixels (16)',
    TMapW: 'Tilemap width in tiles',
    TMapH: 'Tilemap height in tiles',
    STMapW: 'Sub-tilemap width in tiles',
    STMapH: 'Sub-tilemap height in tiles',
    TMap: 'Pointer to active tilemap data buffer',
    StartYPos: 'Initial Y scroll position on overhead map',
    StartXPos: 'Initial X scroll position on overhead map',
    STPlanes: 'Source tile bitplane pointers (5 planes)',
    TileOffs: 'Pointer to tile offset lookup table',
    ObsDat: 'Pointer to obstacle collision map data (obs.dat)',
    TOLen: 'Byte length of tile offset table',
    ObsLen: 'Byte length of obstacle collision data',
    SetTMFlag: 'Tilemap initialized flag (0=no, 1=yes)',
    DPlanes: 'Front display bitplane pointers (5 planes)',
    DPlanes1: 'Back display bitplane pointers (5 planes)',
    BackPlanes: 'Saved background bitplane pointers (5 planes)',
    BckBckPlanes: 'Secondary background bitplane pointers (5 planes)',
    Ants: 'Active overhead war-game ant entity structs (up to 100)',
    AntBMaps: 'Live ant sprite bitmap pointers (32 frames)',
    DAntBMaps: 'Dead ant sprite bitmap pointers (8 frames)',
    DeadAntX: 'X coordinates of dead ant bodies on map (30 slots)',
    DeadAntY: 'Y coordinates of dead ant bodies on map (30 slots)',
    DeadAntFrame: 'Animation frame of each dead ant body (30 slots)',
    DeadAntCnt: 'Number of dead ant bodies currently on map (0-30)',
    GetRecording: 'Demo/recording playback flag (0=off, 1=on)',
    AntSample: 'Audio heap handle for ant sound effect',
    AntPer: 'Paula playback period for ant sound effect',
    AntSize: 'Byte length of ant sound effect',
    MaxAnts: 'Maximum simultaneous ants active in current battle',
    NumAntDests: 'Number of ant destination waypoints',
    StartAnt: 'First active ant index in current group',
    EndAnt: 'Last active ant index in current group',
    CloseAnt: 'Index of nearest ant to player',
    CurrAntGroup: 'Current ant wave/group index',
    DriveEmOff: 'Flag set when ants are retreating (0=no, 1=yes)',
    AntLeaveWait: 'Frame countdown before retreating ants despawn',
    DudeFlag: 'Player active in overhead war game (0=no, 1=yes)',
    RealDudeX: 'Player world X coordinate in overhead map',
    RealDudeY: 'Player world Y coordinate in overhead map',
    StartDudeX: 'Player starting X coordinate in overhead map',
    StartDudeY: 'Player starting Y coordinate in overhead map',
    DudeOff: 'Player sprite byte offset in bitplane',
    DudeCnt: 'Player walk animation frame counter',
    DudeDir: 'Player facing direction (0-7)',
    DudeX: 'Player screen-relative X coordinate',
    DudeY: 'Player screen-relative Y coordinate',
    ScrollDir: 'Current overhead map scroll direction',
    TWPix: 'Tile width in pixels for player collision',
    DudeDlay: 'Player movement frame delay counter',
    GXOff: 'Grenade/explosion X offset',
    GYOff: 'Grenade/explosion Y offset',
    ArmX: 'Army/weapon aim X coordinate',
    ArmY: 'Army/weapon aim Y coordinate',
    ArmCount: 'Active army unit/weapon counter',
    ArmType: 'Active weapon/army unit type',
    DudeBMaps: 'Player sprite bitmap pointers (32 frames)',
  };
  function commentFor(k) {
    if (SAVE_COMMENTS[k]) return SAVE_COMMENTS[k];
    if (/^unused_/i.test(k)) return 'Unused Amiga BSS padding bytes (do not edit)';
    if (/Plane|BMap|Tile|TMap|Scr|Off|Flip|Scroll/i.test(k)) return 'Internal graphics/tilemap runtime state';
    if (/Ant/i.test(k)) return 'Overhead war-game ant entity/group state';
    if (/Dude|Arm|GX|GY/i.test(k)) return 'Overhead war-game player sprite/weapon state';
    if (/Phone|Call/i.test(k)) return 'Telephone conversation tracking state';
    if (/Army|Unit|Tank/i.test(k)) return 'National Guard / army unit deployment state';
    return 'Internal game state variable';
  }
  function formatYamlValue(v, indent) {
    if (v == null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) {
      if (v.length === 0) return '[]';
      const allPrim = v.every((x) => x == null || typeof x !== 'object');
      if (allPrim) {
        const inline = `[${v.map((x) => JSON.stringify(x)).join(', ')}]`;
        if (inline.length <= 100) return inline;
        const pad = ' '.repeat(indent + 2);
        const rows = [];
        for (let i = 0; i < v.length; i += 16) {
          rows.push(pad + v.slice(i, i + 16).map((x) => JSON.stringify(x)).join(', '));
        }
        return `[\n${rows.join(',\n')}\n${' '.repeat(indent)}]`;
      }
      const pad = ' '.repeat(indent + 2);
      return '\n' + v.map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const entries = Object.entries(item);
          if (!entries.length) return `${pad}- {}`;
          return entries.map(([k, val], idx) =>
            `${idx === 0 ? `${pad}- ` : `${pad}  `}${k}: ${formatYamlValue(val, indent + 4)}`
          ).join('\n');
        }
        return `${pad}- ${formatYamlValue(item, indent + 2)}`;
      }).join('\n');
    }
    const entries = Object.entries(v);
    if (!entries.length) return '{}';
    const pad = ' '.repeat(indent + 2);
    return '\n' + entries.map(([k, val]) => `${pad}${k}: ${formatYamlValue(val, indent + 2)}`).join('\n');
  }
  const EVENT_NAMES = {
    21: ['mayorAlertAsked', 'Asked Mayor to sound the town alert'],
    31: ['jackieAtFarm', 'Jackie is hiding at Cook\'s Stud Farm'],
    36: ['savedWells', 'Rescued Dr. Wells'],
    37: ['savedElmer', 'Rescued Elmer'],
    38: ['savedIda', 'Rescued Ida'],
    39: ['flightBiplaneTaken', 'Took a biplane flight at Hilbers Field'],
    40: ['armoryWarned', 'Warned the National Guard Armory'],
    44: ['jackieAtQuarry', 'Jackie is hiding at the Quarry'],
    52: ['showdownKnife', 'Knife fight showdown with Ice triggered'],
    53: ['wellsOutOfOffice', 'Dr. Wells is out of his office'],
    54: ['battleMinesWon', 'Won ant battle at the Mines / Ore Plant'],
    55: ['armoryWon', 'Won ant battle at the Armory'],
    57: ['armoryDefeat', 'Defeated at the Armory'],
    197: ['storyLastDaySiege', 'Final day downtown siege started'],
    220: ['storySawGiantAnt', 'Player has encountered a giant ant'],
    225: ['evidenceAnalysedMeteorFragment', 'Evidence #1 (Meteor fragment) analysed by Dr. Wells at University Lab'],
    226: ['evidenceAnalysedAntSample', 'Evidence #2 (Giant ant sample) analysed by Dr. Wells at University Lab'],
    227: ['evidenceAnalysedRadioactiveSoil', 'Evidence #3 (Radioactive soil/rock) analysed by Dr. Wells at University Lab'],
    228: ['evidenceAnalysedAntEgg', 'Evidence #4 (Ant egg/nest sample) analysed by Dr. Wells at University Lab'],
    233: ['storyAntWarActive', 'Full ant war / martial law active'],
    234: ['evidenceAllCollected', 'All 4 ant evidence items collected and verified'],
    235: ['evidenceCarriedMeteorFragment', 'Currently carrying Evidence #1 (Meteor fragment)'],
    236: ['evidenceCarriedAntSample', 'Currently carrying Evidence #2 (Giant ant sample)'],
    237: ['evidenceCarriedRadioactiveSoil', 'Currently carrying Evidence #3 (Radioactive soil/rock)'],
    238: ['evidenceCarriedAntEgg', 'Currently carrying Evidence #4 (Ant egg/nest sample)'],
    240: ['evidenceFindableMeteorFragment', 'Evidence #1 (Meteor fragment) still available to find in the world'],
    241: ['evidenceFindableAntSample', 'Evidence #2 (Giant ant sample) still available to find in the world'],
    242: ['evidenceFindableRadioactiveSoil', 'Evidence #3 (Radioactive soil/rock) still available to find in the world'],
    243: ['evidenceFindableAntEgg', 'Evidence #4 (Ant egg/nest sample) still available to find in the world'],
    245: ['hospitalKnife', 'Hospitalised from knife fight'],
    246: ['hospitalChicken', 'Hospitalised from Chicken crash'],
    249: ['hospitalFire', 'Hospitalised from fire'],
    252: ['hospitalCollapsed', 'Hospitalised after collapsing from exhaustion'],
    253: ['hospitalEscapeCaught', 'Caught during Hospital Escape'],
  };
  const EVENT_INDEX_BY_NAME = Object.fromEntries(Object.entries(EVENT_NAMES).map(([i, [n]]) => [n, Number(i)]));
  function eventsArrayToNamed(arr) {
    const out = {};
    for (const [idxStr, [name]] of Object.entries(EVENT_NAMES)) {
      out[name] = Boolean(arr[Number(idxStr)]);
    }
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && !EVENT_NAMES[i]) out[`flag${i}`] = true;
    }
    return out;
  }
  function eventsNamedToArray(obj) {
    const arr = new Array(256).fill(0);
    for (const [k, v] of Object.entries(obj || {})) {
      if (!v) continue;
      if (k in EVENT_INDEX_BY_NAME) arr[EVENT_INDEX_BY_NAME[k]] = 1;
      else if (/^flag_?(\d+)$/.test(k)) {
        const idx = Number(k.replace(/^flag_?/, ''));
        if (idx >= 0 && idx < 256) arr[idx] = 1;
      }
    }
    return arr;
  }
  const PLACE_NAMES = [
    'mine1', 'mine2', 'mine3', 'mine4', 'mine5',
    'farm1', 'farm2', 'dairyFarm',
    'creatureCaveA', 'creatureCaveB', 'creatureCaveC',
    'orePlant', 'pumpStation1', 'pumpStation2', 'pumpStation3',
    'mineTunnel', 'volcanoCone1', 'volcanoCone2', 'volcanoCone3',
    'quarry', 'hilbersField', 'nationalGuardArmory',
    'fortuneTeller', 'homeBase', 'hotSprings',
    'university', 'policeStation', 'diner', 'pub',
    'hospital', 'garage', 'hardwareStore', 'starNewspaper',
    'mayorsOffice', 'mainStreetNorth', 'mainStreetSouth',
    'mainStreetWest', 'mainStreetEast', 'beverlysDriveIn',
    'location39', 'location40', 'location41',
  ];
  function placeOutdoorsToNamed(arr) {
    const out = {};
    for (let i = 0; i < arr.length; i++) {
      out[PLACE_NAMES[i] || `location${i}`] = arr[i] === 0 ? false : arr[i] === 1 ? true : arr[i];
    }
    return out;
  }
  function placeOutdoorsToArray(obj) {
    const arr = new Array(42).fill(0);
    for (let i = 0; i < PLACE_NAMES.length; i++) {
      const v = obj[PLACE_NAMES[i]];
      if (v !== undefined) arr[i] = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }
    return arr;
  }
  const PHONE_KEYS = [
    ['entry0HilbersField', 'Location ID rung by phone book entry 0 (default 20=Hilbers Field)'],
    ['entry1HomeBase', 'Location ID rung by phone book entry 1 (default 23=Home Base)'],
    ['entry2University', 'Location ID rung by phone book entry 2 (default 25=University)'],
    ['entry3Diner', 'Location ID rung by phone book entry 3 (default 27=Diner)'],
    ['entry4HardwareStore', 'Location ID rung by phone book entry 4 (default 31=Hardware Store)'],
    ['entry5StarNewspaper', 'Location ID rung by phone book entry 5 (default 32=Star Newspaper)'],
    ['terminator', 'End-of-list sentinel (always -1)'],
  ];
  function phonePlacesToNamed(arr) {
    const out = {};
    for (let i = 0; i < PHONE_KEYS.length; i++) out[PHONE_KEYS[i][0]] = arr[i] ?? -1;
    return out;
  }
  function phonePlacesToArray(obj) {
    return PHONE_KEYS.map(([k], i) => (obj[k] !== undefined ? obj[k] : (i === 6 ? -1 : 0)));
  }
  const STATE_GROUPS = [
    ['Time & Location', ['DDay', 'DHour', 'game_minutes', 'CurrMapLoc', 'last_location', 'AutoLoc', 'PauseClock', 'GamePaused', 'DayOver', 'last_day']],
    ['Player & Resources', ['TiredState', 'Fatigue', 'Exhausted', 'DreamState', 'ammo', 'GrenadeCount', 'DynaCount', 'FuelBatches', 'Flights', 'WEvidence', 'TotalAntsKilled', 'DudeStranded', 'chicken_count']],
    ['Campaign & Minigame Progress', ['WinLoseFlag', 'ants_seen', 'StreetBattle', 'LabBattleWon', 'IceBeaten', 'ShowdownDue', 'FlightTaken', 'maze_order', 'NestAnts', 'NestGroup', 'AllAntsDead', 'AntsToDrive', 'PhonePlaces', 'SoundOn']],
    ['Sky & Lighting', ['HourDim']],
  ];
  function toYaml(entry) {
    const RULE = '-'.repeat(120);
    const heading = (title, indent = '') => [
      '',
      `${indent}# ${RULE}`,
      `${indent}# ${title}`,
      `${indent}# ${RULE}`,
      '',
    ];
    const alignRows = (rows) => {
      let col = 0;
      for (const [left, c] of rows) {
        if (c && !left.includes('\n') && left.length <= 64) col = Math.max(col, left.length);
      }
      return rows.map(([left, c]) => {
        if (!c) return left;
        if (left.includes('\n')) return left;
        const pad = Math.max(2, col - left.length + 2);
        return `${left}${' '.repeat(pad)}# ${c}`;
      });
    };
    const lines = [
      `# ${RULE}`,
      '# It Came From The Desert - Save File',
      `# ${RULE}`,
      '',
      ...alignRows([
        [`game: ${JSON.stringify(entry.game)}`, 'Game title'],
        [`savedAt: ${JSON.stringify(entry.savedAt)}`, 'UTC timestamp when saved'],
        [`gameDate: ${JSON.stringify(entry.gameDate)}`, 'In-game date and time'],
        [`inLocation: ${entry.inLocation}`, 'Resume inside location (true) or on Town Map (false)'],
      ]),
    ];
    if (entry.events) {
      lines.push(...heading('Story & World Events'));
      const evEntries = Object.entries(entry.events).sort(([a], [b]) => a.localeCompare(b));
      lines.push(...alignRows([
        ['events:', 'Story and world event flags (true/false)'],
        ...evEntries.map(([k, v]) => {
          const idx = EVENT_INDEX_BY_NAME[k];
          const desc = idx !== undefined ? EVENT_NAMES[idx][1] : `Story/script event flag #${k.replace(/^flag/, '')}`;
          return [`  ${k}: ${v}`, desc];
        }),
      ]));
    }
    if (entry.placeOutdoors) {
      lines.push(...heading('Location Outdoors Flags'));
      lines.push('placeOutdoors:  # Whether each location is outdoors (true=outdoors, false=indoors)');
      for (const [k, v] of Object.entries(entry.placeOutdoors).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${k}: ${v}`);
      }
    }
    if (entry.phonePlaces) {
      lines.push(...heading('Phone Book Location Mapping'));
      const phoneEntries = PHONE_KEYS.filter(([k]) => k in entry.phonePlaces).sort(([a], [b]) => a.localeCompare(b));
      lines.push(...alignRows([
        ['phonePlaces:', 'Location ID each phone book entry dials (used to detect calling yourself)'],
        ...phoneEntries.map(([k, desc]) => [`  ${k}: ${entry.phonePlaces[k]}`, desc]),
      ]));
    }
    lines.push(...heading('Game State'));
    lines.push('state:  # Saved game variables (editable)');
    const st = entry.state || {};
    const emitted = new Set();
    const toCamel = (k) => k.replace(/_([a-zA-Z0-9])/g, (_, ch) => ch.toUpperCase());
    const buildRows = (keys) => {
      const rows = [];
      for (const k of [...keys].sort((a, b) => toCamel(a).localeCompare(toCamel(b)))) {
        if (!(k in st) || emitted.has(k)) continue;
        emitted.add(k);
        const outKey = toCamel(k);
        const c = commentFor(k);
        const formatted = formatYamlValue(st[k], 2);
        if (formatted.startsWith('\n')) rows.push([`  ${outKey}:  # ${c}${formatted}`, null]);
        else rows.push([`  ${outKey}: ${formatted}`, c]);
      }
      return alignRows(rows);
    };
    for (const [title, keys] of STATE_GROUPS) {
      const present = keys.filter((k) => k in st);
      if (!present.length) continue;
      lines.push(...heading(title, '  '));
      if (title === 'Time & Location') {
        const LOC_LABELS = [
          'Mine 1', 'Mine 2', 'Mine 3', 'Mine 4', 'Mine 5',
          'Farm 1', 'Farm 2', 'Dairy Farm',
          'Creature Cave A', 'Creature Cave B', 'Creature Cave C',
          'Ore Plant', 'Pump Station 1', 'Pump Station 2', 'Pump Station 3',
          'Mine Tunnel', 'Volcano Cone 1', 'Volcano Cone 2', 'Volcano Cone 3',
          'Quarry', 'Hilbers Field', 'National Guard Armory',
          'Fortune Teller', 'Home Base', 'Hot Springs',
          'University', 'Police Station', 'Diner', 'Pub',
          'Hospital', 'Garage', 'Hardware Store', 'Star Newspaper',
          'Mayor\'s Office', 'Main Street North', 'Main Street South',
          'Main Street West', 'Main Street East', 'Beverly\'s Drive-In',
          'Location 39', 'Location 40',
        ];
        lines.push('  # Location ID Reference (0-40):');
        for (let i = 0; i < LOC_LABELS.length; i++) {
          lines.push(`  #   ${String(i).padStart(2, ' ')} = ${LOC_LABELS[i]}`);
        }
        lines.push('');
      }
      lines.push(...buildRows(present));
    }
    const rest = Object.keys(st).filter((k) => !emitted.has(k));
    if (rest.length) {
      lines.push(...heading('Internal Engine State', '  '));
      lines.push(...buildRows(rest));
    }
    return lines.join('\n') + '\n';
  }
  function stripComment(s) {
    let inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\' && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (ch === '#' && !inStr) return s.slice(0, i).trimEnd();
    }
    return s.trimEnd();
  }
  function parseYamlScalar(s) {
    const t = s.trim();
    if (!t) return null;
    try { return JSON.parse(t); } catch { return t; }
  }
  function parseSaveText(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) return JSON.parse(trimmed);
    const rawLines = text.split(/\r?\n/).map(stripComment).filter((l) => l.trim().length > 0);
    // Merge multi-line bracketed arrays [...] into a single line
    const lines = [];
    for (let i = 0; i < rawLines.length; i++) {
      let line = rawLines[i];
      if (line.trimEnd().endsWith('[')) {
        while (i + 1 < rawLines.length && !line.trimEnd().endsWith(']')) {
          line += ' ' + rawLines[++i].trim();
        }
      }
      lines.push(line);
    }
    let pos = 0;
    function parseBlock(minIndent) {
      let obj = null, arr = null;
      while (pos < lines.length) {
        const line = lines[pos];
        const indent = line.match(/^ */)[0].length;
        if (indent < minIndent) break;
        const content = line.slice(indent);
        if (content.startsWith('- ')) {
          if (!arr) arr = [];
          const rest = content.slice(2);
          const colon = rest.indexOf(':');
          if (colon > 0 && !rest.startsWith('"') && !rest.startsWith('[')) {
            const item = {};
            const k = rest.slice(0, colon).trim(), vStr = rest.slice(colon + 1).trim();
            pos++;
            item[k] = vStr ? parseYamlScalar(vStr) : parseBlock(indent + 4);
            while (pos < lines.length) {
              const nl = lines[pos], ni = nl.match(/^ */)[0].length;
              if (ni < indent + 2 || (ni === indent && nl.slice(ni).startsWith('- '))) break;
              const nc = nl.slice(ni), ncCol = nc.indexOf(':');
              if (ncCol < 0) break;
              const nk = nc.slice(0, ncCol).trim(), nv = nc.slice(ncCol + 1).trim();
              pos++;
              item[nk] = nv ? parseYamlScalar(nv) : parseBlock(ni + 2);
            }
            arr.push(item);
          } else {
            pos++;
            arr.push(parseYamlScalar(rest));
          }
        } else {
          if (!obj) obj = {};
          const colon = content.indexOf(':');
          if (colon < 0) { pos++; continue; }
          const k = content.slice(0, colon).trim();
          const vStr = content.slice(colon + 1).trim();
          pos++;
          obj[k] = vStr ? parseYamlScalar(vStr) : parseBlock(indent + 2);
        }
      }
      return arr || obj || {};
    }
    return parseBlock(0);
  }
  const saves = {
    kvGet, kvSet, kvDel, parseSaveText,
    isFileMode() { return true; },
    list() {
      const out = [];
      for (let i = 1; i <= 5; i++) {
        let meta = null;
        try { const raw = kvGet(SLOT_PREFIX + i); if (raw) meta = JSON.parse(raw); } catch {}
        out.push({ slot: i, meta });
      }
      return out;
    },
    hasAny() { return this.isFileMode() || this.list().some((s) => !!s.meta); },
    serialize() {
      const codec = G._wsaveCodec || (C.SaveGame && C.SaveGame.codec);
      if (!codec) return null;
      const day = G.DDay || 1, hour = G.DHour || 9, mins = G.game_minutes || 0;
      const h12 = hour % 12 || 12, ap = hour >= 12 ? 'PM' : 'AM';
      const state = codec.toJSON();
      const events = Array.isArray(state.Events) ? eventsArrayToNamed(state.Events) : null;
      if (events) delete state.Events;
      const placeOutdoors = Array.isArray(state.PlaceOutdoors) ? placeOutdoorsToNamed(state.PlaceOutdoors) : null;
      if (placeOutdoors) delete state.PlaceOutdoors;
      const phonePlaces = Array.isArray(state.PhonePlaces) ? phonePlacesToNamed(state.PhonePlaces) : null;
      if (phonePlaces) delete state.PhonePlaces;
      return {
        game: 'It Came From The Desert',
        savedAt: new Date().toISOString(),
        gameDate: `June ${day}, ${h12}:${String(mins).padStart(2, '0')} ${ap}`,
        inLocation: !!G._inLocation,
        events,
        placeOutdoors,
        phonePlaces,
        state,
      };
    },
    save(slot) {
      const entry = this.serialize();
      if (!entry) return false;
      return kvSet(SLOT_PREFIX + slot, JSON.stringify(entry));
    },
    downloadFile() {
      try {
        const entry = this.serialize();
        if (!entry) { console.error('save: codec unavailable', C.SaveGame); return false; }
        const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
        const name = `icft-${stamp}.save.yaml`;
        const a = document.createElement('a');
        a.href = 'data:text/yaml;charset=utf-8,' + encodeURIComponent(toYaml(entry));
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return true;
      } catch (e) {
        console.error('save download failed', e);
        return false;
      }
    },
    applyEntry(entry) {
      const codec = G._wsaveCodec || (C.SaveGame && C.SaveGame.codec);
      if (!codec || !entry) return false;
      try {
        if (entry.state) {
          const toCamel = (k) => k.replace(/_([a-zA-Z0-9])/g, (_, ch) => ch.toUpperCase());
          const camelToRaw = {};
          for (const L of codec.blocks()) for (const v of L.vars) camelToRaw[toCamel(v.name)] = v.name;
          const restored = {};
          for (const [k, v] of Object.entries(entry.state)) restored[camelToRaw[k] || k] = v;
          if (entry.events) restored.Events = eventsNamedToArray(entry.events);
          if (entry.placeOutdoors) restored.PlaceOutdoors = placeOutdoorsToArray(entry.placeOutdoors);
          if (entry.phonePlaces) restored.PhonePlaces = phonePlacesToArray(entry.phonePlaces);
          codec.fromJSON(restored);
        } else if (entry.data) {
          const all = b64dec(entry.data);
          codec.decode(0, all.subarray(0, entry.b0Len));
          codec.decode(1, all.subarray(entry.b0Len));
        } else return false;
        if (entry.inLocation) G._resumeAtLocation = 1;
        return true;
      } catch { return false; }
    },
    apply(slot) {
      try {
        const raw = kvGet(SLOT_PREFIX + slot);
        return raw ? this.applyEntry(JSON.parse(raw)) : false;
      } catch { return false; }
    },
    pendingEntry: null,
  };
  async function start(canvas, mode = 'full'){
    await E.audio.boot();                      // a user gesture is on the stack
    E.clock.setBase(seconds()); aligned = true;
    startUnits();
    if (E.screen && E.screen.attach) E.screen.attach(canvas);
    if (E.input && E.input.attach) E.input.attach(canvas);
    running = true;
    requestAnimationFrame(frame);
    if (mode === 'load:file') {
      G._pendingLoadSlot = -1;
      G._applySaveSlot = () => saves.applyEntry(saves.pendingEntry);
      C.main(1, ['dshell']).catch(e => { if (!(e instanceof GameExit)) fatal(e); });
      return;
    }
    if (mode.startsWith('load:')) {
      G._pendingLoadSlot = Number(mode.slice(5));
      G._applySaveSlot = (slot) => saves.apply(slot);
      C.main(1, ['dshell']).catch(e => { if (!(e instanceof GameExit)) fatal(e); });
      return;
    }
    G._pendingLoadSlot = 0;
    // the game runs as one long async task, woken by the clock
    const run = mode === 'full' ? C.main(1, ['dshell']) : launchMinigame(mode);
    run.catch(e => { if (!(e instanceof GameExit)) fatal(e); });
  }
  let paused = false;
  function togglePause() {
    paused = !paused;
    if (paused) {
      running = false;
      E.audio.suspend();
    } else {
      E.audio.resume();
      running = true;
      requestAnimationFrame(frame);
    }
    return paused;
  }
  return {start, fatal, saves, togglePause};
})();
