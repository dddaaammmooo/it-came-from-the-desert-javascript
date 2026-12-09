// src/explode.js - port of src/c/explode.c (CODE $12492-$12988), Cinemaware's
// EXPLODE.C: the war game's bursts (grenades, dynamite, shells, bombs, the
// plane's smoke). A ring of MAXEXPS slots; Explosion() fills the next one,
// DoExplode() draws every live burst each frame, plays the bang on Paula
// channel 1 (stolen from the music), kills the player or ants it covers
// and craters breakable ground.
//   InitExplode, Explosion, DoExplode
//
// Owns the GREN shapes ExpBMaps[6], the burst arrays ExpX..ExpH[30],
// CurrExp, ExpOn, DudeFried, SmokeBMaps[12] (D_2AADE), TankFlag (D_2AB0E)
// and DATA D_24BA6 ExpSample = 0.
//
// @sync: Explosion (pure table work; ants/jets/tanks call it from loops).
import { C, G, cdiv, defineUnit, s16 } from "../runtime/core.js";

defineUnit('explode', () => {
  const NUMEXPS = 6, NUMSMOKE = 12, MAXEXPS = 30;
  const EXPLOSION = 1, SMOKE = 2, SMOKE_LAST = 3;
  const OBS_BREAKABLE = 0x80, RUBBLE_RIGHT = 1, RUBBLE_LEFT = 2;
  const EXP_CHANNEL = 1, MAX_VOLUME = 63;

  G.ExpBMaps = new Array(NUMEXPS).fill(0);
  G.ExpX = new Array(MAXEXPS).fill(0);
  G.ExpY = new Array(MAXEXPS).fill(0);
  G.ExpDir = new Array(MAXEXPS).fill(0);
  G.ExpCount = new Array(MAXEXPS).fill(0);
  G.ExpMaxFrame = new Array(MAXEXPS).fill(0);
  G.ExpWait = new Array(MAXEXPS).fill(0);
  G.ExpType = new Array(MAXEXPS).fill(0);
  G.ExpW = new Array(MAXEXPS).fill(0);
  G.ExpH = new Array(MAXEXPS).fill(0);
  G.CurrExp = 0; G.ExpOn = 0; G.DudeFried = 0;
  G.SmokeBMaps = new Array(NUMSMOKE).fill(0);
  G.TankFlag = 0;
  G.ExpSample = 0;

  // $12492
  async function InitExplode(){
    let i;
    await C.LoadGroup("GREN", NUMEXPS, G.ExpBMaps);
    for (i = 0; i < MAXEXPS; i++)
      G.ExpCount[i] = -1;
    G.CurrExp = 0;
    G.DudeFried = 0;
  }

  // $124DE /* @sync */
  function Explosion(x, y, maxFrame, wait, type, w, h){
    const c = G.CurrExp;
    if (G.ExpCount[c] < 0){
      G.ExpX[c] = s16(x);
      G.ExpY[c] = s16(y);
      G.ExpCount[c] = 0;
      G.ExpDir[c] = 1;
      G.ExpMaxFrame[c] = s16(maxFrame);
      G.ExpWait[c] = s16(wait);
      G.ExpType[c] = s16(type);
      G.ExpW[c] = s16(w);
      G.ExpH[c] = s16(h);
      G.CurrExp++;
      if (G.CurrExp > MAXEXPS - 1)
        G.CurrExp = 0;
    }
  }

  // $125AA
  async function DoExplode(){
    let i, maxFrame, x, y, xoff, yoff, xsize, ysize, bmap;
    G.ExpOn = 0;
    for (i = 0; i < MAXEXPS; i++){
      if (G.ExpCount[i] > -1){
        G.ExpOn = 1;
        if (G.ExpWait[i] === 0){
          maxFrame = G.ExpMaxFrame[i];
          if (G.ExpType[i] === EXPLOSION){
            bmap = G.ExpBMaps[G.ExpCount[i] + 1];
            if (G.ExpCount[i] === 0 && G.ExpDir[i] > 0){
              await C.StealTrack(EXP_CHANNEL);
              await C.PlaySample(G.ExpSample, s16(maxFrame * 100 + 300),
                (G.ExpSize - (4 - maxFrame) * 1000) | 0, EXP_CHANNEL, MAX_VOLUME);
            }
          } else
            bmap = G.SmokeBMaps[G.ExpCount[i]];
          xsize = bmap.Flags & 0xFF;
          ysize = bmap.Rows;
          xoff = cdiv(xsize, 2);
          yoff = cdiv(ysize, 2);
          x = s16(G.ExpX[i] - xoff - G.RealSXPos);
          y = s16(G.ExpY[i] - yoff - G.RealSYPos);
          await C.BlitClip(x, y, bmap);
          if (G.ExpType[i] === EXPLOSION && !G.TankFlag
              && x + xoff > G.DudeX - xoff
              && x + xoff < G.DudeX + xoff
              && y + yoff > G.DudeY - yoff
              && y + yoff < G.DudeY + yoff){
            G.GameOver = 1;
            G.DudeFried = 1;
          }
          if (G.ExpCount[i] > 1)
            await C.KillAnt(G.ExpX[i], G.ExpY[i], G.ExpW[i], G.ExpH[i], 0);
          G.ExpCount[i] = s16(G.ExpCount[i] + G.ExpDir[i]);
          if (G.ExpCount[i] === maxFrame){
            G.ExpDir[i] = -1;
            if (G.ExpType[i] === EXPLOSION){
              if ((await C.CheckMapObs(G.ExpX[i], G.ExpY[i])) & OBS_BREAKABLE){
                await C.ShowRubble(s16(G.ExpX[i] - 16), s16(G.ExpY[i] - 10), RUBBLE_LEFT);
                await C.ShowRubble(s16(G.ExpX[i] + 16), s16(G.ExpY[i] - 10), RUBBLE_RIGHT);
              }
            }
          }
          if (G.ExpType[i] === SMOKE && G.ExpDir[i] === -1 && G.ExpCount[i] === SMOKE_LAST)
            G.ExpCount[i] = -1;
        } else
          G.ExpWait[i]--;
      }
    }
    if (!G.ExpOn){
      await C.Quiet(EXP_CHANNEL);
      await C.ResumeTrack(EXP_CHANNEL);
    }
  }

  return { InitExplode, Explosion, DoExplode };
});
