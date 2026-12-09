// src/samples.js - port of src/c/samples.c (CODE $16C5C-$16E56), Cinemaware's
// SAMPLES.C: the war game's sound effects. LoadWSamples loads the samples
// the battle's forces need from Desert3:sfx, ClearSamples frees them,
// AntSound / StopAntSound start and stop the ant swarm's loop on channel 3.
//
// Owns the statics antVol, antPerDir, antVolDir (D_26848-D_2684C).
// The sample triples (ExpSample/ExpPer/ExpSize ...) are other units' globals.
//
// @sync: none (they call the sfx layer, which callers await).
//
// ENGINE.md v2: the samples are the lead's sfx objects (C.ReadIFFSample);
// ClearSamples' FreeMem(sample, size) has nothing to free natively, so it
// keeps only the "pointer = 0" bookkeeping, after StopAllSound as before.
//
// Out-pointer arguments (&AntPer, &AntSize) are core.js gref refs to the globals.
import { C, G, defineUnit, gref } from "../runtime/core.js";

defineUnit('samples', () => {
  const JETSON = 1, ANTSON = 2, PLANEON = 4, TANKSON = 8;
  const ANT_CHANNEL = 3, ANT_VOLUME = 35;

  let antVol = 0, antPerDir = 0, antVolDir = 0;   // statics (BSS)


  // $16C5C
  async function LoadWSamples(flag){
    await C.CheckRead("Desert3:sfx", "ants", 1);
    if (flag & ANTSON)
      G.AntSample = await C.ReadIFFSample("ants", gref('AntPer'), gref('AntSize'));
    G.ExpSample = await C.ReadIFFSample("exp", gref('ExpPer'), gref('ExpSize'));
    if (flag & JETSON)
      G.JetSamp = await C.ReadIFFSample("jet", gref('JetSampPer'), gref('JetSampSize'));
    if (flag & PLANEON)
      G.PlaneSample = await C.ReadIFFSample("biplane", gref('PlanePer'), gref('PlaneSize'));
    if (flag & TANKSON){
      G.TankSample = await C.ReadIFFSample("tank", gref('TankPer'), gref('TankSize'));
      G.TankIdle = await C.ReadIFFSample("tankidle", gref('TankIPer'), gref('TankISize'));
    }
  }

  // $16D5C
  async function ClearSamples(){
    await C.StopAllSound();
    if (G.ExpSample) G.ExpSample = 0;
    if (G.JetSamp) G.JetSamp = 0;
    if (G.TankSample) G.TankSample = 0;
    if (G.TankIdle) G.TankIdle = 0;
    if (G.AntSample) G.AntSample = 0;
    if (G.PlaneSample) G.PlaneSample = 0;
  }

  // $16DF8
  async function AntSound(){
    if (G.AntSoundOn){
      antVol = ANT_VOLUME;
      G.AntSoundOn = 0;
      if (G.AntSample)
        await C.PlaySample(G.AntSample, G.AntPer, G.AntSize, ANT_CHANNEL, antVol);
      antPerDir = 5;
      antVolDir = -1;
    }
  }

  // $16E3E
  async function StopAntSound(){
    await C.RealQuiet(ANT_CHANNEL);
    G.AntSoundOn = 1;
  }

  return { LoadWSamples, ClearSamples, AntSound, StopAntSound };
});
