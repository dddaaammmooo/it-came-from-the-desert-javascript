import { C, E, G, cdiv, cstr, defineUnit, gref, padd, pchar, s16, s32, s8, u16 } from "../runtime/core.js";
/*
 * src/car.js - port of src/c/car.c (CODE $1BA3E-$1CFCA; DATA D_2621E-D_26555,
 * BSS D_2BCCA-D_2C104): the game of chicken with Ice and the Hellcats on
 * the desert road.
 *
 * On some days a map trip to or from certain places (TryChicken) brings a
 * run: the road seen from the truck's cab, Ice's hot rod growing from a dot
 * to full size. Keep the centre line in the middle and Ice swerves (drive-in
 * showdown due); swerve first (fire) and lose five hours; neither and the
 * crash sends the player to hospital. See car.c's header for the full story.
 *
 * @sync: CarVBI (a per-frame task), CarFrame, ShakeRoad, car_view,
 * car_mountains.
 *
 * ENGINE v2 (ENGINE.md): WHAT THE ORIGINAL DID AND HOW IT IS EXPRESSED NOW
 *
 * - The display was a private copper list (car_copper_list, DATA D_2621E)
 *   copied to chip memory (hosp_copper) and swapped in under OffView's own
 *   list (make_copper; restore_view put the old one back). What it showed
 *   is now a table of screen sections, car_screen, with the first line and
 *   height each had on the monitor, its colours, its picture and scroll:
 *   the overscan window 368 x 216 at (0, 1) of E.screen's 384 x 272 area
 *   (DIWSTRT $1D61, DIWSTOP $F5D1), the cab roof (39 lines), colour 10
 *   turning light blue on the roof's last two lines, the mountains (25),
 *   the road (112) with its twelve colour bands, the dashboard (37), then
 *   black. How the lines follow from the copper list is noted at the table.
 *   G.hosp_copper (where the chip copy lived) is the live copy of the table;
 *   car_view makes the E.screen description from it (one object, shown
 *   once; updating it from the per-frame task changes the next frame, as
 *   patching the copper list did).
 * - Named behaviours kept from the original display:
 *   - BORDER_ABOVE_ROOF: the lines above the roof and the border beside
 *     them are black (the copper's colour 0 was still the black the bottom
 *     of the list set, frame after frame).
 *   - The mountains were two playfields (mtns, the near range, in front of
 *     mtns1) scrolled independently by fine-scroll delays and whole-word
 *     moves of their start: car_mountains composes them into one bitmap
 *     the way the display read the pictures: a delayed line starts with
 *     empty pixels, and a line that goes past the right end of the picture
 *     continues with the start of the next picture row (nothing limited
 *     the scroll in the 60 frames after a swerve).
 * - CarVBI (an INTB_VERTB server at priority -60 calling CarFrame) ->
 *   E.clock.every(CarVBI, -60). CarFrame, ShakeRoad: the same arithmetic on
 *   G.hosp_copper's sections (band lines, band colours, the mountains'
 *   scroll fields, every line for the shake) instead of the chip copy's
 *   words, then car_view.
 * - The road was drawn on the planes of the game's two screen bitmaps,
 *   borrowed as a 368 x 112 double buffer (DPlanes/DPlanes1, car_bitmap).
 *   Now two E.gfx bitmaps of 368 x 112 are DPlanes/DPlanes1 and car_bitmap's
 *   pix follows DPlanes (the swap of Planes[]). At the end (restore_view)
 *   each buffer is written back into its screen bitmap as the same memory
 *   read 40 bytes a row, so the game's view shows what it showed on the
 *   Amiga (the sheared road) while the crash plays.
 * - Area fill (InitArea, InitTmpRas, AreaMove/AreaDraw/AreaEnd) -> E.gl's
 *   AreaMove/AreaDraw/AreaEnd on car_rp (E.gfx.areaFill); WaitBlit ->
 *   E.clock.waitBlit(). area_buf and the TmpRas are not needed.
 * - BlitDraw gets the shape's Planes[6] (SrcDstMap) and its mask
 *   (shape.mask, the same as Planes[7]); shapes are indexed bitmaps.
 * - Delay(n) -> E.clock.wait(n). Busy waits on FlipFlag and the stick ->
 *   E.clock.nextFrame() loops.
 * - The samples are engine assets: free_sounds frees nothing.
 * - Pacing: the main loop charges CAR_FRAME_COST frames of 68000 time per
 *   pass, logic and drawing together (E.clock.spend; E.gfx.charging is off
 *   from the first frame's drawing to the end of the loop): 3.68, measured
 *   on the original (4 frames a pass). FlipFlag is set only at the
 *   program's time position (E.clock.sync), so CarFrame sees the frame when
 *   the A500 would have finished it.
 *
 * - Pause (owner's decision, MOUSE-DESIGN.md 3.4 A): in the original a
 *   press of the pause button during the chase only latched GamePaused (the
 *   game clock stopped) and "Game Paused" came after the run. In the port,
 *   P during the chase freezes the whole engine (no frames, sound
 *   suspended or muted) until P or a click; GamePaused is not touched. This
 *   is done outside the unit, by the chase's mouse mode
 *   (runtime/mouse/car.js), which wraps E.clock.runUntil while ChickenRun
 *   runs; nothing in this file changes for it.
 *
 * Not reproduced (sub-line or memory details):
 * - The copper took up to a line to write a section's colours, so the first
 *   line of the roof, the mountains and the road showed partly old colours
 *   on the left; sections change whole lines.
 * - ShakeRoad scanned every word of the chip list, so a plane pointer's low
 *   word equal to $FFFE or $FF00 would have been shifted too (no address
 *   here). The mountains' word moves had no carry into the address's high
 *   word; here they are plain offsets.
 * - The hood ornament (40 rows at row 75) ran 3 rows past the 112-row road
 *   into the screen bitmap's memory; the road buffers clip it.
 * - add_car_vbi: `move.l a4,_A4Holder` (the small-data base) means nothing
 *   in JS. String literals are C strings (cstr), &CrashPeriod etc. gref()s.
 */

defineUnit('car', () => {

  /* the mountains: 80 bytes a row, shown from 5 rows ($190 bytes) in */
  const MTNS_OFFSET = 0x190, MTNS_ROWS = 25;
  const SHAKE_LINES = 10;		/* ShakeRoad's jolt */
  const BORDER_ABOVE_ROOF = 0x000;	/* see the header */
  /* the road picture */
  const ROAD_BYTES = 46, ROAD_ROWS = 112, ROAD_DEPTH = 5, ROAD_RIGHT = 367, ROAD_BOTTOM = 111;
  const ROAD_MIDDLE = 184, EDGE_LIMIT = 105, LINE_WIDTH = 4, LINE_RIGHT = 363;
  const OFF_ROAD = 10000, CRASH_FRAMES = 18, ROAD_PEN = 28, LINE_PEN = 30;
  const HOOD_Y = 75;
  /* Ice's hot rod */
  const ROD_FRAMES = 18, ROD_START_DELAY = 20, ROD_SLOWEST = 9, ROD_HIT_FRAME = 1;
  const SWERVE_FRAMES = 12, SWERVE_DX = -20, HIT_LEFT = 120, HIT_RIGHT = 260;
  /* the player */
  const SWERVE_STEP = 15, SWERVE_LENGTH = 60;
  /* sound */
  const VOLUME = 64, REV_PER_SPEED = 20;
  /* the story text in the dashboard */
  const STORY_LEFT = 30, STORY_RIGHT = 337, STORY_PEN = 1, TEXT_LEFT = 19, TEXT_RIGHT = 300;
  const SCREEN_ROWS = 200, TEXT_TOP = 200;
  /* TryChicken */
  const NCHICKEN = 6, LOC_HOME = 23, LOC_HOSPITAL = 29, LOC_DRIVE_IN = 38;
  const EV_SHOWDOWN = 52, HOSP_CHICKEN = 246, SWERVE_PENALTY = 300;
  /* pacing: frames of 68000 work per pass of ChickenRun's loop, logic and
   * drawing (measured on the original, chicken/3/swerved: W 3.50-3.92, mean
   * 3.68; with the one-vblank handshake a pass takes floor(W) + 1 = 4
   * frames, as measured: 59 passes of 4) */
  const CAR_FRAME_COST = 3.68;

  /*
   * car_screen: what car_copper_list (D_2621E) showed, as screen sections.
   * Lines are lines of E.screen's area (beam line - $1C). From the list:
   *   window   DIWSTRT $1D61 / DIWSTOP $F5D1: lines $1D-$F4 from x $61:
   *            (0, 1), 368 x 216.
   *   roof     WAIT $1CF1 then the roof's plane pointers: x $F1 is after
   *            the line's last bitplane fetch, so the roof starts on line
   *            $1D (1) and runs 39 lines to $43 (roof is 368 x 39).
   *   colour10 WAIT $4201: colour 10 = $09D from line $42 (38): the roof's
   *            last two lines.
   *   mountains WAIT $43DD (x $DD again after the last fetch): from $44
   *            (40) to $5C, 25 lines, 5 rows into the 640 x 35 pictures.
   *   road     WAIT $5CD1, the pointer writes landing after the fetch at
   *            $D8: from $5D (65), 112 lines to $CC (the 368 x 112 road).
   *   bands    WAITs $5D01 ... $BD01 (x $01, at once): lines 65, 67, 70,
   *            74, 79, 85, 93, 103, 115, 129, 145, 161; each band runs to
   *            the next one (2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 16, 16 lines,
   *            the last to the dashboard).
   *   dashboard WAIT $CD01: from $CD (177), 37 lines (dash is 368 x 37).
   *   off      WAIT $F201: bitplanes off, black, from $F2 (214).
   * colours: the section's colour changes; buffer: its picture (filled in
   * by build_copper, the zero colours by set_palettes). Kept between runs
   * like the DATA it was; make_copper copies it.
   */
  const range = (a, b, v) => { const o = {}; for (let i = a; i <= b; i++) o[i] = v; return o; };
  const band = (line, height, c28, c29, c30, c0) => ({line, height, colours: {28: c28, 29: c29, 30: c30, 0: c0}});
  const S_ROOF = 0, S_MTNS = 2, S_ROAD = 3, S_BAND = 4, S_DASH = 16;
  const car_screen = {
    window: {x: 0, y: 1, width: 368, height: 216},
    sections: [
      {line: 1, height: 39, buffer: null, colours: range(0, 15, 0)},		/* the cab roof, roof_pal */
      {line: 38, height: 2, colours: {10: 0x009D}},				/* colour 10 light blue */
      {line: 40, height: 25, buffer: null, scroll: 0, shift: new Int16Array(5),	/* the mountains, mtns_pal */
        colours: Object.assign(range(0, 7, 0), {8: 0x0000, 9: 0x0966, 11: 0x0757})},
      {line: 65, height: 112, buffer: null,					/* the road, dash_pal 1-27 */
        colours: Object.assign({0: 0x0A64}, range(1, 27, 0), {28: 0x0444, 29: 0x0851, 30: 0x0444})},
      /* twelve bands, moved down and recoloured by CarFrame */
      band(65, 2, 0x0444, 0x0851, 0x0444, 0x0A64),
      band(67, 3, 0x0445, 0x0862, 0x0770, 0x0A60),
      band(70, 4, 0x0444, 0x0962, 0x0444, 0x0A64),
      band(74, 5, 0x0445, 0x0973, 0x0880, 0x0A60),
      band(79, 6, 0x0444, 0x0A73, 0x0444, 0x0A64),
      band(85, 8, 0x0445, 0x0A84, 0x0990, 0x0A60),
      band(93, 10, 0x0444, 0x0B84, 0x0444, 0x0A64),
      band(103, 12, 0x0445, 0x0B95, 0x0AA0, 0x0A60),
      band(115, 14, 0x0444, 0x0C95, 0x0444, 0x0A64),
      band(129, 16, 0x0445, 0x0CA6, 0x0BB0, 0x0A60),
      band(145, 16, 0x0444, 0x0DA6, 0x0444, 0x0A64),
      band(161, 16, 0x0445, 0x0DA6, 0x0CC0, 0x0A60),
      {line: 177, height: 37, buffer: null, colours: {0: 0x0000}},		/* the dashboard */
      {line: 214, height: 3, blank: true, colours: {0: 0x0000}},		/* display off */
    ],
  };

  /* D_2650C: the width in pixels of each of Ice's car's 18 frames */
  const rod_widths = [
    125, 114, 95, 79, 66, 56, 42, 33, 25,
    19, 15, 11, 9, 8, 6, 4, 3, 2,
  ];

  /* CarFrame's PC-relative tables (D_1BDB4, D_1BE74). Row n of stripe_tab:
   * at which of the 16 phases band n moves down a line; stripe_wrap[n] is
   * row n's count of ones, the band's height. */
  const stripe_tab = Uint8Array.from([
    1,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,
    1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,0,
    1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0,
    1,0,0,1,0,0,1,0,0,1,0,0,1,0,0,0,
    1,0,1,0,0,1,0,0,1,0,1,0,0,1,0,0,
    1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0,
    1,0,1,1,0,1,1,0,1,0,1,1,0,1,0,1,
    1,1,1,0,1,1,1,0,1,1,1,0,1,1,0,1,
    1,1,1,1,1,1,1,0,1,1,1,1,1,1,1,0,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
  ]);
  const stripe_wrap = Uint8Array.from([2,3,4,5,6,8,0xa,0xc,0xe,0x10,0x10,0x10]);

  /* D_26530, D_26534: the story told before each run */
  const chicken_text1 = cstr("Ice and the Hellcats came out of nowhere and roared by, inches from my truck. Ice shouted something about \"chicken\". They disappeared ahead of me but I knew they");
  const chicken_text2 = cstr("were only turning around. Any minute now they would be coming for me... two tons of hot iron bearing down on my hood ornament...");
  /* D_26538: chicken days as DDay + 1; D_2653E: their places (1-based MapLocs) */
  const ChickenDays = Int8Array.from([6, 9, 10, 11, 12, 14]);
  const ChickenPlaces = [
    "\x06\x16\x1b'", "\x06", "\x15\x16", "\x14\x07", "\x06\x16\x1b'",
    "\x0c\x10\x11\x12\x13\x14\x07",
  ].map(t => cstr(t));

  /* init: DATA and BSS of this unit, on G under their C names */
  Object.assign(G, {
    car_screen, rod_widths, chicken_text1, chicken_text2, ChickenDays, ChickenPlaces,
    swerve: 0, swerve_shift: 0, swerve_time: 0, run_done: 0, rod_frame: 0, IceSwerved: 0,
    car_int: null, scroll_reg: 0, stripe_phase: 0, speed: 0, bpl_offset: 0, scroll_offset: 0,
    mtns_bm: null, mtns1_bm: null,
    car_bitmap: null, ShakeDown: 0,
    roof_pal: new Int16Array(32), mtns_pal: new Int16Array(32), dash_pal: new Int16Array(32),
    roof_bm: null, hood: null, dash_bm: null, copper_base: null,
    crash_sample: 0, idle_sample: 0, skid_sample: 0,
    CrashPeriod: 0, IdlePeriod: 0, SkidPeriod: 0, CrashLength: 0, IdleLength: 0, SkidLength: 0,
    car_rp: {}, area_info: {}, tmp_ras: {}, area_buf: null, tmpras_buf: null,
    last_steer: 0, road_pad: 0,
    road_ly: 0, road_ry: 0, road_lx: 0, road_rx: 0, road_cx: 0, road_vx: 0, road_crash: 0,
    rod_shapes: new Array(ROD_FRAMES).fill(null), swerve_shapes: [null, null],
    rod_delay: 0, rod_steps: 0, rod_x: 0, swerve_frame: 0, swerve_x: 0, swerve_y: 0,
    swerve_dx: 0, hit_left: 0, hit_right: 0, chicken_done: new Int8Array(NCHICKEN),
  });


  /*
   * $1BA3E: one game of chicken, from loading the pictures to freeing them.
   * Reads the stick, sets the engine pitch, handles fire, then hands the
   * drawn frame to the VBI (FlipFlag = 1; CarFrame shows it and clears it).
   */
  async function ChickenRun() {
    let pedal_down;

    await C.init_car_bitmap();
    await C.load_chicken();
    await C.init_road();
    pedal_down = 0;
    G.FlipFlag = 0;
    G.run_done = 0;
    await C.make_copper();
    await C.add_car_vbi();
    G.swerve_time = 0;
    G.swerve_shift = 0;
    G.swerve = 0;
    /* the run's drawing is inside CAR_FRAME_COST (a measured whole pass):
     * E.gfx charges nothing until the loop is over */
    const charging = E.gfx.charging;
    E.gfx.charging = false;
    try {
    /* draw the first frame before the loop starts handing frames over */
    await C.draw_road();
    await C.draw_rod();
    while (!G.run_done) {
      await C.ReadJoystick();		/* WJX, WJY, JoyTrig */
      await C.engine_sound();
      /* the accelerator sticks once pushed forward */
      if (pedal_down)
        G.WJY = -1;
      else if (G.WJY === -1)
        pedal_down = 1;
      if (G.swerve) {
        /* count the frames to the end of the run, stop the skid after 3 */
        if (G.swerve_time++ === SWERVE_LENGTH)
          G.run_done = 1;
        if (G.swerve_time === 3) {
          await C.Quiet(2);
          await C.Quiet(3);
        }
      } else if (G.JoyTrig && G.rod_frame > 2 && G.rod_frame < ROD_FRAMES) {
        /* fire swerves the way the stick points, right if centred */
        if (!G.WJX)
          G.WJX = 1;
        G.swerve = G.swerve_shift = s16(G.WJX * SWERVE_STEP);
        G.swerve_time = 0;
        await C.skid_sound();
      }
      E.clock.spend(CAR_FRAME_COST);	/* pacing (see header) */
      /* hand the frame to CarFrame once the 68000 would have got here (the
       * drawing and CAR_FRAME_COST put the program's time ahead); the
       * interrupt clears FlipFlag */
      if (E.clock.sync)
        await E.clock.sync();
      G.FlipFlag = 1;
      while (G.FlipFlag)
        await E.clock.nextFrame();
      /* draw the next frame into the buffer just released */
      await C.draw_road();
      await C.draw_rod();
    }
    } finally {
      E.gfx.charging = charging;	/* the story screens charge as usual */
    }
    /* tear down; the crash plays over the game's own view */
    await C.show_result();
    await C.rem_car_vbi();
    await C.restore_view();
    if (!G.IceSwerved && !G.swerve_time)
      await C.crash_sound();		/* nobody swerved: head-on */
    await C.free_sounds();
    await C.FreePics();
    await C.free_car_bitmap();
  }


  /*
   * $1BB5A: the CarVBI interrupt server: (reload A4,) run CarFrame, return 0
   * so later servers in the chain also run. A per-frame task now. @sync
   */
  function CarVBI() {
    CarFrame();
    return 0;
  }

  /* $1BB72: adds CarVBI to the vertical-blank chain (priority -60) and resets
   * the VBI's speed and scroll state. The exec Interrupt node ("CarVBI",
   * NT_INTERRUPT, pri -60, is_Data &A4Holder) -> an E.clock task. */
  async function add_car_vbi() {
    G.car_int = E.clock.every(CarVBI, -60);	/* from now on, every frame */
    G.scroll_reg = G.stripe_phase = G.speed = 0;
  }

  /* $1BBEA: removes CarVBI (the node's FreeMem: nothing to free). */
  async function rem_car_vbi() {
    E.clock.stopEvery(G.car_int);
  }

  /*
   * $1BC0E: the vertical-blank work. Nothing until FlipFlag is set; then
   * shake (while swerving), swap the road buffers and show the finished one,
   * scroll the mountains (after a swerve), take the stick's y into speed and
   * step the road bands speed + 1 times; clear FlipFlag. The #asm patched
   * the chip list (band WAIT lines and colours, BPLCON1, the mountain
   * planes' low pointer words); here the same fields of the sections in
   * G.hosp_copper. @sync
   */
  function CarFrame() {
    const sc = G.hosp_copper.sections, mt = sc[S_MTNS];
    let d0, d1, d2, d3, d4, a0;

    if (!G.FlipFlag)
      return;				/* no new frame yet */
    if (G.swerve)
      ShakeRoad();			/* shake while skidding */
    /* exchange the two road buffers: the one just finished (DPlanes) is
     * shown, the one shown until now is drawn into (car_bitmap) */
    d1 = G.DPlanes1;
    G.DPlanes1 = G.DPlanes;
    G.DPlanes = d1;
    G.car_bitmap.pix = d1.pix;
    /* point the road section at the shown buffer */
    sc[S_ROAD].buffer = G.DPlanes1;
    /* mountain parallax, only after the player has swerved */
    if (G.swerve_shift) {
      d2 = s16(-G.swerve_shift << 1);	/* playfield 1: d0 += -2 * shift */
      d3 = 0;
      d4 = 0;
      d0 = G.scroll_reg & 0xF;
      d1 = G.scroll_reg & 0xF0;
      d0 = s16(d0 + d2);
      if (d0 >= 0x10) {
        d0 = 0;				/* past 15: delay 0, pointer back a word */
        d3 = -2;
      }
      if (d0 < 0) {
        d0 = 0xF;			/* below 0: delay 15, pointer on a word */
        d3 = 2;
      }
      d1 = d1 >> 4;			/* playfield 2: d1 += -shift */
      d2 = s16(-G.swerve_shift);
      d1 = s16(d1 + d2);
      if (d1 >= 0x10) {
        d1 = 0;
        d4 = -2;
      }
      if (d1 < 0) {
        d1 = 0xF;
        d4 = 2;
      }
      d0 = (d1 << 4) | d0;
      G.scroll_reg = d0;
      mt.scroll = G.scroll_reg;		/* the fine scroll (BPLCON1) */
      for (a0 = 0; a0 <= 2; a0++)		/* planes 1, 3, 5: mtns' start */
        mt.shift[a0] = s16(mt.shift[a0] + d3);
      for (; a0 <= 4; a0++)			/* planes 2, 4: mtns1's */
        mt.shift[a0] = s16(mt.shift[a0] + d4);
    }
    /* speed: up (-1) accelerates, kept in 0..9 */
    G.speed = s16(G.speed - G.WJY);
    if (G.speed < 0)
      G.speed = 0;
    if (G.speed !== 0) {
      if (G.speed >= 9)
        G.speed = 9;
      /* road bands: speed + 1 steps */
      for (d3 = G.speed; d3 >= 0; d3--) {
        d0 = G.stripe_phase;
        for (d1 = 0; d1 <= 0xB; d1++)	/* 12 bands */
          if (stripe_tab[d1 * 16 + d0])
            sc[S_BAND + d1].line++;	/* one line down */
        G.stripe_phase++;
        if (G.stripe_phase >= 0x10) {
          G.stripe_phase = 0;		/* 16 phases done: move the bands back */
          for (d0 = 0; d0 <= 0xB; d0++)
            sc[S_BAND + d0].line -= stripe_wrap[d0];
          for (d0 = 0; d0 <= 5; d0++) {	/* and swap colours 28-30 of each pair */
            const a = sc[S_BAND + 2 * d0].colours, b = sc[S_BAND + 2 * d0 + 1].colours;
            for (d1 = 28; d1 <= 30; d1++) {
              d2 = b[d1];
              b[d1] = a[d1];
              a[d1] = d2;
            }
          }
        }
      }
    }
    G.FlipFlag = 0;			/* frame shown */
    car_view();				/* what the next frame shows */
  }

  /*
   * $1BE80: copies car_copper_list (now car_screen) into hosp_copper and
   * makes it what the screen shows in place of OffView's own display,
   * saved in OldCL/OldMC for restore_view; shown from the next frame
   * (LoadView).
   */
  async function make_copper() {
    let i;

    G.ShakeDown = 0;
    i = 0;
    G.hosp_copper = {window: Object.assign({}, car_screen.window), sections: [], view: {}};
    /* copy section by section */
    while (i < car_screen.sections.length) {
      const s = car_screen.sections[i];
      G.hosp_copper.sections[i] = Object.assign({}, s,
        s.colours ? {colours: Object.assign({}, s.colours)} : {},
        s.shift ? {shift: Int16Array.from(s.shift)} : {});
      i++;
    }
    G.OldCL = G.OffView;
    G.OldMC = 0;
    car_view();
    E.screen.show(G.hosp_copper.view);	/* LoadView(OffView) */
  }

  /*
   * $1BF26: puts back the view's own display. On the Amiga the road had
   * been drawn into the screen bitmaps' own planes (init_car_bitmap), so
   * the view now shows that memory read at its own width: each road
   * buffer is written back the same way into its screen bitmap.
   */
  async function restore_view() {
    for (const road of [G.DPlanes, G.DPlanes1]) {
      const page = road.page, n = Math.min(road.pix.length, page.pix.length);
      page.pix.set(road.pix.subarray(0, n));	/* the same bytes, 40 a row */
    }
    E.screen.show(G.OldCL);		/* LoadView(OffView) */
    G.hosp_copper = 0;			/* FreeMem */
  }

  /*
   * $1BF64: shakes the picture by 10 lines: every section and the display
   * window move 10 lines down, or back up on the next call (ShakeDown
   * toggles). @sync
   */
  function ShakeRoad() {
    const cl = G.hosp_copper;
    const d = G.ShakeDown ? -SHAKE_LINES : SHAKE_LINES;	/* back up, or down */
    for (const s of cl.sections)
      s.line += d;
    cl.window.y += d;
    G.ShakeDown ^= 1;			/* the next call goes the other way */
  }

  /*
   * (port) The E.screen description of G.hosp_copper, updated in place:
   * the window, black above the roof (BORDER_ABOVE_ROOF), then each
   * section from its line down: its colours, its picture from the top,
   * or nothing (display off). @sync
   */
  function car_view() {
    const cl = G.hosp_copper, d = cl.view, w = cl.window;
    const splits = [];

    car_mountains();
    d.x = w.x;
    d.y = w.y;
    d.width = w.width;
    d.height = w.height;
    d.palette = new Uint16Array(32).fill(BORDER_ABOVE_ROOF);
    d.buffer = cl.sections[S_ROOF].buffer;
    for (const s of cl.sections) {
      const sp = {line: s.line - w.y};
      if (s.colours)
        sp.palette = Object.assign({}, s.colours);
      if (s.buffer) {
        sp.buffer = s.buffer;
        sp.scrollX = 0;
        sp.scrollY = 0;
      }
      if (s.blank)
        sp.blank = true;
      splits.push(sp);
    }
    d.splits = splits;
  }

  /*
   * (port) The mountains' two playfields as one bitmap: mtns (colours 0-7)
   * in front of mtns1 (its colours 1-3 shown as 8 + n, 0 transparent in
   * both), each read from its start ($190 bytes in, plus its word moves,
   * `shift`) a line of 368 pixels after another of 640, delayed right by
   * its fine scroll (`scroll`: low nibble mtns, high nibble mtns1; the
   * first pixels of a delayed line are empty). A line that runs past the
   * picture's right end continues with the next picture row. @sync
   */
  function car_mountains() {
    const mt = G.hosp_copper.sections[S_MTNS], out = mt.buffer;
    if (!out || !G.mtns_bm || !G.mtns1_bm)
      return;
    const pf = (bm, off, d, x, r, m) => {
      if (x < d) return 0;
      const bpr = bm.BytesPerRow, L = (off + r * bpr) * 8 + x - d;
      const row = Math.floor(L / (bpr * 8)), col = L - row * bpr * 8;
      if (row < 0 || row >= bm.h || col >= bm.w) return 0;
      return bm.pix[row * bm.w + col] & m;
    };
    const d1 = mt.scroll & 0xF, d2 = (mt.scroll >> 4) & 0xF;
    const o1 = MTNS_OFFSET + mt.shift[0], o2 = MTNS_OFFSET + mt.shift[3];
    for (let r = 0; r < out.h; r++)
      for (let x = 0; x < out.w; x++) {
        const p1 = pf(G.mtns_bm, o1, d1, x, r, 7);
        const p2 = p1 ? 0 : pf(G.mtns1_bm, o2, d2, x, r, 3);
        out.pix[r * out.w + x] = p1 ? p1 : p2 ? 8 + p2 : 0;
      }
  }


  /*
   * $1BFC4: loads the pictures from CHICK, Ice's car, the sounds; fills the
   * copper template; starts the engine idling on channels 0 and 1.
   */
  async function load_chicken() {
    await C.OpenNewDos(cstr("Desert3:CHICK"));
    G.hood = await C.LoadSmshBrush(cstr("hood"));
    G.dash_bm = await C.LoadSmshPic(cstr("dash"), 0, G.dash_pal);
    G.mtns1_bm = await C.LoadSmshPic(cstr("mtns1"), 0, G.mtns_pal);
    G.mtns_bm = await C.LoadSmshPic(cstr("mtns"), 0, G.mtns_pal);	/* same palette */
    G.roof_bm = await C.LoadSmshPic(cstr("roof"), 0, G.roof_pal);
    await C.load_rods();
    await C.FreeNewDos();
    await C.build_copper();
    await C.set_palettes();
    /* CheckRead makes Desert3:sfx the current directory */
    await C.CheckRead(cstr("Desert3:sfx"), cstr("carcrash"), 1);
    G.crash_sample = await C.ReadIFFSample(cstr("carcrash"), gref('CrashPeriod'), gref('CrashLength'));
    G.idle_sample = await C.ReadIFFSample(cstr("tankidle"), gref('IdlePeriod'), gref('IdleLength'));
    G.skid_sample = await C.ReadIFFSample(cstr("skid"), gref('SkidPeriod'), gref('SkidLength'));
    /* the engine idles from the start; Paula loops it until Quiet */
    await C.PlaySample(G.idle_sample, G.IdlePeriod, G.IdleLength, 0, VOLUME);
    await C.PlaySample(G.idle_sample, G.IdlePeriod, G.IdleLength, 1, VOLUME);
  }

  /* $1C132: engine pitch rises with speed (shorter period). */
  async function engine_sound() {
    await C.SetSampVals(0, s16(G.IdlePeriod - G.speed * REV_PER_SPEED), VOLUME);
    await C.SetSampVals(1, s16(G.IdlePeriod - G.speed * REV_PER_SPEED), VOLUME);
  }

  /* $1C174: stops the engine and plays the skid on channels 2 and 3. */
  async function skid_sound() {
    await C.Quiet(0);
    await C.Quiet(1);
    await C.PlaySample(G.skid_sample, G.SkidPeriod, G.SkidLength, 2, VOLUME);
    await C.PlaySample(G.skid_sample, G.SkidPeriod, G.SkidLength, 3, VOLUME);
  }

  /* $1C1C6: the head-on crash: skid, a second later the crash, two seconds, silence. */
  async function crash_sound() {
    await C.skid_sound();
    await E.clock.wait(50);
    await C.PlaySample(G.crash_sample, G.CrashPeriod, G.CrashLength, 2, VOLUME);
    await C.PlaySample(G.crash_sample, G.CrashPeriod, G.CrashLength, 3, VOLUME);
    await E.clock.wait(100);
    await C.Quiet(2);
    await C.Quiet(3);
  }

  /* $1C230: stops all sound (and freed the three samples). */
  async function free_sounds() {
    await C.StopAllSound();
    /* FreeMem of crash_sample, idle_sample, skid_sample: engine assets */
  }


  /*
   * $1C266: points the sections at the pictures: the roof, the mountains
   * (mtns and mtns1, 400 bytes (5 rows) in, composed by car_mountains), the
   * road (DPlanes, which CarFrame repoints every frame), the dashboard. The
   * #asm found each section by scanning the list for BPL1PTH and recorded
   * the offsets CarFrame used (scroll_offset, bpl_offset); the sections are
   * named here.
   */
  function build_copper() {
    const t = car_screen.sections;

    G.copper_base = car_screen;
    t[S_ROOF].buffer = G.roof_bm;
    t[S_MTNS].buffer = E.gfx.bitmap(car_screen.window.width, MTNS_ROWS, 5);	/* both playfields */
    t[S_ROAD].buffer = G.DPlanes;
    t[S_DASH].buffer = G.dash_bm;
  }

  /*
   * $1C332: copies the palettes into the sections: the roof's 16
   * colours, the mountains' first 8, colours 1-27 of the dashboard for the
   * road section (its colour 0 and colours 28-30 are the list's own).
   */
  function set_palettes() {
    const t = car_screen.sections;
    let a1;

    for (a1 = 0; a1 <= 0xF; a1++)		/* sp_roof */
      t[S_ROOF].colours[a1] = u16(G.roof_pal[a1]);
    for (a1 = 0; a1 <= 7; a1++)			/* sp_mtns */
      t[S_MTNS].colours[a1] = u16(G.mtns_pal[a1]);
    for (a1 = 1; a1 <= 0x1B; a1++)		/* sp_road: skip dash_pal[0] */
      t[S_ROAD].colours[a1] = u16(G.dash_pal[a1]);
  }

  /*
   * $1C384: car_bitmap, 368 x 112 in 5 planes, and its double buffer
   * (DPlanes drawn into, DPlanes1 shown), and car_rp for the area fills.
   * Sets ScrWidth/ScrHeight for the blitter routines. Returns 1.
   * The original borrowed the planes of the screen bitmaps (OnBitMap for
   * DPlanes, OffBitMap for DPlanes1); the buffers remember their page for
   * restore_view.
   */
  async function init_car_bitmap() {
    const road = page => Object.assign(E.gfx.bitmap(ROAD_BYTES * 8, ROAD_ROWS, ROAD_DEPTH),
      {BytesPerRow: ROAD_BYTES, Rows: ROAD_ROWS, Depth: ROAD_DEPTH, page});

    G.ScrWidth = ROAD_BYTES;
    G.ScrHeight = ROAD_ROWS;
    G.DPlanes = road(G.OnBitMap);
    G.DPlanes1 = road(G.OffBitMap);
    G.car_bitmap = Object.assign(E.gfx.bitmap(ROAD_BYTES * 8, ROAD_ROWS, ROAD_DEPTH),
      {BytesPerRow: G.ScrWidth, Rows: G.ScrHeight, Depth: ROAD_DEPTH});
    G.car_bitmap.pix = G.DPlanes.pix;
    /* a RastPort on car_bitmap; E.gl collects the area outline itself
     * (InitArea/InitTmpRas) */
    E.gl.InitRastPort(G.car_rp);
    G.car_rp.BitMap = G.car_bitmap;
    G.car_rp.AreaInfo = G.area_info;
    return 1;
  }

  /* $1C478: shows the game's own views again (two flips); the TmpRas is gone. */
  async function free_car_bitmap() {
    await C.FlipAniDisplay();
    await C.FlipAniDisplay();
  }

  /* $1C496: the road at the start. */
  function init_road() {
    G.road_lx = 0;
    G.road_rx = ROAD_RIGHT;
    G.road_ly = 40;
    G.road_ry = ROAD_BOTTOM;
    G.road_cx = G.road_pad = 0;
    G.road_vx = ROAD_MIDDLE;
    G.road_crash = 0;
  }

  /*
   * $1C4D2: steers and draws the road into car_bitmap: the surface as a
   * polygon in ROAD_PEN, the centre line as a triangle in LINE_PEN. Steering
   * tilts the road by speed / 2 (at least 1) a frame; drifts at random with
   * the stick centred; after a swerve keeps turning at full rate until an
   * edge reaches EDGE_LIMIT (road_crash), then slides away for 17 frames.
   */
  async function draw_road() {
    let step;

    step = cdiv(G.speed, 2);
    if (step === 0)
      step = 1;
    await C.ClearBMap(G.car_bitmap);	/* all sand (colour 0) */
    if (G.road_crash) {
      if (G.road_crash++ < CRASH_FRAMES) {
        G.road_lx -= G.swerve;
        G.road_rx -= G.swerve;
        G.road_vx -= G.swerve;
        G.road_cx -= s16(G.swerve * 3);
        if (G.road_vx < 0)
          G.road_vx = 0;
        if (G.road_vx > ROAD_RIGHT)
          G.road_vx = ROAD_RIGHT;
        if (G.road_cx < 0)
          G.road_cx = 0;
        if (G.road_cx > LINE_RIGHT)
          G.road_cx = LINE_RIGHT;
        if (G.road_lx < 0) {
          G.road_lx = 0;
          G.road_ly -= await C.Abs(cdiv(G.swerve, 4));
          if (G.road_ly < 1)
            G.road_ly = 1;
        }
        if (G.road_lx > ROAD_RIGHT)
          return;
        if (G.road_rx < 0)
          return;
        if (G.road_rx > ROAD_RIGHT) {
          G.road_rx = ROAD_RIGHT;
          G.road_ry -= await C.Abs(cdiv(G.swerve, 4));
        }
      } else {
        G.road_cx = OFF_ROAD;
        G.road_vx = OFF_ROAD;
        return;
      }
    } else {
      /* normal driving */
      if (G.swerve_time) {
        step = G.speed;			/* keep turning the same way, full rate */
        G.WJX = G.last_steer;
      } else if (!G.WJX && G.speed)
        G.WJX = s16(1 - await C.Range(3));	/* drift: -1, 0 or 1 */
      if (G.WJX && G.speed) {
        G.last_steer = G.WJX;
        if (G.WJX < 0) {
          /* left: left edge drops, right rises, centre line slides right */
          G.road_ly += step;
          if (G.road_ly > EDGE_LIMIT) {
            G.road_ly = EDGE_LIMIT;
            if (G.swerve_time)
              G.road_crash = 1;
          } else {
            G.road_ry -= step;
            G.road_cx += s16(step * 5);
          }
        } else {
          /* right: the mirror image */
          G.road_ry += step;
          if (G.road_ry > EDGE_LIMIT) {
            G.road_ry = EDGE_LIMIT;
            if (G.swerve_time)
              G.road_crash = 1;
          } else {
            G.road_ly -= step;
            G.road_cx -= s16(step * 5);
          }
        }
        if (G.road_ly < 0)
          G.road_ly = 0;
        if (G.road_ry < 0)
          G.road_ry = 0;
      } else
        G.last_steer = 1;		/* standing or straight: swerve right */
    }
    /* the road surface (5-sided polygon), then the centre line */
    const rp = G.car_rp;
    E.clock.waitBlit();
    E.gl.SetAPen(rp, ROAD_PEN);
    E.gl.AreaMove(rp, G.road_vx, 1);
    E.gl.AreaDraw(rp, G.road_lx, G.road_ly);
    E.gl.AreaDraw(rp, G.road_lx, ROAD_BOTTOM);
    E.gl.AreaDraw(rp, G.road_rx, ROAD_BOTTOM);
    E.gl.AreaDraw(rp, G.road_rx, G.road_ry);
    E.gl.AreaEnd(rp);
    E.gl.SetAPen(rp, LINE_PEN);
    E.gl.AreaMove(rp, G.road_vx, 1);
    E.gl.AreaDraw(rp, G.road_cx, ROAD_BOTTOM);
    E.gl.AreaDraw(rp, G.road_cx + LINE_WIDTH, ROAD_BOTTOM);
    E.gl.AreaEnd(rp);
    E.clock.waitBlit();
  }

  /* $1C7D2: Ice's car starts far away, and has not swerved. */
  function init_rods() {
    G.swerve_frame = 0;
    G.swerve_y = 0;
    G.rod_delay = ROD_START_DELAY;
    G.rod_frame = ROD_FRAMES - 1;
    G.IceSwerved = 0;
    G.swerve_dx = SWERVE_DX;
    G.rod_steps = 0;
  }

  /* $1C7FC: loads Ice's car (HROD) and its swerve (HSRV) from CHICK. */
  async function load_rods() {
    await C.LoadGroup(cstr("HROD"), ROD_FRAMES, G.rod_shapes);
    await C.LoadGroup(cstr("HSRV"), 2, G.swerve_shapes);
    await C.init_rods();
  }

  /*
   * $1C838: draws Ice's car once the truck moves, and the hood ornament over
   * everything. The car is centred on the centre line at the row of its
   * height, with a random wobble; one frame nearer every 10 - speed frames.
   * At ROD_HIT_FRAME with road_cx inside hit_left..hit_right Ice swerves.
   */
  async function draw_rod() {
    let shape, offset, height, centre;

    if (G.rod_frame > -1 && G.speed) {
      if (G.IceSwerved)
        await C.draw_swerve();
      else {
        shape = G.rod_shapes[G.rod_frame];
        centre = s16(G.road_cx);
        height = s16(shape.Rows);
        /* road_vx * 100 is a long multiply, centre * 100 a 16-bit muls
         * whose result is truncated to an int (it overflows for
         * centre > 327, as in the original) */
        offset = s16(cdiv(s32(cdiv(s32(G.road_vx * 100) - s16(centre * 100), ROAD_BOTTOM) * height), 100));
        G.rod_x = s16(G.road_vx - cdiv(rod_widths[G.rod_frame], 2) - offset);
        G.rod_x = s16(G.rod_x + cdiv(s16(cdiv(height, 2) - await C.Range(height)), 5));	/* wobble */
        /* the shape's SrcDstMap (Planes[6]) and mask cookie-cut */
        await C.BlitDraw(shape, 0, 0, G.car_bitmap, G.rod_x, 0,
          shape.Flags, shape.Rows, 0,
          shape.Planes[6], shape.mask, 0);
        if (G.rod_delay)
          G.rod_delay--;
        else {
          G.rod_delay = ROD_SLOWEST - G.speed;
          G.rod_frame--;
          G.rod_steps++;
        }
        if (G.rod_frame === ROD_HIT_FRAME && G.road_cx > G.hit_left &&
            G.road_cx < G.hit_right) {
          /* Ice swerves; HSRV starts 80 pixels left of the car */
          G.IceSwerved++;
          G.swerve_x = s16(G.rod_x - 80);
          await C.skid_sound();
        }
      }
      if (G.rod_frame < 0 && !G.swerve_time)
        G.run_done = 1;
    }
    /* the hood ornament last, in front of Ice's car */
    await C.BlitBMap(0, HOOD_Y, G.hood, G.DPlanes);
  }

  /*
   * $1C9C8: Ice's car swerving off to the left: two frames of the first
   * HSRV shape at -20 a frame, then the second, the step doubling. Ends
   * after 13 frames, or at once if the player swerved too.
   */
  async function draw_swerve() {
    let n, shape;

    if (G.swerve_frame > 1) {
      if (G.swerve_frame === 3) {
        await C.Quiet(2);
        await C.Quiet(3);
      }
      n = 1;
      G.swerve_dx = s16(G.swerve_dx + G.swerve_dx);
    } else
      n = 0;
    shape = G.swerve_shapes[n];
    await C.BlitDraw(shape, 0, 0, G.car_bitmap, G.swerve_x, G.swerve_y,
      shape.Flags, shape.Rows, 0,
      shape.Planes[6], shape.mask, 0);
    G.swerve_x = s16(G.swerve_x + G.swerve_dx);
    G.swerve_frame++;
    if (G.swerve_frame > SWERVE_FRAMES || G.swerve_time)
      G.run_done = 1;
  }

  /* $1CBC8 (JT_078): a new game: no runs played, no showdown due. */
  function reset_chicken() {
    for (let i = 0; i < NCHICKEN; i++)
      G.chicken_done[i] = 0;
    G.chicken_count = 0;
    G.ShowdownFight = 0;
    G.IceBeaten = 0;
    G.ShowdownDue = 0;
  }

  /* $1CBFC (JT_079): arriving at the drive-in after a run starts the showdown. */
  async function chicken_aftermath() {
    if (G.CurrMapLoc === LOC_DRIVE_IN && G.ShowdownDue) {
      await C.SetEvent(EV_SHOWDOWN);
      await C.StartUniversalLoc();
      await C.LoadUniversalLoc();
      G.ShowdownFight = 1;
      G.ShowdownDue = 0;
    }
  }

  /*
   * $1CC2E (JT_080): called by the map for each trip (places 1-based, the
   * map's window). A trip on a chicken day that starts or ends (not both) at
   * one of the day's places, not played yet, tells the story and plays the
   * run. Returns 1 when a run was played, else 0.
   */
  async function TryChicken(from, to, win) {
    let found_from, found_to, i, c, which, s;

    if (G.IceBeaten)
      return 0;				/* the gang is finished */
    found_to = 0;
    found_from = 0;
    for (i = 0; i < NCHICKEN; i++) {
      if (G.ChickenDays[i] === G.DDay + 1 && !G.chicken_done[i]) {
        which = i;
        s = G.ChickenPlaces[i];
        while (pchar(s)) {
          c = s8(pchar(s));
          if (c === from)
            found_from = 1;
          if (c === to)
            found_to = 1;
          s = padd(s, 1);		/* *s++ in the original: s++ */
        }
      }
    }
    /* exactly one end of the trip */
    if (found_to ^ found_from) {
      G.chicken_done[which] = 1;
      await C.MapMessage(G.chicken_text1, win);
      await C.MapMessage(G.chicken_text2, win);
      await C.FadeOutScene(win);
      await C.UnloadSong();
      /* 120..260 on the first run, 10 pixels narrower each side every run */
      G.hit_left = s16(G.chicken_count * 10 + HIT_LEFT);
      G.hit_right = s16(HIT_RIGHT - G.chicken_count * 10);
      await C.ChickenRun();
      G.ShowdownDue = 1;
      G.chicken_count++;
      G.text_top = TEXT_TOP;
      if (G.IceSwerved)
        return 1;
      if (G.swerve_time) {
        await C.TimePenalty(SWERVE_PENALTY);
        G.MapTarget = LOC_HOME;
        return 1;
      }
      await C.SetHospital(HOSP_CHICKEN);
      G.MapTarget = LOC_HOSPITAL;
      return 1;
    }
    return 0;
  }

  /* $1CD94: tells how the run ended, unless it was the crash. */
  async function show_result() {
    if (G.IceSwerved)
      await C.show_story(cstr("The tires on Ice's car screamed as he swerved off the road. As I drove by, he raised his fist and challenged me to meet him at Beverly's Drive-In for a final show down."));
    if (G.swerve_time)
      await C.show_story(cstr("I hit the brakes at the last second and swerved my truck off the road. As I sat there with my heart pounding, Ice and his buddies drove by laughing and said they'd be at Beverly's Drive-In if I wanted to do anything about it."));
  }

  /*
   * $1CF48: prints text over the dashboard picture (dash_bm stands in for
   * OffBitMap), lets the VBI show one more frame, waits for fire to be
   * released and pressed; restores the usual margins.
   */
  async function show_story(text) {
    let saved;

    await C.StopAllSound();
    while (G.JoyTrig) {			/* wait for fire to be let go */
      await C.ReadJoystick();
      if (G.JoyTrig) await E.clock.nextFrame();
    }
    saved = G.OffBitMap;
    G.OffBitMap = G.dash_bm;
    G.AniHeight = G.dash_bm.Rows;
    G.box_right = ROAD_RIGHT;
    G.LeftMargin = STORY_LEFT;
    G.RightMargin = STORY_RIGHT;
    await C.ScreenPrint(text, STORY_PEN);
    G.OffBitMap = saved;
    G.AniHeight = SCREEN_ROWS;
    if (E.clock.sync)			/* the printing's time first */
      await E.clock.sync();
    G.FlipFlag = 1;			/* one more frame through CarFrame */
    while (G.FlipFlag)
      await E.clock.nextFrame();
    while (!G.JoyTrig) {		/* then wait for fire */
      await C.ReadJoystick();
      if (!G.JoyTrig) await E.clock.nextFrame();
    }
    G.LeftMargin = TEXT_LEFT;
    G.RightMargin = TEXT_RIGHT;
  }

  return {
    ChickenRun, CarVBI, add_car_vbi, rem_car_vbi, CarFrame, make_copper,
    restore_view, ShakeRoad, load_chicken, engine_sound, skid_sound,
    crash_sound, free_sounds, build_copper, set_palettes, init_car_bitmap,
    free_car_bitmap, init_road, draw_road, init_rods, load_rods, draw_rod,
    draw_swerve, reset_chicken, chicken_aftermath, TryChicken, show_result,
    show_story, car_view, car_mountains,
  };
});

