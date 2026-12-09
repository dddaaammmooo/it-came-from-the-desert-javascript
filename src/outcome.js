// src/outcome.js - port of src/c/outcome.c (CODE $17210-$17AC2), Cinemaware's
// OUTCOME.C: how a war-game round ended.
//   DieTick      the draw callback of the "!DIE" move: starts its MAIN strip,
//                the scream at frame 47 (Quiet at 49), draws the actors,
//                done after TickWait frames
//   WPenalty     the walk home after an emergency landing (TimePenalty)
//   OutcomeText  the narration boxes (WTextBox) and their consequences
//   Outcome      the hero's death scene from Desert3:WANI, then hospital
//
// Owns BSS D_2ADE2-D_2ADED (TickWait, Scream, ScreamSize, ScreamPer) and
// the static counter (D_2684E).
//
// @sync: none.
//
// Not ported literally: DieTick is async (it calls Command and
// UpdateDrawList, which may be async in the move port); PlayScene's frame
// loop must await the callback's result. OutcomeText keeps the original
// bug (AllAntsDead cleared before it is tested) and the "Tha tank" typo.
import { C, G, cdiv, defineUnit, gref, s16 } from "../runtime/core.js";

defineUnit('outcome', () => {
  const CM_DRAW = 1, SCREAM_TICK = 47, SCREAM_STOP = 49, DIE_TICKS = 130, SCREAM_VOLUME = 63;
  const TEXT_PEN = 14, TEXT_STYLE = 1;
  const HOME_BASE = 23, HOME_X = 9510, HOME_Y = 6026, WALK_SPEED = 5;
  const HOSP_ANTS = 0, HOSP_SHELLED = 195, HOSP_TANK = 196, HOSP_PLANE = 250, HOSP_SUNSTROKE = 254;
  const RES_ANT_PIECE = 240, RES_RECORDING = 241, RES_FLUID = 242;
  const GOT_ANT_PIECE = 235, GOT_RECORDING = 236, GOT_FLUID = 237, RECORD_DDAY = 11;

  let counter = 0;
  G.TickWait = 0; G.Scream = 0; G.ScreamSize = 0; G.ScreamPer = 0;


  // $17210
  async function DieTick(dle, posX, posY, hide){
    let mainStrip;
    G.CmdDLE = dle;
    if (G.FirstTick){
      mainStrip = await C.FindStrip("MAIN");
      await C.Command(CM_DRAW, mainStrip, 0, 0, 0, 0);
      G.FirstTick = 0;
      counter = 0;
    }
    if (counter === SCREAM_TICK){
      await C.PlaySample(G.Scream, G.ScreamPer, G.ScreamSize, 0, SCREAM_VOLUME);
      await C.PlaySample(G.Scream, G.ScreamPer, G.ScreamSize, 2, SCREAM_VOLUME);
    }
    if (counter === SCREAM_STOP){
      await C.Quiet(0);
      await C.Quiet(2);
    }
    await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
    if (counter++ > G.TickWait)
      return 1;
    return 0;
  }

  // $172DA
  async function WPenalty(){
    const minutes = cdiv(s16(await C.Abs(s16(G.RealDudeX - HOME_X)) + await C.Abs(s16(G.RealDudeY - HOME_Y))),
      WALK_SPEED);
    await C.TimePenalty(minutes);
  }

  // $1731C
  async function OutcomeText(){
    const box = s => C.WTextBox(s, TEXT_PEN, TEXT_STYLE);
    if (G.PlaneFlown){
      G.PlaneFlown = 0;
      G.Flights++;
    }
    if (G.NestFlag){
      G.DudeDead = 0;
      await box("I dropped through the nest opening into the first tunnel. I had to find the queen's chamber and leave a dynamite surprise before her followers pulled me apart piece by piece.");
      return;
    }
    if (G.CrashPlane){
      G.CrashPlane = 0;
      if (G.AtAirport && !G.PlaneFlown)
        await box("I guess my flying skills were a little rusty. Louie suggested I come back tomorrow. He'd try to have the plane fixed.");
      else
        await C.SetHospital(HOSP_PLANE);
      return;
    }
    if (G.DudeStranded){
      G.DudeStranded = 0;
      await box("The sun took its toll and I lost all track of time. I just hoped someone found me before it was too late.");
      await C.SetHospital(HOSP_SUNSTROKE);
      return;
    }
    if (G.GoodLanding){
      G.GoodLanding = 0;
      await box("My flying skills were improving and I managed to land the plane safely.");
      if (G.GetRecording && G.DDay < RECORD_DDAY && await C.CheckEvent(RES_RECORDING)){
        await C.SetEvent(GOT_RECORDING);
        await box("I had also successfully recorded the sound of the ants. Now all I had to do was get it over to Dr. Wells.");
      }
      return;
    }
    if (G.PlaneStranded){
      G.PlaneStranded = 0;
      await box("I was lucky to get the old crate down without biting the big one. As I started walking back to town I wondered how long it was going to take me.");
      G.CurrMapLoc = HOME_BASE;
      await WPenalty();
      return;
    }
    if (G.DriveEmOff || G.AllAntsDead){
      G.DudeDead = G.DriveEmOff = G.AllAntsDead = 0;
      if (G.AllAntsDead)
        await box("The last mutation collapsed in a pile of goo. For the moment, the desert was quiet.");
      else
        await box("I guess they'd had enough. The rest of the column headed for the hills.");
      if (G.WEvidence === 1 && await C.CheckEvent(RES_FLUID)){
        await C.SetEvent(GOT_FLUID);
        await box("I scooped up some fluid from one of the creatures. Dr. Wells should be interested in this.");
        G.WEvidence++;
      }
      if (!G.WEvidence && await C.CheckEvent(RES_ANT_PIECE)){
        await C.SetEvent(GOT_ANT_PIECE);
        await box("I picked up a piece of one of the ants. I wondered what Dr. Wells would think of this.");
        G.WEvidence++;
      }
    }
    if (G.DudeFried){
      G.DudeFried = 0;
      await box("A shell went off so close I could see my name on it. Then everything went black...");
      await C.SetHospital(HOSP_SHELLED);
    }
    if (G.DeadInTank){
      G.DeadInTank = 0;
      await box("Tha tank shuddered as if it were being shaken like a leaf. Then everything went black...");
      await C.SetHospital(HOSP_TANK);
    }
  }

  // $179FA
  async function Outcome(){
    if (G.DudeDead){
      G.DudeDead = G.OKToSetColors = 0;
      G.FirstTick = 1;
      G.TickWait = DIE_TICKS;
      G.AntSoundOn = 1;
      await C.AntSound();
      await C.CheckRead("Desert3:sfx", "Screeeems", 1);
      G.Scream = await C.ReadIFFSample("Screeeems", gref('ScreamPer'), gref('ScreamSize'));
      await C.OpenNewDos("Desert3:WANI");
      await C.PlayScene("", 0, "!DIE", DieTick);
      await C.FreeNewDos();
      // FreeMem(Scream, ScreamSize): nothing to free natively
      await C.SetHospital(HOSP_ANTS);
    }
  }

  return { DieTick, WPenalty, OutcomeText, Outcome };
});
