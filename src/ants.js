// src/ants.js - port of src/c/ants.c (CODE $12A84-$13FF6), Cinemaware's
// ANTS.C: the ants of the war game.
//   SetAntDest, AntOnScreen, SetAntStart, InitAnt, StartNestAnt, LoadAnt,
//   NewAntDestY, NewAntDestX, AntCheckDude, FindCloseAnt, DoAntLogic,
//   DrawAnts, DrawDeadAnts, AntCollCheck, AntObs (#asm into wterrain),
//   KillAnt.
// Ants[] (vars.js) holds MAXANTS ants per group of the day; the groups'
// destinations, counts and sides are game.c's AntMapData / AntsAtLocs /
// AntDirs (byte strings {buf, off}, core.js pchar / jstr).
//
// Owns DATA D_24BAA (DeadAntNext = 0) and BSS AntSwarm, TanksAreHere,
// CurrAntLoc, CurrAntDir, AntsHere, AntsLoc, AntSoundOn, PlaneFlown.
//
// @sync: AntOnScreen, AntCollCheck, NewAntDestX, NewAntDestY, SetAntDest,
// FindCloseAnt, AntCheckDude (pure computation; Range and Abs are @sync).
//
// 16-bit semantics: the AniObject positions are unsigned short, the
// chars signed; comparisons that mix an unsigned short field with an int
// are unsigned in Aztec C (both 16 bits), so they compare u16 values.
//
// Not ported literally: AntObs's #asm passes the D1 that CheckMapObs
// leaves (remainder:quotient of (y % 200) / 10) on to DoRubble as the
// d1 noise GetRandom adds in.
import { C, G, cdiv, defineUnit, jstr, pchar, s16, s8, u16 } from "../runtime/core.js";

defineUnit('ants', () => {
  const NUMANTS = 32, NUMDANTS = 8, MAXANTS = 10, MAXDANTS = 30;
  const ANIRIGHT = 1, ANILEFT = 2, ANIDOWN = 4, ANIUP = 8;
  const ANIRTDN = ANIRIGHT | ANIDOWN, ANIRTUP = ANIRIGHT | ANIUP;
  const ANILFDN = ANILEFT | ANIDOWN, ANILFUP = ANILEFT | ANIUP;
  const ANTXOFF = 3, ANTYOFF = 3, ANTDIAGXOFF = 2, ANTDIAGYOFF = 2;
  const FRAME_RIGHT = 0, FRAME_UP = 4, FRAME_RTUP = 8, FRAME_LFUP = 12;
  const FRAME_DOWN = 16, FRAME_RTDN = 20, FRAME_LFDN = 24, FRAME_LEFT = 28;
  const ANT_COLL_W = 35, ANT_COLL_H = 30, WORLD_W = 19200, WORLD_H = 12000;
  const IN_CAVES = d => d > 7 && d < 11, OUT_OF_CAVES = d => d < 8 || d > 10;
  const HILBERS_FIELD = 20;
  const FROM_EAST = 0, FROM_WEST = 1, FROM_SOUTH = 2, FROM_NORTH = 3;
  const AWAY = -1;

  G.DeadAntNext = 0;
  G.AntSwarm = 0; G.TanksAreHere = 0; G.CurrAntLoc = 0; G.CurrAntDir = 0;
  G.AntsHere = 0; G.AntsLoc = 0; G.AntSoundOn = 0; G.PlaneFlown = 0;

  // char of a day's table (signed char)
  const tb = (tab, i) => s8(pchar(tab, i));
  const pset = (p, i, v) => { p.buf[p.off + i] = v; };   // *(p + i) = v
  const Abs = n => C.Abs(n);

  // $12A84 /* @sync */
  function SetAntDest(antNum){
    const a = G.Ants[antNum];
    let dest;
    if (G.DriveEmOff){
      if (u16(a.x) >= u16(G.RealDudeX)) a.dx = WORLD_W;
      else a.dx = 0;
      if (u16(a.y) >= u16(G.RealDudeY)) a.dy = WORLD_H;
      else a.dy = 0;
    } else {
      dest = s16(tb(G.AntMapData[G.DDay], cdiv(antNum, MAXANTS)) - 1);
      if (IN_CAVES(dest)){
        a.dx = u16(G.BigMapData[dest].x + C.Range(640) - 320);
        a.dy = u16(G.BigMapData[dest].y + C.Range(400) - 200);
      } else {
        a.dx = u16(G.BigMapData[dest].x);
        a.dy = u16(G.BigMapData[dest].y);
      }
    }
  }

  // $12C06 /* @sync */
  function AntOnScreen(x, y){
    x = s16(x); y = s16(y);
    if (x >= -16 && x <= 336 && y >= -22 && y <= 222) return 1;
    return 0;
  }

  // $12C34
  async function SetAntStart(antNum){
    let i, sx, sy, dx, dy, dest, dir, num, stepx, stepy, r, offx, offy, here;
    const a = G.Ants[antNum];
    dest = s16(tb(G.AntMapData[G.DDay], cdiv(antNum, MAXANTS)) - 1);
    if (G.AntSwarm) dir = 'Z'.charCodeAt(0);
    else dir = tb(G.AntDirs[G.DDay], cdiv(antNum, MAXANTS));
    here = 0;
    if (G.CurrAntLoc === dest) here = 1;
    num = antNum % MAXANTS;
    if ((num > 7 || G.AntSwarm) && here) a.follow = 1;
    stepy = 0; stepx = 0;
    switch (String.fromCharCode(dir & 0xFF)){
    case 'N': stepy = -1; break;
    case 'S': stepy = 2; break;
    case 'E': stepx = 2; break;
    case 'W': stepx = -1; break;
    case 'A': if (num > 4) stepy = 2; else stepx = -1; break;
    case 'B': if (num > 4) stepy = -1; else stepx = -1; break;
    case 'C': if (num > 4) stepy = 2; else stepx = 2; break;
    default:
      r = await C.Range(1000);
      if (r > 750) stepy = 1;
      else if (r > 500) stepx = 1;
      else if (r > 250) stepy = -1;
      else stepx = -1;
      break;
    }
    if (here){
      if (stepx){
        if (stepx > 0) G.CurrAntDir = FROM_EAST;
        else G.CurrAntDir = FROM_WEST;
      }
      if (stepy){
        if (stepy > 0) G.CurrAntDir = FROM_SOUTH;
        else G.CurrAntDir = FROM_NORTH;
      }
    }
    dx = G.BigMapData[dest].x;
    dy = G.BigMapData[dest].y;
    if (IN_CAVES(dest)){
      sx = 0; sy = 0;
    } else {
      offx = 160; offy = 100;
      if (stepx < 0) offx = 0;
      if (stepy < 0) offy = 0;
      sx = s16(await Abs(stepy * num) * 50 + stepx * offx + dx);
      sy = s16(await Abs(stepx * num) * 50 + stepy * offy + dy);
      while (AntOnScreen(sx - G.RealSXPos, sy - G.RealSYPos)){
        sx = s16(sx + (stepx << 5));
        sy = s16(sy + (stepy << 5));
      }
      for (i = 0; i < G.MaxAnts; i++){
        if (i !== antNum){
          dx = s16(G.Ants[i].x);
          dy = s16(G.Ants[i].y);
          while (s16(sx + 40) > dx && sx < s16(dx + 40) &&
                 s16(sy + 40) > dy && sy < s16(dy + 40)){
            sx = s16(sx + (stepx << 5));
            sy = s16(sy + (stepy << 5));
          }
        }
      }
    }
    a.oldx = a.x = u16(sx);
    a.oldy = a.y = u16(sy);
  }

  // $12FDC
  async function InitAnt(antNum){
    let antGroup, dest;
    const a = G.Ants[antNum];
    dest = s16(tb(G.AntMapData[G.DDay], cdiv(antNum, MAXANTS)) - 1);
    antGroup = cdiv(antNum, MAXANTS);
    a.oldx = a.x = 0;
    a.oldy = a.y = 0;
    a.framecnt = 0;
    a.currframe = 0;
    a.follow = 0;
    a.oldir = 0;
    a.framedir = 1;
    if (tb(G.AntsAtLocs[G.DDay], antGroup)){
      await SetAntStart(antNum);
      SetAntDest(antNum);
      if (OUT_OF_CAVES(dest)){
        a.wait = 0;
        return;
      }
    }
    a.wait = AWAY;
  }

  // $13114
  async function StartNestAnt(){
    let dest, antNum;
    if (G.NestAnts < MAXANTS){
      dest = s16(tb(G.AntMapData[G.DDay], cdiv(G.NestGroup, MAXANTS)) - 1);
      antNum = G.NestGroup + G.NestAnts;
      G.Ants[antNum].wait = 0;
      G.Ants[antNum].x = u16(G.BigMapData[dest].x);
      G.Ants[antNum].y = u16(G.BigMapData[dest].y);
      G.NestAnts++;
    }
  }

  // $131AC
  async function LoadAnt(tanks, currLoc){
    let i, tmp, tmp1, antsToDrive;
    G.CurrAntLoc = currLoc;
    G.CurrAntDir = -1;
    G.TanksAreHere = tanks;
    await C.LoadGroup("ANTS", NUMANTS, G.AntBMaps);
    await C.LoadGroup("DANT", NUMDANTS, G.DAntBMaps);
    G.NumAntDests = jstr(G.AntMapData[G.DDay]).length;
    G.MaxAnts = G.NumAntDests * MAXANTS;
    G.GetRecording = 0;
    G.AntLeaveWait = 0;
    G.DeadAntCnt = 0;
    G.Success = 0;
    G.AllAntsDead = 0;
    G.DriveEmOff = 0;
    if (!G.MaxAnts) return;
    G.NestGroup = G.MaxAnts - MAXANTS;
    G.AntSoundOn = 1;
    G.NestAnts = 0;
    G.AntsHere = -1;
    G.AntsToDrive = 0;
    for (i = 0; i < u16(G.NumAntDests); i++){
      tmp = u16(tb(G.AntsAtLocs[G.DDay], i));       // char -> unsigned
      if (tmp){
        if (G.DDay > 9) tmp1 = cdiv(tmp, 2);
        else if (G.DDay > 4) tmp1 = cdiv(tmp, 3);
        else tmp1 = 0;
        antsToDrive = tmp1;
      } else
        antsToDrive = 0;
      if (tb(G.AntMapData[G.DDay], i) - 1 === currLoc){
        if (tmp < 6 && currLoc !== HILBERS_FIELD){
          tmp = 5;
          pset(G.AntsAtLocs[G.DDay], i, 5);
        }
        G.AntsToDrive = antsToDrive;
        G.AntsHere = s16(tmp - G.AntsToDrive);
        G.AntsLoc = i;
      }
    }
    G.AntSwarm = 0;
    for (i = 0; i < u16(G.MaxAnts); i++)
      await InitAnt(i);
    G.TanksAreHere = 0;
    G.AntSwarm = 1;
    for (i = 0; i < MAXDANTS; i++)
      G.DeadAntFrame[i] = -1;
    if (G.AntsHere < 0) G.AntsHere = 25;
    G.DynaCount = cdiv(G.AntsHere, 2) + 3;
    G.GrenadeCount = cdiv(G.AntsHere, 2) + 4;
  }

  // $133D4 /* @sync */
  function NewAntDestY(antNum, currY){
    if (C.Range(1000) < 500) G.Ants[antNum].dy = u16(currY + 50);
    else G.Ants[antNum].dy = u16(currY - 50);
    G.Ants[antNum].collide = 20;
  }

  // $13430 /* @sync */
  function NewAntDestX(antNum, currX){
    if (C.Range(1000) < 500) G.Ants[antNum].dx = u16(currX + 50);
    else G.Ants[antNum].dx = u16(currX - 50);
    G.Ants[antNum].collide = 20;
  }

  // $1348C /* @sync */
  function AntCheckDude(antNum, x, y){
    const a = G.Ants[antNum];
    if (a.follow){
      a.dx = u16(G.RealDudeX - 15);
      a.dy = u16(G.RealDudeY - 15);
    } else if (!G.PlaneFlag && x > s16(G.RealDudeX - 160) && x < s16(G.RealDudeX + 160) &&
               y > s16(G.RealDudeY - 100) && y < s16(G.RealDudeY + 100))
      a.follow = 1;
  }

  // $13530 /* @sync */
  function FindCloseAnt(){
    let i, currDist, lowDist;
    lowDist = 32000;
    G.StartAnt = 0;
    for (i = 0; i < G.MaxAnts; i++){
      currDist = s16(C.Abs(s16(G.RealDudeX - G.Ants[i].x)) + C.Abs(s16(G.RealDudeY - G.Ants[i].y)));
      if (currDist < lowDist){
        lowDist = currDist;
        G.CloseAnt = i;
      }
    }
    G.StartAnt = cdiv(G.CloseAnt, MAXANTS) * MAXANTS;
    G.EndAnt = G.StartAnt + MAXANTS;
    G.CurrAntGroup = cdiv(G.StartAnt, MAXANTS);
  }

  // $135DA
  async function DoAntLogic(){
    let aobj, ax, ay, i, j, x, y, cframe, collide, adir;
    let antSound, antObsFlag;
    if (!G.MaxAnts) return;
    if (G.AntLeaveWait && --G.AntLeaveWait === 0 && !G.PlaneFlag){
      G.GameOver = 1;
      G.Success = 1;
      return;
    }
    antSound = 0;
    FindCloseAnt();
    await C.InitTankColl();
    for (i = 0; i < G.MaxAnts; i++){
      aobj = G.Ants[i];
      x = s16(aobj.x - G.RealSXPos);
      y = s16(aobj.y - G.RealSYPos);
      if (AntOnScreen(x, y)){
        antSound = 1;
        aobj.onScreen = 1;
      } else
        aobj.onScreen = 0;
      if ((i < G.StartAnt || i >= G.EndAnt) && (!aobj.onScreen || aobj.wait < 0))
        aobj.active = 0;
      else
        aobj.active = 1;
    }
    for (i = 0; i < G.MaxAnts; i++){
      aobj = G.Ants[i];
      if (!aobj.active) continue;
      cframe = aobj.currframe;
      if (!(aobj.wait > AWAY)) continue;
      ax = s16(aobj.x);
      ay = s16(aobj.y);
      adir = aobj.oldir;
      if (G.DriveEmOff) SetAntDest(i);
      else AntCheckDude(i, ax, ay);
      if (aobj.wait === 0){
        adir = 0;
        if (aobj.collide && (aobj.collide = s8(aobj.collide - 1)) === 0)
          SetAntDest(i);
        if (u16(aobj.dx) > u16(ax)) adir |= ANIRIGHT;
        else if (u16(aobj.dx) < u16(ax - 3)) adir |= ANILEFT;
        if (u16(aobj.dy) > u16(ay)) adir |= ANIDOWN;
        else if (u16(aobj.dy) < u16(ay - 3)) adir |= ANIUP;
        if (!adir){
          NewAntDestX(i, ax);
          NewAntDestY(i, ay);
        }
        if (await C.Range(1000) < 30) aobj.wait = s8(await C.Range(15) + 10);
        else aobj.wait = 2;
        switch (adir){
        case ANIRIGHT: ax += ANTXOFF; break;
        case ANILEFT: ax -= ANTXOFF; break;
        case ANIDOWN: ay += ANTYOFF; break;
        case ANIUP: ay -= ANTYOFF; break;
        case ANIRTDN: ax += ANTDIAGXOFF; ay += ANTDIAGYOFF; break;
        case ANIRTUP: ax += ANTDIAGXOFF; ay -= ANTDIAGYOFF; break;
        case ANILFDN: ax -= ANTDIAGXOFF; ay += ANTDIAGYOFF; break;
        case ANILFUP: ax -= ANTDIAGXOFF; ay -= ANTDIAGYOFF; break;
        default: break;
        }
        ax = s16(ax); ay = s16(ay);
      } else
        aobj.wait = s8(aobj.wait - 1);
      antObsFlag = 0;
      if (await AntObs(ax + 18, ay + 18, adir)){
        antObsFlag = 1;
        ay = s16(aobj.oldy);
        ax = s16(aobj.oldx);
      }
      collide = 0;
      for (j = 0; j < G.MaxAnts; j++)
        if (i !== j && G.Ants[j].active)
          collide |= AntCollCheck(ax, ay, ANT_COLL_W, ANT_COLL_H,
            s16(G.Ants[j].x), s16(G.Ants[j].y), s16(aobj.x), s16(aobj.y));
      if (collide){
        aobj.wait = 1;
        if (collide & 1){
          ax = s16(aobj.oldx);
          adir &= ANIUP | ANIDOWN;
          if (!adir) NewAntDestY(i, ay);
        } else if (!antObsFlag)
          aobj.oldx = aobj.x;
        if (collide & 2){
          ay = s16(aobj.oldy);
          adir &= ANILEFT | ANIRIGHT;
          if (!adir) NewAntDestX(i, ax);
        } else if (!antObsFlag)
          aobj.oldy = aobj.y;
      }
      if (!antObsFlag && !collide){
        aobj.oldx = aobj.x;
        aobj.oldy = aobj.y;
      }
      if (aobj.oldir !== s8(adir)){
        aobj.framecnt = 0;
        aobj.framedir = 1;
        switch (adir){
        case ANIRIGHT: cframe = FRAME_RIGHT; break;
        case ANILEFT: cframe = FRAME_LEFT; break;
        case ANIDOWN: cframe = FRAME_DOWN; break;
        case ANIUP: cframe = FRAME_UP; break;
        case ANIRTDN: cframe = FRAME_RTDN; break;
        case ANIRTUP: cframe = FRAME_RTUP; break;
        case ANILFDN: cframe = FRAME_LFDN; break;
        case ANILFUP: cframe = FRAME_LFUP; break;
        default: cframe &= 0xFC; break;
        }
      }
      if (aobj.wait === 0){
        aobj.framecnt = s8(aobj.framecnt + aobj.framedir);
        cframe += aobj.framedir;
        if (aobj.framecnt === 0 || aobj.framecnt === 2)
          aobj.framedir = s8(-aobj.framedir);
      }
      aobj.currframe = s8(cframe);
      aobj.oldir = s8(adir);
      aobj.x = u16(ax);
      aobj.y = u16(ay);
    }
    if (antSound){
      await C.AntSound();
      G.GetRecording = 1;
    } else
      await C.StopAntSound();
  }

  // $13B54
  async function DrawAnts(){
    let aobj, drwx, drwy, i;
    if (!G.MaxAnts) return;
    for (i = 0; i < G.MaxAnts; i++){
      aobj = G.Ants[i];
      if (aobj.active && aobj.wait > AWAY){
        drwx = s16(aobj.x - G.RealSXPos);
        drwy = s16(aobj.y - G.RealSYPos);
        if (G.ShadOff < 3 && !G.TankFlag &&
            drwx + 16 > G.DudeX - 16 && drwx + 16 < G.DudeX + 16 &&
            drwy + 16 > G.DudeY - 14 && drwy + 16 < G.DudeY + 14){
          G.GameOver = 1;
          G.DudeDead = 1;
        }
        await C.BlitClip(drwx, drwy, G.AntBMaps[aobj.currframe]);
      }
    }
  }

  // $13C56
  async function DrawDeadAnts(){
    for (let i = 0; i < MAXDANTS; i++)
      if (G.DeadAntFrame[i] > -1)
        await C.BlitClip(s16(G.DeadAntX[i] - G.RealSXPos), s16(G.DeadAntY[i] - G.RealSYPos),
          G.DAntBMaps[G.DeadAntFrame[i]]);
  }

  // $13CCA /* @sync */
  function AntCollCheck(sx, sy, sizex, sizey, dx, dy, ox, oy){
    let xyColl = 0;
    if (s16(sx + sizex) > dx && sx < s16(dx + sizex) &&
        s16(sy + sizey) > dy && sy < s16(dy + sizey)){
      if (s16(ox + sizex) > dx && ox < s16(dx + sizex)) xyColl |= 2;
      if (s16(oy + sizey) > dy && oy < s16(dy + sizey)) xyColl |= 1;
    }
    return xyColl;
  }

  // $13D5E
  async function AntObs(x, y, dir){
    let flag = 0;
    x = s16(x); y = s16(y);
    // #asm: CheckMapObs(x, y); bit 7 set: flag = 1, DoRubble(x, y, dir)
    const d0 = await C.CheckMapObs(x, y);
    if (d0 & 0x80){
      flag = 1;
      const py = u16(y) % 200;                          // CheckMapObs leaves D1 =
      const d1 = (((py % 10) << 16) | cdiv(py, 10)) >>> 0;  // (py%10):(py/10)
      await C.DoRubble(x, y, dir, d1);
    }
    // #endasm
    if (await C.CheckTank(x, y)) flag = 1;
    return flag;
  }

  // $13DBA
  async function KillAnt(x, y, w, h, kflag){
    let aobj, i, ax, ay, aw, ah, antsToKill, flag;
    flag = 0;
    for (i = 0; i < G.MaxAnts; i++){
      aobj = G.Ants[i];
      if (!aobj.active) continue;
      ax = s16(aobj.x + w);
      ay = s16(aobj.y + h);
      aw = s16(G.AntBMaps[aobj.currframe].Flags - w);
      ah = s16(G.AntBMaps[aobj.currframe].Rows - h);
      if (x > ax && x < s16(ax + aw) && y > ay && y < s16(ay + ah)){
        if (kflag) return 1;
        aobj.active = 0;
        flag = 1;
        G.DeadAntFrame[G.DeadAntCnt] = G.DeadAntNext;
        G.DeadAntX[G.DeadAntCnt] = ax;
        G.DeadAntY[G.DeadAntCnt] = ay;
        G.TotalAntsKilled++;
        if (G.DriveEmOff){
          aobj.wait = AWAY;
          aobj.x = 0;
          aobj.y = 0;
        } else {
          antsToKill = tb(G.AntsAtLocs[G.DDay], G.AntsLoc);
          if (antsToKill && !G.PlaneFlown && antsToKill < 100){
            antsToKill = s8(antsToKill - 1);
            pset(G.AntsAtLocs[G.DDay], G.AntsLoc, antsToKill & 0xFF);
          }
          if (!antsToKill || (antsToKill <= G.AntsToDrive && !G.PlaneFlown)){
            pset(G.AntsAtLocs[G.DDay], G.AntsLoc, 0);
            G.DriveEmOff = 1;
            G.AntLeaveWait = 100;
            aobj.wait = AWAY;
            aobj.y = 0;
            aobj.x = 0;
          } else
            await InitAnt(i);
          if (!antsToKill) G.AllAntsDead = 1;
        }
        if (++G.DeadAntNext >= NUMDANTS) G.DeadAntNext = 0;
        if (++G.DeadAntCnt >= MAXDANTS) G.DeadAntCnt = 0;
      }
    }
    return flag;
  }

  return { SetAntDest, AntOnScreen, SetAntStart, InitAnt, StartNestAnt, LoadAnt,
    NewAntDestY, NewAntDestX, AntCheckDude, FindCloseAnt, DoAntLogic, DrawAnts,
    DrawDeadAnts, AntCollCheck, AntObs, KillAnt };
});
