// src/maze.js - port of src/c/maze.c, the underground ant nest ("UNDER",
// CODE $0BEDA-$0E2C0, PickMazes = JT_043).
//
// UnderGame (called by wgamer.c's WGame after the battle at the nest) runs
// the top-down scrolling maze: the hero walks the tunnels with his flame
// thrower against an air supply, burning ants and flammable tiles; level 1's
// exit leads down to level 2, whose exit is the queen's chamber; coming near
// it starts the quake, and he must climb out through level 2's entry before
// the nest collapses. Results in Success and KillDude. The scroll engine is
// scrollmap.js / hospvbi.js / scrollvbi.js, shared with the hospital; the
// handshake with the VBI is FlipFlag.
//
// Owns DATA D_2314E-D_23536 (set here) and BSS D_29EC6-D_2A470 (the
// commons; vars.js initialises them). The 27 functions are in the original
// order; the static ones stay closure-local.
//
// @sync: none of the exported functions. The closure-local turn_toward,
// fade_out, ignite, add_burn, CheckFire, check_walls, check_ant_walls,
// ant_wall_at, wall_at and BlitBehind are synchronous (no waiting).
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - TMap and TileOffs are Uint16Arrays (scrollmap.js); a TMap entry is a
//   tile number times 2, read here as TMap[cell] (the C's word index).
// - wall_at, ant_wall_at and CheckFire rebuilt a pixel's colour number from
//   the five bitplanes (one bit per plane at byte offset, bit 0x80 >> x % 8);
//   they now read the pixel's colour index from the indexed bitmap: the tile
//   sheet (STPlanes) or the buffer being drawn (DPlanes). The byte offset and
//   bit are computed as before and name pixel offset * 8 + x % 8 (penAt).
// - BlitBehind programmed the blitter in four passes (a mask of the screen's
//   non-zero pixels, ANDed with the shape's mask, then a cookie-cut per
//   plane). It is now one E.gfx.blit with an op that draws a shape pixel
//   where the shape's mask is set and the screen pixel is not colour 0, over
//   exactly the area the original blits covered (see BlitBehind), and
//   mask_buffer (its chip-memory work mask) is no longer allocated.
// - fade_out darkened the 32 COLORxx values of the copper list; it darkens
//   the palette of the screen description (hosp_copper.palette, hospvbi.js).
// - The air gauge: SetAPen/RectFill through E.gl on AniRastPort.
// - AUD3VOL (Paula channel 3's volume, written every frame) -> E.audio.set.
// - WaitBlit -> E.clock.waitBlit; FreeMem of maps -> nothing to free; of
//   samples -> E.audio.free.
//
// PACING. The frame loop waited for the VBI to clear FlipFlag, so a pass
// took one vertical blank plus whatever its work overran. Each pass charges
// MAZE_LOOP_COST frames, the measured time of a whole pass on the A500 (the
// logic and all its drawing), with E.clock.spend; E.gfx's own per-draw
// charge is off while the loop runs (E.gfx.charging, restored on exit), so
// the drawing is not counted twice. It sets
// FlipFlag only once the frames that time covers have gone by
// (E.clock.sync), so the VBI flips at the first vertical blank after the
// work, as on the A500. MAZE_LOOP_COST is measured on the original
// (FS-UAE, cycle-exact, breakpoints on the FlipFlag handshake): 3.02 vblanks a pass (3-4),
// work 2.66 frames, so floor(2.66) + 1 frames a pass. Measured with the
// hero standing still: scrolling (tile column/row redraws) may add a
// fraction of a frame.
//
// Port notes: the busy wait `while (FlipFlag) ;` waits a frame at a time
// (E.clock.nextFrame); move_ants' gotos (animate, scorch, set_alight) are a
// small state variable with the same flow; *SonixBase = 100 is
// SonixBase.tb_Volume (music.js).
import { C, E, G, cdiv, cmod, defineUnit, gref, s16 } from "../runtime/core.js";

defineUnit('maze', () => {
  const CELL_W = 32, CELL_H = 27, MAP_ROWS = 39, MAP_BORDER = 40;
  const CELL = (col, row) => s16(col * MAP_ROWS + row + MAP_BORDER);
  const HATCH_COLS = 10, HATCH_ROWS = 7;
  const MAX_VIEW_COL = 41, MAX_VIEW_ROW = 31, MAX_CAM_X = 0x520;
  const ANT_HOLE = 41;
  const NUM_ANTS = 8, NUM_FIREBALLS = 4, NUM_BURNING = 64;
  const TOP_LEVEL = 1, QUEEN_LEVEL = 2;
  const HERO_WALK = 0, HERO_DOWN = 1, HERO_UP = 2;
  const ANT_NONE = 0, ANT_HATCH = 1, ANT_WALK = 2, ANT_HELD = 3, ANT_HIT = 4;
  const ANT_BURN = 5, ANT_ASH = 6, ANT_DEAD = 7;
  const KILL_FIRE = 1, KILL_COLLAPSE = 2;
  const SCROLL_RIGHT = 1, SCROLL_LEFT = 2, SCROLL_DOWN = 4, SCROLL_UP = 8;
  const ANT_HATCH_SHAPE = 36, QUEEN_HOLE = 32, QUEEN_SHAPE = 33;
  const HERO_DOWN_SHAPE = 32, ANT_FLAME = 58, ANT_BLAZE = 60, SCORCH = 65;
  const AIR_BAR_PEN = 6, AIR_LOW = 40, FIRE_DELAY = 8, MAX_POWER = 5;
  const BURN_TIME = 32, FIREBALL_LIFE = 24, HAZARD_FRAMES = 4, FINISH_FRAMES = 8;
  const MASK_SIZE = 1000;
  const COP_COLOURS = 41;

  /* MAZE_LOOP_COST: 68000 time of one pass of UnderGame's frame loop
   * besides its drawing, in frames (measured, see PACING) */
  const MAZE_LOOP_COST = 2.66;

  // The colour of the pixel the original found at byte `offset`, bit
  // 0x80 >> b of the planes of bitmap bm (its lines are bm.w / 8 bytes): the
  // pixel offset * 8 + b. A bit count outside 0..7 (a negative x % 8) gave
  // the 68000 no bit, so colour 0, as off the bitmap.
  function penAt(bm, offset, b){
    if (b < 0 || b > 7) return 0;
    const i = offset * 8 + b;
    return i >= 0 && i < bm.pix.length ? bm.pix[i] & 31 : 0;
  }

  /* DATA D_2314E-D_23535 */
  G.entry_x = [48, 1552, 1200, 48, 1552, 976];       // D_2314E
  G.entry_y = [530, 41, 14, 959, 959, 959];          // D_2315A
  G.exit_x = [1552, 784, 43, 1520, 96, 1378];        // D_23166
  G.exit_y = [959, 68, 41, 68, 121, 769];            // D_23172
  G.dir_of = [[14, 12, 10, 0], [0, 8, 8, 0], [2, 4, 6, 0], [0, 0, 0, 0]];   // D_2317E
  G.dir_dx = [0, 1, 1, 1, 0, -1, -1, -1];            // D_2319E
  G.dir_dy = [-1, -1, 0, 1, 1, 1, 0, -1];            // D_231AE
  G.walk_a = [0, 0, 1, 2, 2, 1];                     // D_231BE
  G.walk_b = [0, 0, 3, 2, 2, 3];                     // D_231D6
  G.step_len = [0, 1, 1, 0, 1, 1];                   // D_231EE
  G.nozzle_x = [0, 0, 24, 24, 28, 28, 24, 24, 0, 0, -24, -24, -28, -28, -24, -24];  // D_231FA
  G.nozzle_y = [-32, -32, -22, -22, 0, 0, 22, 22, 32, 32, 22, 22, 0, 0, -22, -22];  // D_2321A
  G.flame_ox = [                                     // D_2323A
    -2, -3, -4, -5, -5, 0, 0, 0, 0, 0, -2, -3, -4, -5, -5, -13,
    -21, -30, -40, -40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -10, -15,
    -20, -26, -26, -10, -15, -20, -26, -26, 0, 0, 0, 0, -16, -35,
    -35, -16];
  G.flame_oy = [                                     // D_2329A
    -12, -19, -26, -34, -34, -2, -3, -4, -5, -5, 0, 0, 0, 0, 0, -2,
    -3, -4, -5, -5, -9, -15, -20, -26, -26, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, -9, -15, -20, -26, -26, -32, -16, 0, 0, 0, 0, -16, -32];
  G.flame_start = [50, 52, 52, 52, 48, 54, 54, 54, 50, 52, 52, 52, 48, 54, 54, 54];  // D_232FA
  G.flame_dx = [-12, 18, 18, 18, 37, 16, 16, 16, -13, -36, -36, -36, -41, -33,      // D_2331A
    -33, -33];
  G.flame_dy = [-35, -30, -30, -30, -11, 14, 14, 14, 31, 15, 15, 15, -13, -33,      // D_2333A
    -33, -33];
  G.burnable = [132, 130, 134, 135, 131, 121, 133, 117, 96, 116, 112, 122, 120,     // D_2335A
    104, 106, 114, 125, 105, 123, 109, 102, 103, 115, 108, 128, 129, 0];
  G.burn_a = [136, 137, 138, 139, 140, 141, 137, 136, 137, 138, 139, 140,          // D_23390
    141, 137, 136, 137, 138, 139, 140, 141, 141, 141, 137, 141, 141, 141, 0];
  G.burn_b = [144, 145, 146, 147, 148, 142, 145, 144, 145, 146, 147, 148,          // D_233C6
    142, 145, 144, 145, 146, 147, 148, 142, 142, 142, 145, 142, 142, 142, 0];
  G.burnt = [111, 118, 119, 126, 110, 124, 127, 111, 118, 119, 126, 110,           // D_233FC
    124, 127, 111, 118, 119, 126, 110, 143, 124, 124, 127, 124, 143, 143, 0];
  G.joy_dirs = [0, 4, 12, 0, 8, 6, 10, 0, 0, 2, 14];                                // D_23432
  G.DirShapes = [0, 0, 16, 16, 4, 4, 20, 20, 8, 8, 24, 24, 12, 12, 28, 28];         // D_23448
  G.flame_base = [0, 40, 20, 41, 5, 42, 25, 43, 10, 44, 30, 45, 15, 46, 35, 47, 0]; // D_23488
  G.FireColours = 0x002040C0;                        // D_234AA
  G.probe_x = [0, 3, 0, -3, 3, 3, -3, -3];           // D_234AE
  G.probe_y = [-3, 0, 3, 0, -3, 3, 3, -3];           // D_234BE
  G.push_x = [0, -1, 0, 1, -1, -1, 1, 1];            // D_234CE
  G.push_y = [1, 0, -1, 0, 1, -1, -1, 1];            // D_234DE
  G.ant_probe_x = [0, 12, 0, -12, 12, 12, -12, -12]; // D_234EE
  G.ant_probe_y = [-18, 0, 18, 0, -18, 18, 18, -18]; // D_234FE
  G.ant_push_x = [0, -1, 0, 1, -1, -1, 1, 1];        // D_2350E
  G.ant_push_y = [1, 0, -1, 0, 1, -1, -1, 1];        // D_2351E
  G.ant_wall_colours = 0xAC3DE0ED | 0;               // D_2352E
  G.wall_colours = 0xA41DA02D | 0;                   // D_23532

  /* $0BEDA: the air gauge along the bottom of the hidden screen, offset by
   * the fine scroll so it stays still on the TV picture */
  async function draw_air_bar(){
    let left, top, right, bottom;

    G.AniRastPort.BitMap = G.OffBitMap;
    left = 15 - G.SXCount;
    top = G.SYCount + 184;
    right = cdiv(G.air, 3) + left;
    bottom = top + 5;
    E.gl.SetAPen(G.AniRastPort, 0);
    E.gl.RectFill(G.AniRastPort, left, top, 304, bottom);
    if (!G.air)
      return;
    E.gl.SetAPen(G.AniRastPort, AIR_BAR_PEN);
    E.gl.RectFill(G.AniRastPort, left + 1, top + 1, right - 1, bottom - 1);
  }

  /* $0BF8E (JT_043): choose the nest's mazes at the start of a game */
  async function PickMazes(){
    G.maze_order[0] = await C.Range(4);
    while ((G.maze_order[1] = await C.Range(4)) === G.maze_order[0])
      ;
    G.maze_order[2] = await C.Range(2) + 4;
  }

  /* $0BFCA: the nest game. Returns 1; the result is in Success and
   * KillDude. */
  async function UnderGame(){
    G.HatchChance = s16(cdiv(G.TotalAntsKilled, 50) + 3);
    G.air_supply = s16(G.FuelBatches * 50 + 400);
    G.mask_buffer = 0;              /* AllocMem(MASK_SIZE, MEMF_CHIP): see BlitBehind */
    G.GaveUp = 0;
    await C.PlayNewSong(G.OverSong, -1);
    G.SonixBase.tb_Volume = 100;
    await load_maze_sounds();
    await C.OpenNewDos('Desert1:UNDER');
    G.map_width = 320;
    G.map_height = 216;
    G.map_depth = 5;
    G.map_bytes = 0x21C0;
    G.ScrollYStep = 9;
    G.BlankTile = 101;
    await C.InitScroll();
    await C.TakeScreens();
    G.NextMazeLevel = TOP_LEVEL;
    G.MazeLevel = TOP_LEVEL;
    await load_maze(G.maze_order[G.MazeLevel]);
    await C.LoadTiles('Tilz.pic', 8, 5);
    await load_maze_bobs();
    await C.HospNewCopList();
    await maze_reset();
    G.FadeInDelay = 2;
    const charging = E.gfx.charging;    /* the pass cost includes the drawing */
    E.gfx.charging = false;
    try {
    while (G.maze_over < FINISH_FRAMES){
      while (G.FlipFlag)          /* the VBI has not shown the last frame */
        await E.clock.nextFrame();
      if (G.FadeInDelay){
        G.FadeInDelay--;
        if (!G.FadeInDelay)
          await C.HospInitColors();
      }
      G.cam_x = s16((G.SXPos << 4) - CELL_W);
      G.cam_y = s16(G.SYPos * 9 - CELL_H);
      await C.ReadJoystick();
      await C.CheckTilePause(14);
      await move_player();
      await FlameThrower();
      await move_ants();
      await TickQuake();
      await C.BlitBackTiles();
      await draw_maze_objects();
      await draw_air_bar();
      await ChangeLevel();
      await C.ReleaseChannels();
      E.clock.waitBlit();
      if (G.maze_over)
        G.maze_over++;
      E.clock.spend(MAZE_LOOP_COST);  /* this pass's 68000 time (PACING) */
      if (E.clock.sync) await E.clock.sync();   /* the CPU reaches that time */
      G.FlipFlag = 1;
    }
    } finally {
      E.gfx.charging = charging;
    }
    await C.UnloadSong();
    await free_maze_sounds();
    await C.FreeNewDos();
    await C.FreeTMap();
    await C.FreeBlitter();
    await C.HospCleanCopList();
    await C.FreePics();
    await C.RestoreScreens();
    /* FreeMem(mask_buffer, MASK_SIZE) */
    return 1;
  }

  /* $0C176: start the nest: full air, no quake, ants held back, the hero
   * at the entry */
  async function maze_reset(){
    G.maze_over = 0;
    G.CollapseTime = 0;
    G.Success = 0;
    G.air = G.air_supply;
    G.KillDude = 0;
    G.QuakeTime = 0;
    G.RumbleDelay = 1;
    G.hero_state = HERO_DOWN;
    G.AntDelay = 100;
    await place_player();
  }

  /* $0C1AC: put the hero at the entry (came down) or above the exit
   * (climbed up), clear fireballs, fires and ants, jump the view to him */
  async function place_player(){
    let i;

    if (G.hero_state === HERO_DOWN){
      G.hero_x = G.entry_x[G.maze_num];
      G.hero_y = G.entry_y[G.maze_num];
    } else {
      G.hero_x = G.exit_x[G.maze_num];
      G.hero_y = s16(G.exit_y[G.maze_num] - 16);
    }
    G.hero_count = 1;
    G.HeroStep = 0;
    G.hero_state = HERO_WALK;
    G.HeroSpeedX = 4;
    G.HeroSpeedY = 3;
    G.step_dir = 1;
    G.HeroFacing = 0;
    G.WantFacing = 1;
    G.HeroShape = 0;
    G.FireCount = 0;
    G.FlamePower = 0;
    G.FlameShape = 0;
    for (i = 0; i < NUM_FIREBALLS; i++)
      G.FireballShape[i] = 0;
    G.fire_held = 0;
    for (i = 0; i < NUM_BURNING; i++)
      G.BurnState[i] = 0;
    for (i = 0; i < NUM_ANTS; i++){
      G.ant_state[i] = ANT_NONE;
      G.ant_x[i] = 0;
      G.ant_y[i] = 0;
      G.ant_dir[i] = 0;
      G.ant_frame[i] = 0;
      G.ant_live[i] = 1;
      G.ant_timer[i] = 1;
    }
    G.QueenFrame = 0;
    G.QueenFrameDir = 1;
    await position_view();
  }

  /* $0C310: the quake: rumbles faster and faster, then the collapse */
  async function TickQuake(){
    if (G.QuakeTime){
      G.QuakeTime = s16(G.QuakeTime + 1);
      if (G.CollapseTime)
        G.CollapseTime++;
      if (G.CollapseTime > 24)
        G.maze_over++;
      if ((G.RumbleDelay = s16(G.RumbleDelay - 1)) === 0){
        G.RumbleDelay = s16(8 - cdiv(G.QuakeTime, 300));
        if (G.RumbleDelay <= 0){
          G.RumbleDelay = 999;
          G.Success = 1;
          G.KillDude = KILL_COLLAPSE;
          G.CollapseTime = 1;
        }
        await C.StartSample(G.ClickSample, s16(G.ClickPer - 200), G.ClickSize, 2, 64);
      }
    }
  }

  /* $0C390: move the hero one frame and apply the rules; ask the VBI to
   * scroll near the view's edges */
  async function move_player(){
    let step_x, step_y, new_x, new_y;
    let i;
    let screen_x, screen_y;

    if (G.hero_state === HERO_WALK){
      step_x = s16(G.WJX * G.HeroSpeedX);
      step_y = s16(G.WJY * G.HeroSpeedY);
      new_x = s16(G.hero_x + step_x);       /* unused */
      new_y = s16(G.hero_y + step_y);
      G.PushX = 0;
      G.PushY = 0;
      step_x = s16(step_x + G.PushX * G.HeroSpeedX);
      step_y = s16(step_y + G.PushY * G.HeroSpeedY);
      check_walls(s16(G.hero_x + step_x), s16(G.hero_y + step_y));
      G.hero_x = s16(G.hero_x + (await C.iabs(step_x)) * G.PushX + step_x);
      G.hero_y = s16(G.hero_y + (await C.iabs(step_y)) * G.PushY + step_y);
    }
    switch (G.hero_state){
    case HERO_WALK:
      if (G.JDir){
        G.WantFacing = G.joy_dirs[G.JDir];
        G.HeroStep = s16(G.HeroStep + G.step_dir);
        if (G.HeroStep === 0 || G.HeroStep === 3)
          G.step_dir = -G.step_dir;
        G.fire_held = 0;
      } else
        G.WantFacing = G.HeroFacing & 14;
      if (!G.FlamePower)
        G.HeroFacing = G.WantFacing;
      else if (G.HeroFacing !== G.WantFacing){
        G.HeroFacing = turn_toward(G.HeroFacing, G.WantFacing);
        G.fire_held = 0;
      }
      if (!G.QuakeTime && G.MazeLevel === QUEEN_LEVEL
          && await C.iabs(G.hero_x - G.exit_x[G.maze_num]) <= 64
          && await C.iabs(G.hero_y - G.exit_y[G.maze_num]) <= 64){
        G.QuakeTime = 1;
        await C.UnloadSong();
      }
      if (await C.iabs(G.hero_x - G.exit_x[G.maze_num]) <= 8
          && await C.iabs(G.hero_y - G.exit_y[G.maze_num]) <= 8 && G.MazeLevel < QUEEN_LEVEL){
        G.hero_state = HERO_DOWN;
        G.HeroStep = 0;
        break;
      }
      if (await C.iabs(G.hero_x - G.entry_x[G.maze_num]) <= 4
          && await C.iabs(G.hero_y - (G.entry_y[G.maze_num] + 10)) <= 4
          && G.MazeLevel >= QUEEN_LEVEL){
        G.hero_state = HERO_UP;
        G.HeroStep = 0;
        if (G.QuakeTime){
          G.Success = 1;
          G.maze_over++;
          break;
        }
      }
      for (i = 0; i < NUM_ANTS; i++){
        if (G.ant_state[i] >= ANT_WALK && G.ant_state[i] < ANT_DEAD
            && await C.iabs(G.ant_x[i] - G.hero_x) <= 8
            && await C.iabs(G.ant_y[i] - G.hero_y) <= 8){
          G.Success = 0;
          G.maze_over++;
          break;
        }
      }
      if (G.FireCount > HAZARD_FRAMES){
        G.Success = 0;
        G.KillDude = KILL_FIRE;
        G.maze_over++;
      }
      G.HeroShape = s16(G.DirShapes[G.HeroFacing] + G.HeroStep);
      break;
    case HERO_DOWN:
      if (G.HeroStep === 7){
        if (G.MazeLevel < QUEEN_LEVEL)
          G.NextMazeLevel = G.MazeLevel + 1;
        break;
      }
      G.HeroStep++;
      G.HeroShape = (G.HeroStep >> 2) + HERO_DOWN_SHAPE;
      break;
    case HERO_UP:
      if (G.MazeLevel >= QUEEN_LEVEL)
        G.NextMazeLevel = G.MazeLevel - 1;
      break;
    }
    screen_x = s16(G.hero_x - G.cam_x);
    screen_y = s16(G.hero_y - G.cam_y);
    if (G.CollapseTime){
      screen_x = s16(screen_x + (await C.Range(2)) * 800 - 800);
      screen_y = s16(screen_y + (await C.Range(2)) * 400 - 400);
    }
    G.ScrollDir = 0;
    if (screen_x > 200 && G.cam_x < MAX_CAM_X)
      G.ScrollDir |= SCROLL_RIGHT;
    if (screen_x < 120)
      G.ScrollDir |= SCROLL_LEFT;
    if (screen_y > 130)
      G.ScrollDir |= SCROLL_DOWN;
    if (screen_y < 70)
      G.ScrollDir |= SCROLL_UP;
    G.SXSpeed = G.HeroSpeedX;
    G.SYSpeed = G.HeroSpeedY;
  }

  /* $0C75E: the flame thrower: air, power, hiss, fireballs, setting cells
   * alight and burning them down */
  async function FlameThrower(){
    let i, tip_x, tip_y, cell;

    G.FlameDir = G.HeroFacing;
    if (G.JoyTrig && G.air){
      G.air--;
      if (!G.FlamePower)
        await C.PlaySample(G.CompairSample, G.CompairPer, G.CompairSize, 3, 8);
      if (G.FlamePower < MAX_POWER)
        G.FlamePower++;
      else
        G.FlamePower = MAX_POWER - 1;
      if (G.fire_held < 1000)
        G.fire_held++;
    } else {
      if (G.FlamePower === 1)
        await C.Quiet(3);
      if (G.FlamePower)
        G.FlamePower--;
      G.fire_held = 0;
    }
    i = G.FlamePower * 11;
    if (G.air < AIR_LOW && !(await C.Range(3)))
      i = 0;
    E.audio.set(3, {vol: i});       /* AUD3VOL = i */
    for (i = 0; i < NUM_FIREBALLS; i++){
      if (G.FireballShape[i]){
        if (G.FireballLife[i]--)
          G.FireballShape[i] ^= 1;
        else
          G.FireballShape[i] = 0;
      }
    }
    if (G.FlamePower === MAX_POWER && G.fire_held > FIRE_DELAY){
      for (i = 0; i < NUM_FIREBALLS; i++){
        if (!G.FireballShape[i]){
          G.FireballShape[i] = G.flame_start[G.HeroFacing];
          G.FireballX[i] = G.flame_dx[G.HeroFacing] + G.hero_x;
          G.FireballY[i] = G.flame_dy[G.HeroFacing] + G.hero_y;
          G.FireballLife[i] = FIREBALL_LIFE;
          G.fire_held = 0;
          break;
        }
      }
    }
    G.FlameShape = G.flame_base[G.FlameDir];
    if (!(G.FlameDir & 1))
      G.FlameShape = s16(G.FlameShape + G.FlamePower - 1);
    if (G.fire_held > FIRE_DELAY){
      tip_x = s16(G.nozzle_x[G.HeroFacing] + G.hero_x);
      tip_y = s16(G.nozzle_y[G.HeroFacing] + G.hero_y);
      ignite(CELL(cdiv(tip_x, CELL_W), cdiv(tip_y, CELL_H)));
    }
    for (i = 0; i < NUM_BURNING; i++){
      cell = G.BurnCell[i];
      switch (G.BurnState[i]){
      case 0:
        break;
      case 1:
        if (G.BurnTimer[i]--){
          if (G.BurnTimer[i] & 1)
            G.TMap[cell] = G.burn_a[G.BurnKind[i]] << 1;
          else
            G.TMap[cell] = G.burn_b[G.BurnKind[i]] << 1;
        } else {
          G.BurnState[i] = 0;
          G.TMap[cell] = G.burnt[G.BurnKind[i]] << 1;
        }
        break;
      }
    }
  }

  /* $0CA5E: the ants: hatching, walking at the hero, held in fireballs,
   * bumping, catching fire, burning down to a scorch mark */
  async function move_ants(){
    let ant, other;
    let dx, dy, tip_x, tip_y;

    tip_x = s16(G.nozzle_x[G.HeroFacing] + G.hero_x);
    tip_y = s16(G.nozzle_y[G.HeroFacing] + G.hero_y);
    if (G.AntDelay)
      G.AntDelay--;
    else
    for (ant = 0; ant < NUM_ANTS; ant++){
      switch (G.ant_state[ant]){
      case ANT_NONE:
        taken: if (!(await C.Range(G.HatchChance)) && !G.QuakeTime){
          dx = s16(await C.Range(HATCH_COLS) + cdiv(G.cam_x, CELL_W));
          dy = s16(await C.Range(HATCH_ROWS) + cdiv(G.cam_y, CELL_H));
          if (G.TMap[CELL(dx, dy)] >> 1 === ANT_HOLE){
            dx = s16((dx << 5) + 16);
            dy = s16(dy * CELL_H + 14);
            for (other = 0; other < NUM_ANTS; other++){
              if (await C.iabs(dx - G.ant_x[other]) < 20)
                break taken;
              if (await C.iabs(dy - G.ant_y[other]) < 20)
                break taken;
            }
            G.ant_x[ant] = dx;
            G.ant_y[ant] = dy;
            G.ant_state[ant] = ANT_HATCH;
            G.ant_frame[ant] = 0;
            G.ant_dir[ant] = 14;
            G.ant_timer[ant] = 3;
          }
        }
        break;
      case ANT_HATCH:
        if (!G.ant_timer[ant]--){
          G.ant_timer[ant] = 3;
          if (G.ant_frame[ant]++ === 2){
            G.ant_state[ant] = ANT_WALK;
            G.ant_frame[ant] = 0;
          }
        }
        break;
      case ANT_WALK:
      case ANT_HELD: {
        // the gotos of the C: 'animate', 'scorch', 'set_alight'
        let go = '';
        for (other = 0; other < NUM_FIREBALLS; other++){
          if (G.FireballShape[other]
              && await C.iabs(G.FireballX[other] - G.ant_x[ant]) < 8
              && await C.iabs(G.FireballY[other] - G.ant_y[ant]) < 8){
            G.ant_state[ant] = ANT_HELD;
            go = 'animate';
            break;
          }
        }
        if (!go){
          G.ant_state[ant] = ANT_WALK;
          if (await C.Range(4)){
            dy = 1;
            dx = 1;
            if (await C.iabs(G.hero_x - G.ant_x[ant]) < 2)
              G.ant_x[ant] = G.hero_x;
            if (await C.iabs(G.hero_y - G.ant_y[ant]) < 2)
              G.ant_y[ant] = G.hero_y;
            if (G.hero_x > G.ant_x[ant])
              dx = 2;
            if (G.hero_x < G.ant_x[ant])
              dx = 0;
            if (G.hero_y > G.ant_y[ant])
              dy = 2;
            if (G.hero_y < G.ant_y[ant])
              dy = 0;
          } else {
            dx = await C.Range(3);
            dy = await C.Range(3);
          }
          G.ant_dir[ant] = turn_toward(G.ant_dir[ant], G.dir_of[dx][dy]);
          other = G.ant_dir[ant] >> 1;
          dx = s16((G.step_len[G.ant_frame[ant]] + 1) * G.dir_dx[other]);
          dy = s16((G.step_len[G.ant_frame[ant]] + 1) * G.dir_dy[other]);
          if (ant !== NUM_ANTS - 1){
            for (other = ant + 1; other < NUM_ANTS; other++){
              if (await C.iabs(G.ant_x[ant] + dx - G.ant_x[other]) < 24
                  && await C.iabs(G.ant_y[ant] + dy - G.ant_y[other]) < 24
                  && G.ant_state[other] !== ANT_DEAD){
                if (G.ant_state[other] >= ANT_BURN){
                  tip_x = G.ant_x[ant];
                  tip_y = G.ant_y[ant];
                  go = 'set_alight';
                  break;
                }
                G.ant_dir[other] = (G.ant_dir[other] + 2) & 15;
                go = 'scorch';
                break;
              }
            }
          }
        }
        if (!go){
          check_ant_walls(G.ant_x[ant], G.ant_y[ant]);
          dx = s16(dx + G.PushX);
          dy = s16(dy + G.PushY);
          check_ant_walls(s16(G.ant_x[ant] + dx), s16(G.ant_y[ant] + dy));
          if (G.PushX | G.PushY)
            G.ant_dir[ant] = turn_toward(G.ant_dir[ant],
              G.dir_of[G.PushX + 1][G.PushY + 1]);
          G.ant_x[ant] += dx;
          G.ant_y[ant] += dy;
          if (dx | dy)
            go = 'animate';
          else
            go = 'scorch';
        }
        if (go === 'animate'){
          G.ant_frame[ant]++;
          if (G.ant_frame[ant] >= 6)
            G.ant_frame[ant] = 0;
          go = 'scorch';
        }
        if (go === 'scorch'){
          if (G.FlamePower > 3 && await C.iabs(tip_x - G.ant_x[ant]) <= 12
              && await C.iabs(G.ant_y[ant] - tip_y) <= 12)
            go = 'set_alight';
        }
        if (go === 'set_alight'){
          G.ant_state[ant] = ANT_HIT;
          G.ant_hit_x[ant] = tip_x;
          G.ant_hit_y[ant] = tip_y;
          G.ant_timer[ant] = 20;
          G.ant_frame[ant] = 0;
          G.fire_held = 0;
          break;
        }
        break;
      }
      case ANT_HIT:
        G.ant_frame[ant] += await C.Range(1) + 2;
        if (G.ant_frame[ant] >= 6)
          G.ant_frame[ant] = 0;
        if (!G.ant_timer[ant]--){
          G.ant_state[ant] = ANT_BURN;
          G.ant_frame[ant] = 2;
        }
        break;
      case ANT_BURN:
        if (G.ant_frame[ant] === 4)
          G.ant_state[ant] = ANT_ASH;
        else
          G.ant_frame[ant]++;
        break;
      case ANT_ASH:
        if (!G.ant_frame[ant])
          G.ant_state[ant] = ANT_DEAD;
        else
          G.ant_frame[ant]--;
        break;
      case ANT_DEAD:
        if (await C.iabs(G.ant_x[ant] - G.hero_x) > 400
            || await C.iabs(G.ant_y[ant] - G.hero_y) > 300)
          G.ant_state[ant] = ANT_NONE;
        break;
      }
    }
  }

  /* $0D2AE: move the view (no scrolling) round the hero, inside the map,
   * and repoint the copper list */
  async function position_view(){
    let col, row;

    col = s16(cdiv(G.hero_x, CELL_W) - 5);
    row = s16(cdiv(G.hero_y, CELL_H) - 3);
    col++;
    row++;
    if (col < 0)
      col = 0;
    if (col > MAX_VIEW_COL)
      col = MAX_VIEW_COL;
    if (row < 0)
      row = 0;
    if (row > MAX_VIEW_ROW)
      row = MAX_VIEW_ROW;
    G.OldSX = G.SXPos = cdiv(col << 5, 16);
    G.OldSY = G.SYPos = cdiv(row * CELL_H, 9);
    G.SXCount = 15;
    G.SYCount = 0;
    G.SYOff = 0;
    G.StartTile = (col * MAP_ROWS + row) << 1;
    G.UOffA = 0;
    G.LOffA = 0;
    G.DOff = 0;
    G.UOff = 0;
    G.ROff = 0;
    G.LOff = 0;
    await C.HospInitBPlanes();
  }

  /* $0D376: fade to black, then load the level asked for */
  async function ChangeLevel(){
    if (G.NextMazeLevel !== G.MazeLevel){
      if (fade_out()){
        G.MazeLevel = G.NextMazeLevel;
        await free_maze();
        await load_maze(G.maze_order[G.MazeLevel]);
        G.FadeInDelay = 2;
        await place_player();
      } else
        return;
    }
  }

  /* $0D3C2: set fire to a burnable cell and, recursively, its neighbours
   * (up, up-right twice, right, down, down-left twice, left) */
  function ignite(cell){
    let tile, kind;

    cell = s16(cell);
    tile = G.TMap[cell] >> 1;
    kind = 0;
    while (G.burnable[kind]){
      if (G.burnable[kind] === tile){
        add_burn(kind, cell);
        ignite(--cell);
        ignite(cell += MAP_ROWS);
        ignite(cell++);
        ignite(cell++);
        ignite(cell -= MAP_ROWS);
        ignite(cell -= MAP_ROWS);
        ignite(cell--);
        ignite(cell--);
        break;
      }
      kind++;
    }
  }

  /* $0D49C: start a cell burning in a free slot */
  function add_burn(kind, cell){
    let i;

    for (i = 0; i < NUM_BURNING; i++){
      if (!G.BurnState[i]){
        G.BurnState[i] = 1;
        G.BurnTimer[i] = BURN_TIME;
        G.BurnKind[i] = kind;
        G.BurnCell[i] = cell;
        G.TMap[cell] = G.burn_a[kind] << 1;
        break;
      }
    }
  }

  /* $0D51E: turn a direction one step toward another, the shorter way */
  function turn_toward(dir, want){
    let anticlockwise, clockwise;

    if (dir !== want){
      anticlockwise = (dir - want) & 15;
      clockwise = (want - dir) & 15;
      if (anticlockwise < clockwise)
        dir = (dir - 1) & 15;
      if (anticlockwise > clockwise)
        dir = (dir + 1) & 15;
    }
    return dir;
  }

  /* $0D57C: darken the copper list's 32 colours one step; 1 once black */
  function fade_out(){
    let colour, done, i;

    done = 1;
    for (i = 0; i < 64; i += 2){
      colour = G.hosp_copper.palette[i >> 1];   /* [i + COP_COLOURS] */
      if (colour & 0xF){
        colour--;
        done = 0;
      }
      if (colour & 0xF0){
        colour -= 0x10;
        done = 0;
      }
      if (colour & 0xF00){
        colour -= 0x100;
        done = 0;
      }
      G.hosp_copper.palette[i >> 1] = colour;
    }
    return done;
  }

  /* $0D5E8: the frame's shapes, back to front */
  async function draw_maze_objects(){
    let i, x, y, bob;

    bob = G.FlameBMaps[SCORCH];
    for (i = 0; i < NUM_ANTS; i++){
      switch (G.ant_state[i]){
      case ANT_ASH:
      case ANT_DEAD:
        await C.BlitClip(s16(G.ant_x[i] - (bob.Flags >> 1) - G.cam_x),
          s16(G.ant_y[i] - (bob.Rows >> 1) - G.cam_y), bob);
        break;
      }
    }
    for (i = 0; i < NUM_FIREBALLS; i++){
      if (G.FireballShape[i]){
        x = s16(G.FireballX[i] - G.cam_x);
        y = s16(G.FireballY[i] - G.cam_y);
        if (x >= 0 && y >= 0)
          BlitBehind(x, y, G.FlameBMaps[G.FireballShape[i]]);
        else
          await C.BlitClip(x, y, G.FlameBMaps[G.FireballShape[i]]);
      }
    }
    CheckFire();
    switch (G.hero_state){
    case HERO_WALK:
    case HERO_DOWN:
    case HERO_UP:
      await C.BlitClip(s16(G.hero_x - 3 - G.cam_x), s16(G.hero_y - 3 - G.cam_y),
        G.HeroBMaps[G.HeroShape]);
      break;
    }
    for (i = 0; i < NUM_ANTS; i++){
      bob = 0;
      switch (G.ant_state[i]){
      case ANT_NONE:
        break;
      case ANT_HATCH:
        bob = G.MazeAntBMaps[G.ant_frame[i] + ANT_HATCH_SHAPE];
        break;
      case ANT_HELD:
        bob = G.MazeAntBMaps[G.DirShapes[G.ant_dir[i]] + G.walk_b[G.ant_frame[i]]];
        /* falls through */
      case ANT_WALK:
      case ANT_HIT:
        bob = G.MazeAntBMaps[G.DirShapes[G.ant_dir[i]] + G.walk_a[G.ant_frame[i]]];
        break;
      case ANT_BURN:
        bob = G.MazeAntBMaps[G.DirShapes[G.ant_dir[i]]];
        break;
      case ANT_ASH:
      case ANT_DEAD:
        break;
      }
      if (bob){
        x = s16(G.ant_x[i] - (bob.Flags >> 1) - G.cam_x);
        y = s16(G.ant_y[i] - (bob.Rows >> 1) - G.cam_y);
        if (x >= 0 && y >= 0)
          BlitBehind(x, y, bob);
        else
          await C.BlitClip(x, y, bob);
      }
    }
    if (G.hero_state === HERO_WALK && G.FlamePower)
      BlitBehind(s16(G.flame_ox[G.FlameShape] + G.hero_x - G.cam_x),
        s16(G.flame_oy[G.FlameShape] + G.hero_y - G.cam_y),
        G.FlameBMaps[G.FlameShape]);
    for (i = 0; i < NUM_ANTS; i++){
      bob = 0;
      switch (G.ant_state[i]){
      case ANT_HIT:
        bob = G.FlameBMaps[(G.ant_timer[i] & 1) + ANT_FLAME];
        x = G.ant_hit_x[i];
        y = G.ant_hit_y[i];
        break;
      case ANT_BURN:
      case ANT_ASH:
        bob = G.FlameBMaps[G.ant_frame[i] + ANT_BLAZE];
        x = G.ant_x[i];
        y = G.ant_y[i];
        break;
      }
      if (bob){
        x = s16(x - (bob.Flags >> 1) - G.cam_x);
        y = s16(y - (bob.Rows >> 1) - G.cam_y);
        if (x >= 0 && y >= 0)
          BlitBehind(x, y, bob);
        else
          await C.BlitClip(x, y, bob);
      }
    }
    if (G.MazeLevel === QUEEN_LEVEL){
      x = G.exit_x[G.maze_num];
      y = G.exit_y[G.maze_num];
      await C.BlitClip(s16(x - G.cam_x), s16(y - G.cam_y), G.MazeAntBMaps[QUEEN_HOLE]);
      await C.BlitClip(s16(x + 50 - G.cam_x), s16(y + 52 - G.cam_y),
        G.MazeAntBMaps[G.QueenFrame + QUEEN_SHAPE]);
      G.QueenFrame += G.QueenFrameDir;
      if (G.QueenFrame === 0 || G.QueenFrame === 2)
        G.QueenFrameDir = -G.QueenFrameDir;
    }
  }

  /* $0DB2C: count the frames the hero stands on a fire colour of the
   * hidden screen */
  function CheckFire(){
    let offset, i, screen_x, screen_y, colour, bit;

    screen_x = s16(G.hero_x - G.cam_x);
    screen_y = s16(G.hero_y - G.cam_y);
    offset = G.ScrWidth * screen_y + cdiv(screen_x, 8);
    bit = cmod(screen_x, 8);          /* 0x80 >> screen_x % 8 */
    /* the colour number from the five planes: the pixel's colour */
    colour = penAt(G.DPlanes, offset, bit);
    if ((1 << colour) & G.FireColours)
      G.FireCount++;
    else
      G.FireCount = 0;
  }

  /* $0DBC6: the hero's eight wall probes round (x, y): the way out in
   * PushX, PushY */
  function check_walls(x, y){
    let i, px, py;

    px = x;
    py = y;
    G.PushX = 0;
    G.PushY = 0;
    for (i = 0; i < 8; i++){
      if (wall_at(s16(G.probe_x[i] + px), s16(G.probe_y[i] + py))){
        G.PushX += G.push_x[i];
        G.PushY += G.push_y[i];
      }
    }
    if (G.PushX < -1)
      G.PushX = -1;
    if (G.PushX > 1)
      G.PushX = 1;
    if (G.PushY < -1)
      G.PushY = -1;
    if (G.PushY > 1)
      G.PushY = 1;
  }

  /* $0DC74: check_walls for an ant */
  function check_ant_walls(x, y){
    let i, px, py;

    px = x;
    py = y;
    G.PushX = 0;
    G.PushY = 0;
    for (i = 0; i < 8; i++){
      if (ant_wall_at(s16(G.ant_probe_x[i] + px), s16(G.ant_probe_y[i] + py))){
        G.PushX += G.ant_push_x[i];
        G.PushY += G.ant_push_y[i];
      }
    }
    if (G.PushX < -1)
      G.PushX = -1;
    if (G.PushX > 1)
      G.PushX = 1;
    if (G.PushY < -1)
      G.PushY = -1;
    if (G.PushY > 1)
      G.PushY = 1;
  }

  /* $0DD20: is map pixel (x, y) a wall for an ant? The pixel's colour in
   * its cell's tile on the tile sheet, against ant_wall_colours. */
  function ant_wall_at(x, y){
    let offset, n, colour, bit;

    n = CELL(cdiv(x, CELL_W), cdiv(y, CELL_H));
    offset = G.TileOffs[G.TMap[n] >> 1];
    offset += cdiv(cmod(x, CELL_W), 8) + cmod(y, CELL_H) * G.STMapW;
    bit = cmod(x, 8);                 /* 0x80 >> x % 8 */
    /* the colour number from the sheet's five planes */
    colour = penAt(G.STPlanes[0], offset, bit);
    if ((1 << colour) & G.ant_wall_colours)
      return 1;
    return 0;
  }

  /* $0DDF2: is map pixel (x, y) a wall for the hero? (wall_colours) */
  function wall_at(x, y){
    let offset, n, colour, bit;

    n = CELL(cdiv(x, CELL_W), cdiv(y, CELL_H));
    offset = G.TileOffs[G.TMap[n] >> 1];
    offset += cdiv(cmod(x, CELL_W), 8) + cmod(y, CELL_H) * G.STMapW;
    bit = cmod(x, 8);                 /* 0x80 >> x % 8 */
    /* the colour number from the sheet's five planes */
    colour = penAt(G.STPlanes[0], offset, bit);
    if ((1 << colour) & G.wall_colours)
      return 1;
    return 0;
  }

  /* $0DEC4: load maze n */
  async function load_maze(n){
    G.maze_num = n;
    await C.LoadTMap(G.maze_files[G.maze_num]);
  }

  G.maze_files = ['Mz1A.til', 'Mz1B.til', 'Mz2A.til', 'Mz2B.til', 'Mz3A.til', 'Mz3B.til'];  // D_23536

  /* $0DF1E: free the current maze's map */
  async function free_maze(){
    /* FreeMem(TMap, TMapLen): the next LoadTMap replaces it */
  }

  /* $0DF34: the hero, ant and flame shapes */
  async function load_maze_bobs(){
    await C.LoadGroup('UHRO', 34, G.HeroBMaps);
    await C.LoadGroup('UANT', 41, G.MazeAntBMaps);
    await C.LoadGroup('UFLM', 66, G.FlameBMaps);
  }

  /* $0DF88: the rumble and the hiss from Desert1:sfx. Returns 0. */
  async function load_maze_sounds(){
    await C.CheckRead('Desert1:sfx', 'click', 1);
    if ((G.ClickSample = await C.ReadIFFSample('Desert1:sfx/click', gref('ClickPer'), gref('ClickSize'))))
      G.CompairSample = await C.ReadIFFSample('Desert1:sfx/compair', gref('CompairPer'),
        gref('CompairSize'));
    return 0;
  }

  /* $0E014 */
  async function free_maze_sounds(){
    await C.StopAllSound();
    E.audio.free(G.ClickSample, G.ClickSize);
    E.audio.free(G.CompairSample, G.CompairSize);
  }

  /* $0E03C: draw a shape at screen (x, y) of the hidden screen, seen only
   * where the screen is not colour 0 (the #asm of maze.c).
   *
   * The original: blit 1 and 2 OR the five planes of the screen area into
   * mask_buffer (its non-zero pixels), blit 3 ANDs in the shape's mask
   * shifted right by x & 15, blit 4 cookie-cuts each plane of the shape
   * through that mask (planes whose SrcDstMap nibble is 8/9 cleared/set;
   * every maze shape has nibbles 0-4, so all are copied). Clipping, as the
   * register values work out:
   *  - nothing below line 199 (the test is 199, not ScrHeight) or wholly
   *    above the screen; rows past ScrHeight are cut;
   *  - a shape that ends within byte 38 of the line is blitted one word
   *    wider for the shift (the extra word masked off): all of it is drawn;
   *  - else only the words on the line are blitted, with the last-word mask
   *    of blit 3 still 0: the last word on screen shows only the x & 15
   *    pixels shifted in from the word before, so (words - 1) * 16 pixels
   *    of the shape are drawn, from x;
   *  - top/left clipping skips the rows/columns off screen (never used: the
   *    callers pass only x, y >= 0; the original then read the mask from
   *    the shape's first byte).
   * Now: one E.gfx.blit over that area with an op that keeps the screen
   * pixel unless the shape's mask is set there and the screen pixel is not
   * 0. Its time is in MAZE_LOOP_COST (see PACING). */
  function BlitBehind(x, y, bob){
    let d0, d1, d2, d6, rows, width, skipRows = 0, skipCols = 0, words;
    const behind = (s, d, m) => (m && d !== 0) ? s : d;

    x = s16(x); y = s16(y);
    /* vertical clipping: d6 rows cut off */
    d6 = 0;
    d1 = bob.BytesPerRow;
    d0 = y;
    if (d0 > 0xc7)
      return;                             // below the screen
    d0 = s16(d0 + bob.Rows);
    if (d0 <= 0)
      return;                             // above it
    if (!(d0 < G.ScrHeight))
      d6 = s16(d0 - G.ScrHeight);         // clip the bottom
    else if (y < 0){
      d6 = -y;                            // clip the top: skip -y rows
      skipRows = d6;
      y = 0;
    }
    rows = bob.Rows - d6;
    /* horizontal clipping */
    if (x < 0){
      d2 = ((-x) >>> 4) << 1;             // bytes off screen
      if (d2 >= d1)
        return;
      skipCols = -x;
      width = d1 * 8 + x;
      words = ((d1 - d2) >> 1) + 1;
      x = 0;
    } else {
      if (x > 0x13f)
        return;                           // right of the screen
      d2 = (x >>> 4) << 1;
      if (d2 + d1 <= 0x26){
        width = d1 * 8;                   // one word wider for the shift
        words = (d1 >> 1) + 1;
      } else {
        words = (G.ScrWidth - d2) >> 1;   // the words on screen
        width = (words - 1) * 16;         // the last one masked off
      }
    }
    if (width <= 0 || rows <= 0)
      return;
    E.gfx.blit(bob, skipCols, skipRows, G.DPlanes, x, y, width, rows,
      {mask: true, op: behind});
  }

  return { draw_air_bar, PickMazes, UnderGame, maze_reset };
});
