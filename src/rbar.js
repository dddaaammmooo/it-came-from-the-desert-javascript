// src/rbar.js - port of src/c/rbar.c (CODE $16462-$16978), Cinemaware's
// RBAR.C: the bar panel at the bottom of the war screen.
//   InitRBar     RBAR/PBAR pictures, the five chip planes RBarPlanes
//   FreeRBar     frees the planes
//   RBarBox      a filled box on the bar (WRP)
//   DoRBar       the weapon-select menu (fire held > 6 frames)
//   DoPBar       the plane bar: fuel line, ammunition, "out of gas"
//   TurnOffRBar  move the copper bar split to line $E0 (hidden)
//   TurnOnRBar   ... to $CA (shown), NewBar
//
// Owns DATA D_24E02-D_24E09 (RBarXPos) and BSS D_2AD1C-D_2AD9A (RBar, PBar,
// RBarPlaneSize, RBarXNum, RBarDly, OldPuffCnt, MaxRBarItems, RBarOn,
// RBarFirst, NewBar, WRP).
//
// @sync: none.
//
// ENGINE.md v2: RBarPlanes, five chip planes of RBarPlaneSize bytes read
// with 40-byte rows, is one indexed bitmap 320 pixels wide with as many rows
// as those bytes hold. TurnOn/OffRBar patched the line of the copper WAIT
// that switches the display to the bar ($CA shown, $E0 hidden: past the
// window); here they set the bar split's line in the screen description,
// that line minus the window's first line $2C (wcoplist.js). WRP drawing (SetAPen, RectFill,
// Move/Draw) is graphics.library's semantics on the bar bitmap via
// E.gl (graphics.library names over E.gfx). sprintf(tmp, "%d", n) is the decimal string.
import { C, E, G, defineUnit, s16, u16 } from "../runtime/core.js";

defineUnit('rbar', () => {
  const WBPR = 40;
  const BAR_DEPTH = 5, BAR_EXTRA = 8;
  const JETSON = 1, TANKSON = 8;
  const GRENADE = 1, DYNAMITE = 2;
  const RBARITEMS = 4, RBOXTOP = 7, RBOXBOT = 17, RBOXWID = 14, RBOXCOL = 21;
  const RTEXTCOL = 14, RTEXTY = 15, RBAR_HOLD = 6, RBAR_DELAY = 2;
  const ITEM_GRENADE = 0, ITEM_DYNAMITE = 1, ITEM_JETS = 2, ITEM_TANKS = 3;
  const FUELX = 86, FUELTOP = 9, FUELBOT = 15, FUELMAXX = 189;
  const PUFFX = 29, PUFFWID = 11, PUFFY = 16;
  const BARWAIT_OFF = 0xE0, BARWAIT_ON = 0xCA, DIW_TOP = 0x2C;

  G.RBarXPos = [175, 212, 90, 131];
  G.RBar = 0; G.PBar = 0; G.RBarPlaneSize = 0; G.RBarXNum = 0; G.RBarDly = 0;
  G.OldPuffCnt = 0; G.MaxRBarItems = 0; G.RBarOn = 0; G.RBarFirst = 0; G.NewBar = 0;
  if (!G.WRP) G.WRP = {};              // struct RastPort WRP (D_2AD36), InitWRP fills it

  // sprintf(tmp, "%d", n) -> the string WText prints (n is a 16-bit int)
  const fmtd = n => String(s16(n));
  // graphics.library on WRP (its BitMap is the bar bitmap): E.gl
  const SetAPen = (rp, pen) => E.gl.SetAPen(rp, pen);
  const RectFill = (rp, x0, y0, x1, y1) => E.gl.RectFill(rp, x0, y0, x1, y1);
  const Move = (rp, x, y) => E.gl.Move(rp, x, y);
  const Draw = (rp, x, y) => E.gl.Draw(rp, x, y);

  // $16462
  async function InitRBar(){
    G.RBar = await C.LoadSmshBrush("RBAR");
    G.PBar = await C.LoadSmshBrush("PBAR");
    G.RBarPlaneSize = (u16(G.RBar.BytesPerRow) + BAR_EXTRA) * u16(G.RBar.Rows);
    // RBarPlanes[i] = AllocMem(RBarPlaneSize, MEMF_CHIP|MEMF_CLEAR), i < BAR_DEPTH
    G.RBarPlanes = E.gfx.bitmap(WBPR * 8, Math.ceil(G.RBarPlaneSize / WBPR));
    await C.BlitBMap(0, 0, G.RBar, G.RBarPlanes);
    G.RBarFirst = 0;
    G.RBarOn = 0;
    G.OldPuffCnt = 0;
    G.RBarXNum = 0;
    G.RBarDly = 0;
    G.MaxRBarItems = 2;
    if (G.WGameFlag & JETSON) G.MaxRBarItems++;
    if (G.WGameFlag & TANKSON) G.MaxRBarItems++;
  }

  // $1651E
  async function FreeRBar(){
    G.RBarPlanes = 0;                 // FreeMem of the BAR_DEPTH planes
  }

  // $16550
  async function RBarBox(x, color, w){
    SetAPen(G.WRP, color);
    RectFill(G.WRP, x, RBOXTOP, x + w, RBOXBOT);
  }

  // $16588
  async function DoRBar(){
    let i;
    if (G.TankFlag)
      return;
    if (G.RBarOn){
      if (G.RBarDly === 0){
        if (G.AltJX || G.RBarFirst){
          G.RBarXNum = s16(G.RBarXNum + s16(G.AltJX));
          if (G.RBarXNum < 0)
            G.RBarXNum = G.MaxRBarItems - 1;
          if (G.RBarXNum >= G.MaxRBarItems)
            G.RBarXNum = 0;
          G.RBarFirst = 0;
          if (G.NewBar){
            await C.BlitBMap(0, 0, G.RBar, G.RBarPlanes);
            G.NewBar = 0;
          }
          for (i = 0; i < RBARITEMS; i++)
            await RBarBox(G.RBarXPos[i], 0, RBOXWID);
          await RBarBox(G.RBarXPos[G.RBarXNum], RBOXCOL, RBOXWID);
          await C.WText(fmtd(G.GrenadeCount), G.RBarXPos[ITEM_GRENADE] + 2, RTEXTY, RTEXTCOL);
          await C.WText(fmtd(G.DynaCount), G.RBarXPos[ITEM_DYNAMITE] + 2, RTEXTY, RTEXTCOL);
          if (G.WGameFlag & JETSON)
            await C.WText(fmtd(G.JetCount), G.RBarXPos[ITEM_JETS] + 2, RTEXTY, RTEXTCOL);
          if (G.WGameFlag & TANKSON)
            await C.WText(fmtd(G.TankCount), G.RBarXPos[ITEM_TANKS] + 2, RTEXTY, RTEXTCOL);
          G.RBarDly = RBAR_DELAY;
        }
      } else
        G.RBarDly--;
      if (!G.AltJTrig){
        await TurnOffRBar();
        G.RBarOn = 0;
        switch (G.RBarXNum){
        case ITEM_GRENADE:
          G.ArmType = GRENADE;
          G.AltJFlag = 0;
          break;
        case ITEM_DYNAMITE:
          G.ArmType = DYNAMITE;
          G.AltJFlag = 0;
          break;
        case ITEM_JETS:
          if (!G.JetsOn && G.JetCount)
            await C.InitJets();
          else
            G.AltJFlag = 0;
          break;
        default:
          G.AltJFlag = 0;
          break;
        }
        await C.BlitBMap(0, 0, G.RBar, G.RBarPlanes);
      }
    } else if (G.ButtonCount > RBAR_HOLD){
      G.RBarFirst = 1;
      G.AltJFlag = 1;
      G.RBarOn = 1;
      G.TrigRelease = 0;
      G.JoyTrig = 0;
      G.JDir = 0;
      G.WJY = 0;
      G.WJX = 0;
      await TurnOnRBar();
    }
    void ITEM_TANKS;
  }

  // $167E0
  async function DoPBar(){
    if (!G.PFuel){
      if (!G.PFuelFlag){
        await C.WTextInBox("The engine sputtered. It could only mean one thing.\nI was out of gas.", RTEXTCOL);
        G.PFuelFlag = 1;
      }
      return;
    }
    if (G.NewBar){
      await C.BlitBMap(0, 0, G.PBar, G.RBarPlanes);
      SetAPen(G.WRP, RBOXCOL);
      RectFill(G.WRP, FUELX, FUELTOP, G.PFuel + FUELX, FUELBOT);
    }
    if (G.PFuel <= FUELMAXX){
      SetAPen(G.WRP, 0);
      Move(G.WRP, G.PFuel + FUELX, FUELTOP);
      Draw(G.WRP, G.PFuel + FUELX, FUELBOT);
    }
    if (G.OldPuffCnt !== G.PuffCount || G.NewBar){
      G.NewBar = 0;
      G.OldPuffCnt = G.PuffCount;
      await RBarBox(PUFFX, 0, PUFFWID);
      await C.WText(fmtd(G.PuffCount), PUFFX, PUFFY, RTEXTCOL);
    }
  }

  // $16946
  async function TurnOffRBar(){
    G.WCL.splits[0].line = BARWAIT_OFF - DIW_TOP;   // *(char *)(WCL + WCL_BARWAIT) = $E0
  }

  // $1695C
  async function TurnOnRBar(){
    G.NewBar = 1;
    G.WCL.splits[0].line = BARWAIT_ON - DIW_TOP;    // = $CA
  }

  return { InitRBar, FreeRBar, RBarBox, DoRBar, DoPBar, TurnOffRBar, TurnOnRBar };
});
