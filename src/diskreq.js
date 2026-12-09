// src/diskreq.js - port of src/c/diskreq.c (CODE $002F4-$009F2): the
// insert-disk, write-protect and fatal I/O error requesters, and the
// requester panel wsave.c uses for its own questions.
//
// ORIGINAL. CheckRead(path, file, no_abort) (JT_002) made "volume:dir" the
// current directory with Lock/CurrentDir, putting up "Please insert disk:"
// (REEL 1-3 for Desert1-3) and polling Lock until the disk was in, then
// checked the file (CheckFile: Lock twice, else create it with
// arc_open(MODE_NEWFILE) and one NUL). CheckWrite (wsave.c only) also asked
// Info() for a disk that was not write-protected. The requester was a
// 320x200 panel drawn straight into the displayed bitmap through
// AniRastPort, in pens 0-4 set to ReqColors, with centred text in pen 4 over
// a pen-0 shadow.
//
// NATIVE PORT (ENGINE.md): there are no disks, drives or locks. CheckRead
// makes `path' the current directory of E.assets (the one thing the
// original's CurrentDir did that matters: later relative names such as
// "exp" or "desert.dat" are looked up there) and checks the file; the
// insert-disk requester and its polling loop are gone, since every disk is
// always in. CheckWrite always finds the save store writable (no Info, no
// write-protect requester). CheckFile keeps its create-on-missing step
// (that is how a first save file comes into being on DSAVE:) and its
// fatal "Unresolvable file read/write error!" requester. The requester
// panel (OpenRequester, PrintCentred, CloseRequester, ClearReqScreen) is
// kept for wsave.c and is drawn through E.gl (graphics.library names over
// E.gfx bitmaps) on AniRastPort, pointed at G.OnBitMap, the displayed
// bitmap, as in the original; pens 0-4 are still swapped in colours[],
// which the palette code shows.
//
// DATA owned (set here): ReqColors, ReqOpen. Globals used (G): PauseClock,
// GamePaused (game.c), JoyTrig, MouseButt (joystick.c), AniRastPort
// (view.c: .BitMap, .Font), OnBitMap, colours, SavedColors, DiskLock,
// VolumeName, DiskState (vars.js).
//
// All functions are async (they draw or wait); none is @sync.
// Deviations: as above (no disk requesters, no write protection); a path
// that names no directory of the game data makes CheckRead return 0 with a
// console warning instead of waiting forever for that disk. Busy-wait
// loops wait one frame per round (E.clock.nextFrame).
import { C, E, G, defineUnit, os, pchar, s32, u32 } from "../runtime/core.js";

defineUnit('diskreq', () => {
  const MODE_NEWFILE = 1006;
  const ID_VALIDATED = 82;             // id_DiskState values
  const NO_STATE = 1234567;            // DiskState: no Info() seen yet
  const JAM1 = 0;

  const SCREEN_RIGHT = 319;            // the 320x200 game screen
  const SCREEN_BOTTOM = 199;
  const SCREEN_CENTRE = 160;

  const REQ_NCOLOURS = 5;              // pens 0-4 belong to the requester
  const PEN_BACK = 0;                  // also the text shadow
  const PEN_OUTER = 1;                 // outer frame
  const PEN_INNER = 2;                 // inner frame
  const PEN_PANEL = 3;                 // the panel the text sits on
  const PEN_TEXT = 4;

  // byte i of a C string given as a JS string or a pointer
  const cbyte = (s, i) => typeof s === 'string' ? (i < s.length ? s.charCodeAt(i) & 0xFF : 0) : pchar(s, i);

  /*
   * The requester palette: dark grey background and shadow, light blue
   * outer frame, dark blue inner frame, grey-blue panel and red text.
   */
  G.ReqColors = Int16Array.from([0x222, 0x88C, 0x226, 0x559, 0xE00]);
  G.ReqOpen = 0;                       // the panel and its palette are up

  /*
   * $002F4 CheckRead: make path ("Desert2:", "Desert1:sfx") the current
   * directory and check that file exists there. Returns CheckFile's result.
   * (The original asked for a missing disk here; see the header.)
   */
  async function CheckRead(path, file, no_abort){
    let n;
    let ok;

    G.PauseClock = 1;                  // no game minutes pass while we look

    /* copy the volume part of path, up to ':' or the end, for display */
    n = 0;
    while (cbyte(path, n) !== 58 /* ':' */ && cbyte(path, n)) {
      G.VolumeName[n] = cbyte(path, n);
      n++;
    }
    G.VolumeName[n] = 0;
    G.DiskLock = 0;

    /* make the path the current directory and look for the file there */
    if (E.assets.cd(path)) {
      G.DiskLock = E.assets.cwd();     // was the lock on the path
      ok = await C.CheckFile(file, no_abort);
      G.PauseClock = 0;
      return ok;
    }

    /* the original put up "Please insert disk:" here and waited */
    console.warn('CheckRead: no such directory in the game data:', os.jstrOf(path));
    G.PauseClock = 0;
    return 0;
  }

  /*
   * $0050E: CheckRead for a disk that will be written to (the save disk).
   * Returns 1 when it can be written, 0 if CheckRead failed. The save store
   * is never write-protected, so the first state seen is ID_VALIDATED.
   */
  async function CheckWrite(path, file){
    G.PauseClock = 1;
    G.DiskState = NO_STATE;            // the first Info() always counts as new
    if (!(await C.CheckRead(path, file, 0)))
      return 0;
    G.DiskState = ID_VALIDATED;        // Info(): validated, not write-protected
    await C.CloseRequester();
    G.PauseClock = 0;
    return 1;
  }

  /*
   * $0067C: check that file can be used in the current directory; if not,
   * try creating it (arc_open MODE_NEWFILE, one NUL written: a new save
   * file). If that fails too, "Unresolvable file read/write error!"; with
   * `fatal' the game stops for good, otherwise wait for fire and return 0.
   */
  async function CheckFile(file, fatal){
    let fh;

    /* the file exists (the original tried Lock twice) */
    if (E.assets.exists(file))
      return 1;
    /* not there: try to create it (a new save file on DSAVE:) */
    if ((fh = await C.arc_open(file, MODE_NEWFILE))) {
      E.assets.write(fh, '', 1);
      await C.arc_close(fh);
      return 1;
    }

    /* nothing worked: tell the player */
    await C.OpenRequester();
    await C.PrintCentred('Unresolvable file read/write error!', 95, PEN_TEXT);
    if (fatal) {
      /* a game file is missing: stop here for good (reset to quit) */
      await C.PrintCentred('The game is unplayable.', 105, PEN_TEXT);
      for (;;)
        await E.clock.nextFrame();
    }
    /* a save problem: wait for the joystick fire button */
    await C.PrintCentred('Press button to continue.', 105, PEN_TEXT);
    while (!G.JoyTrig) {
      await E.clock.nextFrame();
      await C.ReadJoystick();
    }
    await C.CloseRequester();
    return 0;
  }

  /*
   * $007B2: point AniRastPort at the displayed bitmap (OnBitMap) and clear
   * the whole screen to pen 0 (also used by scene.c to blank both buffers).
   */
  async function ClearReqScreen(){
    G.AniRastPort.BitMap = G.OnBitMap;
    E.gl.SetDrMd(G.AniRastPort, JAM1);
    E.gl.SetAPen(G.AniRastPort, PEN_BACK);
    E.gl.RectFill(G.AniRastPort, 0, 0, SCREEN_RIGHT, SCREEN_BOTTOM);
  }

  /*
   * $007F4: put up the requester panel. The first time: clear the screen,
   * save pens 0-4, install ReqColors, draw the two frames; every call
   * repaints the inner panel.
   */
  async function OpenRequester(){
    let i;

    if (!G.ReqOpen) {
      await C.ClearReqScreen();
      /* keep the game's pens 0-4 and install the requester's */
      for (i = 0; i < REQ_NCOLOURS; i++) {
        G.SavedColors[i] = G.colours[i];
        G.colours[i] = G.ReqColors[i];
      }
      E.gl.SetAPen(G.AniRastPort, PEN_OUTER);
      E.gl.RectFill(G.AniRastPort, 2, 2, SCREEN_RIGHT - 2, SCREEN_BOTTOM - 2);
      E.gl.SetAPen(G.AniRastPort, PEN_INNER);
      E.gl.RectFill(G.AniRastPort, 4, 4, SCREEN_RIGHT - 4, SCREEN_BOTTOM - 4);
    }
    E.gl.SetAPen(G.AniRastPort, PEN_PANEL);
    E.gl.RectFill(G.AniRastPort, 6, 6, SCREEN_RIGHT - 6, SCREEN_BOTTOM - 6);
    G.ReqOpen = 1;
  }

  /*
   * $008D6: clear the screen to pen 0 and give pens 0-4 their saved colours
   * back if the requester was up.
   */
  async function CloseRequester(){
    let i;

    E.gl.SetAPen(G.AniRastPort, PEN_BACK);
    E.gl.RectFill(G.AniRastPort, 0, 0, SCREEN_RIGHT, SCREEN_BOTTOM);
    if (G.ReqOpen) {
      G.ReqOpen = 0;
      for (i = 0; i < REQ_NCOLOURS; i++)
        G.colours[i] = G.SavedColors[i];
    }
  }

  /*
   * $0093A: print text centred on the 320-pixel screen with its baseline at
   * y: in pen 0 at (x, y), then in `pen' one pixel up and left (shadow).
   * Uses AniRastPort's font; TextLength gives the width in pixels.
   */
  async function PrintCentred(text, y, pen){
    let len;
    let width;
    let x;

    len = os.strlen(text);
    width = u32(E.gl.TextLength(G.AniRastPort, text, len));
    x = s32(SCREEN_CENTRE - (width >>> 1));   // left edge: centre - width/2
    /* the shadow, in pen 0 (dark grey) at the true position */
    E.gl.SetAPen(G.AniRastPort, PEN_BACK);
    E.gl.Move(G.AniRastPort, x, y);
    E.gl.Text(G.AniRastPort, text, len);
    /* the text itself, one pixel up and left of its shadow */
    E.gl.SetAPen(G.AniRastPort, pen);
    E.gl.Move(G.AniRastPort, x - 1, y - 1);
    E.gl.Text(G.AniRastPort, text, len);
  }

  return { CheckRead, CheckWrite, CheckFile, ClearReqScreen, OpenRequester, CloseRequester, PrintCentred };
});
