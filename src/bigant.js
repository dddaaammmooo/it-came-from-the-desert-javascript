import { C, E, G, cbuf, cdiv, cstr, defineUnit, gref, jstr, padd, s16, s32 } from "../runtime/core.js";
/*
 * src/bigant.js - port of src/c/bigant.c, the giant ant encounter
 * (CODE $073A8-$08CBC; DESERT.H's BIGANTGAME, 12).
 *
 * A giant ant walks past; the player aims a pistol with the joystick and
 * must shoot off both antennae.  Shot at, it turns to face the player,
 * plays scripts (AntScripts), walks off and usually charges (BE_BIG).  The
 * same scene without scenery is sleep.c's nightmare (DreamState NIGHTMARE).
 * BigAntGame loads the backdrop and Desert3:BIGANT's ANAN and hands
 * BigAntFrame to ViewRunStrip.  Results: G.Success, G.AntWalkedAway, G.ammo.
 *
 * Owns DATA D_225AE-D_22D59 (the tables, set below at load).  The commons
 * D_28CD2-D_29A77 that bigant.c happens to declare first, and this unit's
 * own BSS D_29A78-D_29CD7, are defined by vars.js like every common; arrays
 * are created here only if vars.js has not.
 *
 * Context: BigAntFrame is the ViewRunStrip callback (PEA in the original);
 * it is async and runs in the main program's frame loop, never at
 * interrupt time.
 * @sync (pure, no waiting): BigantFindBrush.
 *
 * Engine v2 (ENGINE.md):
 * - Direct blits: CheckAntennae (antenna tips), DrawScenery (scenery
 *   pieces), BigantMoveHand (the hand) and FirePistol (muzzle flash) called
 *   BlitDraw (mblit.c, a cookie cut through the brush's mask plane) into
 *   OffBitMap, wrapped in OwnBlitter / WaitBlit / DisownBlitter.  The port
 *   keeps the BlitDraw calls with the same rectangles (MovE's BlitDraw on
 *   E.gfx bitmaps; the mask plane Planes[7] is now bitmap.mask, bmask());
 *   the blitter ownership calls have no counterpart and are dropped.
 * - *AUD2VOL = AntVolume (channel 2's volume register, written every
 *   frame to fade the looping footsteps) is E.audio.set(ANT_CHANNEL,
 *   {vol: AntVolume}).
 * - FreeBigAnt's FreeMem of the two samples: engine assets, nothing to free.
 * - Pacing: BigAntFrame charges BIGANT_FRAME_COST frames of 68000 time per
 *   call (E.clock.spend), measured on the original
 *   (timing agent's pacing spec).
 *   The cost is the whole measured frame (logic and drawing), so E.gfx's
 *   per-draw charge (MovE/BlitDraw included) is switched off while the
 *   ViewRunStrip loop runs (E.gfx.charging = false, restored after).
 *
 * Low memory: a scenery piece the site lacks is an empty brush whose Info
 * stays 0, and the original reads grabx/graby and the BitMap through that
 * null pointer (exec's vectors) and blits it; with Kickstart 1.3's vectors
 * the rectangle lands far above the screen and is clipped away.  The port
 * reads the Info through C.BrushInfo (anims.js), whose constant fallback
 * stands for that low-memory view.
 *
 * Not ported faithfully:
 * - LoadBigAnt's char path[20] is a cbuf(20) filled with strcpy/strcat
 *   (c.lib, as closure functions on core's C strings); the longest site name gives 15 characters, so the stack
 *   overflow a longer one would cause on the Amiga cannot happen.
 * - &AntSoundPer etc. are passed to ReadIFFSample with gref() (CONTRACT out-parameters).
 */
defineUnit('bigant', () => {
  const OBF_BRUSH = 1 << 0, OBF_HIDE = 1 << 1;

  /* MOVE.H: Command() operations */
  const CM_DRAW = 1, CM_UNDRAW = 2, CM_CLEAR = 3;

  /* BlitDraw: cookie cut ($CA), planes 0-4 to themselves */
  const COOKIE_MINTERM = 0xCA, SRCDST_SAME = 0x43210;

  const ANT_CHANNEL = 2, MAX_VOLUME = 64;

  const NIGHTMARE = 2, END = 255, NO_TEXT = 200;

  /* the ant's actions */
  const WALK_IN = 0, LOOK = 1, TURN_TO_FRONT = 2, SHUFFLE_LEFT = 3,
    SHUFFLE_RIGHT = 4, SHUFFLE_PAUSE = 5, SHAKE_IT = 6, SIDE_SHOT = 7,
    TURN_BACK = 8, SIDE_PAUSE = 9, FRONT_SHOT = 10, WALK_OFF = 11,
    BE_BIG = 12, BIG_SHOT = 13, NUM_ACTIONS = 14;

  /* ant_state[0] */
  const PASSING = 0, TURNING = 1, SCRIPTED = 2, LEAVING = 3, DEAD = 4;

  const WALK_STEP = 20, WALK_FRAMES = 6, SHUFFLE_STEP = 10, START_X = 340,
    ANT_HEIGHT = 126;

  const NUM_SCENERY = 7, NUM_SITES = 15, NUM_SCRIPTS = 6, NUM_ANTENNAE = 35,
    NUM_SHOTS = 3;

  /* the pistol hand */
  const HAND_X = 160, HAND_Y = 120, HAND_LEFT = 40, HAND_RIGHT = 300,
    HAND_TOP = 70, HAND_BOTTOM = 160, HAND_ACCEL = 2, HAND_SPEED = 8;

  /* strip priorities */
  const PRI_BACK = 0, PRI_ANT = 2, PRI_FORE = 4, PRI_BIG_ANT = 6, PRI_SHOT = 7;

  /* the sites */
  const ARSENAL = 0, CEN_EAST = 1, CEN_NORTH = 2, CEN_SOUTH = 3, CEN_WEST = 4,
    CONE = 5, CONST = 6, DRIVE_IN = 7, FARM = 8, GEN_DES = 9, MINE = 10,
    ORE_PLANT = 11, PUMP_STA = 12, QUARRY = 13, TUNNEL = 14;

  /* a short table padded with zeros to n entries */
  const shorts = (a, n) => { const t = new Int16Array(n); t.set(a); return t; };

  /* ---- DATA D_225AE-D_22D59 ---- */
  /* D_225AE: x of each scenery piece SPn.win ([n-1]) at each site */
  G.SceneryXs = [
    [0, 0, 0, 0, 0, 0, 319, 0, 0, 150, 143, 0, 12],
    [202, 319, 319, 319, 319, 319, 0, 53, 319, 319, 43, 0, 12, 319, 93],
    [319, 0, 0, 0, 0, 0, 0, 319, 0, 0, 143, 0, 12, 0, 238],
    [319, 0, 0, 0, 0, 0, 0, 0, 0, 0, 143, 0, 12, 0, 319],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 143],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 5],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 319]
  ].map(r => shorts(r, NUM_SITES));
  /* D_22680: y of each scenery piece at each site */
  G.SceneryYs = [
    [110, 110, 99, 108, 110, 108, 110, 111, 112, 131, 13, 112, 43, 124, 128],
    [110, 110, 99, 108, 110, 108, 0, 4, 112, 112, 13, 0, 43, 149, 22],
    [110, 0, 0, 0, 0, 0, 0, 111, 0, 0, 13, 0, 43, 0, 128],
    [36, 0, 0, 0, 0, 0, 0, 0, 0, 0, 13, 0, 43, 0, 128],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 13, 0, 112, 0, 112],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 110, 0, 112],
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 112]
  ].map(r => shorts(r, NUM_SITES));
  /* D_22752: the ground line the ant walks on at each site */
  G.AntGroundY = shorts([
    110, 110, 99, 108, 110, 103, 112, 112, 110, 104, 110, 124, 128, 110,
    128], NUM_SITES);
  /* D_22770: script steps left before the ant leaves; never reset here */
  G.AntPatience = 32;
  /* D_22772: (action, frames) pairs, END after the last */
  G.AntScripts = [
    [SHUFFLE_LEFT, 2, SHAKE_IT, 15, SHUFFLE_PAUSE, 10, SHUFFLE_RIGHT, 4,
      SHUFFLE_PAUSE, 2, SHUFFLE_LEFT, 2, END],
    [SHUFFLE_RIGHT, 6, SHAKE_IT, 5, SHUFFLE_PAUSE, 4, TURN_BACK, 4,
      WALK_IN, 18, LOOK, 24, WALK_IN, 18, TURN_TO_FRONT, 8,
      SHUFFLE_RIGHT, 6, END],
    [SHUFFLE_RIGHT, 2, SHUFFLE_PAUSE, 4, SHUFFLE_RIGHT, 4,
      SHUFFLE_PAUSE, 5, TURN_BACK, 4, WALK_IN, 9, SIDE_PAUSE, 4,
      WALK_IN, 9, TURN_TO_FRONT, 8, END],
    [TURN_BACK, 4, WALK_IN, 18, SIDE_PAUSE, 4, TURN_TO_FRONT, 8,
      SHUFFLE_RIGHT, 2, SHUFFLE_PAUSE, 4, SHUFFLE_RIGHT, 2,
      SHUFFLE_PAUSE, 2, SHUFFLE_RIGHT, 2, END],
    [SHAKE_IT, 15, SHUFFLE_RIGHT, 2, SHUFFLE_PAUSE, 2, SHUFFLE_LEFT, 2,
      SHUFFLE_PAUSE, 5, SHUFFLE_LEFT, 2, SHUFFLE_PAUSE, 4,
      SHUFFLE_RIGHT, 2, END],
    [SHUFFLE_PAUSE, 10, SHUFFLE_RIGHT, 2, SHUFFLE_PAUSE, 2,
      SHUFFLE_RIGHT, 2, SHAKE_IT, 15, SHUFFLE_LEFT, 2, SHUFFLE_PAUSE, 4,
      SHUFFLE_LEFT, 4, SHUFFLE_PAUSE, 2, SHUFFLE_RIGHT, 2, END]
  ].map(r => shorts(r, 24));
  /* D_22892: the MovE strip of each action, "" after the last */
  G.AntStripNames = [
    "AntGoBy", "Look", "TurnToFront", "ShuffleLeft", "ShuffleRight",
    "ShufflePause", "ShakeIt", "SideShot", "TurnBack", "SidePause",
    "FrontShot", "AntGoBy", "AntBeBig", "BigAntShot", ""
  ];
  /* D_228CE: the antenna brushes the strips draw */
  G.AntennaNames = [
    "Anten1.win", "Anten2.win", "Anten3.win", "Anten4.win", "Anten5.win",
    "Anten6.win", "Anten7.win", "AntHead3.win", "Head3Dummy.win",
    "AntTurn1.win", "Turn1Dummy.win", "AntTurn2.win", "Turn2Dummy.win",
    "AntenFl1.win", "AntenFl2.win", "AntenFl3.win", "AntenFl4.win",
    "AntenFl5.win", "AntenFr1.win", "AntenFr2.win", "AntenFr3.win",
    "AntenFr4.win", "AntenFr5.win", "AntHead6.win", "Head6Dummy.win",
    "AntHead7.win", "Head7Dummy.win", "BAL1.win", "BAL2.win", "BAL3.win",
    "BAL4.win", "BAR1.win", "BAR2.win", "BAR3.win", "BAR4.win"
  ];
  /* D_2295A: the tip (the target) of each antenna brush */
  G.AntennaTipNames = [
    "Anten1e.win", "Anten2e.win", "Anten3e.win", "Anten4e.win",
    "Anten5e.win", "Anten6e.win", "Anten7e.win", "TurnEndR.win",
    "TurnEndL.win", "TurnEndR.win", "TurnEndL.win", "TurnEndR.win",
    "TurnEndL.win", "AntenFle1.win", "AntenFle2.win", "AntenFle3.win",
    "AntenFle4.win", "AntenFle5.win", "AntenFre1.win", "AntenFre2.win",
    "AntenFre3.win", "AntenFre4.win", "AntenFre5.win", "End6R.win",
    "End6L.win", "End7R.win", "End7L.win", "BAL1e.win", "BAL2e.win",
    "BAL3e.win", "BAL4e.win", "BAR1e.win", "BAR2e.win", "BAR3e.win",
    "BAR4e.win"
  ];
  /* D_229E6: from an antenna brush's hot spot to its tip's hot spot */
  G.TipDX = shorts([
    -13, -14, -13, -15, -15, -15, -17, 10, -7, -110, -124, -90, -107, -3,
    -8, -8, -10, -11, 3, 8, 8, 10, 11, 12, -19, 19, -12, -17, -22, -23,
    -26, 17, 22, 23, 26], NUM_ANTENNAE);
  /* D_22A2C */
  G.TipDY = shorts([
    -10, -7, -5, -3, -2, 5, 10, -16, -17, -70, -70, -80, -80, -11, -9, -4,
    1, 8, -11, -9, -4, 1, 8, -21, -4, -4, -21, -13, -1, 11, 23, -13, -1,
    11, 23], NUM_ANTENNAE);
  /* D_22A72: the strip that shows each antenna tip blown off */
  G.BlastNames = [
    "Anten1blast", "Anten2blast", "Anten3blast", "Anten4blast",
    "Anten5blast", "Anten6blast", "Anten7blast", "AntenFR1blst",
    "AntenFL1blst", "AntenFR1blst", "AntenFL1blst", "AntenFR2blst",
    "AntenFL2blst", "AntenFL1blst", "AntenFL2blst", "AntenFL3blst",
    "AntenFL4blst", "AntenFL5blst", "AntenFR1blst", "AntenFR2blst",
    "AntenFR3blst", "AntenFR4blst", "AntenFR5blst", "AntenFR1blst",
    "AntenFL1blst", "AntenFR2blst", "AntenFL2blst", "BigAL1blast",
    "BigAL2blast", "BigAL3blast", "BigAL4blast", "BigAR1blast",
    "BigAR2blast", "BigAR3blast", "BigAR4blast"
  ];
  /* D_22AFE: the antenna brushes each action can draw, END after the last */
  G.ActionAntennae = [
    [0, 1, 2, 3, 4, 5, 6, END],				/* WALK_IN */
    [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
      END],						/* LOOK */
    [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, END],
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, END],	/* SHUFFLE_ */
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, END],
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, END],
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      END],						/* SHAKE_IT */
    [0, 1, 2, 3, 4, 5, 6, END],				/* SIDE_SHOT */
    [9, 10, 11, 12, END],				/* TURN_BACK */
    [0, 1, 2, 3, 4, 5, 6, END],				/* SIDE_PAUSE */
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, END],	/* FRONT_SHOT */
    [0, 1, 2, 3, 4, 5, 6, END],				/* WALK_OFF */
    [27, 28, 29, 30, 31, 32, 33, 34, END],		/* BE_BIG */
    [28, 32, END]					/* BIG_SHOT */
  ].map(r => shorts(r, 18));

  /* ---- own BSS arrays (vars.js defines the commons; only if absent) ---- */
  G.ScenerySP ??= new Array(NUM_SCENERY).fill(0);
  G.SceneryX ??= new Int32Array(NUM_SCENERY);
  G.SceneryY ??= new Int32Array(8);
  G.ShotLive ??= new Int16Array(5);
  G.ShotX ??= new Int16Array(5);
  G.ShotY ??= new Int16Array(5);
  G.ant_x ??= new Int16Array(8);
  G.ant_y ??= new Int16Array(8);
  G.ant_timer ??= new Int16Array(8);
  G.ant_state ??= new Int16Array(8);
  G.AntStrips ??= new Array(16).fill(0);
  G.AntennaWin ??= new Array(NUM_ANTENNAE).fill(0);
  G.AntennaTipWin ??= new Array(NUM_ANTENNAE).fill(0);
  G.AntennaAlive ??= new Int16Array(2);

  /*
   * The brush's cookie-cut mask: where bitmap.Planes[7] was, the engine
   * brush keeps it as bitmap.mask (port-move's picload.js / anims.js).
   */
  const bmask = info => info.bitmap.mask;

  /* c.lib's strcpy, strcat, strlen on core C strings (cbuf, JS strings);
     bytes past the end of the buffer are dropped */
  const strlen = p => jstr(p).length;
  function strcpy(dst, src) {
    const t = jstr(src);
    for (let i = 0; i <= t.length; i++)
      if (dst.off + i < dst.buf.length)
        dst.buf[dst.off + i] = i < t.length ? t.charCodeAt(i) & 0xFF : 0;
    return dst;
  }
  const strcat = (dst, src) => (strcpy(padd(dst, strlen(dst)), src), dst);

  /* measured time of one BigAntFrame on the original, whole tick incl. drawing,
     in frames (E.clock.spend); the loop showed 3.85 vblanks per frame (3-5), the rest
     being FlipAniDisplay's wait for the beam (view.c, port-gfx) */
  const BIGANT_FRAME_COST = 3.44;

  /*
   * $07934: the frame routine, once per frame from ViewRunStrip; returns
   * 1 to end the scene.  The first frame (game_state 0) finds everything
   * by name and sets the encounter up; then every frame: MoveBigAnt,
   * UpdateDrawList, CheckAntennae, DrawScenery, FirePistol, BigantMoveHand.
   */
  async function BigAntFrame(disp, x, y, hidden) {
    let i;

    E.clock.spend(BIGANT_FRAME_COST);	/* pacing (see header) */
    /* Command() acts on the draw list in CmdDLE: point it at ours */
    G.CmdDLE = disp;
    await C.ReadJoystick();		/* WJX, WJY for BigantMoveHand */
    if (!G.game_state) {
      /* first frame: look up everything ANAN provides by name */
      G.SaidEmpty = 0;
      G.AntWalkedAway = 0;
      G.HandBrush = await C.FindBrush("PistolHand.win");
      G.HandFlash = await C.FindBrush("PistolFlash.win");
      G.ShotStrip = await C.FindStrip("AntBlows");
      i = 0;
      while (G.AntStripNames[i]) {
        G.AntStrips[i] = await C.FindStrip(G.AntStripNames[i]);
        i++;
      }
      /* every antenna brush and its tip (0 only when memory ran out) */
      for (i = 0; i < NUM_ANTENNAE; i++) {
        if (!(G.AntennaWin[i] = await C.FindBrush(G.AntennaNames[i])))
          return 1;
        if (!(G.AntennaTipWin[i] = await C.FindBrush(G.AntennaTipNames[i])))
          return 1;
      }
      /* the backdrop strip, at the back of everything */
      await C.CommandObj(CM_DRAW, await C.FindStrip("Bak"), 0, 0, 0, PRI_BACK);
      if (G.DreamState === NIGHTMARE) {
        /* the narrator, then the text window slides away; DoThought ran
           frames of its own, so clear the list and restart the backdrop */
        await C.DoThought(disp, cstr("This can't be. I must be dreaming..."));
        await C.SlideTWin(disp, 1);
        G.CmdDLE = disp;
        await C.Command(CM_CLEAR, 0, 0);
        await C.CommandObj(CM_DRAW, await C.FindStrip("Bak"), 0, 0, 0, PRI_BACK);
      }
      /* each piece's hot spot minus the brush's grab offset: top left */
      for (i = 0; i < NUM_SCENERY; i++)
        if (G.ScenerySP[i]) {
          /* a missing piece has Info 0: read through it (see header) */
          const info = await C.BrushInfo(G.ScenerySP[i]);
          G.SceneryX[i] = G.SceneryXs[i][G.AntSite] - info.grabx;
          G.SceneryY[i] = G.SceneryYs[i][G.AntSite] - info.graby;
        }
      /* a random script for later; 108 frames walking in from the right */
      G.AntScript = await C.rng(NUM_SCRIPTS);
      G.AntScriptPos = 0;
      G.AntAction = WALK_IN;
      G.ant_x[0] = START_X;
      G.ant_y[0] = G.AntGroundY[G.AntSite] - ANT_HEIGHT;
      G.ant_timer[0] = 108;
      G.AntActionLen = 108;
      G.AntPriority = PRI_ANT;
      G.ant_state[0] = PASSING;
      if (!G.AntVariant)
        G.AntVariant = await C.rng(2) + 1;
      /* (unused: BigAntGame clears AntStartBig) start with the charge */
      if (G.AntStartBig === 1) {
        G.SaidEmpty = 0;
        G.AntAction = BE_BIG;
        G.ant_x[0] = 0;
        G.ant_y[0] = 0;
        G.AntActionLen = 30;
        G.AntPriority = PRI_BIG_ANT;
      }
      G.AntDLE = await C.FindDLE(G.CmdDLE.HeadDLE, G.AntStrips[G.AntAction], 0);
      /* pistol hand centred and still, no bullets, both antennae */
      G.HandX = HAND_X;
      G.HandY = HAND_Y;
      G.HandDX = 0;
      G.HandDY = 0;
      for (i = 0; i < NUM_SHOTS; i++)
        G.ShotLive[i] = 0;
      G.AntennaAlive[1] = 1;
      G.AntennaAlive[0] = 1;
      G.ShotsFired = 0;
      G.ant_done = 0;
      G.game_state = 1;
      /* the footsteps loop for the whole scene, starting silent */
      await C.PlaySample(G.BigAntSound, G.AntSoundPer, G.AntSoundLen, ANT_CHANNEL, 0);
      G.AntVolume = 0;
      G.FirePressed = 0;	/* forget a press made before the scene */
    }
    /* stop last frame's gunshots repeating; the ant's volume (was *AUD2VOL) */
    await C.ReleaseChannels();
    E.audio.set(ANT_CHANNEL, {vol: G.AntVolume});
    await MoveBigAnt();
    /* from the charge on, "For" is in the draw list under the big ant */
    if (G.AntAction >= BE_BIG)
      await C.CommandObj(CM_DRAW, await C.FindStrip("For"), 0, 0, 0, PRI_FORE);
    /* MovE draws every running strip and brush into OffBitMap */
    await C.UpdateDrawList(disp.HeadDLE, x, y, hidden);
    G.CmdDLE = disp;
    await CheckAntennae(disp, x, y, hidden);
    /* the small ant is behind the scenery: blit the pieces over it */
    if (G.AntAction < BE_BIG) {
      await C.Command(CM_UNDRAW, await C.FindStrip("For"), 0);
      await DrawScenery();
    }
    /* the hand and its flash go on top of everything */
    await FirePistol(disp);
    await BigantMoveHand();
    /* MoveBigAnt decided the outcome: stop the sounds, end the scene */
    if (G.ant_done) {
      await C.StopAllSound();
      if (G.DreamState === NIGHTMARE) {
        G.CmdDLE = disp;
        await C.Command(CM_UNDRAW, G.AntStrips[G.AntAction], 0);
        await C.DoThought(disp, cstr("I had to stop eating so late. What a nightmare..."));
        await C.SlideTWin(disp, 1);
      }
      return 1;
    }
    return 0;
  }

  /*
   * $07DCA: the ant's mind, once a frame.  ant_timer[0] counts down the
   * current action; when it runs out the strip is stopped, the distance it
   * walked is banked in ant_x[0], and the next action is chosen from
   * ant_state[0] (PASSING, TURNING, SCRIPTED, LEAVING, DEAD; see bigant.c).
   * Both antennae gone: DEAD at once, with the dying strip for its pose.
   */
  async function MoveBigAnt() {
    /* the first shot while it passes: turn to face the player */
    if (!G.ant_state[0] && G.ShotsFired) {
      await C.Command(CM_UNDRAW, G.AntStrips[G.AntAction], 0);
      G.ant_x[0] -= cdiv(G.AntActionLen - G.ant_timer[0], WALK_FRAMES) * WALK_STEP;
      G.AntAction = TURN_TO_FRONT;
      G.ant_timer[0] = 8;
      G.AntActionLen = 8;
      G.ant_state[0] = TURNING;
    }
    /* the footsteps: louder walking in (to 48), quieter leaving */
    switch (G.AntAction) {
    case WALK_IN:
      if (G.AntVolume < 48)
        G.AntVolume++;
      break;
    case WALK_OFF:
      if (G.AntVolume)
        G.AntVolume -= G.ant_timer[0] & 1;
      break;
    }
    G.ant_timer[0]--;
    next: if (!G.ant_timer[0]) {
      /* the action is over: stop its strip and bank its movement */
      await C.Command(CM_UNDRAW, G.AntStrips[G.AntAction], 0);
      switch (G.AntAction) {
      case WALK_IN:
      case WALK_OFF:
        G.ant_x[0] -= cdiv(G.AntActionLen, WALK_FRAMES) * WALK_STEP;
        break;
      case SHUFFLE_RIGHT:
        G.ant_x[0] += G.AntActionLen * SHUFFLE_STEP;
        break;
      case SHUFFLE_LEFT:
        G.ant_x[0] -= G.AntActionLen * SHUFFLE_STEP;
        break;
      }
      /* choose the next action */
      if (G.ant_state[0] <= TURNING)
        switch (G.AntAction) {
        case WALK_IN:
          G.AntAction = LOOK;
          G.AntActionLen = 24;
          break;
        case LOOK:
          if (G.AntVariant === 2) {
            G.AntAction = TURN_TO_FRONT;
            G.AntActionLen = 8;
          } else {
            G.AntAction = WALK_OFF;
            G.AntActionLen = 100;
            G.ant_state[0] = LEAVING;
            G.ant_timer[0] = G.AntActionLen;	/* goto next */
            break next;
          }
          break;
        case TURN_TO_FRONT:
          /* shuffle back to the middle; SCRIPTED when it ends */
          G.AntActionLen = cdiv(G.ant_x[0], SHUFFLE_STEP);
          G.AntAction = SHUFFLE_LEFT;
          if (!G.AntActionLen) {
            G.AntAction = SHUFFLE_PAUSE;
            G.AntActionLen = 4;
          }
          if (G.AntActionLen < 0) {
            G.AntAction = SHUFFLE_RIGHT;
            G.AntActionLen = -G.AntActionLen;
          }
          G.AntActionLen++;
          break;
        case SHUFFLE_LEFT:
        case SHUFFLE_RIGHT:
        case SHUFFLE_PAUSE:
          G.ant_state[0] = SCRIPTED;
          break;
        }
      if (G.ant_state[0] === LEAVING)
        switch (G.AntAction) {
        case TURN_BACK:
          G.AntAction = WALK_OFF;
          G.AntActionLen = 100;
          break;
        case WALK_OFF:
          /* Range(1000) > 300: 699 in 1000; always in the nightmare */
          if (G.ShotsFired && (await C.Range(1000) > 300 ||
              G.DreamState === NIGHTMARE)) {
            /* the charge: the big ant covers the screen */
            G.text_top = NO_TEXT;
            await C.Command(CM_UNDRAW, G.AntStrips[G.AntAction], 0);
            G.ShotsFired = 0;
            G.AntPriority = PRI_BIG_ANT;
            G.AntAction = BE_BIG;
            G.ant_x[0] = 0;
            G.ant_y[0] = 0;
            G.AntActionLen = 30;
            G.AntVolume = MAX_VOLUME;
            break;
          }
          G.Success = 1;
          G.AntWalkedAway = 1;		/* it walked away */
          G.ant_done = 1;
          break;
        case BE_BIG:
          G.Success = 0;
          G.ant_done = 1;
          break;
        }
      /* facing the player: the next (action, frames) pair of the script */
      if (G.ant_state[0] === SCRIPTED) {
        G.AntAction = G.AntScripts[G.AntScript][G.AntScriptPos];
        G.AntScriptPos++;
        G.AntActionLen = G.AntScripts[G.AntScript][G.AntScriptPos];
        G.AntScriptPos++;
        if (G.AntScripts[G.AntScript][G.AntScriptPos] === END) {
          G.AntScript = await C.rng(NUM_SCRIPTS);
          G.AntScriptPos = 0;
        }
        const patience = G.AntPatience;	/* AntPatience-- == 0 */
        G.AntPatience = s16(patience - 1);
        if (patience === 0) {
          switch (G.AntAction) {
          case WALK_IN:
          case LOOK:
            G.AntAction = WALK_OFF;
            G.AntActionLen = 100;
            break;
          default:
            G.AntAction = TURN_BACK;
            G.AntActionLen = 4;
            break;
          }
          G.ant_state[0] = LEAVING;
        }
      }
      if (G.ant_state[0] === DEAD) {
        G.Success = 1;
        G.ant_done = 1;
      }
      /* next: the new action runs for AntActionLen frames */
      G.ant_timer[0] = G.AntActionLen;
    }
    if (!(G.AntennaAlive[0] | G.AntennaAlive[1]) && G.ant_state[0] !== DEAD) {
      /* both antennae gone: die in the pose it was in */
      await C.Quiet(ANT_CHANNEL);
      G.AntActionLen -= G.ant_timer[0];
      G.ant_state[0] = DEAD;
      await C.Command(CM_UNDRAW, G.AntStrips[G.AntAction], 0);
      switch (G.AntAction) {
      case WALK_IN:
      case WALK_OFF:
        G.AntAction = SIDE_SHOT;
        G.ant_timer[0] = 50;
        G.ant_x[0] -= cdiv(G.AntActionLen, WALK_FRAMES) * WALK_STEP;
        break;
      case SHUFFLE_RIGHT:
        G.AntAction = FRONT_SHOT;
        G.ant_timer[0] = 50;
        G.ant_x[0] += G.AntActionLen * SHUFFLE_STEP;
        break;
      case SHUFFLE_LEFT:
        G.AntAction = FRONT_SHOT;
        G.ant_timer[0] = 50;
        G.ant_x[0] -= G.AntActionLen * SHUFFLE_STEP;
        break;
      case SHUFFLE_PAUSE:
      case SHAKE_IT:
        G.AntAction = FRONT_SHOT;
        G.ant_timer[0] = 50;
        break;
      case BE_BIG:
        G.AntAction = BIG_SHOT;
        G.ant_timer[0] = 20;
        break;
      default:
        G.AntAction = SIDE_SHOT;
        G.ant_timer[0] = 50;
        break;
      }
    }
    /* (re)start the action's strip; a running one is only moved */
    await C.CommandObj(CM_DRAW, G.AntStrips[G.AntAction], 0, G.ant_x[0], G.ant_y[0],
      G.AntPriority);
  }

  /*
   * $0823A: the shooting gallery.  For each antenna brush the action can
   * show, find where it was drawn this frame; if that antenna is alive,
   * blit its tip and blow it off when a bullet lies in the tip's rectangle.
   * Anten4.win (frame 3) counts as antenna 1 while that is there, then 0.
   */
  async function CheckAntennae(disp, x, y, hidden) {
    let frame, n, k;
    let tip_x, tip_y;
    let tip;

    n = 0;
    while ((frame = G.ActionAntennae[G.AntAction][n]) !== END) {
      n++;
      /* where was it drawn this frame?  HitX, HitY stay 0 if not */
      G.HitBrush = G.AntennaWin[frame];
      G.HitY = 0;
      G.HitX = 0;
      BigantFindBrush(disp, x, y, hidden);
      /* Anten4.win: whichever antenna is still there */
      if (frame === 3) {
        G.HitAntenna = 0;
        if (G.AntennaAlive[1])
          G.HitAntenna = 1;
      }
      /* drawn, and that antenna not yet shot off: draw its tip */
      if (G.HitX && G.HitY && G.AntennaAlive[G.HitAntenna & 1]) {
        tip = G.AntennaTipWin[frame];
        tip_x = s16(G.TipDX[frame] + G.HitX);
        tip_y = s16(G.TipDY[frame] + G.HitY);
        tip_x = s16(tip_x - tip.Info.grabx);
        tip_y = s16(tip_y - tip.Info.graby);
        await C.BlitDraw(tip.Info.bitmap, 0, 0, G.OffBitMap,
          tip_x, tip_y, 99, 99, COOKIE_MINTERM,
          SRCDST_SAME, bmask(tip.Info), 0);
        /* a live bullet inside the tip's rectangle blows it off */
        for (k = 0; k < NUM_SHOTS; k++)
          if (G.ShotLive[k] && G.ShotX[k] >= tip_x &&
              G.ShotX[k] < tip_x +
              (tip.Info.bitmap.BytesPerRow << 3) &&
              G.ShotY[k] >= tip_y &&
              G.ShotY[k] < tip_y + tip.Info.bitmap.Rows) {
            await C.CommandObj(CM_DRAW,
              await C.FindStrip(G.BlastNames[frame]),
              G.HitAntenna, tip_x, tip_y, PRI_ANT);
            G.AntennaAlive[G.HitAntenna & 1] = 0;
          }
      }
    }
  }

  /*
   * $0843E: blit the site's scenery pieces over the small ant (none in
   * the nightmare).  300 x 200 is an upper bound; BlitDraw cuts it.
   */
  async function DrawScenery() {
    let i;

    if (G.DreamState === NIGHTMARE)
      return;
    for (i = 0; i < NUM_SCENERY; i++)
      if (G.ScenerySP[i]) {
        const info = await C.BrushInfo(G.ScenerySP[i]);	/* see header */
        await C.BlitDraw(info.bitmap, 0, 0, G.OffBitMap,
          G.SceneryX[i], G.SceneryY[i], 300, 200,
          COOKIE_MINTERM, SRCDST_SAME,
          bmask(info), 0);
      }
  }

  /*
   * $084E4: move the pistol hand (momentum, soft box) and draw it with
   * its hot spot at HandX, HandY.  Called last: in front of everything.
   */
  async function BigantMoveHand() {
    /* pushed: accelerate inside the box, brake at its edge */
    if (G.WJX > 0) {
      if (G.HandX < HAND_RIGHT)
        G.HandDX += HAND_ACCEL;
      else
        G.HandDX -= cdiv(G.HandDX, 4) + 1;
    }
    if (G.WJX < 0) {
      if (G.HandX > HAND_LEFT)
        G.HandDX -= HAND_ACCEL;
      else
        G.HandDX -= cdiv(G.HandDX, 4) - 1;
    }
    if (G.WJY > 0) {
      if (G.HandY < HAND_BOTTOM)
        G.HandDY += HAND_ACCEL;
      else
        G.HandDY -= cdiv(G.HandDY, 4) + 1;
    }
    if (G.WJY < 0) {
      if (G.HandY > HAND_TOP)
        G.HandDY -= HAND_ACCEL;
      else
        G.HandDY -= cdiv(G.HandDY, 4) - 1;
    }
    /* released: brake towards 0 */
    if (!G.WJX) {
      if (G.HandDX > 0)
        G.HandDX -= cdiv(G.HandDX, 4) + 1;
      if (G.HandDX < 0)
        G.HandDX -= cdiv(G.HandDX, 4) - 1;
    }
    if (!G.WJY) {
      if (G.HandDY > 0)
        G.HandDY -= cdiv(G.HandDY, 4) + 1;
      if (G.HandDY < 0)
        G.HandDY -= cdiv(G.HandDY, 4) - 1;
    }
    /* top speed, then move and draw */
    if (G.HandDX < -HAND_SPEED)
      G.HandDX = -HAND_SPEED;
    if (G.HandDX > HAND_SPEED)
      G.HandDX = HAND_SPEED;
    if (G.HandDY < -HAND_SPEED)
      G.HandDY = -HAND_SPEED;
    if (G.HandDY > HAND_SPEED)
      G.HandDY = HAND_SPEED;
    G.HandX = s16(G.HandX + G.HandDX);
    G.HandY = s16(G.HandY + G.HandDY);
    await C.BlitDraw(G.HandBrush.Info.bitmap, 0, 0, G.OffBitMap,
      G.HandX - G.HandBrush.Info.grabx,
      G.HandY - G.HandBrush.Info.graby, 200, 200, COOKIE_MINTERM,
      SRCDST_SAME, bmask(G.HandBrush.Info), 0);
  }

  /*
   * $086A0: the fire button.  Bullets live one frame.  A press with rounds
   * left flashes the muzzle, places a bullet 27 left of and 58 above the
   * hot spot, starts its impact strip and plays the shot on channels 0
   * and 1.  Empty: the player says so once (not in the nightmare); the
   * frame after the last round, AntPatience becomes 1.
   */
  async function FirePistol(disp) {
    let i;
    let msg;

    /* last frame's bullets have been tested: clear them */
    for (i = 0; i < NUM_SHOTS; i++)
      if (G.ShotLive[i])
        G.ShotLive[i] = 0;
    /* out of rounds: make the ant lose patience (once) */
    if (G.ShotsFired === G.ammo) {
      G.ShotsFired = s16(G.ShotsFired + 1);
      G.AntPatience = 1;
    }
    if (G.FirePressed) {
      G.FirePressed = 0;
      await C.rng(1);			/* stirs the random numbers */
      if (G.ShotsFired < G.ammo) {
        for (i = 0; i < NUM_SHOTS; i++)
          if (!G.ShotLive[i]) {
            await C.Command(CM_UNDRAW, G.ShotStrip, i);
                await C.BlitDraw(G.HandFlash.Info.bitmap, 0, 0,
              G.OffBitMap,
              G.HandX - G.HandFlash.Info.grabx - 13,
              G.HandY - G.HandFlash.Info.graby - 6,
              200, 200, COOKIE_MINTERM, SRCDST_SAME,
              bmask(G.HandFlash.Info), 0);
            G.ShotX[i] = G.HandX - 27;
            G.ShotY[i] = G.HandY - 58;
            await C.CommandObj(CM_DRAW, G.ShotStrip, i,
              G.ShotX[i], G.ShotY[i], PRI_SHOT);
            G.ShotLive[i] = 1;
            G.ShotsFired = s16(G.ShotsFired + 1);
            await C.StartSample(G.GunSound, G.GunSoundPer, G.GunSoundLen,
              0, MAX_VOLUME);
            await C.StartSample(G.GunSound, G.GunSoundPer, G.GunSoundLen,
              1, MAX_VOLUME);
            break;
          }
      } else if (!G.SaidEmpty && G.DreamState !== NIGHTMARE) {
        /* the empty-gun remark, worse news during the charge */
        G.SaidEmpty = 1;
        if (G.AntAction === BE_BIG)
          msg = "My gun went dry. This time there was no escape.";
        else
          msg = "My gun clicked on an empty chamber. If the ant came at me now, I was creature bait. I decided to re-load my pistol... just in case.";
        await BothPrint(msg);
      }
    }
  }

  /*
   * $0895E: load the scene: the backdrop's MovE file (name), ANAN from
   * Desert3:BIGANT, the site's scenery brushes "<site>SP1.win".."SP7.win"
   * and the two sounds.  Returns 1 when all of it is there.
   */
  async function LoadBigAnt(name) {
    let i, digit;
    const path = cbuf(20);

    await C.set_back_disk(G.CurrBackGround);
    if (await C.LoadMovE(name)) {
      await C.ReadyObjects();
      if (G.DreamState === NIGHTMARE)
        await C.LoadTWin();
      await C.OpenNewDos("Desert3:BIGANT");
      if (await C.LoadMovE("ANAN")) {
        /* "<site>SPx.win" with x replaced by 1..7 (5 from the end) */
        strcpy(path, G.SiteNames[G.AntSite]);
        strcat(path, "SPx.win");
        digit = strlen(path) - 5;		/* the x */
        for (i = 0; i < NUM_SCENERY; i++) {
          path.buf[path.off + digit] = i + 0x31;	/* path[digit] = i + '1' */
          G.ScenerySP[i] = await C.FindBrush(path);
          G.SceneryY[i] = 0;
          G.SceneryX[i] = 0;
        }
        if ((G.BigAntSound = await C.ReadIFFSample("Desert3:sfx/ants", gref('AntSoundPer'),
              gref('AntSoundLen'))) &&
            (G.GunSound = await C.ReadIFFSample("Desert3:sfx/gunshot", gref('GunSoundPer'),
              gref('GunSoundLen'))))
          return 1;
      }
    }
    return 0;
  }

  /*
   * $08AB4: frees the two sounds; a kill costs two rounds when the player
   * has more than 6.
   */
  async function FreeBigAnt() {
    /* FreeMem(BigAntSound), FreeMem(GunSound): assets, nothing to free */
    if (G.ammo > 6 && G.Success && !G.AntWalkedAway)
      G.ammo -= 2;
  }

  /*
   * $08AF0: look for HitBrush in a draw list and its strips' lists, depth
   * first; when found set HitAntenna (its incarnation) and HitX/HitY (its
   * hot spot when last drawn) and return 1.  x, y, hidden are only passed
   * down.  @sync
   */
  function BigantFindBrush(dle, x, y, hidden) {
    let found;

    found = 0;
    while (dle && !found) {
      if (dle.Object.Flags & OBF_BRUSH) {
        if (dle.Object === G.HitBrush) {
          G.HitAntenna = s16(dle.Incarnation);
          G.HitX = s16(dle.Object.Info.grabx + dle.DrwX);
          G.HitY = s16(dle.Object.Info.graby + dle.DrwY);
          found = 1;
        }
      } else
        found |= BigantFindBrush(dle.HeadDLE, s32(dle.PosX + x),
          s32(dle.PosY + y), (hidden || (dle.Object.Flags & OBF_HIDE)) ? 1 : 0);
      dle = dle.Next;
    }
    return found;
  }

  /*
   * $08BA6: print msg in the text window of both buffers (pen 8), full
   * width: print, swap, print again.  text_top just fits the paragraph.
   */
  async function BothPrint(msg) {
    G.text_width = 310;
    G.text_top = 197 - await C.ParaHeight(msg);
    await C.ScreenPrint(msg, 8);
    await C.FlipAniDisplay();
    await C.ScreenPrint(msg, 8);
    G.text_width = 280;
  }

  /* D_22CF6: the file prefix of each site's scenery */
  G.SiteNames = [
    "Arsenal", "CenEast", "CenNorth", "CenSouth", "CenWest", "Cone",
    "Const", "Drivein", "Farm", "GenDes", "Mine", "OrePlant", "PumpSta",
    "Quarry", "Tunnel"
  ];

  /* D_22D32: the site of each location (locdata.c's places) */
  G.LocSite = Int8Array.from([
    MINE, MINE, MINE, MINE, MINE,		/* Mine 1-5 */
    FARM, FARM, FARM,				/* the farms and the dairy */
    GEN_DES, GEN_DES, GEN_DES,			/* Creature Caves A-C */
    ORE_PLANT,
    PUMP_STA, PUMP_STA, PUMP_STA,
    TUNNEL,					/* Mine Tunnel */
    CONE, CONE, CONE,
    QUARRY,
    GEN_DES,					/* Hilbers Field */
    ARSENAL,					/* National Guard Armory */
    GEN_DES, GEN_DES,				/* Fortune Teller, Home Base */
    CONST,					/* Godfrey's Hot Springs */
    GEN_DES, GEN_DES, GEN_DES, GEN_DES,		/* University .. Pub */
    GEN_DES, GEN_DES, GEN_DES, GEN_DES,		/* Hospital .. Star */
    GEN_DES,					/* Mayor's Office */
    CEN_NORTH,					/* Main Street */
    CEN_SOUTH, CEN_WEST, CEN_EAST,
    DRIVE_IN,					/* Beverly's Drive-In */
    0
  ]);

  /*
   * $08C5C: the encounter: pick the site, load, run BigAntFrame frame by
   * frame, free.  Called by locmenu.c (BIGANTGAME) and sleep.c's
   * nightmare (which sets BackName and DreamState first).
   */
  async function BigAntGame() {
    G.AntSite = G.LocSite[G.CurrMapLoc];
    G.AntStartBig = 0;
    G.AntVariant = 1;
    G.game_state = 0;
    G.Success = 0;
    if (!await LoadBigAnt(G.BackName))
      return;
    /* no starting strip: BigAntFrame starts everything itself */
    /* measured whole-frame cost: no per-draw charge meanwhile (see header) */
    const charging = E.gfx.charging;
    E.gfx.charging = false;
    try {
      await C.ViewRunStrip(0, BigAntFrame);
    } finally {
      E.gfx.charging = charging;
    }
    await C.Quiet(ANT_CHANNEL);
    G.text_top = NO_TEXT;
    await C.FreeAllBrushes();
    await FreeBigAnt();
  }

  return {
    BigAntFrame, MoveBigAnt, CheckAntennae, DrawScenery, BigantMoveHand,
    FirePistol, LoadBigAnt, FreeBigAnt, BigantFindBrush, BothPrint, BigAntGame,
  };
});
