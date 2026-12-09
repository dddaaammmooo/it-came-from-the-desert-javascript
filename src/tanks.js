// src/tanks.js - port of src/c/tanks.c (CODE $14DC0-$15E20), Cinemaware's
// TANKS.C: the National Guard tanks of the war game. Up to four tanks stand
// near the start screen; the hero can get in and drive one (stick drives
// and turns the hull, button + left/right swings the turret, release fires,
// release + up/down at rest gets out); the others guard on their own and
// shoot while an ant is in range. Ants touching a tank wear it down.
//   AbsVal, InitTanks, LoadTanks, InitTankColl, TankXSize, TankYSize,
//   CheckTank, SelectTank, SetGunOff, TurnTurret, FireTank, MoveTank,
//   TankCollision, DoTanks (with its #asm terrain test of the four corners)
//
// Owns DATA D_24C30-D_24D5F (GunXOff .. TankStartDir, DeadInTank) and BSS
// D_2ABF2-D_2ACFF (ChkX .. TankCount), and the data/BSS of the terrain
// routines that follow (wterrain.js reads them): RubbleTiles, CraterBR/BL/
// TL/TR, CraterX/Y, unused_24DCA, ObsTile, NewTile* (D_24D60-D_24E01,
// D_2AD00-D_2AD1B).
//
// @sync: AbsVal, InitTankColl, TankXSize, TankYSize, CheckTank (the ants'
// #asm-derived AntObs calls it), SetGunOff, TurnTurret, TankCollision.
//
// Not ported literally:
//  - FireTank's KillAnt(x, y, 4, 4, 1L): the long 1 is read by KillAnt's
//    16-bit kflag as its first word, 0; the port passes 0 (same effect: the
//    ant is really killed).
//  - TurnTurret falls off its end while waiting (no return value); here it
//    returns undefined. Its callers never use that value.
//  - After MoveTank lets the hero out, CurrTank is -1 and the #asm test
//    reads the word before TankX/TankY; the port reads 0 there and
//    TankCollision does not write TankX[-1] (TXSpd/TYSpd are 0 then, so
//    nothing changes on the Amiga either).
import { C, G, cdiv, defineUnit, s16 } from "../runtime/core.js";

defineUnit('tanks', () => {
  const NUMTANKS = 4, NUMDIRS = 4, TNKBODYS = 8, TNKGUNS = 9, DEADGUN = 8;
  const MAXTANKSPD = 2, TANKFIREWAIT = -15, TANKHITS = 25, SHELLFRAMES = 15;
  const TURNDELAY = 4, GUNDELAY = 2, MAXTURRET = 2;
  const TANKSON = 8, EXPLOSION = 1, ENGINECHAN = 2, MAXVOLUME = 63;
  const JRIGHT = 1, JLEFT = 2, JDOWN = 4, JUP = 8;
  const JRIGHTDN = 5, JLEFTDN = 6, JRIGHTUP = 9, JLEFTUP = 10;
  void NUMDIRS;

  // ---- DATA ----
  G.GunXOff = [5, 5, 2, -6, 3, -2, 3, -2];
  G.GunYOff = [-4, 3, 5, 5, 3, 4, -1, -2];
  G.TankXOff = [0, 0, 4, 1, 7, 4, 5, 3];
  G.TankYOff = [0, 5, -2, -2, 7, 5, 5, 2];
  G.RealOffs = [0, 6, 2, 4, 1, 5, 3, 7];                 // heading -> frame
  G.RealJOffs = [0, 2, 3, 0, 1, 4, 5, 0, 0, 6, 7];       // stick -> frame
  G.StickOffs = [0, 2, 6, 0, 4, 3, 5, 0, 0, 1, 7];       // stick -> heading
  G.DirOffs = [JUP, JRIGHTUP, JRIGHT, JRIGHTDN, JDOWN, JLEFTDN, JLEFT, JLEFTUP];
  G.OppositeDir = [0, JLEFT, JRIGHT, 0, JUP, JLEFTUP, JRIGHTUP, 0, JDOWN, JLEFTDN, JRIGHTDN];
  G.ChkXOffs = [0, 27, 27, 0, 22, 32, 32, 0, 22, 31, 31];
  G.ChkYOffs = [0, 18, 18, 0, 25, 30, 30, 0, 25, 30, 30];
  G.DeadInTank = 0;
  G.TankXStart = [[220, 210, 210, 160], [160, 170, 170, 220], [160, 220, 100, 160], [160, 220, 100, 160]];
  G.TankYStart = [[100, 140, 60, 100], [100, 140, 60, 100], [100, 90, 90, 60], [100, 110, 110, 160]];
  G.TankStartDir = [
    [JRIGHT, JRIGHTDN, JRIGHTUP, JLEFT],
    [JLEFT, JLEFTDN, JLEFTUP, JRIGHT],
    [JDOWN, JRIGHTDN, JLEFTDN, JUP],
    [JUP, JRIGHTUP, JLEFTUP, JDOWN],
  ];
  // the terrain routines' data (wterrain.js)
  G.RubbleTiles = [0x160, 0x161, 0x170, 0x171, 0x172, 0x173, 0x182, 0x183,
    0x184, 0x185, 0x186, 0x194, 0x195, 0x196, 0x197];
  G.CraterBR = [0x264, 0x266, 0x268, 0x26A, 0x26C, 0x26E, 0x270, 0x272, 0x274];
  G.CraterBL = [0x252, 0x254, 0x256, 0x258, 0x25A, 0x25C, 0x25E, 0x260, 0x262];
  G.CraterTL = [0x253, 0x255, 0x257, 0x259, 0x25B, 0x25D, 0x25F, 0x261, 0x263];
  G.CraterTR = [0x265, 0x267, 0x269, 0x26B, 0x26D, 0x26F, 0x271, 0x273, 0x275];
  G.CraterX = 0;
  G.CraterY = 0;
  G.unused_24DCA = [10, 28, 46, 64, 82, 100, 118, 136, 154, 172, 122, 140, 158, 190,
    194, 231, 249, 267, 285, 191, 191, 191, 191, 191, 174, 192, 193, 176];

  // ---- BSS ----
  const arr = () => new Array(NUMTANKS).fill(0);
  G.ChkX = 0; G.ChkY = 0;
  G.TankBMaps = new Array(TNKBODYS).fill(0);
  G.TnkGunBMaps = new Array(TNKGUNS).fill(0);
  G.TankX = arr(); G.TankY = arr(); G.TankDir = arr(); G.TankCounter = arr();
  G.TankOff = arr(); G.OldTankDir = arr(); G.TankDead = arr(); G.TankDeadCnt = arr();
  G.FireXOff = arr(); G.FireYOff = arr(); G.TankGunOff = arr(); G.TankGunDir = arr();
  G.CurrTank = 0; G.TankDly = 0; G.GunDlay = arr(); G.TankButtCnt = 0;
  G.TankFireCnt = arr(); G.TankShotX = arr(); G.TankShotY = arr(); G.NoGunTurn = 0;
  G.TankFire = arr(); G.TXSpd = 0; G.TYSpd = 0; G.TankSound = 0;
  G.TurretLimit = arr(); G.TurretDir = arr(); G.AntsInRange = arr();
  G.TankSample = 0; G.TankIdle = 0; G.TankPer = 0; G.TankIPer = 0;
  G.TankSize = 0; G.TankISize = 0; G.ActiveTanks = 0; G.TankCount = 0;
  G.unused_2AD00 = 0; G.ObsTile = 0;
  G.NewTileC = 0; G.NewTileE = 0; G.NewTileW = 0; G.NewTileS = 0; G.unused_2AD0C = 0;
  G.NewTileN = 0; G.NewTileSE = 0; G.NewTileNE = 0; G.NewTileSW = 0; G.NewTileNW = 0;
  G.unused_2AD18 = 0;

  // $14DC0 /* @sync */
  function AbsVal(val){
    if (val < 0) val = s16(-val);
    return val;
  }

  // $14DD6
  async function InitTanks(){
    G.TankSound = 0;
    G.TankFlag = 0;
    G.TankButtCnt = 0;
    G.TankDly = 0;
    G.CurrTank = -1;
    G.NoGunTurn = 1;
  }

  // $14DFA
  async function LoadTanks(numTanks){
    let i;
    if (G.CurrAntDir < 0) G.CurrAntDir = 3;
    G.ActiveTanks = numTanks;
    if (G.ActiveTanks > NUMTANKS) G.ActiveTanks = NUMTANKS;
    G.TankCount = G.ActiveTanks;
    await C.LoadGroup("TANK", TNKBODYS, G.TankBMaps);
    await C.LoadGroup("TCAN", TNKGUNS, G.TnkGunBMaps);
    for (i = 0; i < G.ActiveTanks; i++){
      G.TankX[i] = s16(G.TankXStart[G.CurrAntDir][i] + (G.StartXPos << 4));
      G.TankY[i] = s16(G.TankYStart[G.CurrAntDir][i] + G.StartYPos * 10);
      G.TankDir[i] = G.OldTankDir[i] = G.TankStartDir[G.CurrAntDir][i];
      G.TankDead[i] = 0;
      G.TankOff[i] = G.RealJOffs[G.TankDir[i]];
      G.TankGunOff[i] = G.TankOff[i];
      G.TankDeadCnt[i] = 0;
      G.TankCounter[i] = G.StickOffs[G.TankDir[i]];
      G.TankGunDir[i] = G.TankCounter[i];
      G.TankFire[i] = 0;
      G.TankFireCnt[i] = TANKFIREWAIT + 1;
      G.GunDlay[i] = 0;
      G.TurretLimit[i] = 0;
      if (await C.Range(1000) < 500)
        G.TurretDir[i] = 1;
      else
        G.TurretDir[i] = -1;
    }
  }

  // $15008 /* @sync */
  function InitTankColl(){
    for (let i = 0; i < G.ActiveTanks; i++) G.AntsInRange[i] = 0;
  }

  // $15034 /* @sync */
  function TankXSize(tankNum){ return G.ChkXOffs[G.TankDir[tankNum]]; }
  // $15058 /* @sync */
  function TankYSize(tankNum){ return G.ChkYOffs[G.TankDir[tankNum]]; }

  // $1507C /* @sync */
  function CheckTank(x, y){
    let i, tx, ty, tw, th;
    if (G.WGameFlag & TANKSON){
      for (i = 0; i < G.ActiveTanks; i++){
        if (!G.TankDead[i]){
          tx = G.TankX[i];
          ty = G.TankY[i];
          if (x > tx - 150 && x < tx + 160 && y > ty - 75 && y < ty + 100){
            G.AntsInRange[i] = 1;
            tw = G.TankBMaps[G.TankOff[i]].Flags & 0xFF;
            th = G.TankBMaps[G.TankOff[i]].Rows;
            if (x > tx - 16 && x < tx + tw + 4 && y > ty - 10 && y < ty + th + 4){
              G.TankDeadCnt[i] = s16(G.TankDeadCnt[i] + 1);
              if (G.TankDeadCnt[i] === TANKHITS){
                G.TankDead[i] = 1;
                if (G.CurrTank === i && G.TankFlag){
                  G.GameOver = 1;
                  G.DeadInTank = 1;
                }
                G.TankCount--;
              }
              return 1;
            }
          }
        }
      }
    }
    return 0;
  }

  // $151E6
  async function SelectTank(){
    let i;
    G.TankFlag = 0;
    for (i = 0; i < G.ActiveTanks; i++){
      if (!G.TankDead[i] && G.RealDudeX > G.TankX[i] &&
          G.RealDudeX < G.TankX[i] + TankXSize(i) &&
          G.RealDudeY > G.TankY[i] && G.RealDudeY < G.TankY[i] + TankYSize(i)){
        G.CurrTank = i;
        G.TankFlag = 1;
        G.DudeFlag = 0;
        G.SYSpeed = 0;
        G.SXSpeed = 0;
      }
    }
  }

  // $152A6 /* @sync */
  function SetGunOff(oldDir, newDir){
    let gunDir = G.TankGunDir[G.CurrTank] - (G.StickOffs[oldDir] - G.StickOffs[newDir]);
    if (gunDir > TNKBODYS - 1) gunDir -= TNKBODYS;
    if (gunDir < 0) gunDir += TNKBODYS;
    G.TankGunDir[G.CurrTank] = gunDir;
    return G.RealOffs[gunDir];
  }

  // $15312 /* @sync */
  function TurnTurret(tankNum, dir){
    let gunDir;
    if (!G.GunDlay[tankNum]){
      G.GunDlay[tankNum] = GUNDELAY;
      gunDir = G.TankGunDir[tankNum];
      gunDir += dir;
      G.TurretLimit[tankNum] += dir;
      if (G.TurretLimit[tankNum] > MAXTURRET || G.TurretLimit[tankNum] < -MAXTURRET){
        G.TurretLimit[tankNum] -= dir;
        return 0;
      }
      if (gunDir < 0) gunDir = TNKBODYS - 1;
      if (gunDir > TNKBODYS - 1) gunDir = 0;
      G.TankGunDir[tankNum] = gunDir;
      G.TankGunOff[tankNum] = G.RealOffs[gunDir];
      return 1;
    }
    G.GunDlay[tankNum]--;
  }

  // $1540A
  async function FireTank(tankNum){
    let gunDir, x, y, tdir;
    if (G.TankFire[tankNum]){
      G.TankFire[tankNum] = 0;
      gunDir = G.TankGunDir[tankNum];
      G.FireYOff[tankNum] = 0;
      G.FireXOff[tankNum] = 0;
      if (gunDir > 0 && gunDir < 4) G.FireXOff[tankNum] = 5;
      if (gunDir > 4) G.FireXOff[tankNum] = -5;
      if (gunDir > 2 && gunDir < 6) G.FireYOff[tankNum] = 4;
      if (gunDir > 6 || gunDir < 2) G.FireYOff[tankNum] = -4;
      G.TankShotX[tankNum] = s16(G.TankX[tankNum] + cdiv(G.TankBMaps[G.TankOff[tankNum]].Flags & 0xFF, 2));
      G.TankShotY[tankNum] = s16(cdiv(G.TankBMaps[G.TankOff[tankNum]].Rows, 2) + G.TankY[tankNum]);
      G.TankFireCnt[tankNum] = SHELLFRAMES;
    }
    if (G.TankFireCnt[tankNum] > 0){
      G.TankShotX[tankNum] = s16(G.TankShotX[tankNum] + G.FireXOff[tankNum]);
      G.TankShotY[tankNum] = s16(G.TankShotY[tankNum] + G.FireYOff[tankNum]);
      x = G.TankShotX[tankNum];
      y = G.TankShotY[tankNum];
      await C.BlitClip(s16(x - G.RealSXPos), s16(y - G.RealSYPos), G.ExpBMaps[0]);
      // KillAnt(x, y, 4, 4, 1L): kflag reads the long's first word, 0
      if (await C.KillAnt(x, y, 4, 4, 0))
        G.TankFireCnt[tankNum] = 1;
      if (--G.TankFireCnt[tankNum] === 0)
        await C.Explosion(x, y, 4, 0, EXPLOSION, 4, 4);
    } else if (tankNum !== G.CurrTank && G.AntsInRange[tankNum] && !G.TankDead[tankNum]){
      if (--G.TankFireCnt[tankNum] === TANKFIREWAIT){
        G.GunDlay[tankNum] = 0;
        tdir = G.TurretDir[tankNum];
        if (TurnTurret(tankNum, tdir))
          G.TankFire[tankNum] = 1;
        else {
          G.TankFireCnt[tankNum]++;
          G.TurretDir[tankNum] = -tdir;
        }
      }
    } else
      G.TankFireCnt[tankNum] = 0;
  }

  // $15754
  async function MoveTank(){
    let tdir, cdir, ddir;
    const ct = G.CurrTank;
    if (G.TrigRelease){
      G.TrigRelease = 0;
      if (G.WJY && !G.SXSpeed && !G.SYSpeed){
        G.DudeStart = 1;
        G.DudeFlag = 1;
        G.StartDudeX = G.RealDudeX;
        G.StartDudeY = G.RealDudeY;
        G.TankFlag = 0;
        G.DudeX = s16(G.TankX[ct] - 5 - G.RealSXPos);
        G.DudeY = s16(G.TankY[ct] + 5 - G.RealSYPos);
        G.CurrTank = -1;
        await C.RealQuiet(ENGINECHAN);
        G.TankButtCnt = 0;
        G.NoGunTurn = 1;
        G.ButtonCount = 0;
        return;
      }
      if (!G.TankFireCnt[ct])
        G.TankFire[ct] = 1;
    }
    if (G.JoyTrig){
      G.TankButtCnt = s16(G.TankButtCnt + 1);
      if (G.WJX){
        G.NoGunTurn = 0;
        TurnTurret(ct, G.WJX);
      }
    } else {
      G.TankButtCnt = 0;
      G.NoGunTurn = 1;
      if (G.JDir){
        if (G.TankDir[ct] !== G.JDir && G.OppositeDir[G.TankDir[ct]] !== G.JDir){
          if (!G.TankDly){
            G.TankDly = TURNDELAY;
            cdir = G.TankCounter[ct];
            ddir = G.StickOffs[G.JDir];
            tdir = cdir - ddir;
            if (tdir > 4 || tdir < 0 && tdir > -4)
              tdir = 1;
            else
              tdir = -1;
            cdir += tdir;
            if (cdir >= TNKBODYS) cdir = 0;
            if (cdir < 0) cdir = TNKBODYS - 1;
            G.TankDir[ct] = G.DirOffs[cdir];
            G.TankCounter[ct] = cdir;
          } else
            G.TankDly--;
        } else {
          G.TYSpd = 0;
          G.TXSpd = 0;
          if (G.JDir & JRIGHT) G.TXSpd = MAXTANKSPD;
          if (G.JDir & JLEFT) G.TXSpd = -MAXTANKSPD;
          if (G.JDir & JUP) G.TYSpd = -MAXTANKSPD;
          if (G.JDir & JDOWN) G.TYSpd = MAXTANKSPD;
          G.SYSpeed = AbsVal(G.TYSpd);
          G.SXSpeed = AbsVal(G.TXSpd);
          G.TankX[ct] = s16(G.TankX[ct] + G.TXSpd);
          G.DudeX = s16(G.DudeX + G.TXSpd);
          G.TankY[ct] = s16(G.TankY[ct] + G.TYSpd);
          G.DudeY = s16(G.DudeY + G.TYSpd);
        }
        if (!G.TankSound){
          await C.PlaySample(G.TankSample, G.TankPer, G.TankSize, ENGINECHAN, MAXVOLUME);
          G.TankSound = 1;
        }
      } else {
        await C.PlaySample(G.TankIdle, G.TankIPer, G.TankISize, ENGINECHAN, MAXVOLUME);
        G.TankSound = 0;
        G.SYSpeed = 0;
        G.TYSpd = 0;
        G.SXSpeed = 0;
        G.TXSpd = 0;
      }
    }
    G.ChkX = TankXSize(G.CurrTank);
    G.ChkY = TankYSize(G.CurrTank);
    G.ScrollDir = 0;
    if (G.DudeX > 190) G.ScrollDir |= JRIGHT;
    if (G.DudeX < 110) G.ScrollDir |= JLEFT;
    if (G.DudeY > 150) G.ScrollDir |= JDOWN;
    if (G.DudeY < 50) G.ScrollDir |= JUP;
  }

  // $15A86 /* @sync */
  function TankCollision(){
    if (G.CurrTank >= 0){                 // (see header: CurrTank -1 after getting out)
      G.TankX[G.CurrTank] = s16(G.TankX[G.CurrTank] - G.TXSpd);
      G.TankY[G.CurrTank] = s16(G.TankY[G.CurrTank] - G.TYSpd);
    }
    G.DudeX = s16(G.DudeX - G.TXSpd);
    G.DudeY = s16(G.DudeY - G.TYSpd);
    G.TYSpd = 0;
    G.TXSpd = 0;
    G.SYSpeed = 0;
    G.SXSpeed = 0;
  }

  // $15AD6
  async function DoTanks(){
    let i, x, y, gx, gy, dir, toff, goff, gnoff;
    for (i = 0; i < G.ActiveTanks; i++){
      await FireTank(i);
      x = G.TankX[i];
      y = G.TankY[i];
      toff = G.TankOff[i];
      goff = gnoff = G.TankGunOff[i];
      dir = G.TankDir[i];
      gx = s16(G.GunXOff[goff] + G.TankXOff[toff] + x);
      gy = s16(G.GunYOff[goff] + G.TankYOff[toff] + y);
      if (G.TankDead[i]){
        gnoff = DEADGUN;
        gx = s16(cdiv(G.TankBMaps[toff].Flags & 0xFF, 2) - cdiv(G.TnkGunBMaps[gnoff].Flags & 0xFF, 2) + x);
        gy = s16(cdiv(G.TankBMaps[toff].Rows, 2) - cdiv(G.TnkGunBMaps[gnoff].Rows, 2) + y);
      }
      if (G.CurrTank === i && G.JDir && G.OldTankDir[i] !== dir){
        G.TankOff[i] = G.RealJOffs[dir];
        G.TankGunOff[i] = SetGunOff(G.OldTankDir[i], dir);
        G.OldTankDir[i] = dir;
      }
      await C.BlitClip(s16(x - G.RealSXPos), s16(y - G.RealSYPos), G.TankBMaps[toff]);
      await C.BlitClip(s16(gx - G.RealSXPos), s16(gy - G.RealSYPos), G.TnkGunBMaps[gnoff]);
      if (G.TankFlag){
        if (i !== G.CurrTank){
          if (G.TankX[G.CurrTank] + G.ChkX > x &&
              G.TankX[G.CurrTank] < G.ChkXOffs[dir] + x &&
              G.TankY[G.CurrTank] + G.ChkY > y &&
              G.TankY[G.CurrTank] < G.ChkYOffs[dir] + y)
            TankCollision();
        } else {
          await MoveTank();
          // #asm: the four corners of the driven tank's box against the terrain
          const ct = G.CurrTank;
          let d2 = ct >= 0 ? G.TankX[ct] : 0;           // d2/d3 = TankX/Y[CurrTank]
          let d3 = ct >= 0 ? G.TankY[ct] : 0;
          d2 = s16(d2 - G.RealSXPos);                    // to screen coordinates
          d3 = s16(d3 - G.RealSYPos);
          // each corner: CheckObs -> obstacle byte; $84 keeps bit 7 and bit 2
          if ((C.CheckObs(d2, d3) & 0x84) ||                          // top left
              (C.CheckObs(s16(d2 + G.ChkX), d3) & 0x84) ||            // top right
              (C.CheckObs(s16(d2 + G.ChkX), s16(d3 + G.ChkY)) & 0x84) || // bottom right
              (C.CheckObs(d2, s16(d3 + G.ChkY)) & 0x84))              // bottom left
            TankCollision();                                          // undo the step
        }
      } else
        await SelectTank();
    }
  }

  return { AbsVal, InitTanks, LoadTanks, InitTankColl, TankXSize, TankYSize, CheckTank,
    SelectTank, SetGunOff, TurnTurret, FireTank, MoveTank, TankCollision, DoTanks };
});
