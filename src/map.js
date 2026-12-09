// src/map.js - port of src/c/map.c, the town map (Cinemaware's shell\map.c;
// CODE $0357E-$04CB6).
//
// The town map is a MovE animation ("!MAP" in DES4:ANI) whose per-frame
// callback MapTick scrolls the map, finds the location under the arrow,
// draws the blinking frame and the location box, refuses closed/destroyed
// places, charges travel time and may start a game of chicken. With
// ant_mode set it is the army deployment screen (SitMap). AntBattle and
// DestroyLocs are called hourly / at midnight from the clock interrupt.
//
// @sync: ClampMapScroll, CenterMap, InitMap, ResetArmy, LocOnMap, AntBattle,
// AntsAtLoc, DestroyLocs (the last three run inside ClockVBI; DestroyLocs
// needs C.CheckEvent to be @sync, so it is called without await).
//
// Data shapes: MapLocs[] entries are objects with the DESERT.H field names
// (icon/open/close as numbers). AntMapData[d] / AntsAtLocs[d] / dist_rows[r]
// are byte sequences: a JS array or typed array, a string (char codes) or an
// exec pointer {buf, off}; at()/put() below read and write any of them.
// AMenAtLoc[loc] is a row of 4 numbers, destroyed[] an array of numbers.
// C strings are {buf, off} pointers (core.js cbuf / cstr); string literals
// passed straight to calls stay JS strings. Game logic is ported literally.
//
// Engine v2: the brushes (map, arrow, boxes, unit icons) go through MovE
// (Command/UpdateDrawList) as before. The two graphics.library drawings
// on AniRastPort into the back buffer OffBitMap (the location frame's
// Move/Draw, the army menu's SetDrMd/SetAPen/RectFill) are the same calls
// on E.gl, the graphics.library facade over E.gfx bitmaps (AniRastPort is
// view.js's RastPort, its BitMap an E.gfx bitmap); they charge their
// blitter time themselves. The wait for the button to go up after a map
// message (a spin on the VBI-set FireDown) waits a frame per turn.
import { C, E, G, cbuf, cdiv, cmod, cstr, defineUnit, os, pchar, s16, s32, s8, u8 } from "../runtime/core.js";

defineUnit('map', () => {
  const NUMLOCS = 39;
  const NUM_MINES = 5;
  const LOC_NEST1 = 8, LOC_BOGUS2 = 10, LOC_MINE_TUNNEL = 15;
  const LOC_HOSPITAL = 29, LOC_MAIN_ST_N = 34;
  const CM_DRAW = 1, CM_UNDRAW = 2, CM_CLEAR = 3, CM_PALETTE = 12;
  const EV_ANT_WAR = 233, EV_ALL_EVIDENCE = 234;
  const JAM1 = 0, COMPLEMENT = 2;
  const TEXT_PEN = 27, FRAME_PEN = 9, MENU_PEN = 14;
  const ARMY_KINDS = 4, MENU_DONE = 4, MOVE_MAX = 5;
  const CURSOR_LEFT = 25, CURSOR_RIGHT = 310, CURSOR_TOP = 25;
  // Pacing: measured on the original (lead), the town map runs at 4.0
  // vblanks a pass idle, 3.79 (2-4) with the stick held: one MapTick is
  // about 3.6 frames of 68000 and blitter work, then FlipAniDisplay waits
  // for the beam. TownMap charges that per tick (E.clock.spend) instead of
  // the per-call drawing costs (E.gfx.charging off while the map runs).
  const MAP_TICK_COST = 3.6;

  // byte access through a char * of any shape (signed char, like the C)
  function at(p, i){
    if (typeof p === 'string') return i < p.length ? s8(p.charCodeAt(i)) : 0;
    if (p && p.buf) return s8(p.buf[p.off + i]);
    return s8(p[i] | 0);
  }
  function put(p, i, v){
    if (p && p.buf) p.buf[p.off + i] = v & 0xFF;
    else if (ArrayBuffer.isView(p)) p[i] = v;     // typed array wraps by itself
    else p[i] = s8(v);
  }

  /* The brushes and strip of "!MAP", found on the map's first frame. */
  let main_strip = 0;               // D_26820
  let arrow_brush = 0;              // D_26824
  let sbar_brush = 0;               // D_26828
  let savegame_brush = 0;           // D_2682C
  /* Arrow speed in pixels per frame; grows while the stick is held. */
  let scroll_dx = 0;                // D_26830
  let scroll_dy = 0;                // D_26834
  let loc_brush_name = 0;           // D_26838
  let LOC_NAME = 0;                 // the literal "LOC ", poked by MapTick
  let over_place = 0;               // D_2683C
  let chicken_result = 0;           // D_2683E
  let tick_cost = 0;                // port: frames charged per MapTick (TownMap)

  /* DATA D_21F8C-D_21FC5 (ArmyBrushNames, ArmyJoyDelay further down) */
  G.NoEntryMsgs = [
    'Sorry, you can only get there through the Ore Plant.',
    'Sorry, no visiting is allowed.',
  ].map(s => cstr(s));
  G.MayorAlert = 0;
  G.ArmyMenuX = [48, 106, 193, 267, 290];
  G.ArmyIconDX = [0, 6, 0, 6];
  G.ArmyIconDY = [0, 0, 12, 12];
  G.ArmyLosses = [1, 1, 2, 3];
  LOC_NAME = cstr('LOC ');

  /* $035D2: keep the map's scroll offsets inside the map. @sync */
  function ClampMapScroll(){
    if (G.MapX < -319) G.MapX = -319;
    if (G.MapX > 0) G.MapX = 0;
    if (G.MapY < G.MapMinY) G.MapY = G.MapMinY;
    if (G.MapY > 0) G.MapY = 0;
  }

  /* $03610: centre the map on the current location, arrow on it. @sync */
  function CenterMap(){
    G.MapX = 160 - G.MapLocs[G.CurrMapLoc].x;
    G.MapY = 100 - G.MapLocs[G.CurrMapLoc].y;
    ClampMapScroll();
    G.CursorX = G.MapLocs[G.CurrMapLoc].x + G.MapX + 18;
    G.CursorY = G.MapLocs[G.CurrMapLoc].y + G.MapY + 19;
  }

  /* $03692: rows of the triangular travel-time table; screen limits. @sync */
  function InitMap(){
    let row;
    G.dist_rows[0] = { buf: G.LocDistances, off: 0 };
    /* each row is one entry shorter than the one before */
    for (row = 1; row < NUMLOCS; row++)
      G.dist_rows[row] = { buf: G.LocDistances, off: G.dist_rows[row - 1].off + (NUMLOCS - row) };
    G.LocBlink = 0;
    G.WokeUp = 0;
    G.CursorMaxY = 196;           /* lowest arrow position on screen */
    G.LBoxHomeY = 177;            /* location box at the bottom */
    G.MapMinY = -199;             /* map scrolled fully down */
    G.MapMusicPending = 1;        /* play the map music on first show */
  }

  /* $03706: the location box for MapTarget (name, date, ETA or units). */
  async function DrawLocBox(dle){
    let from, to, men;
    const text = cbuf(50);
    /* a message box covers the bottom: lift the box above it */
    if (G.text_top < 200 && G.LBoxY === G.LBoxHomeY)
      G.LBoxY = s16(G.LBoxY - (200 - G.text_top));
    /* the box ("LBOX") and the location's picture ("LOC x") */
    G.CmdDLE = dle;
    await C.Command(CM_DRAW, G.LBoxBrush, 0, 102 << 16, G.LBoxY << 16, 2 << 16);
    await C.Command(CM_DRAW, G.LocBrush, 0, 178 << 16, (G.LBoxY - 1) << 16, 2 << 16);
    /* blit them now, so the text lands on top */
    await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
    if (G.CurrMapLoc === G.MapTarget)
      G.TravelTime = 0;
    else {
      if (G.CurrMapLoc < G.MapTarget){
        from = G.CurrMapLoc;
        to = G.MapTarget;
      } else {
        from = G.MapTarget;
        to = G.CurrMapLoc;
      }
      to -= from + 1;             /* column within row `from' */
      G.TravelTime = u8(at(G.dist_rows[from], to)) * 5;
    }
    /* port: MapTarget is NUMLOCS (39) when a MapMessage comes up with the
       arrow over no place; the original then reads past both tables:
       MapLocs[39].name is the first long of LocDistances (D_2228C,
       $050A1A27: a pointer into whatever chip memory holds), printed here
       as an empty name; AMenAtLoc[39] (D_28B58 + 156) is destroyed[0..3]
       (D_28BF4), read as the original does */
    await C.DPrintCentred(G.MapTarget < NUMLOCS ? G.MapLocs[G.MapTarget].name : cstr(''), 82, G.LBoxY - 7, 0);
    await C.PrintDate(82, G.LBoxY + 3, 0);
    if (G.ant_mode){
      men = G.MapTarget < NUMLOCS ? G.AMenAtLoc[G.MapTarget] : G.destroyed;
      os.sprintf(text, 'A:%d P:%d C:%d T:%d', at(men, 0), at(men, 1), at(men, 2), at(men, 3));
    } else
      os.sprintf(text, 'ETA: %02d:%02d', cdiv(G.TravelTime, 60), cmod(G.TravelTime, 60));
    await C.DPrintCentred(text, 82, G.LBoxY + 13, 0);
    G.CmdDLE = dle;
    await C.Command(CM_CLEAR, 0, 0);
  }

  /* $03912: the blinking frame round the current location (4 on, 3 off). */
  async function DrawLocFrame(){
    let top, right, bottom, left;
    let x1, y1, x2, y2;
    const rp = G.AniRastPort;
    G.LocBlink = s16(G.LocBlink + 1);
    if (G.LocBlink > 0){
      rp.BitMap = G.OffBitMap;          /* draw into the back buffer */
      E.gl.SetAPen(rp, FRAME_PEN);
      x1 = G.MapLocs[G.CurrMapLoc].x + G.MapX;
      y1 = G.MapLocs[G.CurrMapLoc].y + G.MapY;
      x2 = G.MapLocs[G.CurrMapLoc].x1 + G.MapX;
      y2 = G.MapLocs[G.CurrMapLoc].y1 + G.MapY;
      left = 1;
      bottom = 1;
      right = 1;
      top = 1;
      if (x1 < 320 && y1 < G.text_top && x2 > 0 && y2 > 0){
        if (x1 < 0){ x1 = 0; left = 0; }
        if (y1 < 0){ y1 = 0; top = 0; }
        if (x2 > 319){ x2 = 319; right = 0; }
        if (y2 > G.text_top - 1){ y2 = G.text_top - 1; bottom = 0; }
        E.gl.Move(rp, x1, y1);
        if (top) E.gl.Draw(rp, x2, y1); else E.gl.Move(rp, x2, y1);
        if (right) E.gl.Draw(rp, x2, y2); else E.gl.Move(rp, x2, y2);
        if (bottom) E.gl.Draw(rp, x1, y2); else E.gl.Move(rp, x1, y2);
        if (left) E.gl.Draw(rp, x1, y1); else E.gl.Move(rp, x1, y1);
      }
      /* after the fourth "on" frame, three "off" frames */
      if (G.LocBlink > 3)
        G.LocBlink = -3;
    }
  }

  /* $03B1E: the per-frame callback of "!MAP" (ViewRunStrip). */
  async function MapTick(dle, x, y, skip){
    let mx, my, i, hour, ampm, msg;
    const text = cbuf(100);

    if (tick_cost)
      E.clock.spend(tick_cost);       // the tick's measured CPU + drawing time
    /* the game has been won or lost meanwhile: leave at once */
    if (G.WinLoseFlag)
      return 1;
    over_place = 0;
    G.CmdDLE = dle;
    if (G.MapFirst){
      G.MapResult = 0;
      if (!G.ant_mode && G.MapMusicPending){
        G.MapMusicPending = 0;
        await C.PlayNewSong(G.MapSong, -1);
      }
      G.MapFirst = 0;
      main_strip = await C.FindStrip(cstr('MAIN'));
      await C.Command(CM_DRAW, main_strip, 0, 0, 0, 0);
      G.MapBrush = await C.FindBrush(cstr('MMAP'));
      arrow_brush = await C.FindBrush(cstr('AROW'));
      savegame_brush = await C.FindBrush(cstr('SVGM'));
      await C.Command(CM_PALETTE, arrow_brush, 0);
      sbar_brush = await C.FindBrush(cstr('sbar'));
      G.LBoxBrush = await C.FindBrush(cstr('LBOX'));
      scroll_dy = 0;
      scroll_dx = 0;
      loc_brush_name = LOC_NAME;
    }
    /* joystick -> arrow speed; in ant mode the button holds the arrow */
    if (G.ant_mode && G.FireDown){
      scroll_dy = 0;
      scroll_dx = 0;
    } else {
      if (G.JoyX)
        scroll_dx = s32(scroll_dx + G.JoyX);
      else
        scroll_dx = 0;
      if (G.JoyY)
        scroll_dy = s32(scroll_dy + G.JoyY);
      else
        scroll_dy = 0;
    }
    G.CursorX = s32(G.CursorX + scroll_dx);
    G.CursorY = s32(G.CursorY + scroll_dy);
    /* at a screen margin the arrow stops and the map scrolls instead */
    if (G.CursorX > CURSOR_RIGHT || G.CursorX < CURSOR_LEFT){
      if (G.CursorX > CURSOR_RIGHT)
        G.CursorX = CURSOR_RIGHT;
      else
        G.CursorX = CURSOR_LEFT;
      G.MapX = s32(G.MapX - scroll_dx);
    }
    if (G.CursorY > G.CursorMaxY || G.CursorY < CURSOR_TOP){
      if (G.CursorY > G.CursorMaxY)
        G.CursorY = G.CursorMaxY;
      else
        G.CursorY = CURSOR_TOP;
      G.MapY = s32(G.MapY - scroll_dy);
    }
    ClampMapScroll();
    E.input?.declare?.('map', {sdx: scroll_dx, sdy: scroll_dy});   // port: the mouse (runtime/mouse/map.js)
    await DrawMap(dle);
    /* the save-game sign is painted on the map's top left corner */
    if (!G.ant_mode)
      await C.Command(CM_DRAW, savegame_brush, 0, (G.MapX + 32) << 16, (G.MapY + 10) << 16, 0);
    /* the arrow's point in map coordinates (int) */
    mx = s16(-G.MapX + G.CursorX - 17);
    my = s16(-G.MapY + G.CursorY - 18);
    for (i = 0; i < NUMLOCS; i++){
      const L = G.MapLocs[i];
      if (mx >= L.x && mx <= L.x1 && my >= L.y && my <= L.y1){
        /* "LOC " -> "LOC x": this location's picture */
        loc_brush_name.buf[loc_brush_name.off + 3] = L.icon;
        G.LocBrush = await C.FindBrush(loc_brush_name);
        /* the box sits at the top unless the arrow is up and left */
        if (G.CursorY > 63 || G.CursorX > 222)
          G.LBoxY = 23;
        else
          G.LBoxY = G.LBoxHomeY;
        over_place = 1;
        break;
      }
    }
    G.MapTarget = i;
    await DrawLocFrame();
    /* button pressed over a location (normal mode): the trip */
    if (over_place && G.FireDown && !G.ant_mode){
      await C.WaitRelease();
      msg = text;
      msg.buf[msg.off] = 0;
      /* off limits: the mines (only through the Ore Plant), the hospital */
      if (G.MapTarget < NUM_MINES || G.MapTarget === LOC_MINE_TUNNEL)
        os.strcpy(msg, G.NoEntryMsgs[0]);
      if (G.MapTarget === LOC_HOSPITAL)
        os.strcpy(msg, G.NoEntryMsgs[1]);
      if (pchar(msg, 0)){
        await MapMessage(msg, dle);
        return 0;
      }
      /* the drive; TryChicken takes 1-based location numbers */
      chicken_result = await C.TryChicken(G.CurrMapLoc + 1, G.MapTarget + 1, dle);
      G.CurrMapLoc = G.MapTarget;
      G.game_minutes = s16(G.game_minutes + G.TravelTime);
      await C.AdvanceClock();
      if (chicken_result)
        return 1;
      /* show the arrival (new date and time in the box) */
      await DrawLocBox(dle);
      await C.FlipAniDisplay();
      /* arrived, but nothing to do there: stay on the map */
      if (G.destroyed[G.CurrMapLoc] === 1){
        os.sprintf(msg, 'Sorry, %s has been destroyed.', G.MapLocs[G.CurrMapLoc].name);
        await MapMessage(msg, dle);
        return 0;
      }
      if (await C.LocClosed(G.CurrMapLoc)){      /* true when closed */
        hour = G.MapLocs[G.CurrMapLoc].open;
        if (hour > 23)
          hour = 12;
        if (hour > 12){
          ampm = cstr('p.m.');
          hour -= 12;
        } else
          ampm = cstr('a.m.');
        os.sprintf(msg, 'Sorry, %s is closed. It will open again at %d:00 %s.',
          G.MapLocs[G.CurrMapLoc].name, hour, ampm);
        await MapMessage(msg, dle);
        return 0;
      }
      /* open: end the map, game.c enters the new location */
      return 1;
    }
    /* ant mode: the status bar at the bottom, input, units and ants */
    if (G.ant_mode){
      await C.Command(CM_DRAW, sbar_brush, 0, 160 << 16, 190 << 16, 2 << 16);
      await ArmyOverlay(dle, over_place);
    }
    if (over_place)
      await DrawLocBox(dle);
    /* the arrow, then blit everything queued this frame */
    await C.Command(CM_DRAW, arrow_brush, 0, G.CursorX << 16, G.CursorY << 16, 1 << 16);
    await C.UpdateDrawList(dle.HeadDLE, x, y, skip);
    if (G.ant_mode)
      await DrawArmyMenu();
    G.CmdDLE = dle;
    await C.Command(CM_CLEAR, 0, 0);
    /* messages queued by other units, one after the other */
    await C.TownBulletin(dle);
    if (G.WokeUp){
      G.WokeUp = 0;
      await MapMessage(cstr("It felt good to be up and around again. The rest had done me some good, but I'd lost some time. I needed to get back to work."), dle);
    }
    if (G.MayorAlert){
      G.MayorAlert = 0;
      await MapMessage(cstr("The mayor has called a general alert. It seems an ant ate his car and he's become a true believer."), dle);
    }
    if (G.keep_display){
      G.keep_display = 0;
      await C.NobodyHere(dle);
    }
    /* fatigue warnings: TiredState 1 none yet, 2 first given, 0 both */
    if (G.TiredState){
      if (G.Fatigue > 21){
        await MapMessage(cstr('I was really tired now and my body let me know it.'), dle);
        G.TiredState = 0;
      }
      if (G.Fatigue > 17 && G.TiredState === 1){
        await MapMessage(cstr('I was starting to feel a bit tired.'), dle);
        G.TiredState = s16(G.TiredState + 1);
      }
    }
    /* button on the save-game sign: MapActive = 0, game.c saves */
    if (!G.ant_mode && G.FireDown && G.CursorX - G.MapX <= 59 &&
        G.CursorY - G.MapY <= 40){
      G.MapActive = 0;
      return 1;
    }
    return G.MapResult;
  }

  /* $042C6: blit the map brush at the scroll position, then take it off. */
  async function DrawMap(dle){
    G.CmdDLE = dle;
    await C.Command(CM_DRAW, G.MapBrush, 0, G.MapX << 16, G.MapY << 16, 0);
    await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
    G.CmdDLE = dle;
    await C.Command(CM_UNDRAW, G.MapBrush, 0);
  }

  /* $04328: a paragraph at the bottom of the map, until a click. */
  async function MapMessage(text, dle){
    G.LeftMargin = 4;
    G.RightMargin = 315;
    G.text_top = s16(197 - await C.ParaHeight(text));
    await C.ScreenPrint(text, TEXT_PEN);
    await DrawLocBox(dle);
    if (tick_cost)
      E.clock.spend(tick_cost);       // port: see the loop below
    await C.FlipAniDisplay();
    await C.ScreenPrint(text, TEXT_PEN);
    /* keep the frame blinking until the button goes down... */
    while (!G.FireDown){
      await DrawMap(dle);
      await DrawLocFrame();
      await DrawLocBox(dle);
      /* port: inside TownMap the per-call drawing charge is off, so a pass
         (a whole-map redraw, as in MapTick) charges the measured tick cost;
         a free pass would never move the clock past WaitBOVP's line and the
         loop would spin without the VBI ever sampling the button */
      if (tick_cost)
        E.clock.spend(tick_cost);
      await C.FlipAniDisplay();
    }
    /* ...and up again (FireDown is updated by the VBI) */
    while (G.FireDown)
      await E.clock.nextFrame();
    G.text_top = 200;
    G.LeftMargin = 19;
    G.RightMargin = 300;
  }

  /* $043B8: run the map animation once. */
  async function DoMap(){
    let move;
    if (!G.ants_seen && await C.CheckEvent(EV_ANT_WAR)){
      G.ants_seen = 1;
      if (!await C.CheckEvent(EV_ALL_EVIDENCE))
        G.MayorAlert = 1;
      /* free memory, then re-index desert.dat for scenario 'Z' */
      await C.FreeAllBrushes();
      await C.FreeAllStrips();
      await C.CheckRead(cstr('Desert2:'), cstr('desert.dat'), 1);
      await C.CreateLocTable(cstr('desert.dat'), 0x5A);    // 'Z'
      await C.ClearResFlags();
    }
    G.MapFirst = 1;
    CenterMap();
    await C.OpenNewDos(cstr('DES4:ANI'));
    move = await C.LoadMovE(cstr('!MAP'));
    if (move)
      await C.ViewRunStrip(move, MapTick);
    await C.FreeStrip(move);
    await C.FreeNewDos();
  }

  /* $0448E: the town map between scenes (game.c's main loop). */
  async function TownMap(){
    const charging = E.gfx.charging;
    E.gfx.charging = false;           // port: the tick's cost is MAP_TICK_COST
    tick_cost = MAP_TICK_COST;
    try {
      await DoMap();
    } finally {
      tick_cost = 0;
      E.gfx.charging = charging;
    }
    await C.FreeAllStrips();
  }

  G.ArmyBrushNames = ['AMAN', 'PMAN', 'CMAN', 'TMAN'].map(s => cstr(s));
  G.ArmyJoyDelay = 3;             /* frames between joystick steps */

  /* $044B2: new game: full reserve, no units posted, nothing destroyed. @sync */
  function ResetArmy(){
    let loc, kind;
    G.ant_stock[0] = 99;
    G.ant_stock[1] = 40;
    G.ant_stock[2] = 60;
    G.ant_stock[3] = 80;
    for (loc = 0; loc < NUMLOCS; loc++){
      for (kind = 0; kind < ARMY_KINDS; kind++)
        put(G.AMenAtLoc[loc], kind, 0);
      G.destroyed[loc] = 0;
    }
    G.ant_sel = 0;
  }

  /* $0451A: the deployment map (locmenu.c, SITMAP). */
  async function SitMap(){
    let kind;
    await C.UnloadSong();
    G.ant_mode = 1;
    G.OKToSetColors = 0;
    G.CursorMaxY = s16(G.CursorMaxY - 20);
    G.LBoxHomeY = s16(G.LBoxHomeY - 20);
    G.MapMinY = s32(G.MapMinY - 20);
    G.ArmyDoneState = 0;
    G.ant_sel = 0;
    await C.OpenNewDos(cstr('DES4:ANI'));
    for (kind = 0; kind < ARMY_KINDS; kind++){
      G.ant_anims[kind] = await C.NewBrush(G.ArmyBrushNames[kind]);
      await C.AnimsLoadBrush(G.ant_anims[kind]);
    }
    G.sant_anim = await C.NewBrush(cstr('SANT'));
    await C.AnimsLoadBrush(G.sant_anim);
    G.xmark_anim = await C.NewBrush(cstr('XMARK'));
    await C.AnimsLoadBrush(G.xmark_anim);
    await DoMap();
    for (kind = 0; kind < ARMY_KINDS; kind++)
      await C.FreeBrush(G.ant_anims[kind]);
    await C.FreeBrush(G.sant_anim);
    await C.FreeBrush(G.xmark_anim);
    G.MapMinY = s32(G.MapMinY + 20);
    G.CursorMaxY = s16(G.CursorMaxY + 20);
    G.LBoxHomeY = s16(G.LBoxHomeY + 20);
    G.ant_mode = 0;
    G.OKToSetColors = 1;
  }

  /* $04642: the deployment menu bar: selection and reserve counts. */
  async function DrawArmyMenu(){
    let kind, x, w, top, bottom;
    const text = cbuf(10);
    const rp = G.AniRastPort;
    rp.BitMap = G.OffBitMap;
    x = G.ArmyMenuX[G.ant_sel];
    w = 14;
    top = 186;
    bottom = 195;
    if (G.ant_sel === MENU_DONE){
      E.gl.SetDrMd(rp, COMPLEMENT);
      w = 16;
      top++;
      bottom--;
    }
    E.gl.SetAPen(rp, MENU_PEN);
    E.gl.RectFill(rp, x, top, x + w, bottom);
    E.gl.SetDrMd(rp, JAM1);           /* back to normal drawing */
    for (kind = 0; kind < ARMY_KINDS; kind++){
      x = G.ArmyMenuX[kind] + 7;
      if (G.ant_stock[kind] > 9)
        x -= 5;
      os.sprintf(text, '%d', G.ant_stock[kind]);
      await C.DPrint(text, x, 194, TEXT_PEN);
    }
  }

  /* $0475C: is location loc drawn on the map (not 8-10, not past 38)? @sync */
  function LocOnMap(loc){
    if (loc < NUMLOCS && (loc < LOC_NEST1 || loc > LOC_BOGUS2))
      return 1;
    return 0;
  }

  /* $04782: deployment input and overlay, each frame in ant mode. */
  async function ArmyOverlay(dle, over){
    let x, y, i, kind, n, loc, at_;
    let strength, route;

    if (G.FireDown){
      if (G.ArmyDoneState === 1)
        G.ArmyDoneState++;
      if (G.ArmyJoyDelay++ > 2){
        G.ArmyJoyDelay = 0;
        if (G.JoyX){
          G.ArmyDoneState = 0;
          G.ant_sel = s16(G.ant_sel + G.JoyX);
          if (G.ant_sel < 0)
            G.ant_sel = MENU_DONE;
          if (G.ant_sel > MENU_DONE)
            G.ant_sel = 0;
        } else if (G.JoyY && over){
          if (G.MapLocs[G.MapTarget].okForPeople)
            at_ = G.MapTarget;
          else
            at_ = LOC_MAIN_ST_N;
          if (G.JoyY > 0)
            n = at(G.AMenAtLoc[at_], G.ant_sel);
          else
            n = G.ant_stock[G.ant_sel];
          if (n >= MOVE_MAX)
            n = MOVE_MAX;
          put(G.AMenAtLoc[at_], G.ant_sel, at(G.AMenAtLoc[at_], G.ant_sel) - n * G.JoyY);
          G.ant_stock[G.ant_sel] = s16(G.ant_stock[G.ant_sel] + n * G.JoyY);
        }
      }
    } else {
      G.ArmyJoyDelay = 3;
      if (G.ant_sel === MENU_DONE && !G.ArmyDoneState)
        G.ArmyDoneState = 1;
      if (G.ArmyDoneState === 2)
        G.MapResult = 1;
    }
    /* every visible location: an X if destroyed, an icon per kind posted */
    G.CmdDLE = dle;
    for (i = 0; i < NUMLOCS; i++){
      x = G.MapLocs[i].x + G.MapX;
      y = G.MapLocs[i].y + G.MapY;
      if (LocOnMap(i)){
        if (G.destroyed[i] === 1)
          await C.Command(CM_DRAW, G.xmark_anim, i, x << 16, y << 16, 1 << 16);
        for (kind = 0; kind < ARMY_KINDS; kind++)
          if (at(G.AMenAtLoc[i], kind))
            await C.Command(CM_DRAW, G.ant_anims[kind], i,
              (G.ArmyIconDX[kind] + x + 4) << 16,
              (G.ArmyIconDY[kind] + y + 10) << 16, 1 << 16);
      }
    }
    /* an ant ("SANT") on each location of today's route still held */
    strength = G.AntsAtLocs[G.DDay];
    route = G.AntMapData[G.DDay];
    i = 0;
    while (at(route, i)){
      if (at(strength, i)){
        loc = at(route, i) - 1;
        // route entry 40 (the wrecked car, DDay 13) reads MapLocs[39], past
        // the table; the C reads stray bytes, unused since LocOnMap(39) = 0
        const L = G.MapLocs[loc] || { x: 0, y: 0 };
        x = L.x + G.MapX + 16;
        y = L.y + G.MapY + 10;
        if (LocOnMap(loc))
          await C.Command(CM_DRAW, G.sant_anim, i, x << 16, y << 16, 1 << 16);
      }
      i++;
    }
  }

  /* $04AC4: an hour of battle along today's ant route (clock.c). @sync */
  function AntBattle(){
    let i, kind, loc, men, floor;
    let strength, route;
    if (!G.DDay)
      floor = 30;
    else
      floor = 5;
    strength = G.AntsAtLocs[G.DDay];
    route = G.AntMapData[G.DDay];
    i = 0;
    while (at(route, i)){
      loc = at(route, i) - 1;           /* 1-based on the route */
      if (loc < NUMLOCS && at(strength, i)){
        for (kind = 0; kind < ARMY_KINDS; kind++){
          men = at(G.AMenAtLoc[loc], kind);
          if (men && at(strength, i)){
            men -= G.ArmyLosses[kind];
            if (men < 0)
              men = 0;                  /* too few to pay the losses: no kill */
            else {
              if (at(strength, i) > floor)
                put(strength, i, at(strength, i) - 1);
              G.TotalAntsKilled = s16(G.TotalAntsKilled + 1);
            }
            put(G.AMenAtLoc[loc], kind, men);
          }
        }
      }
      i++;
    }
  }

  /* $04BEE: are live ants at location loc today? @sync */
  function AntsAtLoc(loc){
    let strength, route, i;
    strength = G.AntsAtLocs[G.DDay];
    route = G.AntMapData[G.DDay];
    i = 0;
    while (at(route, i)){
      if (at(strength, i) && at(route, i) - 1 === loc)
        return 1;
      i++;
    }
    return 0;
  }

  /* $04C5C: at midnight, in the last week of the war, ruin reached places. @sync */
  function DestroyLocs(){
    let loc;
    for (loc = 0; loc < NUMLOCS; loc++)
      if (AntsAtLoc(loc) && G.MapLocs[loc].okToClose &&
          C.CheckEvent(EV_ANT_WAR) && G.DDay < 7)
        G.destroyed[loc] = 1;
  }

  return { ClampMapScroll, CenterMap, InitMap, DrawLocBox, DrawLocFrame, MapTick,
           DrawMap, MapMessage, DoMap, TownMap, ResetArmy, SitMap, DrawArmyMenu,
           LocOnMap, ArmyOverlay, AntBattle, AntsAtLoc, DestroyLocs };
});
