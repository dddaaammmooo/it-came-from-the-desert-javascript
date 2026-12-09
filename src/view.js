// src/view.js - port of src/c/view.c (CODE $1CFCA-$1D476): the MovE
// animation display. Two bitmaps (OnBitMap shown, OffBitMap drawn), a
// View for each (make_view, mvdisplay.c), the RastPort AniRastPort, page
// flipping, and the animation player loop ViewRunStrip.
//
//   resize_view            $1CFCA  dead code
//   OpenAniDisplay         $1D00A  JT_081 build the display / add a user
//   FlipAniDisplay         $1D1DA  JT_082 show the frame just drawn
//   CloseAniDisplay        $1D232  JT_083 drop a user
//   ReallyCloseAniDisplay  $1D250  free everything
//   ViewRunStrip           $1D2C6  JT_084 frame loop of every animated scene
//   PlayStrip              $1D3A2  dead code
//   AllocBitMap            $1D3B8  the page bitmaps
//   FreeBitMap             $1D456
//   waitBeam               (port helper) WaitBOVP's wait, also for clock.c's PauseGame
//
// Owns DATA D_26556-D_2656D (AniUsers, AniWidth, AniHeight, AniDepth,
// view_modes, KeepAniBack, OnView, OffView, AniRastPort), set below; the
// BSS commons DrawDepth, FrameCount, palette_dirty, FrameTicks, FrameWait
// are in vars.js.
//
// @sync: none (every function waits or calls a unit that may).
//
// Engine (ENGINE.md): what the original did and how it is expressed now.
//  - The two pages were 5-plane chip-memory BitMaps; AllocBitMap now makes
//    an E.gfx indexed bitmap of the same size (336 x 216, depth 5) and also
//    sets BytesPerRow/Rows/Depth on it for code that reads those fields.
//  - Each page had a View whose copper list showed it (make_view,
//    mvdisplay.c); the View is now an E.screen description (the ViewX
//    carries buffer and palette), and LoadView(view) is E.screen.show(view):
//    it shows from the next frame, as the copper list did.
//  - WaitBOVP (wait until the beam has left the old page) waits for beam
//    line 272 on E.clock's time line (waitBeam): while the beam is above
//    it (a busy loop on VBeamPos); below it, in the same frame, it returns
//    at once (the original's intro: up to 4 light passes in one frame). WaitTOF is
//    E.clock.nextFrame(). The new View shows from the frame after the
//    program's position (E.screen.show).
//  - OpenAniDisplay's BltClear of each plane of the back page is a fill of
//    that plane (E.gfx.fill with the plane's bit), charged as the blit was.
//  - AniRastPort is an E.gl RastPort (InitRastPort's 1.3 defaults).
//  - RethinkDisplay (Intuition's screen back on the monitor) shows nothing:
//    there is no Workbench screen in the port, and the game is quitting.
//  - free_view(&OnView) passes gref('OnView'); NewDLE(&draw_list, ...) a ref.
import { C, E, G, defineUnit, gref, ref, s32 } from "../runtime/core.js";

defineUnit('view', () => {
  const OBF_HIDE = 1 << 1;
  const ANI_XMAX = 320, ANI_YMAX = 200, ANI_PLANES = 5, ANI_BMWIDTH = 336, ANI_BMHEIGHT = 216;

  G.AniUsers = 0;			/* OpenAniDisplay calls not yet closed */
  G.AniWidth = ANI_BMWIDTH;		/* bitmap width, then visible width */
  G.AniHeight = ANI_BMHEIGHT;		/* bitmap height, then visible height */
  G.AniDepth = ANI_PLANES;		/* bitplanes */
  G.view_modes = 0;			/* ViewPort Modes for make_view */
  G.KeepAniBack = 0;			/* reopening keeps the back page */
  G.OnView = 0;				/* the View on screen */
  G.OffView = 0;			/* the View being drawn */
  G.AniRastPort = 0;			/* for text and lines on the display */

  /* WaitBOVP's line: the 200-line View ends at line $48 + 200 = 272. */
  const BOVP_LINE = 272;
  // WaitBOVP: while (VBeamPos() < line) ; - busy-wait until the beam is at
  // or below `line` (0..312) in the program's frame (line / 313 of it); if it
  // is already below, return at once (the original's intro: up to 4 light
  // passes flip in one frame; a heavy one waits for line 272).
  async function waitBeam(line = BOVP_LINE){
    // then wait until the clock has actually reached the program's position
    // (the program may be frames ahead of the clock after charging its work)
    const L = line / 313, p = E.clock.pos;
    let t = Math.floor(p) + L;
    if (p > t) t = p;
    E.clock.spend(t - p);
    await E.clock.sync();
    /* below the window the frame is final: fix it on screen before the
       program draws into the page it showed */
    E.screen.latch();
  }

  // $1CFCA: dead code
  async function resize_view(){
    if (G.OffView.ViewPort.DWidth !== G.AniWidth
        || G.OffView.ViewPort.DHeight !== G.AniHeight) {
      G.OffView.ViewPort.DWidth = G.AniWidth;
      G.OffView.ViewPort.DHeight = G.AniHeight;
    }
  }

  // $1D00A (JT_081)
  async function OpenAniDisplay(){
    let plane;

    if (G.AniUsers) {
      /* already built: wipe the back page, one blitter clear per plane */
      if (!G.KeepAniBack) {
        for (plane = 0; plane < G.AniDepth; plane++)
          E.gfx.fill(G.OffBitMap, 0, 0, G.OffBitMap.w - 1, G.OffBitMap.h - 1, 0, {planes: 1 << plane});
        E.clock.waitBlit();				/* BC_WAIT */
      }
      G.AniUsers++;
      return 1;
    }
    /* first user: the two pages, in chip memory */
    G.OnBitMap = await AllocBitMap(G.AniDepth, G.AniWidth, G.AniHeight);
    G.OffBitMap = await AllocBitMap(G.AniDepth, G.AniWidth, G.AniHeight);
    if (!G.OnBitMap || !G.OffBitMap) {
      await ReallyCloseAniDisplay();
      await C.debug_msg('Can\'t allocate animation bitmaps.');
      return 0;
    }
    /* from here on AniWidth/AniHeight mean the visible window */
    G.AniWidth = ANI_XMAX;
    G.AniHeight = ANI_YMAX;
    /* one View per page */
    G.OnView = await C.make_view(G.OnBitMap, G.AniWidth, G.AniHeight, G.view_modes);
    G.OffView = await C.make_view(G.OffBitMap, G.AniWidth, G.AniHeight, G.view_modes);
    if (!G.OnView || !G.OffView) {
      await ReallyCloseAniDisplay();
      await C.debug_msg('Can\'t open animation views.');
      return 0;
    }
    /* a RastPort for text and line drawing; its BitMap is left unset */
    G.AniRastPort = E.gl.InitRastPort({});
    /* the game's input handler takes the keyboard and mouse */
    G.HandlerActive = 1;
    G.InputToSystem = 0;
    /* put the front page on screen and cancel any palette effect */
    E.screen.show(G.OnView);
    await C.ResetColors();
    G.AniUsers++;
    return 1;
  }

  // $1D1DA (JT_082)
  async function FlipAniDisplay(){
    let tmp;

    /* palette changes go into the back View */
    await C.UpdateColors();
    /* swap the pages */
    tmp = G.OffBitMap;
    G.OffBitMap = G.OnBitMap;
    G.OnBitMap = tmp;
    tmp = G.OffView;
    G.OffView = G.OnView;
    G.OnView = tmp;
    /* while the input belongs to the system, idle a vblank at a time */
    while (G.InputToSystem)
      await E.clock.nextFrame();
    /* the CPU reaches the time its drawing took; LoadView then shows the new
       page from the next frame */
    await E.clock.sync();
    E.screen.show(G.OnView);
    /* WaitBOVP: until the beam has passed the ViewPort's bottom, line
     * BOVP_LINE; then the old front page is no longer being read */
    await waitBeam(BOVP_LINE);
    if (G.GamePaused)
      await C.PauseGame();
  }

  // $1D232 (JT_083)
  async function CloseAniDisplay(){
    if (!G.AniUsers)
      return;
    G.AniUsers--;
    if (G.AniUsers)
      return;
    await ReallyCloseAniDisplay();
  }

  // $1D250
  async function ReallyCloseAniDisplay(){
    /* the system's display back on the monitor first */
    E.screen.show(null);
    /* hand the keyboard and mouse back to the system */
    G.InputToSystem = 1;
    G.HandlerActive = 0;
    if (G.OnView)
      await C.free_view(gref('OnView'));
    if (G.OffView)
      await C.free_view(gref('OffView'));
    if (G.OnBitMap)
      await FreeBitMap(G.OnBitMap);
    if (G.OffBitMap)
      await FreeBitMap(G.OffBitMap);
    G.OffBitMap = 0;
    G.OnBitMap = 0;
    G.AniRastPort = 0;
  }

  // $1D2C6 (JT_084)
  async function ViewRunStrip(strip, tick){
    let draw_list, obj, unused, hide;

    /* load every brush's picture and clear any HIDE */
    obj = G.BrushList;
    while (obj) {
      await C.AnimsLoadBrush(obj);
      obj.Flags &= ~OBF_HIDE;
      obj = obj.Next;
    }
    obj = G.StripList;
    while (obj) {
      obj.Flags &= ~OBF_HIDE;
      obj = obj.Next;
    }
    if (!(await OpenAniDisplay()))
      return;
    /* a new draw list whose one entry runs the strip at 0,0 */
    const dl = ref(0);
    await C.NewDLE(dl, strip, 0, 0);
    draw_list = dl.v;
    /* reset the frame state that sequence.c's commands may change */
    G.DrawDepth = G.AniDepth;
    G.FrameCount = 0;
    await C.ResetColors();
    G.palette_dirty = 1;
    G.FrameTicks = 1;
    G.FrameWait = 1;
    for (;;) {
      G.KeyDown = 0;
      G.FrameWait = G.FrameTicks;
      hide = 0;
      if (await tick(draw_list, 0, 0, hide))
        break;
      if (!hide)
        await FlipAniDisplay();
      G.FrameCount = s32(G.FrameCount + 1);
    }
    await C.FreeDrawList(draw_list);
    await CloseAniDisplay();
  }

  // $1D3A2: dead code
  async function PlayStrip(strip){
    await ViewRunStrip(strip, C.UpdateDrawList);
  }

  // $1D3B8: a depth-plane bitmap, cleared (now one indexed bitmap)
  async function AllocBitMap(depth, width, height){
    let bm;

    bm = E.gfx.bitmap(width, height, depth);
    /* the fields InitBitMap filled in, for code that reads them */
    bm.BytesPerRow = (((width + 15) >> 3) & 0xFFFE);
    bm.Rows = height;
    bm.Depth = depth;
    return bm;
  }

  // $1D456
  async function FreeBitMap(bm){
    await C.free_planes(bm);
  }

  return {resize_view, OpenAniDisplay, FlipAniDisplay, CloseAniDisplay, ReallyCloseAniDisplay,
    ViewRunStrip, PlayStrip, AllocBitMap, FreeBitMap, waitBeam};
});
