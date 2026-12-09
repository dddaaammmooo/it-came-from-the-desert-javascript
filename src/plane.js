// src/plane.js - port of src/c/plane.c (CODE $13FF6-$14884), Cinemaware's
// PLANE.C: the crop-duster of the airfield flight. Parked at the airport
// until the hero walks into it (WaitingPlane); then up/down is the throttle,
// left/right turns the heading a step per new press, fire lays a smoke trail
// that kills ants, fuel burns with altitude, low flight probes the terrain
// (CheckPObs, which can crash the plane), and a fire release at rest gets
// out (PDudeOut: a good landing at the airport, or stranded without fuel).
//   LoadPlane, InitPlane, DoSmoke, SpeedUpPlane, SlowDownPlane, PDudeOut,
//   PlaneShadow (with its #asm heading -> step), DrawPlane (with its #asm
//   move/scroll and terrain probes), WaitingPlane
//
// Owns DATA D_24BAC-D_24C01 (DirTab, PlaneSample, PXTab1-4/PYTab1-4,
// soundFlag) and BSS D_2AB20-D_2ABA3 (PlaneOff .. PlaneMoved). PX1 is the
// array of the four probe points {x, y} (PX1, PY1 .. PX4, PY4).
//
// @sync: none.
//
// Unsigned ints of the C (SXSpeed/SYSpeed, DudeX/DudeY, RealDudeX/Y,
// WaitPX/WaitPY, wx/wy) are compared as u16 where the C compares them
// unsigned; the #asm compares DudeX/DudeY signed (cmpi.w), as here. Shared
// word globals (DudeX, DudeY ...) are stored as s16 like the other units.
import { C, G, cdiv, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('plane', () => {
  const NUMPLNS = 13, NUMSMOKE = 12, MAXXSPEED = 16, MAXYSPEED = 10;
  const JRIGHT = 1, JLEFT = 2, JDOWN = 4, JUP = 8;
  const JRIGHTUP = 9, JRIGHTDN = 5, JLEFTUP = 10, JLEFTDN = 6;
  const SMOKE = 2, PUFF_FRAMES = 7, PUFF_LAST = 6;
  const PLN_UP = 0, PLN_DOWN = 1, PLN_RIGHT = 2, PLN_LEFT = 3, PLN_RIGHTDN = 4;
  const PLN_LEFTDN = 5, PLN_RIGHTUP = 6, PLN_LEFTUP = 7, PLN_WRECK = 12;
  const TAKEOFF_DLY = 15, ON_GROUND = 1, MAX_ALT = 32, FLOWN_ALT = 2, TREETOP = 5;
  const CLIMB_SPEED = 4, START_FUEL = 189, LOW_FUEL = 10, CRASH_TIME = 50;
  const PLANE_CHAN = 2, EXP_CHAN = 1, MAX_VOLUME = 63, ENGINE_PERIOD = 630, CRASH_PERIOD = 700;
  const TILE_H = 10, PARK_X = 719, PARK_Y = 568, PARK_XX = 4, PARK_YY = 8;
  const AIRPORT_X1 = 11210, AIRPORT_X2 = 11850, AIRPORT_Y1 = 5190, AIRPORT_Y2 = 5990;
  const SCREEN_MIDX = 160, SCREEN_MIDY = 100, STEP_OUT = 23, PLANE_SIZE = 22;
  const SHADOW_COL = 23, NO_JDIR = 1000;

  // ---- DATA ----
  G.DirTab = [JRIGHT, JRIGHTDN, JDOWN, JLEFTDN, JLEFT, JLEFTUP, JUP, JRIGHTUP];
  G.PlaneSample = 0;
  G.PXTab1 = [19, 19, 0, 0, 4, 26, 23, 7];
  G.PXTab2 = [19, 19, 26, 26, 23, 7, 4, 26];
  G.PXTab3 = [8, 8, 23, 3, 13, 7, 13, 7];
  G.PXTab4 = [30, 30, 23, 3, 25, 18, 25, 18];
  G.PYTab1 = [0, 0, 15, 15, 4, 4, 8, 8];
  G.PYTab2 = [23, 23, 15, 15, 19, 20, 23, 23];
  G.PYTab3 = [3, 20, 7, 7, 22, 10, 7, 18];
  G.PYTab4 = [3, 20, 23, 23, 10, 22, 18, 7];
  G.soundFlag = 1;

  // ---- BSS ----
  G.PlaneOff = 0; G.PlaneDir = 0; G.PlaneMove = 0; G.PlaneDly = 0; G.ShadDly = 0;
  G.PDirCnt = 0; G.WaitPX = 0; G.WaitPY = 0; G.WaitPXX = 0; G.WaitPYY = 0;
  G.PlaneX = 0; G.PlaneY = 0; G.CrashPlane = 0;
  G.PlaneBMaps = new Array(NUMPLNS).fill(0);
  G.PXMax = 0; G.PYMax = 0;
  G.PX1 = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  G.TakeOff = 0; G.SmokeCount = 0; G.PuffCount = 0; G.PFuel = 0; G.PFuelCount = 0;
  G.PFuelDlay = 0; G.PlanePer = 0; G.PlaneSize = 0; G.SmokeFlag = 0; G.PlaneCrash = 0;
  G.SmokeOK = 0; G.PFuelFlag = 0; G.GoodLanding = 0; G.PlaneStranded = 0;
  G.AtAirport = 0; G.PlaneMoved = 0;

  // $13FF6
  async function LoadPlane(){
    await C.LoadGroup("PLAN", NUMPLNS, G.PlaneBMaps);
    await C.LoadGroup("SMOK", NUMSMOKE, G.SmokeBMaps);
  }

  // $14030
  async function InitPlane(){
    G.PXMax = MAXXSPEED;
    G.PYMax = MAXYSPEED;
    G.TakeOff = TAKEOFF_DLY;
    G.PlaneFlag = 0;
    G.PlaneOff = PLN_DOWN;
    G.PlaneDir = 2;
    G.PlaneMove = 0;
    G.PlaneDly = 0;
    G.ShadOff = ON_GROUND;
    G.ShadDly = 0;
    G.PDirCnt = 2;
    G.WaitPX = PARK_X;
    G.WaitPY = PARK_Y;
    G.WaitPXX = PARK_XX;
    G.WaitPYY = PARK_YY;
    G.GoodLanding = 0;
    G.PFuelFlag = 0;
    G.SmokeFlag = 0;
    G.SmokeCount = 0;
    G.PuffCount = s16(14 - G.DDay + 2);
    G.PFuel = START_FUEL;
    G.PFuelDlay = s16(240 - G.Flights * 20);
    G.CrashPlane = 0;
    G.PFuelCount = 0;
    G.PlaneMoved = 0;
    G.PlaneFlown = 0;
    G.AtAirport = 0;
    G.PlaneStranded = 0;
    G.PlaneCrash = 0;
    G.SmokeOK = 1;
  }

  // $140E0
  async function DoSmoke(){
    if (G.SmokeFlag){
      if (G.SmokeCount < PUFF_FRAMES){
        await C.Explosion(u16(G.RealDudeX + 16), u16(G.RealDudeY + 16), PUFF_LAST, 0, SMOKE, 0, 0);
        G.SmokeCount++;
      } else {
        G.SmokeFlag = 0;
        G.SmokeCount = 0;
        G.PuffCount--;
      }
    }
  }

  // $14132
  async function SpeedUpPlane(){
    if (G.PlaneDly++ > G.TakeOff){
      if (G.TakeOff > TAKEOFF_DLY) G.TakeOff--;
      if (u16(G.SXSpeed) < u16(G.PXMax)) G.SXSpeed = u16(G.SXSpeed + 1);
      if (u16(G.SYSpeed) < u16(G.PYMax)) G.SYSpeed = u16(G.SYSpeed + 1);
      G.PlaneMoved = 1;
      G.PlaneDly = 0;
    }
    if ((u16(G.SXSpeed) > CLIMB_SPEED || u16(G.SYSpeed) > CLIMB_SPEED) && G.ShadOff < MAX_ALT){
      if (G.ShadDly++ > 1){
        G.ShadDly = 0;
        G.ShadOff++;
        if (G.ShadOff > FLOWN_ALT) G.PlaneFlown = 1;
      }
    }
  }

  // $141B6
  async function SlowDownPlane(){
    if (G.PlaneDly-- < 1){
      G.PlaneDly = G.TakeOff;
      if (G.TakeOff < TAKEOFF_DLY) G.TakeOff++;
      if (G.SXSpeed) G.SXSpeed = u16(G.SXSpeed - 1);
      if (G.SYSpeed) G.SYSpeed = u16(G.SYSpeed - 1);
    }
    if (G.ShadOff > ON_GROUND){
      if (G.ShadDly++ > 1){
        G.ShadDly = 0;
        G.ShadOff--;
      }
    }
  }

  // $14210
  async function PDudeOut(){
    G.DudeStart = 1;
    G.DudeFlag = 1;
    G.ShadOff = ON_GROUND;
    G.WaitPX = u16((u16(G.DudeX) >> 4) + G.SXPos);
    G.WaitPXX = u16(G.DudeX) & 15;
    G.WaitPY = u16(cdiv(u16(G.DudeY), TILE_H) + G.SYPos);
    G.WaitPYY = u16(G.DudeY) % TILE_H;
    await C.TurnOffRBar();
    await C.Quiet(PLANE_CHAN);
    const rx = u16(G.RealDudeX), ry = u16(G.RealDudeY);
    if (rx > AIRPORT_X1 && rx < AIRPORT_X2 && ry > AIRPORT_Y1 && ry < AIRPORT_Y2)
      G.AtAirport = 1;
    if (G.CrashPlane)
      return;
    if (G.AtAirport && G.PlaneMoved){
      G.GoodLanding = 1;
      G.GameOver = 1;
      G.Success = 1;
    }
    if (!G.PFuel){
      G.GameOver = 1;
      G.PlaneStranded = 1;
    }
    G.StartDudeX = G.RealDudeX;
    G.StartDudeY = G.RealDudeY;
    G.PlaneFlag = 0;
  }

  // $142EA
  async function PlaneShadow(){
    let right, left, up, down, volume;
    if (G.CrashPlane && G.CrashPlane === CRASH_TIME){
      G.PlaneMove = 0;
      await PDudeOut();
      G.GameOver = 1;
      return;
    }
    if (G.PlaneCrash){
      down = JDOWN;
      up = 0;
    } else {
      down = G.JDir & JDOWN;
      up = G.JDir & JUP;
    }
    right = G.JDir & JRIGHT;
    left = G.JDir & JLEFT;
    G.PlaneMove = s16(u16(await C.Abs(G.PlaneX)) * u16(G.SXSpeed) +
                      u16(await C.Abs(G.PlaneY)) * u16(G.SYSpeed));
    if (G.PlaneMove){
      G.PlanePer = s16(ENGINE_PERIOD - G.ShadOff * 8);
      if (G.soundFlag){
        G.soundFlag = 0;
        await C.PlaySample(G.PlaneSample, G.PlanePer, G.PlaneSize, PLANE_CHAN, MAX_VOLUME);
      }
      volume = MAX_VOLUME;
      if (G.PFuel){
        if (G.PFuel < LOW_FUEL){
          if (await C.Range(1000) < 200) volume = 0;
        }
      } else
        volume = 0;
      await C.SetSampVals(PLANE_CHAN, G.PlanePer, volume);
    } else
      G.soundFlag = 1;
    if (G.CrashPlane)
      return;
    if (G.TrigRelease){
      G.TrigRelease = 0;
      if (!G.PlaneMove){
        await PDudeOut();
        if (u16(G.DudeX) > SCREEN_MIDX) G.DudeX = s16(G.DudeX - STEP_OUT);
        else G.DudeX = s16(G.DudeX + STEP_OUT);
        if (u16(G.DudeY) > SCREEN_MIDY) G.DudeY = s16(G.DudeY - STEP_OUT);
        else G.DudeY = s16(G.DudeY + STEP_OUT);
        return;
      }
      G.SmokeOK = 1;
    }
    if (G.JoyTrig && G.SmokeOK && G.PuffCount && !G.SmokeFlag && G.ShadOff > TREETOP){
      G.SmokeFlag = 1;
      G.SmokeOK = 0;
    }
    if (up) await SpeedUpPlane();
    if (down) await SlowDownPlane();
    if (G.PlaneMove && G.OldJDir !== G.JDir && (right || left)){
      if (right) G.PDirCnt++;
      else G.PDirCnt--;
      if (G.PDirCnt < 0) G.PDirCnt = 7;
      if (G.PDirCnt > 7) G.PDirCnt = 0;
    }
    G.PlaneDir = G.DirTab[G.PDirCnt];
    G.PlaneX = 0;
    G.PlaneY = 0;
    // #asm: shift the heading's bits out lowest first, each into a unit step
    let d0 = u16(G.PlaneDir);
    if (d0 & 1) G.PlaneX = 1;            // JRIGHT
    d0 >>= 1;
    if (d0 & 1) G.PlaneX = -1;           // JLEFT
    d0 >>= 1;
    if (d0 & 1) G.PlaneY = 1;            // JDOWN
    d0 >>= 1;
    if (d0 & 1) G.PlaneY = -1;           // JUP
    if (G.JDir !== G.OldJDir){
      switch (G.PlaneDir){
      case JRIGHT: G.PlaneOff = PLN_RIGHT; break;
      case JLEFT: G.PlaneOff = PLN_LEFT; break;
      case JDOWN: G.PlaneOff = PLN_DOWN; break;
      case JUP: G.PlaneOff = PLN_UP; break;
      case JRIGHTUP: G.PlaneOff = PLN_RIGHTUP; break;
      case JRIGHTDN: G.PlaneOff = PLN_RIGHTDN; break;
      case JLEFTUP: G.PlaneOff = PLN_LEFTUP; break;
      case JLEFTDN: G.PlaneOff = PLN_LEFTDN; break;
      case 0: break;
      }
    }
    const po = G.PlaneOff;
    G.PX1[0].x = s16(G.PXTab1[po] + G.DudeX);
    G.PX1[1].x = s16(G.PXTab2[po] + G.DudeX);
    G.PX1[2].x = s16(G.PXTab3[po] + G.DudeX);
    G.PX1[3].x = s16(G.PXTab4[po] + G.DudeX);
    G.PX1[0].y = s16(G.PYTab1[po] + G.DudeY);
    G.PX1[1].y = s16(G.PYTab2[po] + G.DudeY);
    G.PX1[2].y = s16(G.PYTab3[po] + G.DudeY);
    G.PX1[3].y = s16(G.PYTab4[po] + G.DudeY);
    await C.BlitShadow(s16(G.ShadOff + G.DudeX), s16(G.ShadOff + G.DudeY),
      G.PlaneBMaps[po], SHADOW_COL);
  }

  // $14674
  async function DrawPlane(){
    if (!G.PlaneCrash){
      if (G.PlaneMove) G.PFuelCount = s16(G.PFuelCount + G.ShadOff);
      if (G.PFuelCount > G.PFuelDlay){
        G.PFuelCount = 0;
        if (G.PFuel) G.PFuel--;
        else G.PlaneCrash = 1;
      }
    }
    await DoSmoke();
    if (G.CrashPlane){
      if (G.CrashPlane === 1){
        await C.SetSampVals(PLANE_CHAN, G.PlanePer, 0);
        await C.StealTrack(1);
        await C.PlaySample(G.ExpSample, CRASH_PERIOD, G.ExpSize, EXP_CHAN, MAX_VOLUME);
      }
      G.PlaneOff = PLN_WRECK;
      G.CrashPlane++;
      G.PlaneMove = 0;
    }
    await C.BlitBMap(s16(G.DudeX), s16(G.DudeY), G.PlaneBMaps[G.PlaneOff], G.DPlanes);
    G.ScrollDir = 0;
    G.OldJDir = G.JDir;
    if (G.PlaneMove){
      // #asm: d2/d3 = heading times speed (low words of MULU), move, scroll
      const d2 = s16(u16(G.PlaneX) * u16(G.SXSpeed));
      const d3 = s16(u16(G.PlaneY) * u16(G.SYSpeed));
      G.DudeX = s16(G.DudeX + d2);
      G.DudeY = s16(G.DudeY + d3);
      if (!(s16(G.DudeX) < 190)) G.ScrollDir |= 1;     // JRIGHT
      if (!(s16(G.DudeX) > 110)) G.ScrollDir |= 2;     // JLEFT
      if (!(s16(G.DudeY) < 100)) G.ScrollDir |= 4;     // JDOWN
      if (!(s16(G.DudeY) > 80)) G.ScrollDir |= 8;      // JUP
      if (G.ShadOff <= TREETOP){
        // #asm: probe PX1..PX4 with CheckPObs (d2/d3 = the step) until one hits
        const P = G.PX1;
        if (C.CheckPObs(P[0].x, P[0].y, d2, d3) === 0)
          if (C.CheckPObs(P[1].x, P[1].y, d2, d3) === 0)
            if (C.CheckPObs(P[2].x, P[2].y, d2, d3) === 0)
              C.CheckPObs(P[3].x, P[3].y, d2, d3);
      }
    }
  }

  // $147D0
  async function WaitingPlane(){
    let wx, wy;
    wx = u16((u16(G.WaitPX - G.SXPos) << 4) + G.WaitPXX);
    wy = u16(u16(G.WaitPY - G.SYPos) * TILE_H + G.WaitPYY);
    await C.BlitClip(s16(wx), s16(wy), G.PlaneBMaps[G.PlaneOff]);
    const dx = u16(G.DudeX), dy = u16(G.DudeY);
    if (G.DudeFlag && !G.CrashPlane && dx > wx && dx < u16(wx + PLANE_SIZE) &&
        dy > wy && dy < u16(wy + PLANE_SIZE)){
      G.DudeX = s16(wx);
      G.DudeY = s16(wy);
      G.DudeFlag = 0;
      G.OldJDir = NO_JDIR;
      G.SYSpeed = 0;
      G.SXSpeed = 0;
      G.PlaneFlag = 1;
      await C.TurnOnRBar();
    }
  }

  return { LoadPlane, InitPlane, DoSmoke, SpeedUpPlane, SlowDownPlane, PDudeOut,
    PlaneShadow, DrawPlane, WaitingPlane };
});
