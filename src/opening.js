// src/opening.js - port of src/c/opening.c, the opening sequence
// (CODE $09630-$09942).
//
// PlayOpening loads the three title samples (voice1, met, exp from
// Desert1:sfx) and the MAINTITLE score, opens the Desert1:OPEN archive and
// plays the MovE scene !OPN through PlayScene with OpenTick as the per-frame
// callback. OpenTick starts the score and the MAIN strip on the first frame,
// draws every frame and fires the cue sheet (T_ frame numbers); the fire
// button skips to the end. 478 frames in all.
//
// @sync: none (OpenTick awaits the MovE calls).
// Engine v2: no hardware here; the samples and the score go through the
// lead's sfx/music units. Sample handles from ReadIFFSample are passed
// through unchanged; their three FreeMem calls are dropped (engine assets).
// The SpinTicks busy-wait is kept as is (SpinTicks is never set, so it never
// loops). Everything is ported literally.
// Pacing: !OPN runs with E.gfx.costScale = 1.7 (restored after; the
// blitter's share of the bus under the 5-plane display), and each pass
// charges OPN_DLE_COST of 68000 time per draw-list entry (UpdateDrawList,
// SequenceRunStrip, DrawBrush and BlitDraw's set-up: ~4600 cycles each).
// The original's passes were not paced by the blitter alone: from pass
// ~280 on the list holds ~44 entries instead of ~37 and its passes grew
// from 5 to 5.9 vblanks with the same blitter work. Measured original
// (av.test.js ORIGINAL_INTRO_TICKS): 14x0 155x1 title passes, then 148x5
// 78x6; the port gives 14x0 156x1, 146x5 82x6, every cue within 4 vblanks
// (with BlitDraw waiting for its last blit, mblit.js, and WaitBOVP
// returning at once below line 272, view.js).
import { C, E, G, cstr, defineUnit, gref } from "../runtime/core.js";

defineUnit('opening', () => {
  const CM_DRAW = 1;
  const CHAN_RIGHT = 2, CHAN_LEFT = 3;
  const FULL_VOLUME = 63;
  const T_FADE_SCORE = 160, T_STEAL_VOICE = 200, T_VOICE = 202, T_VOICE_END = 204;
  const T_RESTORE_SCORE = 310, T_METAL_LEFT = 379, T_METAL_RIGHT = 381;
  const T_EXP_LEFT = 389, T_EXP_RIGHT = 391, T_SAMPLES_END = 394;
  const T_RESUME_SCORE = 400, T_END = 478, T_SKIPPED = 500;
  const EXP_PERIOD = 900;
  const OPN_COST_SCALE = 1.7;       // port: calibrated against the measured intro
  const OPN_DLE_COST = 0.0325;      // port: frames of 68000 time per draw-list entry
  const OBF_BRUSH = 1;

  let tick = 0;                     // D_26840: frames since the start
  let spin = 0;                     // D_26842: busy-wait counter

  // port (pacing): the entries UpdateDrawList walks, strips' lists included
  function countDLE(d){
    let n = 0;
    for (; d; d = d.Next){
      n++;
      if (!(d.Object.Flags & OBF_BRUSH))
        n += countDLE(d.HeadDLE);
    }
    return n;
  }

  /* $09630: PlayScene's per-frame callback for !OPN. */
  async function OpenTick(dle, posX, posY, hide){
    let mainStrip;

    /* sample the joystick, which sets JoyTrig for the skip test */
    await C.ReadJoystick();
    if (G.FirstTick){
      await C.PlaySong(1);
      G.CmdDLE = dle;
      mainStrip = await C.FindStrip(cstr('MAIN'));
      await C.Command(CM_DRAW, mainStrip, 0, 0, 0, 0);
      G.FirstTick = 0;
      tick = 0;
      spin = G.SpinTicks;
    }
    /* a delay loop; SpinTicks is always 0, so it never loops */
    if (spin)
      while (spin)
        spin--;
    E.clock.spend(OPN_DLE_COST * countDLE(dle.HeadDLE));   // port: pacing (see the header)
    await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
    /* the cue sheet: at most one sound event per frame */
    switch (tick){
    case T_FADE_SCORE:
      await C.RampVolume(110, 60);
      break;
    case T_STEAL_VOICE:
      await C.StealTrack(CHAN_LEFT);
      break;
    case T_VOICE:
      await C.PlaySample(G.VoiceSample, G.VoicePer, G.VoiceSize, CHAN_LEFT, FULL_VOLUME);
      break;
    case T_VOICE_END:
      await C.Quiet(CHAN_LEFT);
      break;
    case T_RESTORE_SCORE:
      await C.RampVolume(400, 220);
      break;
    case T_METAL_LEFT:
      await C.StealTrack(CHAN_RIGHT);
      await C.PlaySample(G.MetalSample, G.MetalPer, G.MetalSize, CHAN_LEFT, FULL_VOLUME);
      break;
    case T_METAL_RIGHT:
      await C.PlaySample(G.MetalSample, G.MetalPer, G.MetalSize, CHAN_RIGHT, FULL_VOLUME);
      break;
    case T_EXP_LEFT:
      await C.PlaySample(G.OpenExpSample, EXP_PERIOD, G.ExpSize, CHAN_LEFT, FULL_VOLUME);
      break;
    case T_EXP_RIGHT:
      await C.PlaySample(G.OpenExpSample, EXP_PERIOD, G.ExpSize, CHAN_RIGHT, FULL_VOLUME);
      break;
    case T_SAMPLES_END:
      await C.Quiet(CHAN_RIGHT);
      await C.Quiet(CHAN_LEFT);
      break;
    case T_RESUME_SCORE:
      await C.ResumeTrack(CHAN_RIGHT);
      await C.ResumeTrack(CHAN_LEFT);
      break;
    default:
      break;
    }
    /* fire pressed: jump past T_END so this frame is the last */
    if (G.JoyTrig)
      tick = T_SKIPPED;
    if (++tick < T_END)
      return 0;
    /* the end (or skipped): silence Paula and free the samples */
    await C.StopAllSound();
    // FreeMem(VoiceSample, VoiceSize), FreeMem(MetalSample, MetalSize),
    // FreeMem(OpenExpSample, ExpSize): the samples are engine assets
    // (E.assets.sample through ReadIFFSample); nothing to give back
    return 1;
  }

  /* $09870 (JT_026): play the opening sequence. */
  async function PlayOpening(){
    G.FirstTick = 1;
    await C.CheckRead(cstr('Desert1:sfx'), cstr('voice1'), 1);
    G.VoiceSample = await C.ReadIFFSample(cstr('voice1'), gref('VoicePer'), gref('VoiceSize'));
    G.MetalSample = await C.ReadIFFSample(cstr('met'), gref('MetalPer'), gref('MetalSize'));
    G.OpenExpSample = await C.ReadIFFSample(cstr('exp'), gref('OpenExpPer'), gref('ExpSize'));
    await C.LoadSong(G.TitleSong);
    await C.OpenNewDos(cstr('Desert1:OPEN'));
    const scale = E.gfx.costScale;
    E.gfx.costScale = OPN_COST_SCALE;
    try {
      await C.PlayScene(cstr(''), 0, cstr('!OPN'), OpenTick);
    } finally {
      E.gfx.costScale = scale;
    }
    await C.FreeNewDos();
    await C.UnloadSong();
  }

  return { OpenTick, PlayOpening };
});
