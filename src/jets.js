// src/jets.js - port of src/c/jets.c (CODE $14884-$14DC0), Cinemaware's
// JETS.C: the air strike. The crosshair (WCRS) runs round the screen
// border with the latched stick (AltJ*); a fire press picks the edge(s)
// and so the flight direction, three jets in a V cross the map, holding
// fire drops bombs (Explosion) every second frame.
//   InitJets, LoadJets, MoveWCurs, ChoseJetDir, DropBombs, DrawJets
//
// Owns DATA D_24C02-D_24C2E (JetXOff1/2, JetYOff1/2, JetSamp = 0,
// JetButton = 0) and BSS D_2ABA4-D_2ABEA (JetOff .. JetSampSize).
//
// @sync: none.
import { C, G, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('jets', () => {
  const NUMJETS = 8, MAXJETS = 3, MAXXSPEED = 24, MAXYSPEED = 20;
  const JRIGHT = 1, JLEFT = 2, JDOWN = 4, JUP = 8;
  const JRIGHTDN = JRIGHT | JDOWN, JLEFTDN = JLEFT | JDOWN, JRIGHTUP = JRIGHT | JUP, JLEFTUP = JLEFT | JUP;
  const NO_DIR = 1000;
  const WCURS_LEFT = 15, WCURS_RIGHT = 294, WCURS_TOP = 10, WCURS_BOTTOM = 181, WCURS_MAXSPD = 10;
  const JET_START_LEFT = -40, JET_START_RIGHT = 320, JET_START_TOP = -32, JET_START_BOTTOM = 200;
  const JET_CHANNEL = 2, JET_VOLUME = 63;
  const SHADOW_DX = 60, SHADOW_DY = 35, SHADOW_COLOUR = 23;
  const NEAR_LEFT = -100, NEAR_RIGHT = 400, NEAR_TOP = -100, NEAR_BOTTOM = 300;
  const EXPLOSION = 1, BOMB_LASTFRAME = 4, BOMB_DELAY = 5, BOMB_KILL_DX = -16, BOMB_KILL_DY = -10;
  const NUM_STRIKES = 4;

  // DATA
  G.JetXOff1 = [-32, 32, 0, -32, 0, 0, 0, -32, -32, 32];
  G.JetXOff2 = [-32, 32, 0, 32, -32, 32, 0, 32, 0, 0];
  G.JetYOff1 = [-32, -32, 0, -32, -32, -32, 0, 32, 0, 0];
  G.JetYOff2 = [32, 32, 0, -32, 0, 0, 0, 32, 32, 32];
  G.JetSamp = 0;
  G.JetButton = 0;
  // BSS
  G.JetOff = 0; G.JetXSpeed = 0; G.JetYSpeed = 0; G.JetDir = 0; G.OldJetDir = 0;
  G.JetX = new Array(MAXJETS).fill(0); G.JetY = new Array(MAXJETS).fill(0);
  G.JetsToUse = 0; G.JetCount = 0; G.WCursX = 0; G.WCursY = 0; G.WCurSpd = 0;
  G.JetBMaps = new Array(NUMJETS).fill(0); G.WCursor = 0;
  G.JetDirChosen = 0; G.JetNoise = 0; G.JetSampPer = 0; G.JetSampSize = 0;

  // $14884
  async function InitJets(){
    G.JetDir = NO_DIR;
    G.OldJetDir = NO_DIR;
    G.JetDirChosen = 0;
    G.JetsOn = 1;
    G.WCursX = WCURS_LEFT;
    G.WCursY = WCURS_TOP;
    G.WCurSpd = 1;
    G.JetNoise = 0;
    if (G.JetCount)
      G.JetCount--;
  }

  // $148C2
  async function LoadJets(){
    await C.LoadGroup("JETS", NUMJETS, G.JetBMaps);
    G.WCursor = await C.LoadSmshBrush("WCRS");
    G.JetsToUse = MAXJETS;
    G.JetsOn = 0;
    G.JetCount = NUM_STRIKES;
  }

  // $14906
  async function MoveWCurs(edge_only){
    if (G.AltJX || G.AltJY){
      if (G.WCurSpd < WCURS_MAXSPD)
        G.WCurSpd++;
    } else
      G.WCurSpd = 1;
    const mx = u16(u16(G.AltJX) * u16(G.WCurSpd)), my = u16(u16(G.AltJY) * u16(G.WCurSpd));
    if (edge_only){
      if (G.WCursY === WCURS_TOP || G.WCursY === WCURS_BOTTOM)
        G.WCursX = s16(G.WCursX + mx);
      if (G.WCursX === WCURS_LEFT || G.WCursX === WCURS_RIGHT)
        G.WCursY = s16(G.WCursY + my);
    } else {
      G.WCursX = s16(G.WCursX + mx);
      G.WCursY = s16(G.WCursY + my);
    }
    if (G.WCursX < WCURS_LEFT) G.WCursX = WCURS_LEFT;
    if (G.WCursX > WCURS_RIGHT) G.WCursX = WCURS_RIGHT;
    if (G.WCursY < WCURS_TOP) G.WCursY = WCURS_TOP;
    if (G.WCursY > WCURS_BOTTOM) G.WCursY = WCURS_BOTTOM;
    await C.BlitClip(G.WCursX - G.SXCount, G.WCursY + G.SYCount, G.WCursor);
  }

  // $149DC
  async function ChoseJetDir(){
    if (G.JetDir < NO_DIR && !G.AltJTrig)
      G.JetDirChosen = 1;
    if (G.AltJTrig && G.JetDir === NO_DIR){
      G.JetYSpeed = 0;
      G.JetXSpeed = 0;
      G.JetDir = 0;
      if (G.WCursX === WCURS_LEFT){ G.WCursX = JET_START_LEFT; G.JetDir |= JRIGHT; G.JetXSpeed = MAXXSPEED; }
      if (G.WCursX === WCURS_RIGHT){ G.WCursX = JET_START_RIGHT; G.JetDir |= JLEFT; G.JetXSpeed = -MAXXSPEED; }
      if (G.WCursY === WCURS_TOP){ G.WCursY = JET_START_TOP; G.JetDir |= JDOWN; G.JetYSpeed = MAXYSPEED; }
      if (G.WCursY === WCURS_BOTTOM){ G.WCursY = JET_START_BOTTOM; G.JetDir |= JUP; G.JetYSpeed = -MAXYSPEED; }
      G.JetX[0] = s16(G.WCursX + G.RealSXPos);
      G.JetY[0] = s16(G.WCursY + G.RealSYPos);
      G.JetX[1] = s16(G.JetXOff1[G.JetDir - 1] + G.JetX[0]);
      G.JetY[1] = s16(G.JetYOff1[G.JetDir - 1] + G.JetY[0]);
      G.JetX[2] = s16(G.JetXOff2[G.JetDir - 1] + G.JetX[0]);
      G.JetY[2] = s16(G.JetYOff2[G.JetDir - 1] + G.JetY[0]);
      await C.PlaySample(G.JetSamp, G.JetSampPer, G.JetSampSize, JET_CHANNEL, JET_VOLUME);
      G.JetNoise = 1;
    } else
      await MoveWCurs(1);
  }

  // $14B24
  async function DropBombs(){
    let i;
    for (i = 0; i < G.JetsToUse; i++)
      await C.Explosion(G.JetX[i], G.JetY[i], BOMB_LASTFRAME, BOMB_DELAY,
        EXPLOSION, BOMB_KILL_DX, BOMB_KILL_DY);
  }

  // $14B7C
  async function DrawJets(){
    let i;
    const jx = new Array(MAXJETS), jy = new Array(MAXJETS);
    if (!G.JetDirChosen)
      await ChoseJetDir();
    else {
      if (G.JetNoise){
        G.JetNoise = 0;
        await C.Quiet(JET_CHANNEL);
      }
      if (G.AltJTrig){
        if (!G.JetButton){
          G.JetButton = 1;
          await DropBombs();
        } else
          G.JetButton = 0;
      }
      if (G.JetDir !== G.OldJetDir){
        switch (G.JetDir){
        case JRIGHT: G.JetOff = 2; break;
        case JLEFT: G.JetOff = 3; break;
        case JDOWN: G.JetOff = 1; break;
        case JUP: G.JetOff = 0; break;
        case JRIGHTUP: G.JetOff = 6; break;
        case JRIGHTDN: G.JetOff = 4; break;
        case JLEFTUP: G.JetOff = 7; break;
        case JLEFTDN: G.JetOff = 5; break;
        case 0: break;
        }
      }
      G.JetsOn = 0;
      for (i = 0; i < G.JetsToUse; i++){
        G.JetX[i] = s16(G.JetX[i] + G.JetXSpeed);
        G.JetY[i] = s16(G.JetY[i] + G.JetYSpeed);
        jx[i] = s16(G.JetX[i] - G.RealSXPos);
        jy[i] = s16(G.JetY[i] - G.RealSYPos);
        await C.BlitClipShad(jx[i] + SHADOW_DX, jy[i] + SHADOW_DY, G.JetBMaps[G.JetOff], SHADOW_COLOUR);
      }
      for (i = 0; i < G.JetsToUse; i++){
        await C.BlitClip(jx[i], jy[i], G.JetBMaps[G.JetOff]);
        if (jx[i] > NEAR_LEFT && jx[i] < NEAR_RIGHT && jy[i] > NEAR_TOP && jy[i] < NEAR_BOTTOM)
          G.JetsOn = 1;
      }
      G.OldJetDir = G.JetDir;
      G.AltJFlag = G.JetsOn;
    }
  }

  return { InitJets, LoadJets, MoveWCurs, ChoseJetDir, DropBombs, DrawJets };
});
