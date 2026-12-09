import { C, E, G, aref, defineUnit, s16 } from "../runtime/core.js";
/*
 * src/fight.js - port of src/c/fight.c, the knife fight (CODE $0A5AA-$0B508).
 *
 * The hero (bottom of the screen) fights a knife-wielding gang member, or
 * Ice at the Drive-In (location 38).  Everything is a MovE strip from
 * Desert3:FIGHT movie "KFAN"; the fight only swaps which strip runs for
 * each fighter and reads the strip's DLE CurrLine.  KnifeFight is the entry
 * (locmenu.c, KNIFEFIGHT); ViewRunStrip calls KnifeFightFrame once per
 * displayed frame until it returns 1.  Result in G.Success.
 *
 * Owns DATA D_22D76-D_230F9 (hero_names .. FightLevel, set below at load)
 * and BSS D_29D4C-D_29E6D (hero_drip .. RivalKind; defined by vars.js like
 * every common, arrays created here only if vars.js has not).
 *
 * Context: nothing here runs at interrupt time.  KnifeFightFrame is the
 * callback passed to ViewRunStrip (address taken with PEA in the original);
 * it is async and is called from the main program's frame loop, never from
 * an interrupt.
 * @sync (pure, no waiting): StaggerHook, hero_groan, rival_groan,
 *   hero_dies, rival_dies.
 *
 * Engine v2 (ENGINE.md): drawing goes through MovE (sequence/objects) and
 * E.gfx; sound through the sfx C functions.
 * - Health bars: the original pointed AniRastPort at OffBitMap and drew
 *   two RectFills in colour 21 (graphics.library); now E.gfx.fill on
 *   OffBitMap with the same inclusive rectangles and pen.
 * - Pacing: KnifeFightFrame charges FIGHT_FRAME_COST frames of 68000 time
 *   per call (E.clock.spend), measured on the original
 *   (timing agent's pacing spec).
 *   The cost is the whole measured frame (logic and drawing), so E.gfx's
 *   per-draw charge (MovE/BlitDraw included) is switched off while the
 *   ViewRunStrip loop runs (E.gfx.charging = false, restored after).
 * - FreeKnifeFight: the five FreeMem calls gave the chip-memory samples
 *   back; samples are engine assets now, so there is nothing to free.
 *
 * Low memory: MoveRival and CheckHits read dle->CurrLine without testing
 * dle; with no DLE the 68000 read the word at $2A (exec's line-A vector).
 * The port reads NULL_DLE_CURRLINE instead.  It never happens in play: the
 * strip is always on the list.
 *
 * Not ported faithfully:
 * - The && chain of ReadIFFSample calls passes &snd_period[i], &snd_len[i]
 *   as refs bound to the array elements (aref from runtime/core.js).
 * - KnifeFight falls off its end in C (D0 undefined); here it returns
 *   undefined.  Callers read G.Success.
 */
defineUnit('fight', () => {
  /* MovE commands (MovE.h) */
  const CM_DRAW = 1, CM_UNDRAW = 2, CM_TICKS = 7;

  /* fighter states (index into every per-state table) */
  const BOBBING = 0, DUCK_RIGHT = 1, BLOCK = 2, DUCK_LEFT = 3, STAB = 4,
    SWIPE = 5, FAKE = 6, HIT = 7, DEAD = 8, STANDBY = 9;

  const NUM_STATES = 16, NUM_LEVELS = 4, MAX_LEVEL = 3, NUM_ROUTINES = 3,
    MOVES_END = 255;

  const LOC_DRIVE_IN = 38, DRIVE_IN_LEVEL = 2;
  const USUAL_RIVAL = 0, RIVAL_ICE = 1;

  /* positions and depths */
  const HERO_X = 146, HERO_Y = 116, RIVAL_X = 174, RIVAL_Y = 84,
    DRIVE_IN_RIVAL_Y = 91;
  const BACK_DEPTH = 0, RIVAL_DEPTH = 10, HERO_DEPTH = 20, HAT_DEPTH = 40,
    BOXTOP_DEPTH = 80, FIGHT_TICKS = 5;

  /* health and bleeding, in fight frames */
  const FULL_HEALTH = 118, FIRST_DRAIN = 4, STAB_DAMAGE = 3, SWIPE_DAMAGE = 1,
    DAMAGE_LIMIT = 20, HERO_BLEED = 8, RIVAL_BLEED = 4, GROAN_DRAIN = 20,
    STANDOFF = 60;

  /* health bars: colour 21, x BAR_LEFT .. health + BAR_END inclusive */
  const BAR_PEN = 21, BAR_LEFT = 101, BAR_END = 99,
    HERO_BAR_TOP = 190, HERO_BAR_BOTTOM = 194,
    RIVAL_BAR_TOP = 6, RIVAL_BAR_BOTTOM = 10;

  /* samples */
  const SND_HURT1 = 0, SND_HURT2 = 1, SND_STAB1 = 2, SND_STAB2 = 3,
    SND_WOOSH = 4, NUM_SOUNDS = 5;
  const SFX_CHANNEL = 2, SFX_VOLUME = 64, MUSIC_VOLUME = 64;

  /* a table padded to n entries with fill (C zero-fills the rest) */
  const pad = (a, n, fill) => a.concat(new Array(n - a.length).fill(fill));

  /* ---- DATA D_22D76-D_230F9 ---- */
  G.hero_names = pad(["HBobbing", "HDuckRt", "HBlock", "HDuckLt", "HStab",
    "HSwipe", "HFake", "HHit", "HDead", "HStandby", ""], NUM_STATES, null);
  G.rival_names = pad(["OBobbing", "ODuckRt", "OBlock", "ODuckLt", "OStab",
    "OSwipe", "OFake", "OHit", "ODead", "OStandby", ""], NUM_STATES, null);
  G.IceNames = pad(["IBobbing", "IDuckRt", "IBlock", "IDuckLt", "IStab",
    "ISwipe", "IFake", "IHit", "IDead", "IStandby", ""], NUM_STATES, null);
  G.rival_hat_names = pad(["OBobbingHat", "ODuckRtHat", "OBlockHat",
    "ODuckLtHat", "OStabHat", "OSwipeHat", "OFakeHat", "OHitHat", "ODeadHat",
    "OStandbyHat", ""], NUM_STATES, null);
  G.IceHatNames = pad(["IBobbingHat", "IDuckRtHat", "IBlockHat",
    "IDuckLtHat", "IStabHat", "ISwipeHat", "IFakeHat", "IHitHat", "IDeadHat",
    "IStandbyHat", ""], NUM_STATES, null);
  /* { x, y } by state; all the same */
  G.hero_pos = [];
  for (let i = 0; i < NUM_STATES; i++)
    G.hero_pos.push(i < 10 ? [HERO_X, HERO_Y] : [0, 0]);
  G.spare_frames = pad([0, 0, 0, 0, 8, 4], NUM_STATES, 0);	/* unused */
  /* rival_moves[FightLevel][routine][step] */
  G.rival_moves = [
    [
      [STAB, BOBBING, STAB, FAKE, BOBBING, DUCK_LEFT, FAKE,
        BOBBING, SWIPE, SWIPE, BOBBING, BOBBING, MOVES_END],
      [BOBBING, BLOCK, BLOCK, BOBBING, FAKE, BOBBING, FAKE,
        BOBBING, SWIPE, BOBBING, STAB, BOBBING, MOVES_END],
      [BOBBING, BOBBING, BOBBING, STAB, BOBBING, SWIPE, BOBBING,
        SWIPE, BOBBING, FAKE, STAB, BOBBING, MOVES_END],
    ], [
      [STAB, BOBBING, FAKE, BOBBING, BOBBING, SWIPE, BOBBING,
        SWIPE, BLOCK, MOVES_END],
      [BOBBING, BOBBING, SWIPE, SWIPE, BOBBING, SWIPE, FAKE,
        SWIPE, DUCK_LEFT, MOVES_END],
      [BLOCK, BOBBING, STAB, BOBBING, FAKE, DUCK_LEFT, BOBBING,
        SWIPE, MOVES_END],
    ], [
      [STAB, BOBBING, STAB, FAKE, FAKE, DUCK_LEFT, FAKE, STAB,
        BOBBING, SWIPE, BOBBING, SWIPE, MOVES_END],
      [BLOCK, BOBBING, BLOCK, STAB, FAKE, BOBBING, FAKE, SWIPE,
        BOBBING, FAKE, STAB, SWIPE, MOVES_END],
      [STAB, BOBBING, SWIPE, STAB, BOBBING, SWIPE, SWIPE, BOBBING,
        BOBBING, FAKE, STAB, BLOCK, MOVES_END],
    ], [
      [STAB, BLOCK, BOBBING, FAKE, STAB, BOBBING, SWIPE, SWIPE,
        BLOCK, MOVES_END],
      [STAB, BOBBING, SWIPE, SWIPE, BOBBING, SWIPE, FAKE, SWIPE,
        DUCK_LEFT, MOVES_END],
      [BLOCK, BOBBING, STAB, FAKE, FAKE, DUCK_LEFT, BOBBING, SWIPE,
        MOVES_END],
    ]
  ].map(level => level.map(r => pad(r, 16, 0)));
  /* the line on which a blow lands, and what it does to the victim */
  G.hero_hit_frame = pad([0, 0, 0, 0, 5, 2, 5], NUM_STATES, 0);
  G.hero_hurt_state = pad([0, 0, 0, 0, HIT, HIT], 8, 0);
  G.rival_hit_frame = pad([0, 0, 0, 0, 5, 2, 5], NUM_STATES, 0);
  G.rival_hurt_state = pad([0, 0, 0, 0, HIT, HIT], 8, 0);
  G.FightOver = 0;		/* a death animation has finished */
  G.FightLevel = 0;		/* 0..MAX_LEVEL, one up per fight won */

  /* ---- BSS arrays (vars.js defines the commons; only fill in if absent) ---- */
  G.hero_seq ??= new Array(NUM_STATES).fill(0);
  G.rival_seq ??= new Array(NUM_STATES).fill(0);
  G.rival_hat_seq ??= new Array(NUM_STATES).fill(0);
  G.snd_data ??= new Array(NUM_SOUNDS).fill(0);
  G.snd_period ??= new Int16Array(NUM_SOUNDS);
  G.snd_len ??= new Int32Array(NUM_SOUNDS);

  /* dle->CurrLine (+$2A); through a null DLE the word at $2A (see header) */
  const NULL_DLE_CURRLINE = 0;
  const curr = dle => dle ? dle.CurrLine : NULL_DLE_CURRLINE;

  /* measured time of one KnifeFightFrame on the original, whole tick incl. drawing,
     in frames (E.clock.spend); the loop showed 3.03 vblanks per frame (3-4), the rest
     being FlipAniDisplay's wait for the beam (view.c, port-gfx) */
  const FIGHT_FRAME_COST = 2.67;

  /* $0A74E: one frame of the fight; returns 1 to end the animation */
  async function KnifeFightFrame(root, dx, dy, force) {
    let state;

    E.clock.spend(FIGHT_FRAME_COST);	/* pacing (see header) */
    G.CmdDLE = root;
    if (!G.game_state) {
      /* first frame: find the hero's strip for each state */
      state = 0;
      while (G.hero_names[state]) {
        G.hero_seq[state] = await C.FindStrip(G.hero_names[state]);
        state++;
      }
      /* the opponent's body and hat strips ("O" or Ice's "I") */
      switch (G.RivalKind) {
      case USUAL_RIVAL:
        state = 0;
        while (G.rival_names[state]) {
          G.rival_seq[state] = await C.FindStrip(G.rival_names[state]);
          G.rival_hat_seq[state] = await C.FindStrip(G.rival_hat_names[state]);
          state++;
        }
        G.rival_x = RIVAL_X;
        G.rival_y = RIVAL_Y;
        break;
      case RIVAL_ICE:
        state = 0;
        while (G.rival_names[state]) {
          G.rival_seq[state] = await C.FindStrip(G.IceNames[state]);
          G.rival_hat_seq[state] = await C.FindStrip(G.IceHatNames[state]);
          state++;
        }
        G.rival_x = RIVAL_X;
        G.rival_y = DRIVE_IN_RIVAL_Y;
        break;
      }
      /* looked up and then never used */
      G.FightBack = await C.FindBrush("FightBack.pic");
      G.hero_drip = await C.FindStrip("HDrip");
      G.rival_drip = await C.FindStrip("ODrip");
      G.drip_a = G.drip_b = 0;
      /* the backdrop at depth 0: Main1 at the Drive-In, else Main */
      if (G.RivalKind)
        await C.CommandObj(CM_DRAW, await C.FindStrip("Main1"), 0, 0, 0,
          BACK_DEPTH);
      else
        await C.CommandObj(CM_DRAW, await C.FindStrip("Main"), 0, 0, 0,
          BACK_DEPTH);
      /* the frame around the picture, in front of everything */
      await C.CommandObj(CM_DRAW, await C.FindStrip("BoxTop"), 0, 0, 0,
        BOXTOP_DEPTH);
      G.game_state = 1;
      /* both fighters unhurt, at full health */
      G.hero_damage = G.rival_damage = 0;
      G.RivalDrain = FIRST_DRAIN;
      G.HeroDrain = FIRST_DRAIN;
      G.rival_health = FULL_HEALTH;
      G.hero_health = FULL_HEALTH;
      G.HeroState = G.rival_state = G.RivalRoutine = G.RivalStep = 0;
      G.StandoffTimer = STANDOFF;
      G.FightOver = 0;
      /* hero on guard, opponent in his stance */
      G.HeroState = BOBBING;
      await C.CommandObj(CM_DRAW, G.hero_seq[G.HeroState], 0,
        G.hero_pos[G.HeroState][0],
        G.hero_pos[G.HeroState][1], HERO_DEPTH);
      G.rival_state = STANDBY;
      await C.CommandObj(CM_DRAW, G.rival_seq[G.rival_state], 0, G.rival_x,
        G.rival_y, RIVAL_DEPTH);
      /* MovE's FrameTicks; nothing reads it in this program */
      await C.CommandXYZ(CM_TICKS, FIGHT_TICKS);
    }
    /* every frame: stick, both fighters, blows */
    await C.ReadJoystick();
    await FightMoveHero();
    await MoveRival();
    await CheckHits();
    await C.ReleaseChannels();
    /* a death animation has finished: the winner is whoever is not DEAD */
    if (G.FightOver) {
      if (G.HeroState === DEAD) {
        G.Success = 0;
        return 1;
      }
      G.Success = 1;
      return 1;
    }
    /* count down the opening standoff (MoveRival acts at 1) */
    if (G.StandoffTimer)
      G.StandoffTimer--;
    /* draw the frame into the back buffer, then bleed and draw the bars */
    await C.UpdateDrawList(root.HeadDLE, dx, dy, force);
    await BleedAndDrawHealth();
    return 0;
  }

  /*
   * $0AAB6: the player's side, once per frame.
   *	stick		alone		with fire
   *	up		STAB		STAB
   *	down		BLOCK		BLOCK
   *	right		DUCK_RIGHT	SWIPE
   *	left		DUCK_LEFT	FAKE
   * Fire during the standoff releases the opponent at once.
   */
  async function FightMoveHero() {
    let move;
    let dle;

    /* the hero's strip has played its last line: the move is over */
    if ((dle = await C.FindDLE(G.CmdDLE.HeadDLE, G.hero_seq[G.HeroState], 0)) &&
        dle.CurrLine >= G.hero_seq[G.HeroState].NumLines - 1) {
      if (G.HeroState === DEAD)
        G.FightOver = 1;
      else {
        /* any finished move (HIT included) ends on guard */
        await C.Command(CM_UNDRAW, G.hero_seq[G.HeroState], 0);
        G.HeroState = BOBBING;
        await C.CommandObj(CM_DRAW, G.hero_seq[BOBBING], 0,
          G.hero_pos[BOBBING][0], G.hero_pos[BOBBING][1],
          HERO_DEPTH);
      }
    }
    /* the stick: WJX -1 left / +1 right, WJY -1 up / +1 down */
    move = BOBBING;
    if (G.JoyTrig) {
      if (G.StandoffTimer)
        G.StandoffTimer = 1;
      if (G.WJX === 1)
        move = SWIPE;
      if (G.WJX === -1)
        move = FAKE;
      if (G.WJY === 1)
        move = BLOCK;
      if (G.WJY === -1)
        move = STAB;
    } else {
      if (G.WJX === 1)
        move = DUCK_RIGHT;
      if (G.WJX === -1)
        move = DUCK_LEFT;
      if (G.WJY === 1)
        move = BLOCK;
      if (G.WJY === -1)
        move = STAB;
    }
    /* switch only for a new move, never out of HIT or DEAD */
    if (move !== G.HeroState && G.HeroState < HIT) {
      await C.Command(CM_UNDRAW, G.hero_seq[G.HeroState], 0);
      G.HeroState = move;
      await C.CommandObj(CM_DRAW, G.hero_seq[G.HeroState], 0,
        G.hero_pos[G.HeroState][0],
        G.hero_pos[G.HeroState][1], HERO_DEPTH);
    }
  }

  /*
   * $0AC30: the opponent's side, once per frame.  He acts only when his
   * strip has played out or the standoff ends; then he parries the hero's
   * current attack or takes the next move of his script.
   */
  async function MoveRival() {
    let dle;

    dle = await C.FindDLE(G.CmdDLE.HeadDLE, G.rival_seq[G.rival_state], 0);
    /* standoff ending: act now; else wait until the move has played out */
    if (G.StandoffTimer === 1)
      G.StandoffTimer = 0;
    else if (curr(dle) < G.rival_seq[G.rival_state].NumLines - 1)
      return;			/* goto done */
    if (G.rival_state === DEAD) {
      /* his death animation is over: the hero has won */
      if (!G.FightOver)
        rival_dies();
      G.FightOver = 1;
    } else {
      /* take down the old body and hat strips */
      await C.Command(CM_UNDRAW, G.rival_seq[G.rival_state], 0);
      if (G.rival_hat_seq[G.rival_state])
        await C.Command(CM_UNDRAW, G.rival_hat_seq[G.rival_state], 0);
      /* the next move: a parry if the hero attacks */
      switch (G.HeroState) {
      case DEAD:
        G.rival_state = BOBBING;
        break;
      case STAB:
        G.rival_state = DUCK_RIGHT;
        break;
      case FAKE:
        G.rival_state = DUCK_LEFT;
        break;
      case SWIPE:
        G.rival_state = BLOCK;
        break;
      case BOBBING:
      case DUCK_RIGHT:
      case BLOCK:
      case DUCK_LEFT:
      case HIT:
        /* no threat: the next scripted move; at MOVES_END a random routine */
        G.rival_state =
          G.rival_moves[G.FightLevel][G.RivalRoutine][G.RivalStep];
        G.RivalStep++;
        if (G.rival_moves[G.FightLevel][G.RivalRoutine][G.RivalStep] ===
            MOVES_END) {
          G.RivalRoutine = await C.Range(NUM_ROUTINES);
          G.RivalStep = 0;
        }
        break;
      }
      /* the new move's body strip and, on top, its hat */
      await C.CommandObj(CM_DRAW, G.rival_seq[G.rival_state], 0, G.rival_x,
        G.rival_y, RIVAL_DEPTH);
      if (G.rival_hat_seq[G.rival_state])
        await C.CommandObj(CM_DRAW, G.rival_hat_seq[G.rival_state], 0,
          G.rival_x, G.rival_y, HAT_DEPTH);
    }
  }

  /*
   * $0AE16: resolve blows, once per frame.  The opponent's blow is judged
   * first; a stab misses a ducking victim, a swipe a blocking one.
   */
  async function CheckHits() {
    let hero, rival;

    hero = await C.FindDLE(G.CmdDLE.HeadDLE, G.hero_seq[G.HeroState], 0);
    rival = await C.FindDLE(G.CmdDLE.HeadDLE, G.rival_seq[G.rival_state], 0);
    /* the opponent's attack reaches its striking line this frame */
    if (G.rival_hit_frame[G.rival_state] &&
        G.rival_hit_frame[G.rival_state] === curr(rival)) {
      switch (G.HeroState) {
      case BOBBING:
      case DUCK_RIGHT:
      case BLOCK:
      case DUCK_LEFT:
      case STAB:
      case SWIPE:
      case FAKE:
        switch (G.rival_state) {
        case STAB:
          /* a duck either way dodges a stab */
          if (G.HeroState === DUCK_LEFT ||
              G.HeroState === DUCK_RIGHT) {
            await snd_woosh();
            break;
          }
          await snd_stab1();
          await HurtHero();
          G.hero_damage = s16(G.hero_damage + STAB_DAMAGE);
          break;
        case SWIPE:
          /* only a block stops a swipe */
          if (G.HeroState === BLOCK) {
            await snd_woosh();
            break;
          }
          await snd_hurt1();
          await HurtHero();
          G.hero_damage = s16(G.hero_damage + SWIPE_DAMAGE);
          break;
        }
        break;
      }
    }
    /*
     * The hero's attack.  If HurtHero just put him in HIT or DEAD, that
     * state's hit frame is 0 and the (removed) DLE is not looked at.
     */
    if (G.hero_hit_frame[G.HeroState] &&
        G.hero_hit_frame[G.HeroState] === curr(hero)) {
      switch (G.rival_state) {
      case BOBBING:
      case DUCK_RIGHT:
      case BLOCK:
      case DUCK_LEFT:
      case STAB:
      case SWIPE:
      case FAKE:
        switch (G.HeroState) {
        case STAB:
          if (G.rival_state === DUCK_LEFT ||
              G.rival_state === DUCK_RIGHT) {
            await snd_woosh2();
            break;
          }
          await snd_stab2();
          await HurtRival();
          G.rival_damage = s16(G.rival_damage + STAB_DAMAGE);
          break;
        case SWIPE:
          if (G.rival_state === BLOCK) {
            await snd_woosh2();
            break;
          }
          await snd_hurt2();
          await HurtRival();
          G.rival_damage = s16(G.rival_damage + SWIPE_DAMAGE);
          break;
        }
        break;
      }
    }
  }

  /*
   * $0AFBA: the opponent's blow has landed: HIT, or DEAD if the hero's
   * health had already run out.  Health is not touched here.
   */
  async function HurtHero() {
    await C.Command(CM_UNDRAW, G.hero_seq[G.HeroState], 0);
    if (G.hero_health > 0) {
      G.HeroState = G.hero_hurt_state[G.rival_state];
      StaggerHook();
    } else {
      G.HeroState = DEAD;
      G.hero_health = 0;
    }
    await C.CommandObj(CM_DRAW, G.hero_seq[G.HeroState], 0,
      G.hero_pos[G.HeroState][0], G.hero_pos[G.HeroState][1],
      HERO_DEPTH);
  }

  /* $0B048: the hero's blow has landed on the opponent: as HurtHero */
  async function HurtRival() {
    await C.Command(CM_UNDRAW, G.rival_seq[G.rival_state], 0);
    if (G.rival_hat_seq[G.rival_state])
      await C.Command(CM_UNDRAW, G.rival_hat_seq[G.rival_state], 0);
    if (G.rival_health > 0) {
      G.rival_state = G.rival_hurt_state[G.HeroState];
      StaggerHook();
    } else {
      G.rival_state = DEAD;
      G.rival_health = 0;
    }
    await C.CommandObj(CM_DRAW, G.rival_seq[G.rival_state], 0, G.rival_x,
      G.rival_y, RIVAL_DEPTH);
    if (G.rival_hat_seq[G.rival_state])
      await C.CommandObj(CM_DRAW, G.rival_hat_seq[G.rival_state], 0, G.rival_x,
        G.rival_y, HAT_DEPTH);
  }

  /* $0B126: called when a blow staggers a fighter; empty.  @sync */
  function StaggerHook() {
  }

  /*
   * $0B12E: bleed, then draw both health bars into the back buffer.  A
   * damaged fighter loses a point every (DAMAGE_LIMIT - damage) * BLEED
   * frames (at least 1); the counter is reloaded only when it runs out.
   */
  async function BleedAndDrawHealth() {
    /* count down only once bleeding has started */
    if (G.hero_damage && (G.HeroDrain = s16(G.HeroDrain - 1)) === 0) {
      G.HeroDrain = s16((DAMAGE_LIMIT - G.hero_damage) * HERO_BLEED);
      if (G.HeroDrain <= 0)
        G.HeroDrain = 1;
      if (G.hero_health) {
        G.hero_health--;
        if (G.HeroDrain > GROAN_DRAIN || !await C.rng(3))
          hero_groan();
      }
    }
    if (G.rival_damage && (G.RivalDrain = s16(G.RivalDrain - 1)) === 0) {
      G.RivalDrain = s16((DAMAGE_LIMIT - G.rival_damage) * RIVAL_BLEED);
      if (G.RivalDrain <= 0)
        G.RivalDrain = 1;
      if (G.rival_health) {
        G.rival_health--;
        if (G.RivalDrain > GROAN_DRAIN || !await C.rng(3))
          rival_groan();
      }
    }
    /* the two bars into the current back buffer (was: AniRastPort->BitMap
       = OffBitMap; SetAPen(21); RectFill x2, inclusive rectangles) */
    E.gfx.fill(G.OffBitMap, BAR_LEFT, HERO_BAR_TOP,
      G.hero_health + BAR_END, HERO_BAR_BOTTOM, BAR_PEN);
    E.gfx.fill(G.OffBitMap, BAR_LEFT, RIVAL_BAR_TOP,
      G.rival_health + BAR_END, RIVAL_BAR_BOTTOM, BAR_PEN);
  }

  /* $0B224: the hero loses a point of health; empty.  @sync */
  function hero_groan() {
  }

  /* $0B22C: the opponent loses a point of health; empty.  @sync */
  function rival_groan() {
  }

  /* The sounds, on the channel taken from the music (SFX_CHANNEL). */

  /* $0B234: the opponent's swipe lands on the hero */
  async function snd_hurt1() {
    await C.StartSample(G.snd_data[SND_HURT1], G.snd_period[SND_HURT1],
      G.snd_len[SND_HURT1], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B258: the hero's swipe lands on the opponent */
  async function snd_hurt2() {
    await C.StartSample(G.snd_data[SND_HURT2], G.snd_period[SND_HURT2],
      G.snd_len[SND_HURT2], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B27C: the opponent's stab lands on the hero */
  async function snd_stab1() {
    await C.StartSample(G.snd_data[SND_STAB1], G.snd_period[SND_STAB1],
      G.snd_len[SND_STAB1], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B2A0: the hero's stab lands on the opponent */
  async function snd_stab2() {
    await C.StartSample(G.snd_data[SND_STAB2], G.snd_period[SND_STAB2],
      G.snd_len[SND_STAB2], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B2C4: the opponent's blow misses */
  async function snd_woosh() {
    await C.StartSample(G.snd_data[SND_WOOSH], G.snd_period[SND_WOOSH],
      G.snd_len[SND_WOOSH], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B2E8: the hero's blow misses: the same sample */
  async function snd_woosh2() {
    await C.StartSample(G.snd_data[SND_WOOSH], G.snd_period[SND_WOOSH],
      G.snd_len[SND_WOOSH], SFX_CHANNEL, SFX_VOLUME);
  }

  /* $0B30C: empty and never called.  @sync */
  function hero_dies() {
  }

  /* $0B314: called once when the opponent's death animation ends; empty.  @sync */
  function rival_dies() {
  }

  /*
   * $0B31C: load the fight: ask for disk 3 (result ignored), read the five
   * 8SVX samples, open the FIGHT archive and load the MovE movie KFAN.
   * Returns 1 on success, 0 if anything failed.
   */
  async function LoadKnifeFight() {
    await C.CheckRead("Desert3:sfx", "hurt1", 1);
    /* the && chain stops at the first failure; note "wooosh" */
    if ((G.snd_data[SND_HURT1] = await C.ReadIFFSample("hurt1",
          aref(G.snd_period, SND_HURT1), aref(G.snd_len, SND_HURT1))) &&
        (G.snd_data[SND_HURT2] = await C.ReadIFFSample("hurt2",
          aref(G.snd_period, SND_HURT2), aref(G.snd_len, SND_HURT2))) &&
        (G.snd_data[SND_STAB1] = await C.ReadIFFSample("stab1",
          aref(G.snd_period, SND_STAB1), aref(G.snd_len, SND_STAB1))) &&
        (G.snd_data[SND_STAB2] = await C.ReadIFFSample("stab2",
          aref(G.snd_period, SND_STAB2), aref(G.snd_len, SND_STAB2))) &&
        (G.snd_data[SND_WOOSH] = await C.ReadIFFSample("wooosh",
          aref(G.snd_period, SND_WOOSH), aref(G.snd_len, SND_WOOSH)))) {
      /* from here on files are read from the FIGHT archive */
      await C.OpenNewDos("Desert3:FIGHT");
      /* only the low word of the pointer is tested (a TST.W); a JS
         object stands for a non-null pointer */
      if (await C.LoadMovE("KFAN"))
        return 1;
    }
    return 0;
  }

  /*
   * $0B41E: freed the five samples (FreeMem of snd_data[i], snd_len[i]).
   * The samples are engine assets: nothing to give back (see header).
   */
  async function FreeKnifeFight() {
  }

  /*
   * $0B46C (JT_041): the knife fight, from the location menu.  Picks the
   * opponent, starts the fight music and takes channel SFX_CHANNEL from
   * it, loads and runs the fight.  A won fight raises FightLevel (the
   * Drive-In's fixed level is not kept).  Result in Success.
   */
  async function KnifeFight() {
    let saved_level;

    /* game_state 0: KnifeFightFrame sets up on its first call */
    G.FightOver = 0;
    G.game_state = 0;
    G.Success = 0;
    G.OKToSetColors = 0;
    saved_level = G.FightLevel;
    /* Ice at the Drive-In, at a fixed level */
    if (G.CurrMapLoc === LOC_DRIVE_IN) {
      G.RivalKind = RIVAL_ICE;
      G.FightLevel = DRIVE_IN_LEVEL;
    } else
      G.RivalKind = USUAL_RIVAL;
    /* the fight score, repeated forever, full volume; steal a channel */
    await C.PlayNewSong(G.FightSong, -1);
    G.SonixBase.tb_Volume = MUSIC_VOLUME;
    await C.StealTrack(SFX_CHANNEL);
    if (!await LoadKnifeFight())
      return G.Success;
    /* KnifeFightFrame every frame until it returns 1 */
    /* measured whole-frame cost: no per-draw charge meanwhile (see header) */
    const charging = E.gfx.charging;
    E.gfx.charging = false;
    try {
      await C.ViewRunStrip(0, KnifeFightFrame);
    } finally {
      E.gfx.charging = charging;
    }
    G.FightLevel = saved_level;
    if (G.Success && G.FightLevel < MAX_LEVEL)
      G.FightLevel++;
    /* free the samples, close the archive, drop every brush */
    await FreeKnifeFight();
    await C.FreeNewDos();
    await C.FreeAllBrushes();
    G.OKToSetColors = 1;
  }

  return {
    KnifeFightFrame, FightMoveHero, MoveRival, CheckHits, HurtHero, HurtRival,
    StaggerHook, BleedAndDrawHealth, hero_groan, rival_groan, snd_hurt1,
    snd_hurt2, snd_stab1, snd_stab2, snd_woosh, snd_woosh2, hero_dies,
    rival_dies, LoadKnifeFight, FreeKnifeFight, KnifeFight,
  };
});
