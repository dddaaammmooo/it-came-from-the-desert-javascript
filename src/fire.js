import { C, E, G, cdiv, defineUnit, gref, s16 } from "../runtime/core.js";
/*
 * src/fire.js - port of src/c/fire.c, the fire game (CODE $0B508-$0BEDA).
 *
 * A building burns; the player steers a hand with the joystick and throws
 * water at eight fire sites (FireX/FireY, sizes 1..5, strips FireA..FireE).
 * Won when every fire is out, lost when the burning sizes add up to
 * FIRE_LIMIT.  FireGame (JT_042, locmenu.c's FIREGAME) loads the scene and
 * hands FireTick to ViewRunStrip; result in G.Success.
 *
 * Owns DATA D_230FA-D_2314D (FireNames, FireX, FireY, FireMax, FireDelay,
 * set below at load) and BSS D_29E6E-D_29EC5 (commons, defined by vars.js).
 * Shares HandBrush, HandFlash, HandX/Y, HandDX/DY, ShotLive/X/Y,
 * ShotsFired and ant_done with bigant.js.
 *
 * Context: FireTick is the ViewRunStrip callback (PEA in the original); it
 * is async and runs in the main program's frame loop, never at interrupt
 * time.  No function here is @sync (all of them draw or call out).
 *
 * Engine v2 (ENGINE.md): all drawing goes through MovE (Command,
 * CommandObj, UpdateDrawList) and the sound through the sfx C functions,
 * as in the original; this unit drove no hardware itself.
 * - Pacing: FireTick charges FIRE_FRAME_COST frames of 68000 time per call
 *   (E.clock.spend), measured on the original
 *   (timing agent's pacing spec).
 *   The cost is the whole measured frame (logic and drawing), so E.gfx's
 *   per-draw charge (MovE/BlitDraw included) is switched off while the
 *   ViewRunStrip loop runs (E.gfx.charging = false, restored after).
 * - FreeFire: FreeMem gave the chip-memory sample back; samples are engine
 *   assets now, so there is nothing to free.
 *
 * Low memory: ThrowWater reads splash->CurrLine without testing splash;
 * with no DLE the 68000 read the word at $2A; the port reads
 * NULL_DLE_CURRLINE.
 *
 * Not ported faithfully:
 * - &FireSamplePer, &FireSampleSize are passed with gref() (CONTRACT out-parameters).
 * - FireGame falls off its end in C; here it returns undefined.
 */
defineUnit('fire', () => {
  /* MovE command numbers (MOVE.H) */
  const CM_DRAW = 1, CM_UNDRAW = 2, CM_PALETTE = 12, CM_CYCLEON = 20,
    CM_CYCLEOFF = 21;

  /* game_state while the fire game runs */
  const FS_INIT = 0, FS_INTRO = 1, FS_PLAY = 2;

  const NUM_SITES = 8, MAX_SIZE = 5, FIRE_LIMIT = 20, MAX_SHOTS = 5,
    SPREAD_TRIES = 10;
  const INTRO_FRAMES = 40, END_FRAMES = 40;

  /* draw depths */
  const DEPTH_MAIN = 4, DEPTH_PRELUDE = 6, DEPTH_FIRE = 10, DEPTH_WATER = 20,
    DEPTH_HAND = 30;

  /* the hand */
  const HAND_START_X = 160, HAND_START_Y = 180, HAND_LEFT = 40,
    HAND_RIGHT = 300, HAND_TOP = 165, HAND_BOTTOM = 240, HAND_ACCEL = 2,
    HAND_MAXSPEED = 8;

  /* reach of a splash, relative to the fire */
  const HIT_HALFWIDTH = 8, HIT_REACH_MIN = 56, HIT_REACH_MAX = 72;

  const FIRE_CHANNEL = 0, FIRE_VOLUME = 64;

  /* ---- DATA D_230FA-D_2314D ---- */
  G.FireNames = ["", "FireA", "FireB", "FireC", "FireD", "FireE"];
  G.FireX = Int16Array.from([130, 265, 70, 270, 100, 90, 170, 200]);
  G.FireY = Int16Array.from([135, 120, 160, 170, 160, 150, 175, 165]);
  G.FireMax = Int16Array.from([5, 2, 4, 3, 2, 1, 3, 4]);
  G.FireDelay = Int16Array.from([80, 70, 60, 50, 30, 10]);

  /* ---- BSS arrays (vars.js defines the commons; only fill in if absent) ---- */
  G.FireStrips ??= new Array(MAX_SIZE + 1).fill(0);
  G.FireAlive ??= new Int16Array(NUM_SITES);
  G.FireSize ??= new Int16Array(NUM_SITES);
  G.FireTimer ??= new Int16Array(NUM_SITES);

  /* dle->CurrLine (+$2A); through a null DLE, low memory (see header) */
  const NULL_DLE_CURRLINE = 0;
  const curr = dle => dle ? dle.CurrLine : NULL_DLE_CURRLINE;

  /* measured time of one FireTick on the original, whole tick incl. drawing,
     in frames (E.clock.spend); the loop showed 3.3 vblanks per frame (2-5), the rest
     being FlipAniDisplay's wait for the beam (view.c, port-gfx) */
  const FIRE_FRAME_COST = 3.0;

  /*
   * $0B528: the ViewRunStrip callback, once per frame; nonzero ends it.
   * FS_INIT sets up, FS_INTRO waits for the prelude (sharing SpreadTimer
   * with UpdateFires, see fire.c), FS_PLAY just runs the common part.
   */
  async function FireTick(dle, posX, posY, hide) {
    let i;

    E.clock.spend(FIRE_FRAME_COST);	/* pacing (see header) */
    /* the root entry is the "current strip" for Command()/CommandObj() */
    G.CmdDLE = dle;
    switch (G.game_state) {
    case FS_INIT:
      G.HandBrush = 0;			/* no hand during the prelude */
      for (i = 1; i <= MAX_SIZE; i++)
        G.FireStrips[i] = await C.FindStrip(G.FireNames[i]);
      for (i = 0; i < NUM_SITES; i++) {
        G.FireAlive[i] = 0;
        G.FireSize[i] = 0;
        G.FireTimer[i] = G.FireDelay[0];
      }
      /* the building and, in front of it, the prelude */
      await C.CommandObj(CM_DRAW, await C.FindStrip("Main"), 0, 0, 0, DEPTH_MAIN);
      await C.CommandObj(CM_DRAW, await C.FindStrip("PunkPrelude"), 0, 0, 0, DEPTH_PRELUDE);
      G.HandX = HAND_START_X;
      G.HandY = HAND_START_Y;
      G.HandDX = 0;
      G.HandDY = 0;
      for (i = 0; i < MAX_SHOTS; i++)
        G.ShotLive[i] = 0;
      /* one blaze of full size at site 0 */
      G.FireAlive[0] = 1;
      G.FireSize[0] = MAX_SIZE;
      G.ShotsFired = 0;
      G.ant_done = 0;
      G.EndDelay = END_FRAMES;
      G.SpreadTimer = INTRO_FRAMES;	/* doubles as the prelude timer */
      G.game_state = FS_INTRO;
      G.Success = 1;
      break;
    case FS_INTRO:
      if (G.SpreadTimer-- === 0) {
        await C.Command(CM_UNDRAW, await C.FindStrip("PunkPrelude"), 0);
        /* the flame palette, cycling */
        await C.Command(CM_PALETTE, await C.FindBrush("cyclepal.win"), 0);
        await C.Command(CM_CYCLEON, 0, 0);
        /* show the blaze lit at site 0 */
        await C.CommandObj(CM_DRAW, G.FireStrips[G.FireSize[0]], 0, G.FireX[0], G.FireY[0], DEPTH_FIRE);
        G.SpreadTimer = INTRO_FRAMES;
        /* the hand appears */
        G.HandBrush = await C.FindBrush("Gunhanda.win");
        G.HandFlash = await C.FindStrip("Water");
        /* the crackle; Paula loops it until Quiet() */
        await C.PlaySample(G.FireSample, G.FireSamplePer, G.FireSampleSize, FIRE_CHANNEL, FIRE_VOLUME);
        G.game_state = FS_PLAY;
      }
      break;
    }
    /* the per-frame game, in every state */
    await C.ReadJoystick();
    if (G.HandBrush) {
      await FireMoveHand();
      await ThrowWater();
    }
    await UpdateFires();
    await C.ReleaseChannels();
    /* MovE runs every strip one frame and draws; CmdDLE is set again */
    await C.UpdateDrawList(dle.HeadDLE, posX, posY, hide);
    G.CmdDLE = dle;
    /* game decided: stop the flicker and the sound, count down */
    if (G.ant_done) {
      await C.Command(CM_CYCLEOFF);
      await C.Quiet(FIRE_CHANNEL);
      if (G.EndDelay-- === 0)
        return 1;
    }
    return 0;
  }

  /*
   * $0B7B2: spread and grow the fires, decide the game.  Every 4..19
   * frames, 1 in 4, a size-1 fire breaks out at the first free of 10
   * random sites.  Sets FireTotal, ant_done and (on a loss) Success.
   */
  async function UpdateFires() {
    let site, tr;

    if (G.SpreadTimer-- === 0) {
      G.SpreadTimer = await C.rng(16) + 4;		/* next try in 4..19 frames */
      if (!G.ant_done && !await C.rng(4)) {		/* 1 chance in 4 */
        for (tr = 0; tr < SPREAD_TRIES; tr++) {
          site = await C.rng(NUM_SITES);
          if (!G.FireAlive[site]) {
            G.FireAlive[site] = 1;
            G.FireSize[site] = 1;
            /* the site number is the incarnation */
            await C.CommandObj(CM_DRAW, G.FireStrips[1], site, G.FireX[site], G.FireY[site], DEPTH_FIRE);
            break;
          }
        }
      }
    }
    /* add up the burning sizes; won unless some site still burns */
    G.FireTotal = 0;
    G.ant_done = 1;
    for (site = 0; site < NUM_SITES; site++) {
      if (G.FireAlive[site]) {
        G.FireTotal += G.FireSize[site];
        G.ant_done = 0;
        /* time to grow: swap the strip for the next size up */
        if (G.FireTimer[site]-- === 0) {
          await C.Command(CM_UNDRAW, G.FireStrips[G.FireSize[site]], site);
          if (G.FireSize[site] < G.FireMax[site])
            G.FireSize[site]++;
          await C.CommandObj(CM_DRAW, G.FireStrips[G.FireSize[site]], site, G.FireX[site], G.FireY[site], DEPTH_FIRE);
          G.FireTimer[site] = G.FireDelay[G.FireSize[site]];
        }
      }
    }
    /* too much fire: the player has lost */
    if (G.FireTotal >= FIRE_LIMIT) {
      G.ant_done = 1;
      G.Success = 0;
    }
  }

  /*
   * $0B97C: steer the hand (with momentum) and draw it.  Held stick:
   * accelerate by HAND_ACCEL; at an edge or centred: speed decays by
   * |d|/4 + 1 towards 0 (C division truncates).  Speed capped at 8.
   */
  async function FireMoveHand() {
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
    /* stick centred: slow to a stop */
    if (G.WJX === 0) {
      if (G.HandDX > 0)
        G.HandDX -= cdiv(G.HandDX, 4) + 1;
      if (G.HandDX < 0)
        G.HandDX -= cdiv(G.HandDX, 4) - 1;
    }
    if (G.WJY === 0) {
      if (G.HandDY > 0)
        G.HandDY -= cdiv(G.HandDY, 4) + 1;
      if (G.HandDY < 0)
        G.HandDY -= cdiv(G.HandDY, 4) - 1;
    }
    /* top speed */
    if (G.HandDX < -HAND_MAXSPEED)
      G.HandDX = -HAND_MAXSPEED;
    if (G.HandDX > HAND_MAXSPEED)
      G.HandDX = HAND_MAXSPEED;
    if (G.HandDY < -HAND_MAXSPEED)
      G.HandDY = -HAND_MAXSPEED;
    if (G.HandDY > HAND_MAXSPEED)
      G.HandDY = HAND_MAXSPEED;
    /* move; CM_DRAW of an object already on the list just moves it */
    G.HandX = s16(G.HandX + G.HandDX);
    G.HandY = s16(G.HandY + G.HandDY);
    await C.CommandObj(CM_DRAW, G.HandBrush, 0, G.HandX, G.HandY, DEPTH_HAND);
  }

  /*
   * $0BADE: land the splashes and throw new ones.  A splash whose "Water"
   * strip has played out shrinks every burning fire within reach of the
   * point it was thrown from.  Fire held: a new splash each frame in the
   * first free slot; rng(1) only stirs the random sequence.
   */
  async function ThrowWater() {
    let site, shot;
    let splash;

    for (shot = 0; shot < MAX_SHOTS; shot++) {
      if (!G.ShotLive[shot])
        continue;
      splash = await C.FindDLE(G.CmdDLE.HeadDLE, G.HandFlash, shot);
      if (curr(splash) < G.HandFlash.NumLines - 1)
        continue;			/* still in flight */
      await C.Command(CM_UNDRAW, G.HandFlash, shot);
      G.ShotLive[shot] = 0;
      for (site = 0; site < NUM_SITES; site++) {
        if (G.ShotX[shot] > G.FireX[site] - HIT_HALFWIDTH
            && G.ShotX[shot] < G.FireX[site] + HIT_HALFWIDTH
            && G.ShotY[shot] > G.FireY[site] + HIT_REACH_MIN
            && G.ShotY[shot] < G.FireY[site] + HIT_REACH_MAX
            && G.FireAlive[site]) {
          /* one size smaller, or out */
          await C.Command(CM_UNDRAW, G.FireStrips[G.FireSize[site]], site);
          G.FireSize[site]--;
          if (G.FireSize[site])
            await C.CommandObj(CM_DRAW, G.FireStrips[G.FireSize[site]], site, G.FireX[site], G.FireY[site], DEPTH_FIRE);
          else
            G.FireAlive[site] = 0;
        }
      }
    }
    if (G.JoyTrig) {
      await C.rng(1);
      for (shot = 0; shot < MAX_SHOTS; shot++) {
        if (!G.ShotLive[shot]) {
          /* the strip starts at the hand and flies up */
          await C.CommandObj(CM_DRAW, G.HandFlash, shot, G.HandX - 1, G.HandY, DEPTH_WATER);
          G.ShotX[shot] = G.HandX;
          G.ShotY[shot] = G.HandY;
          G.ShotLive[shot] = 1;
          G.ShotsFired = s16(G.ShotsFired + 1);
          break;
        }
      }
    }
  }

  /*
   * $0BD48: load the scene: "!BTB" from Desert2:PEOPLE, the backdrop
   * "!B28" from BACKS (mask freed: drawn solid), "FIAN" from Desert3:FIRE
   * and the crackle.  Only the last two are checked.
   */
  async function LoadFire() {
    let backdrop;

    await C.OpenNewDos("Desert2:PEOPLE");
    await C.LoadMovE("!BTB");
    await C.ReadyObjects();
    await C.OpenNewDos("Desert2:BACKS");
    backdrop = await C.NewBrush("!B28");
    await C.AnimsLoadBrush(backdrop);
    await C.FreeBrushMask(backdrop);
    await C.OpenNewDos("Desert3:FIRE");
    if (await C.LoadMovE("FIAN")
        && (G.FireSample = await C.ReadIFFSample("Desert3:sfx/fire", gref('FireSamplePer'), gref('FireSampleSize'))))
      return 1;
    return 0;
  }

  /* $0BE1E: freed the fire sound (FreeMem); an engine asset now, nothing to free */
  async function FreeFire() {
  }

  /*
   * $0BE34 (JT_042): play the fire game.  Result in Success; on a loss
   * the narrator's line is shown in pen 8 (MessageWait waits for a click).
   */
  async function FireGame() {
    G.Success = 0;
    G.game_state = FS_INIT;
    if (!await LoadFire())
      return G.Success;
    /* measured whole-frame cost: no per-draw charge meanwhile (see header) */
    const charging = E.gfx.charging;
    E.gfx.charging = false;
    try {
      await C.ViewRunStrip(0, FireTick);
    } finally {
      E.gfx.charging = charging;
    }
    await C.FreeNewDos();
    if (!G.Success)
      await C.MessageWait("The fire overcame my efforts to put it out. I blacked out as the flames crept towards me.", 8);
    await C.StopAllSound();
    await C.FreeAllBrushes();
    await FreeFire();
  }

  return { FireTick, UpdateFires, FireMoveHand, ThrowWater, LoadFire, FreeFire, FireGame };
});
