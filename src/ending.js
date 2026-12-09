// src/ending.js - port of src/c/ending.c, the end of the game
// (CODE $09FAE-$0A500).
//
// CheckWinLose plays the closing scene once WinLoseFlag is set: !WIN for a
// victory (1), !LOS for a death in the nest (2) or the town lost (3), from
// the Desert1:OPEN archive under "end.tiny". EndingTick prints the closing
// narrative on the first frame and never ends the scene, so in practice
// PlayEnding does not return: the player has to reboot (reload the page).
//
// Owns DATA D_22D68 WinLoseFlag and D_22D6A EndingTexts (set here).
// @sync: none. Everything is ported literally.
import { C, E, G, cstr, defineUnit } from "../runtime/core.js";

defineUnit('ending', () => {
  const WL_PLAYING = 0, WL_WON = 1;
  const CM_DRAW = 1;
  const ENDING_PEN = 13;
  const REPEAT_FOREVER = -1;

  /* D_22D68: how the game ended */
  G.WinLoseFlag = WL_PLAYING;

  /* D_22D6A: the closing narratives, indexed by WinLoseFlag - 1 */
  G.EndingTexts = [
    "The ant queen was dead and, for the moment, everything in Lizard Breath was quiet. Still, Dr. Wells words echoed over and over in my mind. `A second queen... beware of a second queen.' Had we gotten the nest in time, or had a newly born queen flown away before we had blown the place to smithereens? Well, whatever had happened, it was someone else's problem now. I was headed back to the big city. Someone had to write down everything that had happened. This was Lizard Breath's finest hour and too many people had made the supreme sacrifice for it to be forgotten on tomorrow's headlines.",
    'Time ran out. The last thing I could remember was the blast from the dynamite collapsing the tunnel walls on top of me...',
    'We fought bravely, but in the end, time ran out. Those of us that survived, made our escape as the ants demolished the town. Lizard Breath was no more and on this half acre, man was no longer in control of his own destiny. Had a new age begun, dominated by these huge insects? Only time would tell.',
  ].map(s => cstr(s));

  /* $0A3A2: the ending scene's tick: narrative on the first frame; never ends. */
  async function EndingTick(dle){
    let mainStrip;
    G.CmdDLE = dle;
    if (G.FirstTick){
      G.FirstTick = 0;
      mainStrip = await C.FindStrip(cstr('MAIN'));
      await C.Command(CM_DRAW, mainStrip, 0, 0, 0, 0);
      /* the same picture in both pages, then the text over it */
      await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
      await C.FlipAniDisplay();
      await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
      await C.MessageWait(G.EndingTexts[G.WinLoseFlag - 1], ENDING_PEN);
    }
    await C.UpdateDrawList(dle.HeadDLE, 0, 0, 0);
    return 0;
  }

  /* $0A44A: play !WIN (won nonzero) or !LOS; in practice never returns. */
  async function PlayEnding(won){
    let scene;
    G.FirstTick = 1;
    if (won)
      scene = cstr('!WIN');
    else
      scene = cstr('!LOS');
    await C.StopAllSound();
    await C.UnloadSong();
    await C.PlayNewSong(G.EndSong, REPEAT_FOREVER);
    await C.FreeAllBrushes();
    await C.FreeAllStrips();
    G.OKToSetColors = 0;
    // port: the scene never ends and is paced only by what its frames
    // charge (UpdateDrawList's drawing); make sure a caller's loop that
    // turned the per-call charge off (E.gfx.charging) cannot leave it off
    E.gfx.charging = true;
    await C.OpenNewDos(cstr('Desert1:OPEN'));
    await C.PlayScene(cstr('desert1:'), 0, scene, EndingTick);
    await C.FreeNewDos();
  }

  /* $0A4D6 (JT_040): if the game has been decided, play its ending. */
  async function CheckWinLose(){
    if (G.WinLoseFlag){
      if (G.WinLoseFlag === WL_WON)
        await PlayEnding(1);
      else
        await PlayEnding(0);
    }
  }

  return { EndingTick, PlayEnding, CheckWinLose };
});
