// src/dude.js - port of src/c/dude.c (CODE $12132-$12492), Cinemaware's
// DUDE.C: the hero on foot in the war game.
//   Abs             (JT_061) absolute value, shared with ants/plane/outcome
//   LoadDude        the 32 DUDE shapes, the dude at (160, 90)
//   CheckWandering  three screens from home: sunstroke, GameOver
//   DrawDude        turn, draw, walk (#asm), collide with CheckObs
//   ThrowArm        grenades and dynamite (#asm direction decode)
//
// Owns BSS D_2A8A2 (DudeStart) and the static D_26846 (maxExpFrame). The
// other dude globals (DudeOff .. DudeBMaps, D_297E8-D_2988B) are defined
// in the shared BSS (vars.js); DudeBMaps is created here only if absent.
//
// @sync: Abs, CheckWandering.
//
// The two #asm blocks are JS doing the same register steps (D2/D3 keep the
// step across CheckObs; the flag tests are the asm's signed byte compares).
import { C, G, defineUnit, s16, s8, u16 } from "../runtime/core.js";

defineUnit('dude', () => {
  const JRIGHT = 1, JLEFT = 2, JDOWN = 4, JUP = 8;
  const JRIGHTUP = 9, JRIGHTDN = 5, JLEFTUP = 10, JLEFTDN = 6;
  const NUMDUDES = 32, DUDEFRAMES = 4;
  const GRENADE = 1, EXPLOSION = 1;
  const TILEW = 16, TILEH = 10;
  const DUDE_HOME_X = 160, DUDE_HOME_Y = 90;
  const WANDER_X = 960, WANDER_Y = 600;
  const GRENADE_FLIGHT = 15, GRENADE_FRAMES = 2, DYNA_FLIGHT = 12, DYNA_FRAMES = 3;
  const ARM_BURST_W = 6, ARM_BURST_H = 6;

  G.DudeStart = 0;                      // BSS D_2A8A2
  if (!G.DudeBMaps) G.DudeBMaps = new Array(NUMDUDES).fill(0);
  let maxExpFrame = 0;                  // ThrowArm's static, D_26846

  // $12132 (JT_061) /* @sync */
  function Abs(n){
    n = s16(n);
    if (n < 0) n = s16(-n);
    return n;
  }

  // $12148
  async function LoadDude(){
    await C.LoadGroup("DUDE", NUMDUDES, G.DudeBMaps);
    G.ArmCount = 0;
    G.ArmType = GRENADE;
    G.DudeOff = 0;
    G.DudeCnt = 0;
    G.DudeDir = 1;
    G.DudeX = DUDE_HOME_X;
    G.DudeY = DUDE_HOME_Y;
    G.DudeDlay = 1;
    G.DudeFlag = 1;
    G.DudeStranded = 0;
    G.StartDudeX = s16((G.StartXPos << 4) + G.DudeX);
    G.StartDudeY = s16(G.StartYPos * TILEH + G.DudeY);
    G.DudeStart = 1;
  }

  // $121C2 /* @sync */
  function CheckWandering(){
    if (Abs(G.StartDudeX - G.RealDudeX) > WANDER_X
        || Abs(G.StartDudeY - G.RealDudeY) > WANDER_Y){
      G.GameOver = 1;
      G.DudeStranded = 1;
    }
  }

  // $12202
  async function DrawDude(){
    CheckWandering();
    await ThrowArm();
    G.DudeDlay = 0;
    if (G.JDir && G.JDir !== G.OldJDir){
      G.DudeCnt = 0;
      G.DudeDir = 1;
      G.OldJDir = G.JDir;
      switch (G.JDir){
      case JRIGHT: G.DudeOff = 0 * DUDEFRAMES; break;
      case JLEFT: G.DudeOff = 1 * DUDEFRAMES; break;
      case JDOWN: G.DudeOff = 2 * DUDEFRAMES; break;
      case JUP: G.DudeOff = 3 * DUDEFRAMES; break;
      case JRIGHTUP: G.DudeOff = 4 * DUDEFRAMES; break;
      case JRIGHTDN: G.DudeOff = 5 * DUDEFRAMES; break;
      case JLEFTUP: G.DudeOff = 6 * DUDEFRAMES; break;
      case JLEFTDN: G.DudeOff = 7 * DUDEFRAMES; break;
      default: G.DudeOff = 0; break;
      }
    }
    await C.BlitBMap(G.DudeX, G.DudeY, G.DudeBMaps[G.DudeOff], G.DPlanes);
    G.ScrollDir = 0;
    if (G.JDir){
      // #asm: step = WJX * SXSpeed, WJY * SYSpeed (low words of MULU)
      const d2 = u16(u16(G.WJX) * u16(G.SXSpeed));
      const d3 = u16(u16(G.WJY) * u16(G.SYSpeed));
      G.DudeX = s16(G.DudeX + d2);
      G.DudeY = s16(G.DudeY + d3);
      // edge zones: outside x 80..240, y 60..140 the view scrolls that way
      if (!(s16(G.DudeX) < 240)) G.ScrollDir |= 1;
      if (!(s16(G.DudeX) > 80)) G.ScrollDir |= 2;
      if (!(s16(G.DudeY) < 140)) G.ScrollDir |= 4;
      if (!(s16(G.DudeY) > 60)) G.ScrollDir |= 8;
      // obstacle check at his feet
      G.SXSpeed = 2;
      G.SYSpeed = 2;
      let d0 = (await C.CheckObs(s16(G.DudeX + 3), s16(G.DudeY + 3))) & 0xFF;
      let k;                           // 'clear', 'slow', 'blocked'
      if (d0 === 0) k = 'clear';
      else {
        d0 = s8(d0 & 0x7f);
        if (d0 === 4) k = 'blocked';
        else if (d0 > 2) k = 'clear';
        else if (d0 === 1) k = 'blocked';
        else k = 'slow';
      }
      if (k === 'blocked'){
        if (G.DudeStart) k = 'slow';
        else {
          G.DudeX = s16(G.DudeX - d2);     // take the step back, no animation
          G.DudeY = s16(G.DudeY - d3);
          return;
        }
      }
      if (k === 'slow'){
        G.SXSpeed = 1;
        G.SYSpeed = 1;
      } else
        G.DudeStart = 0;                   // .clear: the grace is over
      // .animate: walk cycle 0,1,2,3,2,1,0...
      const dd = G.DudeDir;
      G.DudeOff = u16(G.DudeOff + dd);
      G.DudeCnt = s16(G.DudeCnt + dd);
      if (G.DudeCnt === 0)
        G.DudeDir = 1;
      else if (G.DudeCnt === 3)
        G.DudeDir = -1;
    }
  }

  // $123A6
  async function ThrowArm(){
    if (!G.ArmCount && G.TrigRelease){
      G.TrigRelease = 0;
      G.GXOff = 0;
      G.GYOff = 0;
      // #asm: OldJDir's bits shifted out one at a time
      let d0 = u16(G.OldJDir);
      if (d0 & 1) G.GXOff = 4; d0 >>= 1;       // JRIGHT
      if (d0 & 1) G.GXOff = -4; d0 >>= 1;      // JLEFT
      if (d0 & 1) G.GYOff = 3; d0 >>= 1;       // JDOWN
      if (d0 & 1) G.GYOff = -3;                // JUP
      if (G.ArmType === GRENADE && G.GrenadeCount){
        G.GrenadeCount--;
        G.ArmCount = GRENADE_FLIGHT;
        maxExpFrame = GRENADE_FRAMES;
      } else if (G.DynaCount){
        G.DynaCount--;
        G.ArmCount = DYNA_FLIGHT;
        maxExpFrame = DYNA_FRAMES;
      }
      G.ArmX = G.RealDudeX;
      G.ArmY = G.RealDudeY;
    }
    if (G.ArmCount){
      G.ArmX = s16(G.ArmX + G.GXOff);
      G.ArmY = s16(G.ArmY + G.GYOff);
      await C.BlitClip(G.ArmX - G.RealSXPos, G.ArmY - G.RealSYPos, G.ExpBMaps[0]);
      if (!--G.ArmCount)
        await C.Explosion(G.ArmX, G.ArmY, maxExpFrame, 0, EXPLOSION, ARM_BURST_W, ARM_BURST_H);
    }
  }

  void TILEW;
  return { Abs, LoadDude, CheckWandering, DrawDude, ThrowArm };
});
