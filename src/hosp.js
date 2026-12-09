// src/hosp.js - port of src/c/hosp.c, the hospital escape (CODE
// $1819A-$1A47C, JT_070 = HospGame).
//
// The hero wakes in a hospital bed and must walk out of the building
// (floor 2 down to the exit of floor 1) before the staff corner him. This
// unit is the main loop and the game logic: hero movement and actions
// (walk, wheelchair, beds, hiding), the twelve staff (stroll cell to cell,
// duty rounds in rooms, chases after the alarm), floor changes by the
// stairs and the lift, doors, the depth-sorted sprites and the palette fade
// between floors. hospmap.js has the floor tables and helpers; the scroll
// engine is scrollmap.js / hospvbi.js / scrollvbi.js. The handshake with
// the HospVBI interrupt is FlipFlag: the loop sets it and waits (one
// vertical blank at a time) until the VBI has shown the frame and cleared it.
//
// Owns BSS D_2AE24-D_2BA69 (the floor's working tables, hero, wheelchair,
// lift and staff state, shape tables), initialised by vars.js. No DATA.
// @sync: FadeDown.
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - FadeDown darkened the 32 COLORxx values of a copper list from word
//   `first` on (every second word); it darkens the colours of the screen
//   description hosp_copper.palette (hospvbi.js), colour (first - STARTCOL
//   + n) / 2 for word first + n.
// - WaitBlit -> E.clock.waitBlit.
//
// PACING. The frame loop set FlipFlag and busy-waited for the VBI to clear
// it, so a pass took one vertical blank plus whatever its work overran:
// the hospital ran slower than one pass a frame, and running it at one pass
// a frame made the chase too fast. Each pass now charges HOSP_LOOP_COST
// frames, the measured time of a whole pass on the A500 (rules, staff, hero,
// depth sort and all the drawing), with E.clock.spend; E.gfx's own per-draw
// charge is off while the loop runs (E.gfx.charging, restored on exit), so
// the drawing is not counted twice. It sets FlipFlag only once the frames
// that time covers have gone by (E.clock.sync), so the VBI flips at the
// first vertical blank after the work, as on the A500. HOSP_LOOP_COST is
// measured on the original (FS-UAE, cycle-exact, breakpoints on the
// FlipFlag handshake): 5.00 vblanks a pass (5-5), work 4.21 frames, so
// floor(4.21) + 1 = 5 frames a pass. Measured with the hero standing still:
// scrolling (tile column/row redraws) may add a fraction of a frame.
//
// Not ported faithfully:
// - MoveMeds calls KeepRight() with no argument, as the C does; the
//   original then uses whatever long is on the stack (see hospmap.js,
//   where a missing index changes nothing).
//
// Port notes: the busy wait `while (FlipFlag) ;` waits a frame at a time
// (E.clock.nextFrame); MoveMeds' gotos (got_link, duty_done) are labelled
// blocks with the same flow.
import { C, E, G, cdiv, defineUnit, s16 } from "../runtime/core.js";

defineUnit('hosp', () => {
  const JRIGHT = 1, JLEFT = 2, JDOWN = 4, JUP = 8;
  const STARTCOL = 41;
  const RLIMIT = 200, LLIMIT = 120, TLIMIT = 70, BLIMIT = 130;
  const NEWINTERS = 3, PATHS = 12;
  const GRABX = -6, GRABY = -7, WGRABX = -10, WGRABY = -7;
  const WALK = 0, ROLL = 1, INBED = 2, HIDEBED = 3, LEAVEBED = 4;
  const HIDEUNDER = 5, HIDDENUNDER = 6, LEAVEUNDER = 7;
  const BEDTIME = 1;
  const WALKXV = 3, WALKYV = 2, ROLLXV = 4, ROLLYV = 3;
  const WHEELS = 1, MEDS = 12;
  const STROLL = 0, DUTY = 1, DOORCHASE = 2, CHASE = 3, CHASEINT = 4, GUARD = 5;
  const SAFEMAX = 59;
  const ORDERLY = 0, DOCTOR = 1, NURSE = 2;
  const TILEW = 48, TILEH = 40, SXSTEP = 16, SYSTEP = 10;
  const NUMSPRITES = 13, HEROFRAMES = 5, NUMFLOORS = 3, STARTFLOOR = 2;
  const OBJ_PATIENT = 0, OBJ_PATIENT2 = 1, OBJ_BED = 2, OBJ_BED2 = 3;
  const OBJ_UNDER = 4, OBJ_UNDER2 = 5, OBJ_UNDER3 = 6, NOSTARTBED = 13;
  const LIFTDOOR = 5, SLOWDOORS = 3, DOORMARGINX = 8, DOORMARGINY = 6;
  const LIFTFRAME = 5, LIFTTOP = 6, LIFTBOTTOM = 7, LIFTOPEN = 9, LIFTRIDE = 40;
  const LIFTSHUT = 0, LIFTCALLED = 1, LIFTMOVING = 2;
  const LIFT_X0 = 0x180, LIFT_X1 = 0x1C8, LIFT_Y0 = 0x118, LIFT_Y1 = 0x140;
  const STAIRS_Y0 = 200, STAIRS_Y1 = 240, STAIRS_MID = 0x1AC;
  const EXIT_Y = 0x1B8, DESK_X0 = 0xF0, DESK_X1 = 0x1B0, DESK_Y = 0x190;
  const NURSE0_X = 0x148, NURSE1_X = 0x180, NURSE_Y = 0x1AE;
  const ESCAPE_X = 0x168, ESCAPE_Y = 0x1AE;
  const CAUGHTTIME = 32, FROZENTIME = 20, ESCAPED = 8, CAUGHT = 100;
  const DUTYTIME = 40, CHASEINTTIME = 200, NEAR = 24, TOUCH = 8;

  /* HOSP_LOOP_COST: 68000 time of one pass of HospGame's frame loop
   * besides its drawing, in frames (measured, see PACING) */
  const HOSP_LOOP_COST = 4.21;

  /* $1819A (JT_070): play the hospital escape. Result in Success. */
  async function HospGame(){
    let floor;

    G.map_width = 336;
    G.map_height = 200;
    G.map_depth = 5;
    G.map_bytes = cdiv(336, 8) * 200;
    G.ScrollYStep = 10;
    await C.InitScroll();
    await C.LoadSong(G.HospSong);
    await C.hosp_load_sfx();
    await C.OpenNewDos('Desert3:HOSP');
    floor = STARTFLOOR;
    await C.LoadFloor(floor);
    await C.LoadTiles('tiles.dat', 5, 5);
    await C.hosp_load_sprites();
    await C.TakeScreens();
    await C.HospNewCopList();
    await InitHosp();
    G.FadeInDelay = 2;
    const charging = E.gfx.charging;    /* the pass cost includes the drawing */
    E.gfx.charging = false;
    try {
    while (G.maze_over < ESCAPED){
      if (E.clock.sync) await E.clock.sync();   /* the CPU reaches its time (PACING) */
      G.FlipFlag = 1;
      while (G.FlipFlag)
        await E.clock.nextFrame();
      await C.ReadJoystick();
      await C.ReleaseChannels();
      await C.CheckTilePause(7);
      if (G.FadeInDelay){
        G.FadeInDelay--;
        if (!G.FadeInDelay)
          await C.HospInitColors();
      }
      G.cam_x = s16(G.SXPos * SXSTEP - 48);
      G.cam_y = s16(G.SYPos * SYSTEP - 40);
      await CheckCaught();
      await CheckFloor();
      await C.BlitBackTiles();
      await DrawDoors();
      await C.DrawWheels();
      await MoveMeds();
      if (G.CaughtTime < FROZENTIME || G.HeroRoom >= 0)
        await HospMoveHero();
      await DrawPeople();
      E.clock.waitBlit();
      E.clock.spend(HOSP_LOOP_COST);  /* this pass's 68000 time (PACING) */
    }
    } finally {
      E.gfx.charging = charging;
    }
    await C.UnloadSong();
    await C.FreeNewDos();
    await C.FreeTMap();
    /* hosp.c passes two arguments; WTextBox's flag is the next stack
     * word, HospGame's -6(A5) = floor (2, STARTFLOOR): the small box */
    if (!G.Success)
      await C.WTextBox('The staff was too quick for me. They jabbed me with a hypo and my legs turned to jelly as the tranquilizer took effect.', 7, floor);
    await C.HospCleanCopList();
    await C.FreePics();
    await C.RestoreScreens();
    await C.hosp_free_sfx();
  }

  /* $18368: the hero in a random empty bed (or by the lift with
   * hosp_escape), staff placed, the scroll centred on the bed */
  async function InitHosp(){
    let i, col, row;

    if (G.hosp_escape){
      G.hero_x = G.HideX = ESCAPE_X;
      G.hero_y = G.HideY = ESCAPE_Y;
      G.hero_state = WALK;
      G.HeroStep = 0;
    } else {
      do {
        i = await C.Range(G.FurnCount[G.CurrFloor]);
      } while (i === NOSTARTBED ||
          (G.HideKind = G.FurnKind[i], G.HideKind < OBJ_BED) ||
          G.HideKind > OBJ_BED2);
      G.HideX = G.FurnX[i];
      G.HideY = G.FurnY[i];
      G.hero_x = s16((G.FurnW[G.HideKind] - 8) * ((G.HideKind & 1) ^ 1) + G.HideX);
      G.hero_y = s16(G.FurnH[G.HideKind] + G.HideY);
      G.hero_state = INBED;
      G.hero_count = BEDTIME;
      G.HideFrame = s16(G.HideKind * 4 - 8);
      G.HeroStep = 2;
    }
    G.Alarm = 0;
    G.HeroSpeedX = WALKXV;
    G.HeroSpeedY = WALKYV;
    G.HeroCell = 0;
    G.HeroRoom = -1;
    G.HeroFacing = 1;
    G.HeroShape = 4;
    for (i = 0; i < MEDS; i++)
      G.MedX[i] = 0;
    G.LiftState = LIFTSHUT;
    await InitMeds();
    col = s16(cdiv(G.HideX, TILEW) - 3);
    row = s16(cdiv(G.HideY, TILEH) - 2);
    col++;
    row++;
    if (col < 0)
      col = 0;
    if (col > 10)
      col = 10;
    if (row < 0)
      row = 0;
    if (row > 7)
      row = 7;
    G.OldSX = G.SXPos = cdiv(col * TILEW, SXSTEP);
    G.OldSY = G.SYPos = cdiv(row * TILEH, SYSTEP);
    G.SXCount = 15;
    G.SYCount = 0;
    G.SYOff = 0;
    G.StartTile = (col * G.TMapH + row) * 2;
    G.UOffA = 0;
    G.LOffA = 0;
    G.DOff = 0;
    G.UOff = 0;
    G.ROff = 0;
    G.LOff = 0;
    await C.HospInitBPlanes();
  }

  /* $18570: place the staff on a new floor (those in the lift and stairs
   * box stay), the desk nurses on floor 1, the wheelchair; reset the
   * per-floor state */
  async function InitMeds(){
    let i;

    for (i = 0; i < MEDS; i++){
      if (G.MedX[i] < LIFT_X0 || G.MedX[i] > LIFT_X1 ||
          G.MedY[i] < STAIRS_Y0 || G.MedY[i] >= LIFT_Y1){
        G.MedCell[i] = await C.Range(G.InterCount[G.CurrFloor]);
        G.MedNextCell[i] = -1;
        G.MedPrevCell[i] = G.MedCell[i];
        G.MedX[i] = G.MedGoalX[i] = G.CellX[G.MedCell[i]] * TILEW + 16;
        G.MedY[i] = G.MedGoalY[i] = G.CellY[G.MedCell[i]] * TILEH + 15;
        G.staff_u1[i] = 0;
        G.staff_u2[i] = 0;
        G.MedDodge[i] = 0;
        G.MedLastRoom[i] = 0;
        G.MedHomeX[i] = 0;
        G.MedHomeY[i] = 0;
        G.MedShape[i] = 0;
        G.MedFrame[i] = 0;
        G.MedFrameStep[i] = 1;
        G.MedDir[i] = 0;
        G.staff_u3[i] = 99;
        G.MedState[i] = STROLL;
        G.MedType[i] = G.staff_kinds[i];
      }
    }
    if (G.CurrFloor === 1){
      G.MedX[0] = G.MedGoalX[0] = NURSE0_X;
      G.MedY[0] = G.MedGoalY[0] = NURSE_Y;
      G.MedX[1] = G.MedGoalX[1] = NURSE1_X;
      G.MedY[1] = G.MedGoalY[1] = NURSE_Y;
      G.MedType[0] = G.MedType[1] = NURSE;
      G.MedState[0] = G.MedState[1] = GUARD;
    }
    if (G.hero_state !== ROLL)
      await C.PlaceWheels();
    G.DoorSlow = 0;
    G.DoorChase = 0;
    G.MedsNear = 0;
    G.CaughtTime = 0;
    G.maze_over = 0;
    G.LiftOpen = 0;
    G.RoomsTaken = 0;
    G.SafeNum = await C.Range(SAFEMAX);
    G.hosp_r1 = 0;
    G.hosp_r2 = 0x8C;
    G.hosp_r3 = 0x50;
  }

  /* $18832: caught (cornered CAUGHTTIME frames), or out below EXIT_Y */
  async function CheckCaught(){
    if (G.DoorChase || G.MedsNear >= 2){
      if (!G.hosp_escape)
        G.CaughtTime++;
      if (G.CaughtTime > CAUGHTTIME){
        G.Success = 0;
        G.maze_over = CAUGHT;
      }
    } else
      G.CaughtTime = 0;
    if (G.hero_y > EXIT_Y){
      G.Success = 1;
      G.maze_over++;
    }
  }

  /* $1887C: stairs and lift; while NewFloor differs, fade and then load */
  async function CheckFloor(){
    if (G.NewFloor !== G.CurrFloor){
      if (FadeDown(G.hosp_copper, STARTCOL)){
        G.CurrFloor = G.NewFloor;
        await C.FreeFloor();
        await C.LoadFloor(G.CurrFloor);
        G.FadeInDelay = 2;
        await InitMeds();
      } else
        return;
    }
    if (G.hero_y > STAIRS_Y0 && G.hero_y < STAIRS_Y1){
      switch (G.CurrFloor){
      case 0:
        if (G.hero_x > LIFT_X0 && G.hero_x < STAIRS_MID)
          G.NewFloor = 1;
        break;
      case 1:
        if (G.hosp_escape){
          if (G.hero_x > STAIRS_MID && G.hero_x < LIFT_X1)
            G.NewFloor = 0;
        } else {
          if (G.hero_x > LIFT_X0 && G.hero_x < STAIRS_MID)
            G.NewFloor = 2;
        }
        break;
      case 2:
        if (G.hero_x > STAIRS_MID && G.hero_x < LIFT_X1)
          G.NewFloor = 1;
        break;
      }
    }
    if (G.hero_x > LIFT_X0 && G.hero_x < LIFT_X1 && !G.LiftState &&
        G.hero_y >= LIFT_Y0 && G.hero_y < LIFT_Y1 && !G.LiftOpen){
      if (G.hosp_escape)
        G.NewFloor = G.CurrFloor ^ 1;
      else
        G.NewFloor = G.CurrFloor ^ 3;
      G.LiftState = LIFTMOVING;
      G.LiftDelay = LIFTRIDE;
    }
  }

  /* $189AA: move the hero and handle what he does; set the scroll */
  async function HospMoveHero(){
    let i, d, x, y;
    let dx, dy, nx, ny;

    if (G.hero_state === WALK || G.hero_state === ROLL){
      dx = s16((G.HeroSpeedX - G.DoorSlow) * G.WJX);
      dy = s16((G.HeroSpeedY - G.DoorSlow) * G.WJY);
      nx = s16(G.hero_x + dx);
      ny = s16(G.hero_y + dy);
      G.PushX = 0;
      G.PushY = 0;
      G.MedsNear = 0;
      for (i = 0; i < MEDS; i++){
        x = G.MedX[i];
        y = G.MedY[i];
        if (await C.iabs(nx - x) < NEAR && await C.iabs(ny - y) < NEAR)
          G.MedsNear = s16(G.MedsNear + G.MedType[i] + 1);
        if (await C.iabs(nx - x) < TOUCH && await C.iabs(ny - y) < TOUCH){
          if (nx > x)
            G.PushX = 1;
          if (nx < x)
            G.PushX = -1;
          if (ny > y)
            G.PushY = 1;
          if (ny < y)
            G.PushY = -1;
        }
      }
      dx = s16(dx + (G.HeroSpeedX - G.DoorSlow) * G.PushX);
      dy = s16(dy + (G.HeroSpeedY - G.DoorSlow) * G.PushY);
      d = 4;
      if (G.hero_state === ROLL)
        d = 5;
      for (i = 0; i < 6; i++){
        await C.WallPush(s16(G.hero_x + dx), s16(G.hero_y + dy), d);
        dx = s16(dx + G.PushX);
        dy = s16(dy + G.PushY);
        if ((G.PushX | G.PushY) === 0)
          break;
      }
      G.hero_x = s16(G.hero_x + dx);
      G.hero_y = s16(G.hero_y + dy);
    }
    switch (G.hero_state){
    case WALK:
      if (dx | dy){
        d = 0;
        if (dx > 0)
          d = JRIGHT;
        if (dx < 0)
          d = JLEFT;
        if (dy > 0)
          d |= JDOWN;
        if (dy < 0)
          d |= JUP;
        G.HeroShape = G.JDirFacing[d];
        G.HeroStep = s16(G.HeroStep + G.HeroFacing);
        if (G.HeroStep === 0 || G.HeroStep === 4)
          G.HeroFacing = -G.HeroFacing;
      } else
        G.HeroStep = 2;
      if (G.JoyTrig){
        i = 0;
        for (; i < G.FurnCount[G.CurrFloor]; i++){
          G.HideKind = G.FurnKind[i];
          x = s16(G.FurnW[G.HideKind] + (G.HideX = G.FurnX[i]));
          y = s16(G.FurnH[G.HideKind] + (G.HideY = G.FurnY[i]));
          if (G.hero_x > G.HideX - 4 && G.hero_x < x + 4 &&
              G.hero_y > G.HideY - 8 && G.hero_y < y + 8){
            G.hero_x = s16(G.hero_x - (G.HeroSpeedX - G.DoorSlow) * G.WJX);
            G.hero_y = s16(G.hero_y - (G.HeroSpeedY - G.DoorSlow) * G.WJY);
            switch (G.HideKind){
            case OBJ_PATIENT:
              await C.play_scream();
              break;
            case OBJ_PATIENT2:
              await C.PlayScream2();
              break;
            case OBJ_BED:
            case OBJ_BED2:
              G.hero_state = HIDEBED;
              G.HideFrame = s16(G.HideKind * 4 - 8);
              G.hero_count = BEDTIME;
              break;
            case OBJ_UNDER:
            case OBJ_UNDER3:
              G.hero_state = HIDEUNDER;
              G.HideFrame = s16((G.HideKind - OBJ_UNDER) * 5 + 8);
              G.HideX = s16(G.hero_x - 6);
              break;
            case OBJ_UNDER2:
              G.hero_state = HIDEUNDER;
              G.HideFrame = 13;
              G.HideY = s16(G.hero_y - 7);
              break;
            }
            if (G.HideKind >= OBJ_BED)
              G.HeroStep = 0;
            break;
          }
        }
      }
      for (i = 0; i < WHEELS; i++){
        if (await C.iabs(G.hero_x - G.WheelX[i]) <= 12 &&
            await C.iabs(G.hero_y - G.WheelY[i]) < 12){
          G.WheelX[i] = -1;
          G.hero_state = ROLL;
          G.HeroSpeedX = ROLLXV;
          G.HeroSpeedY = ROLLYV;
        }
      }
      break;
    case ROLL:
      if (G.JDir)
        G.HeroShape = G.JDirFacing[G.JDir];
      if (G.JoyTrig){
        await C.FindWheelSpot(G.hero_x, G.hero_y);
        if (G.PushX){
          G.hero_state = WALK;
          G.HeroSpeedX = WALKXV;
          G.HeroSpeedY = WALKYV;
          for (i = 0; i < WHEELS; i++){
            if (G.WheelX[i] === -1){
              G.WheelX[i] = G.PushX;
              G.WheelY[i] = G.PushY;
              break;
            }
          }
        }
      }
      break;
    case INBED:
      if (G.JoyTrig)
        G.hero_state = LEAVEBED;
      break;
    case HIDEBED:
      if (G.HeroStep < 3){
        if (!G.hero_count--){
          G.hero_count = BEDTIME;
          G.HeroStep++;
        }
      } else if (G.JoyTrig)
        G.hero_state = LEAVEBED;
      break;
    case HIDEUNDER:
      if (G.HeroStep < 4)
        G.HeroStep++;
      else
        G.hero_state = HIDDENUNDER;
      break;
    case HIDDENUNDER:
      if (G.JoyTrig)
        G.hero_state = LEAVEUNDER;
      break;
    case LEAVEBED:
      if (!G.hero_count--){
        G.hero_count = BEDTIME;
        if (G.HeroStep)
          G.HeroStep--;
        else {
          G.hero_state = WALK;
          G.HeroStep = 1;
        }
      }
      break;
    case LEAVEUNDER:
      if (G.HeroStep)
        G.HeroStep--;
      else {
        G.hero_state = WALK;
        G.HeroStep = 1;
      }
      break;
    }
    G.HeroRoom = -1;
    i = 0;
    for (; i < G.room_count[G.CurrFloor]; i++){
      if (G.hero_x >= G.RoomX0[i] && G.hero_x < G.RoomX1[i] &&
          G.hero_y >= G.RoomY0[i] && G.hero_y < G.RoomY1[i]){
        G.HeroRoom = i;
        break;
      }
    }
    if (!G.Alarm && G.HeroRoom < 0 && !G.hosp_escape){
      G.Alarm++;
      await C.StartAlarm();
    }
    i = 0;
    for (; i < G.InterCount[G.CurrFloor]; i++)
      if (G.CellX[i] === cdiv(G.hero_x, TILEW) && G.CellY[i] === cdiv(G.hero_y, TILEH))
        G.HeroCell = i;
    x = s16(G.hero_x - G.cam_x);
    y = s16(G.hero_y - G.cam_y);
    G.ScrollDir = 0;
    if (x > RLIMIT)
      G.ScrollDir |= JRIGHT;
    if (x < LLIMIT)
      G.ScrollDir |= JLEFT;
    if (y > BLIMIT)
      G.ScrollDir |= JDOWN;
    if (y < TLIMIT)
      G.ScrollDir |= JUP;
    G.SXSpeed = G.HeroSpeedX;
    G.SYSpeed = G.HeroSpeedY;
  }

  /* $19006: move the staff: corridor walk, state, step, the desk nurses */
  async function MoveMeds(){
    let i, j, x, y;
    let tx, ty, hx, hy, mx, my, k, m, n;

    G.DoorChase = 0;
    hx = cdiv(G.hero_x, TILEW);
    hy = cdiv(G.hero_y, TILEH);
    for (i = 0; i < MEDS; i++){
      x = cdiv(G.MedX[i], TILEW);
      y = cdiv(G.MedY[i], TILEH);
      tx = G.MedGoalX[i];
      ty = G.MedGoalY[i];
      /* 1. the corridor walk */
      if (G.CellX[G.MedCell[i]] === x && G.CellY[G.MedCell[i]] === y){
        got_link: {
          for (k = 0; k < 2; k++){
            if (G.CellLinks[G.MedCell[i]][k] === G.MedNextCell[i]){
              k = G.CellLinks[G.MedCell[i]][k];
              G.MedNextCell[i] = -1;
              break got_link;
            }
          }
          for (n = 0; n < 8; n++){
            if ((k = G.CellLinks[G.MedCell[i]][await C.Range(NEWINTERS)]) !== G.MedPrevCell[i])
              break;
          }
        }
        /* got_link: */
        G.MedPrevCell[i] = G.MedCell[i];
        G.MedCell[i] = k;
        G.MedGoalX[i] = G.CellX[k] * TILEW;
        G.MedGoalY[i] = G.CellY[k] * TILEH;
        await C.KeepRight(i);
      }
      /* 2. the state */
      switch (G.MedState[i]){
      case STROLL:
        tx = cdiv(tx, TILEW);
        ty = cdiv(ty, TILEH);
        if ((x <= hx && hx <= tx && y === hy ||
            x >= hx && hx >= tx && y === hy ||
            y <= hy && hy <= ty && x === hx ||
            y >= hy && hy >= ty && x === hx) && G.Alarm){
          G.MedState[i] = CHASE;
          if (G.MedType[i])
            await C.play_spotted();
          else
            await C.play_seen();
        }
        if (!(await C.NextRng() & 1)){
          k = 0;
          for (; k < G.room_count[G.CurrFloor]; k++){
            if (G.RoomDoor[k] === (y << 4) + x &&
                G.RoomDoor[k] !== G.MedLastRoom[i] &&
                !((1 << k) & G.RoomsTaken)){
              G.RoomsTaken |= 1 << k;
              G.MedState[i] = DUTY;
              G.MedLastRoom[i] = G.RoomDoor[k];
              G.MedHomeX[i] = G.MedX[i];
              G.MedHomeY[i] = G.MedY[i];
              G.MedGoalX[i] = G.PathX[k][0];
              G.MedGoalY[i] = G.PathY[k][0];
              G.MedWait[i] = G.PathWait[k][0];
              G.MedTimer[i] = DUTYTIME;
              G.MedRoute[i] = k;
              G.MedStep[i] = 0;
            }
          }
        }
        break;
      case DUTY:
        if (G.hero_state < INBED && G.HeroRoom >= 0){
          k = G.HeroRoom;
          if (G.MedX[i] >= G.RoomX0[k] && G.MedX[i] < G.RoomX1[k] &&
              G.MedY[i] >= G.RoomY0[k] && G.MedY[i] < G.RoomY1[k] &&
              G.Alarm){
            G.MedGoalX[i] = G.PathX[k][1];
            G.MedGoalY[i] = G.PathY[k][1];
            G.MedState[i] = DOORCHASE;
            break;
          }
        }
        duty_done: {
          if (--G.MedTimer[i]){
            if (G.MedX[i] !== G.MedGoalX[i] || G.MedY[i] !== G.MedGoalY[i])
              break duty_done;
            if (G.MedWait[i]){
              G.MedWait[i]--;
              break duty_done;
            }
          }
          G.MedTimer[i] = DUTYTIME;
          m = G.MedStep[i]++;
          k = G.MedRoute[i];
          if ((x = G.PathX[k][m])){
            G.MedGoalX[i] = x;
            G.MedGoalY[i] = G.PathY[k][m];
            G.MedWait[i] = G.PathWait[k][m];
          } else {
            G.MedState[i] = STROLL;
            G.MedGoalX[i] = G.CellX[G.MedCell[i]] * TILEW;
            G.MedGoalY[i] = G.CellY[G.MedCell[i]] * TILEH;
            await C.KeepRight(i);
            G.RoomsTaken &= (1 << k) ^ -1;
          }
        }
        break;
      case DOORCHASE:
        G.DoorChase++;
        if (G.HeroRoom < 0)
          G.MedState[i] = DUTY;
        break;
      case CHASE:
        if (G.HeroRoom >= 0){
          k = G.HeroRoom;
          G.MedState[i] = DUTY;
          G.MedLastRoom[i] = G.RoomDoor[k];
          G.MedHomeX[i] = G.MedX[i];
          G.MedHomeY[i] = G.MedY[i];
          G.MedGoalX[i] = G.PathX[k][0];
          G.MedGoalY[i] = G.PathY[k][0];
          G.MedWait[i] = G.PathWait[k][0];
          G.MedTimer[i] = DUTYTIME;
          G.MedRoute[i] = k;
          G.MedStep[i] = 0;
          break;
        }
        if (x !== hx && y !== hy){
          k = G.HeroCell;
          G.MedCell[i] = k;
          if (G.CellX[k] !== x)
            G.MedGoalX[i] = G.CellX[k] * TILEW;
          if (G.CellY[k] !== y)
            G.MedGoalY[i] = G.CellY[k] * TILEH;
          await C.KeepRight();              // no argument, as in the C
          G.MedState[i] = CHASEINT;
          G.MedWait[i] = CHASEINTTIME;
          x = G.CellX[k];
          y = G.CellY[k];
          for (m = 0; m < NEWINTERS; m++){
            n = G.CellLinks[k][m];
            tx = G.CellX[n];
            ty = G.CellY[n];
            if (x <= hx && hx <= tx && y === hy ||
                x >= hx && hx >= tx && y === hy ||
                y <= hy && hy <= ty && x === hx ||
                y >= hy && hy >= ty && x === hx){
              G.MedNextCell[i] = n;
              break;
            }
          }
        } else {
          G.MedGoalX[i] = G.hero_x;
          G.MedGoalY[i] = G.hero_y;
        }
        break;
      case CHASEINT:
        tx = cdiv(tx, TILEW);
        ty = cdiv(ty, TILEH);
        if (x <= hx && hx <= tx && y === hy ||
            x >= hx && hx >= tx && y === hy ||
            y <= hy && hy <= ty && x === hx ||
            y >= hy && hy >= ty && x === hx)
          G.MedState[i] = CHASE;
        else if (!G.MedWait[i]){
          G.MedState[i] = STROLL;
          break;
        }
        G.MedWait[i]--;
        break;
      }
      /* 3. the step */
      x = G.MedX[i];
      y = G.MedY[i];
      if (G.MedDodge[i]){
        tx = G.MedDodgeX[i];
        ty = G.MedDodgeY[i];
        G.MedDodge[i]--;
      } else {
        tx = G.MedGoalX[i];
        ty = G.MedGoalY[i];
        for (k = 0; k < WHEELS; k++){
          if (await C.iabs(x - G.WheelX[k]) <= 16 && await C.iabs(y - G.WheelY[k]) < 16){
            G.MedDodgeX[i] = G.MedGoalX[i];
            G.MedDodgeY[i] = G.MedGoalY[i];
            m = await C.Range(3);
            switch (m){
            case 0:
              G.MedDodgeX[i] += 10;
              break;
            case 1:
              G.MedDodgeX[i] -= 10;
              break;
            case 2:
              G.MedDodgeY[i] += 10;
              break;
            case 3:
              G.MedDodgeY[i] -= 10;
              break;
            }
            G.MedDodge[i] = 10;
            break;
          }
        }
      }
      k = 4;
      if (G.MedState[i] >= CHASE)
        k = 7;
      mx = 0;
      my = 0;
      if (tx > x)
        mx = 2;
      if (tx < x)
        mx = -2;
      if (ty > y)
        my = 2;
      if (ty < y)
        my = -2;
      if (await C.iabs(tx - x) < 3)
        mx = s16(tx - x);
      if (await C.iabs(ty - y) < 2)
        my = s16(ty - y);
      j = i + 1;
      while (j < MEDS){
        if (x > G.MedX[j] - TOUCH && x < G.MedX[j] + TOUCH &&
            y > G.MedY[j] - TOUCH && y < G.MedY[j] + TOUCH){
          mx = 0;
          my = 0;
        }
        j++;
      }
      await C.WallPush(x, y, k);
      mx = s16(mx + G.PushX);
      my = s16(my + G.PushY);
      await C.WallPush4(s16(x + mx), s16(y + my), k);
      mx = s16(mx + G.PushX * 2);
      my = s16(my + G.PushY * 2);
      G.MedX[i] = x + mx;
      G.MedY[i] = y + my;
      k = 0;
      if (mx > 0)
        k = JRIGHT;
      if (mx < 0)
        k = JLEFT;
      if (my > 0)
        k |= JDOWN;
      if (my < 0)
        k |= JUP;
      if ((G.MedDir[i] = k)){
        G.MedFrame[i] += G.MedFrameStep[i];
        if (G.MedFrame[i] === 0 || G.MedFrame[i] >= 4)
          G.MedFrameStep[i] = -G.MedFrameStep[i];
      } else
        G.MedFrame[i] = 2;
      G.MedShape[i] = G.JDirFacing[G.MedDir[i]] * HEROFRAMES + G.MedFrame[i];
    }
    /* 4. the desk nurses */
    if (G.CurrFloor === 1){
      if (G.hero_x >= DESK_X0 && G.hero_x <= DESK_X1 && G.hero_y >= DESK_Y &&
          G.Alarm){
        G.MedState[0] = G.MedState[1] = CHASE;
        G.MedGoalX[0] = G.MedGoalX[1] = G.hero_x;
        G.MedGoalY[0] = G.MedGoalY[1] = G.hero_y;
      } else if (G.NurseCall){
        G.MedState[0] = G.MedState[1] = GUARD;
        G.MedGoalX[0] = NURSE0_X;
        G.MedGoalY[0] = NURSE_Y;
        G.MedGoalX[1] = NURSE1_X;
        G.MedGoalY[1] = NURSE_Y;
        if (G.MedX[0] === G.MedGoalX[0] && G.MedY[0] === G.MedGoalY[0]){
          G.MedFrame[0] = 1;
          G.MedFrameStep[0] = -1;
        }
        if (G.MedX[1] === G.MedGoalX[1] && G.MedY[1] === G.MedGoalY[1]){
          G.MedFrame[1] = 1;
          G.MedFrameStep[1] = -1;
        }
      }
    }
  }

  /* $19E30: one step of a fade to black of the 32 colours of a screen
   * (the copper list's words from index first); 1 when all were black.
   * @sync */
  function FadeDown(cop, first){
    let rgb, done, n;

    done = 1;
    for (n = 0; n < 64; n += 2){
      rgb = cop.palette[(first - STARTCOL + n) >> 1];   /* cop[first + n] */
      if (rgb & 0xF){
        rgb--;
        done = 0;
      }
      if (rgb & 0xF0){
        rgb -= 0x10;
        done = 0;
      }
      if (rgb & 0xF00){
        rgb -= 0x100;
        done = 0;
      }
      cop.palette[(first - STARTCOL + n) >> 1] = rgb;
    }
    return done;
  }

  /* $19E9C: the staff and the hero, sorted by y, then drawn */
  async function DrawPeople(){
    let i, pass, swap_x, swap_y, swap_shape;

    for (i = 0; i < MEDS; i++){
      G.spr_x[i] = G.MedX[i];
      G.spr_y[i] = G.MedY[i];
      G.spr_shape[i] = G.staff_frames[G.MedType[i]][G.MedShape[i]];
    }
    G.spr_x[MEDS] = G.hero_x;
    G.spr_y[MEDS] = G.hero_y;
    G.spr_shape[MEDS] = 0;
    for (pass = 0; pass < NUMSPRITES; pass++){
      for (i = 0; i < NUMSPRITES - 1; i++){
        if (G.spr_y[i] > G.spr_y[i + 1]){
          swap_x = G.spr_x[i];
          swap_y = G.spr_y[i];
          swap_shape = G.spr_shape[i];
          G.spr_x[i] = G.spr_x[i + 1];
          G.spr_y[i] = G.spr_y[i + 1];
          G.spr_shape[i] = G.spr_shape[i + 1];
          G.spr_x[i + 1] = swap_x;
          G.spr_y[i + 1] = swap_y;
          G.spr_shape[i + 1] = swap_shape;
        }
      }
    }
    await BlitPeople();
  }

  /* $1A03E: blit the sorted sprite list (the hero by his state) */
  async function BlitPeople(){
    let i, x, y;

    for (i = 0; i < NUMSPRITES; i++){
      if (G.spr_shape[i])
        await C.BlitClip(s16(G.spr_x[i] - G.cam_x + GRABX), s16(G.spr_y[i] - G.cam_y + GRABY),
          G.spr_shape[i]);
      else {
        x = s16(G.hero_x - G.cam_x);
        y = s16(G.hero_y - G.cam_y);
        switch (G.hero_state){
        case WALK:
          await C.BlitClip(x + GRABX, y + GRABY,
            G.HeroBMaps[G.HeroShape * HEROFRAMES + G.HeroStep]);
          break;
        case ROLL:
          await C.BlitClip(x + WGRABX, y + WGRABY, G.WheelShapes[G.HeroShape]);
          if (G.JDir && (G.hero_count & 7))
            await C.BlitClip(x + WGRABX, y + WGRABY,
              G.WheelShapes[G.HeroShape + 8]);
          G.hero_count = s16(G.hero_count + 1);
          break;
        case INBED:
        case HIDEBED:
        case LEAVEBED:
        case HIDEUNDER:
        case LEAVEUNDER:
          await C.BlitClip(s16(G.HideX - G.cam_x), s16(G.HideY - G.cam_y),
            G.HideShapes[G.HideFrame + G.HeroStep]);
          break;
        }
      }
    }
  }

  /* $1A1BC: open the doors people stand in; work the lift and draw it */
  async function DrawDoors(){
    let i, m, kind, x, y, sx, sy;

    if (G.LiftState === LIFTCALLED)
      G.LiftState = LIFTSHUT;
    G.DoorSlow = 0;
    i = 0;
    for (; i < G.door_count[G.CurrFloor]; i++){
      x = G.DoorX[i];
      y = G.DoorY[i];
      kind = G.DoorKind[i];
      if (G.hero_x > x - DOORMARGINX &&
          G.hero_x < G.door_w[kind] + x + DOORMARGINX &&
          G.hero_y > y - DOORMARGINY &&
          G.hero_y < G.door_h[kind] + y + DOORMARGINY &&
          G.hero_state !== HIDEBED){
        if (i > SLOWDOORS - 1 || G.hero_state !== ROLL){
          if (kind === LIFTDOOR){
            if (G.NewFloor === G.CurrFloor)
              G.LiftState = LIFTCALLED;
          } else
            await C.BlitClip(s16(x - G.cam_x), s16(y - G.cam_y), G.DoorShapes[kind]);
        } else
          G.DoorSlow = 2;
      } else {
        for (m = 0; m < MEDS; m++){
          sx = G.MedX[m];
          sy = G.MedY[m];
          if (sx > x - DOORMARGINX &&
              sx < G.door_w[kind] + x + DOORMARGINX &&
              sy > y - DOORMARGINY &&
              sy < G.door_h[kind] + y + DOORMARGINY){
            if (kind === LIFTDOOR){
              if (G.NewFloor === G.CurrFloor)
                G.LiftState = LIFTCALLED;
            } else
              await C.BlitClip(s16(x - G.cam_x), s16(y - G.cam_y), G.DoorShapes[kind]);
            break;
          }
        }
      }
    }
    if (G.NewFloor === G.CurrFloor){
      if (G.LiftState === LIFTMOVING && !G.LiftDelay--)
        G.LiftState = LIFTCALLED;
      if (G.LiftState){
        if (G.LiftOpen < LIFTOPEN)
          G.LiftOpen++;
        if (G.LiftOpen === 1)
          await C.play_bell();
      } else if (G.LiftOpen)
        G.LiftOpen--;
    }
    x = s16(LIFT_X0 - G.cam_x + 1);
    y = s16(LIFT_Y0 - G.cam_y);
    await C.BlitClip(s16(x), s16(y + 6 - G.LiftOpen), G.DoorShapes[LIFTTOP]);
    await C.BlitClip(s16(x), s16(y + G.LiftOpen + 15), G.DoorShapes[LIFTBOTTOM]);
    await C.BlitClip(s16(x), s16(y - 3), G.DoorShapes[LIFTFRAME]);
  }

  return { HospGame, InitHosp, InitMeds, CheckCaught, CheckFloor, HospMoveHero,
    MoveMeds, FadeDown, DrawPeople, DrawDoors };
});
