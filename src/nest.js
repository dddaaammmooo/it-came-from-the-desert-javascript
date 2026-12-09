// src/nest.js - port of src/c/nest.c (CODE $17AC2-$17CEC), Cinemaware's
// NEST.C: the rock arrow (LoadRockArrow, DrawRockArrow) and the ant nest's
// animation and entrance (LoadNest, DrawNest). Also holds BigMapData, the
// war-map position of every place.
//
// Owns DATA D_24E0E-D_24EB1 (BigMapData[40], NestX, NestY) and BSS
// D_2ADEE-D_2AE23 (NestBMaps, RockArrow, NestOff, NestDly, NestWait,
// NestOpenWait, NestAntStart, NoNest, and scrollvbi's ScrollShiftX,
// ScrollShiftY, SYLimit, which the linker placed here).
//
// @sync: none.
import { C, G, defineUnit, jstr, s16 } from "../runtime/core.js";

defineUnit('nest', () => {
  const NUMNESTS = 8, NEST_OPEN = 4, NEST_LAST = NUMNESTS - 1, NEST_SIZE = 32;
  const NEST_MOUTH = 20, NEST_DELAY = 2, NEST_REST = 20, MAX_NEST_ANTS = 8;
  const WSCREEN_W = 320, WSCREEN_H = 200;
  const ROCKARWEVENT = 49, EV_ANT_WAR = 233, MINE1 = 0;

  G.BigMapData = [
    [7968, 7720], [6496, 5810], [8656, 4060], [10256, 4050], [11520, 4050],
    [10032, 7630], [8112, 6410], [8208, 5250], [8140, 8148], [0, 0],
    [0, 0], [7152, 4880], [8064, 4670], [9584, 4660], [11264, 4870],
    [7060, 4682], [9312, 4140], [8016, 7140], [12538, 4150], [7520, 6860],
    [11330, 5640], [11200, 6450], [9044, 5934], [9510, 6026], [10564, 5796],
    [10440, 5052], [9038, 7308], [9312, 5028], [9534, 5676], [9272, 6026],
    [9326, 5688], [9366, 5832], [9366, 5804], [9702, 5960], [9260, 5500],
    [9260, 5500], [9260, 5500], [9260, 5500], [10006, 6828], [9100, 7708],
  ].map(([x, y]) => ({ x, y }));
  G.NestX = 8140;
  G.NestY = 8148;
  G.NestBMaps = new Array(NUMNESTS).fill(0);
  G.RockArrow = 0; G.NestOff = 0; G.NestDly = 0; G.NestWait = 0;
  G.NestOpenWait = 0; G.NestAntStart = 0; G.NoNest = 0;
  G.ScrollShiftX = 0; G.ScrollShiftY = 0; G.SYLimit = 0;

  // $17AC2
  async function LoadRockArrow(){
    G.RockArrow = await C.LoadSmshBrush("RARW");
  }

  // $17ADE
  async function DrawRockArrow(){
    let x, y;
    if (await C.CheckEvent(ROCKARWEVENT)){
      x = s16(G.BigMapData[MINE1].x - G.RealSXPos);
      y = s16(G.BigMapData[MINE1].y - G.RealSYPos + WSCREEN_H);
      await C.BlitClip(x, y, G.RockArrow);
    }
  }

  // $17B22
  async function LoadNest(){
    await C.LoadGroup("NEST", NUMNESTS, G.NestBMaps);
    G.NestOff = 0;
    G.NestWait = NEST_REST;
    G.NestDly = NEST_DELAY;
    G.NoNest = 0;
    G.NestFlag = 0;
    G.NestAntStart = 1;
    if (await C.CheckEvent(EV_ANT_WAR))
      G.NestOpenWait = G.TotalAntsKilled;
    else
      G.NestOpenWait = 0;
    if (jstr(G.AntMapData[G.DDay]).length === 0)
      G.NoNest = 1;
  }

  // $17B9C
  async function DrawNest(){
    let x, y;
    if (G.NoNest) return;
    x = s16(G.NestX - G.RealSXPos);
    y = s16(G.NestY - G.RealSYPos);
    if (x > -NEST_SIZE && x < WSCREEN_W && y > -NEST_SIZE && y < WSCREEN_H){
      if (G.NestWait === 0){
        await C.BlitClip(s16(G.NestX - G.RealSXPos), s16(G.NestY - G.RealSYPos),
          G.NestBMaps[G.NestOff]);
        if (G.NestOff === NEST_OPEN){
          if (G.NestAntStart){
            await C.StartNestAnt();
            G.NestAntStart = 0;
          }
          if (!G.PlaneFlag && !G.TankFlag && G.NestOpenWait &&
              G.RealDudeX > G.NestX && G.RealDudeX < G.NestX + NEST_MOUTH &&
              G.RealDudeY > G.NestY && G.RealDudeY < G.NestY + NEST_MOUTH){
            G.NestFlag = 1;
            G.GameOver = 1;
            G.Success = 1;
          }
        }
        if (G.NestDly === 0){
          G.NestDly = NEST_DELAY;
          if (G.NestOff < NEST_LAST){
            G.NestOff++;
            if (G.NestOff === NEST_OPEN)
              G.NestDly = G.NestOpenWait;
          } else {
            G.NestOff = 0;
            G.NestWait = s16(await C.Range(NEST_REST) + G.TotalAntsKilled);
            G.NestAntStart = 1;
            if (G.NestAnts > MAX_NEST_ANTS)
              G.NoNest = 1;
          }
        } else
          G.NestDly = s16(G.NestDly - 1);
      } else
        G.NestWait = s16(G.NestWait - 1);
    }
  }

  return { LoadRockArrow, DrawRockArrow, LoadNest, DrawNest };
});
