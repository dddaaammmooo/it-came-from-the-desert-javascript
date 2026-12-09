// src/main.js - main.c (CODE $1E756-$1E8C8): program entry and exit.
// main() starts every service in the original order and calls PlayGame, which
// never returns. AmigaOS libraries and locks have no counterpart in the native
// engine; their opens and closes are kept as comments. In the browser, runtime/boot.js calls C.main after the player
// has clicked (audio needs a user gesture); argc/argv are those of a start from
// the CLI with no arguments (the startup-sequence runs plain "dshell").
import { C, G, GameExit, defineUnit } from "../runtime/core.js";
defineUnit('main', () => {
  const LIBRARY_VERSION = 33, RETURN_FAIL = 20, NUM_MOVECALL = 16, SCREEN_HEIGHT = 200;
  G.GfxBase = 0; G.LayersBase = 0; G.IntuitionBase = 0; G.MovEFile = 0;
  G.spare_longs = [0, 0]; G.OnBitMap = 0; G.OffBitMap = 0; G.spare_word = 0;
  G.text_top = SCREEN_HEIGHT;
  if (G.StartDirLock === undefined) G.StartDirLock = 0;
  if (!G.MoveCalls) G.MoveCalls = new Array(NUM_MOVECALL).fill(0);

  async function shutdown(code){
    await C.CloseInputHandler();
    await C.StopVBI();
    await C.ReallyCloseAniDisplay();
    await C.CloseAllStrips();
    await C.FreeAllStrips();
    await C.FreeAllBrushes();
    // the original closed graphics/layers/intuition.library and put the CLI's
    // directory lock back; the port has no libraries or locks to release
    G.IntuitionBase = G.LayersBase = G.GfxBase = 0;
    await C.FreeLZWTables();
    await C.FreeNewDos();
    C.QuitSonix();
    throw new GameExit(code);                               // c.lib exit(code)
  }
  async function InitFailed(){ await shutdown(RETURN_FAIL); }
  async function main(argc, argv){
    let slot;
    C.InitSonix();
    await C.InitNewDos();
    await C.AllocLZWTables();
    // the original swapped the CLI's directory lock for its own and opened
    // graphics, layers and intuition.library (version 33), failing if any was
    // missing; in the port the engine provides those services, so they always "open"
    G.GfxBase = G.LayersBase = G.IntuitionBase = 1;
    if (!(await C.OpenInputHandler())) await InitFailed();
    await C.StartVBI();
    for (slot = 0; slot < NUM_MOVECALL; slot++) G.MoveCalls[slot] = 0;
    await C.PlayGame(argc, argv);
  }
  return {shutdown, InitFailed, main};
});
