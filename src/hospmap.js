// src/hospmap.js - port of src/c/hospmap.c, the hospital's floor data and
// helpers (CODE $1A47C-$1B62E).
//
// The floor tables (intersections, rooms and their duty rounds, doors,
// furniture) for floors 1 and 2 and the per-floor counts, LoadFloor that
// copies them into hosp.c's working tables and loads the floor's .til map,
// collision by reading the pen of a pixel back from the bitplanes being
// drawn (ProbePen, WallPush*), the wheelchair, "keep right", the sprite and
// sample loading, the sound effects and the alarm music.
//
// Owns DATA D_24F98-D_2621D (hosp.c's tables interleaved, all defined
// here) and BSS D_2BA6A-D_2BCC9 (doctor/nurse/costume/safe shapes, the six
// samples). Everything runs in the main program; nothing is called from an
// interrupt.
//
// @sync: iabs, FindWheelSpot, KeepRight, WallPush, WallPush4,
// WallPushDiag, DoorPush, ProbePen, remap_colour (pure computation on G and
// the bitmaps; callers still await them).
//
// Engine v2 (ENGINE.md). What the original did and how it is expressed:
// - ProbePen rebuilt a pixel's pen from the five bitplanes of the buffer
//   being drawn (byte ScrWidth * y + x / 8, bit 0x80 >> x % 8, plane n =
//   bit n); it reads the pixel's colour index from that bitmap (DPlanes,
//   ScrWidth * 8 pixels a line), the same pixel.
// - remap_colour walked a shape's planes byte by byte and rewrote the bits
//   of every pixel whose bits in planes 0-4 were those of pen `from`; on the
//   indexed shape that is every pixel whose colour (bits 0-4) is `from`,
//   which gets `to` in bits 0-4.
// - FreeMem of the floor map: nothing to free; of the samples: E.audio.free.
//
// Not ported faithfully:
// - KeepRight(n) when n is not a staff index: hosp.c calls KeepRight() once
//   with no argument, so the original reads whatever long is on the stack
//   (the saved D4 of HospGame's caller chain) and may shift any word in
//   memory. Here an out-of-range or missing n changes nothing.
import { C, E, G, cdiv, cmod, defineUnit, gref, s16 } from "../runtime/core.js";

defineUnit('hospmap', () => {
  const NEWINTERS = 3, PATHS = 12;
  const WGRABX = -10, WGRABY = -7;
  const WHEELS = 1, WHEELSPOTS = 4, MEDS = 12;
  const VIEW_W = 336, VIEW_H = 200, VIEW_DEPTH = 5;
  const WALL_MASK = 0xFFFF83FF | 0;
  const DOOR_MASK = 0x0F8F81FC;
  const SFX_CHANNEL = 3, SFX_VOLUME = 64, SCREAM2_PERIOD = 190;

  // a byte of plane memory: *(p + off) / *(p + off) = v

  /* BSS D_2BA6A-D_2BCC9 (shapes, samples) is initialised by vars.js. */

  /* DATA: the floor tables (see hospmap.c) */
  G.Fl1InterX = [3, 7, 12, 3, 7, 7, 12, 3, 7, 12, 7, 7];          // D_24F98
  G.Fl1InterY = [1, 1, 1, 6, 6, 4, 4, 10, 10, 10, 7, 8];          // D_24FB0
  G.Fl1InterLinks = [                                             // D_24FC8
    [1, 3, 3], [0, 2, 5], [1, 6, 6], [0, 4, 7], [3, 5, 5], [1, 4, 6],
    [2, 5, 9], [3, 8, 8], [7, 9, 11], [6, 8, 8], [5, 5, 5], [8, 8, 8]];
  G.Fl1RoomLeft = [48, 48, 48, 48, 48, 196, 196, 196, 288, 388, 388, 484,   // D_25010
    456, 456, 456, 628, 628, 628, 628, 628, 384];
  G.Fl1RoomTop = [40, 124, 204, 284, 364, 84, 164, 284, 84, 84, 320, 84,    // D_2503A
    204, 264, 320, 40, 124, 204, 284, 364, 280];
  G.Fl1RoomRight = [144, 144, 144, 144, 144, 288, 288, 336, 336, 480, 456, 576,  // D_25064
    576, 576, 576, 724, 724, 724, 724, 724, 456];
  G.Fl1RoomBottom = [120, 200, 280, 360, 440, 160, 240, 400, 240, 160, 400, 160, // D_2508E
    260, 320, 400, 120, 200, 280, 360, 440, 320];
  G.Fl1RoomDoor = [35, 67, 99, 131, 163, 0, 0, 165, 0, 0, 135, 26,          // D_250B8
    0, 0, 0, 44, 76, 108, 140, 172, 0];
  const P5 = (a, b, c, d, e, f, g) => [a, b, c, d, e, f, g, 0, 0, 0, 0, 0];
  const P3 = (a, b, c) => [a, b, c, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const P4 = (a, b, c, d, e) => [a, b, c, d, e, 0, 0, 0, 0, 0, 0, 0];
  G.Fl1PathX = [                                                  // D_250E2
    P5(154, 134, 96, 96, 96, 134, 154), P5(154, 134, 96, 96, 96, 134, 154),
    P5(154, 134, 96, 96, 96, 134, 154), P5(154, 134, 96, 96, 96, 134, 154),
    P5(154, 134, 96, 96, 96, 134, 154), P3(298, 278, 298), P3(298, 278, 298),
    P3(264, 264, 264), P3(346, 326, 346), P3(466, 466, 466),
    P4(374, 410, 410, 410, 374), P5(502, 502, 502, 550, 502, 502, 502),
    P3(586, 566, 586), P3(586, 566, 586), P3(586, 566, 586),
    P5(614, 634, 672, 672, 672, 634, 614), P5(614, 634, 672, 672, 672, 634, 614),
    P5(614, 634, 672, 672, 672, 634, 614), P5(614, 634, 672, 672, 672, 634, 614),
    P5(614, 634, 672, 672, 672, 634, 614), P3(398, 398, 398)];
  G.Fl1PathY = [                                                  // D_252DA
    P5(108, 108, 108, 88, 108, 108, 108), P5(188, 188, 188, 168, 188, 188, 188),
    P5(268, 268, 268, 248, 268, 268, 268), P5(348, 348, 348, 328, 348, 348, 348),
    P5(428, 428, 428, 408, 428, 428, 428), P3(108, 108, 108), P3(228, 228, 288),
    P3(410, 390, 410), P3(188, 188, 188), P3(70, 90, 70),
    P4(327, 327, 367, 327, 327), P5(70, 90, 126, 126, 126, 90, 70),
    P3(220, 220, 220), P3(276, 276, 276), P3(348, 348, 348),
    P5(108, 108, 108, 88, 108, 108, 108), P5(188, 188, 188, 168, 188, 188, 188),
    P5(268, 268, 268, 248, 268, 268, 268), P5(348, 348, 348, 328, 348, 348, 348),
    P5(428, 428, 428, 408, 428, 428, 428), P3(298, 298, 298)];
  const W3 = P5(0, 0, 0, 20, 0, 0, 0), W1 = P3(0, 20, 0), W2 = P3(0, 0, 20);
  const W0 = P3(0, 0, 0);
  G.Fl1PathWait = [W3, W3, W3, W3, W3, W1, W1, W1, W1, W1, W2, W3,  // D_254D2
    W1, W1, W1, W3, W3, W3, W3, W3, W0].map(r => r.slice());
  G.Fl1DoorKind = [2, 0, 0, 0, 4, 2, 2, 1, 4, 0, 4, 1,           // D_256CA
    4, 0, 1, 0, 0, 1, 0, 1, 3, 5];
  G.Fl1DoorX = [428, 551, 551, 119, 269, 452, 492, 624, 317, 119, 317, 624,  // D_256F6
    269, 119, 624, 119, 551, 624, 119, 624, 340, 384];
  G.Fl1DoorY = [200, 208, 264, 96, 88, 80, 80, 96, 128, 176, 168, 176,       // D_25722
    200, 256, 256, 336, 336, 336, 416, 416, 440, 280];
  G.Fl1FurnKind = [3, 2, 1, 0, 2, 3, 2, 3, 2, 3, 2, 0,           // D_2574E
    2, 1, 2, 3, 2, 4, 4, 4, 5, 6];
  G.Fl1FurnX = [104, 208, 634, 105, 640, 104, 208, 105, 634, 106, 634, 108,  // D_2577A
    208, 632, 634, 105, 632, 392, 540, 304, 404, 404];
  G.Fl1FurnY = [83, 109, 82, 139, 149, 163, 189, 219, 219, 243, 242, 290,    // D_257A6
    309, 299, 322, 379, 379, 107, 120, 320, 346, 369];
  G.Fl2InterX = [3, 7, 12, 3, 7, 12, 3, 7, 3, 7, 12];             // D_257D2
  G.Fl2InterY = [1, 1, 1, 4, 4, 4, 7, 7, 10, 10, 10];             // D_257E8
  G.Fl2InterLinks = [                                             // D_257FE
    [1, 3, 3], [0, 2, 4], [1, 5, 5], [0, 4, 6], [1, 3, 5], [2, 4, 10],
    [3, 7, 8], [4, 6, 9], [6, 9, 9], [7, 8, 10], [5, 9, 9]];
  G.Fl2RoomLeft = [48, 48, 48, 48, 48, 192, 192, 192, 240, 240, 240, 384,    // D_25840
    384, 480, 456, 456, 456, 624, 624, 624, 624, 624, 384];
  G.Fl2RoomTop = [40, 124, 204, 284, 364, 84, 204, 324, 84, 204, 324, 84,    // D_2586E
    320, 84, 204, 260, 320, 40, 124, 204, 284, 364, 280];
  G.Fl2RoomRight = [144, 144, 144, 144, 144, 240, 240, 240, 336, 336, 336, 484,  // D_2589C
    456, 576, 576, 576, 576, 724, 724, 724, 724, 724, 456];
  G.Fl2RoomBottom = [124, 204, 284, 364, 444, 160, 280, 400, 160, 280, 400, 160, // D_258CA
    400, 160, 260, 320, 400, 124, 204, 284, 364, 444, 320];
  G.Fl2RoomDoor = [35, 67, 99, 131, 163, 0, 0, 0, 22, 70, 118, 25,          // D_258F8
    135, 26, 0, 0, 0, 44, 76, 108, 140, 172, 0];
  G.Fl2PathX = [                                                  // D_25926
    P5(154, 134, 96, 96, 96, 134, 154), P5(154, 134, 96, 96, 96, 134, 154),
    P5(154, 134, 96, 96, 96, 134, 154), P5(154, 134, 96, 96, 96, 134, 154),
    P5(154, 134, 96, 96, 96, 134, 154), P3(216, 216, 216), P3(216, 216, 216),
    P3(216, 216, 216), P3(312, 312, 312), P3(312, 312, 312), P3(312, 312, 312),
    P3(466, 466, 466), P4(374, 410, 410, 410, 374),
    P5(502, 502, 502, 550, 502, 502, 502), P3(586, 566, 586), P3(586, 566, 586),
    P3(586, 566, 586), P5(614, 634, 672, 672, 672, 634, 614),
    P5(614, 634, 672, 672, 672, 634, 614), P5(614, 634, 672, 672, 672, 634, 614),
    P5(614, 634, 672, 672, 672, 634, 614), P5(614, 634, 672, 672, 672, 634, 614),
    P3(398, 398, 398)];
  G.Fl2PathY = [                                                  // D_25B4E
    P5(108, 108, 108, 88, 108, 108, 108), P5(188, 188, 188, 168, 188, 188, 188),
    P5(268, 268, 268, 248, 268, 268, 268), P5(348, 348, 348, 328, 348, 348, 348),
    P5(428, 428, 428, 408, 428, 428, 428), P3(70, 90, 70), P3(190, 210, 190),
    P3(310, 330, 310), P3(70, 90, 70), P3(190, 210, 190), P3(310, 330, 310),
    P3(70, 90, 70), P4(327, 327, 367, 327, 327), P5(70, 90, 126, 126, 126, 90, 70),
    P3(220, 220, 220), P3(276, 276, 276), P3(348, 348, 348),
    P5(108, 108, 108, 88, 108, 108, 108), P5(188, 188, 188, 168, 188, 188, 188),
    P5(268, 268, 268, 248, 268, 268, 268), P5(348, 348, 348, 328, 348, 348, 348),
    P5(428, 428, 428, 408, 428, 428, 428), P3(298, 298, 298)];
  G.Fl2PathWait = [W3, W3, W3, W3, W3, W1, W1, W1, W1, W1, W1, W1,  // D_25D76
    W2, W3, W1, W1, W1, W3, W3, W3, W3, W3, W0].map(r => r.slice());
  G.Fl2DoorKind = [2, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 2,           // D_25F9E
    2, 2, 2, 2, 0, 1, 1, 1, 1, 1, 5];
  G.Fl2DoorX = [396, 551, 551, 119, 119, 119, 119, 119, 204, 300, 204, 300,  // D_25FCC
    204, 300, 452, 492, 551, 624, 624, 624, 624, 624, 380];
  G.Fl2DoorY = [200, 208, 264, 96, 176, 256, 336, 416, 80, 200, 320, 80,    // D_25FFA
    200, 320, 80, 80, 336, 96, 176, 256, 336, 416, 280];
  G.Fl2FurnKind = [3, 3, 3, 3, 0, 0, 4, 4, 4, 4, 4, 2,           // D_26028
    1, 2, 2, 2, 2, 2, 5, 6];
  G.Fl2FurnX = [104, 104, 104, 104, 104, 104, 248, 248, 248, 392, 540, 634,  // D_26050
    634, 634, 634, 634, 634, 640, 404, 404];
  G.Fl2FurnY = [83, 139, 219, 243, 299, 403, 107, 227, 347, 107, 120, 82,    // D_26078
    139, 162, 219, 299, 323, 388, 346, 369];
  G.InterCount = [12, 12, 11];        // D_260A0
  G.room_count = [21, 21, 23];        // D_260A6
  G.door_count = [22, 22, 23];        // D_260AC
  G.FurnCount = [22, 22, 20];         // D_260B2
  G.FurnW = [33, 33, 33, 33, 20, 10, 30];   // D_260B8
  G.FurnH = [12, 12, 12, 12, 14, 20, 10];   // D_260C6
  G.WheelSpotX = [156, 588, 156, 588];      // D_260D4
  G.WheelSpotY = [50, 50, 410, 410];        // D_260DC
  G.staff_kinds = [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0];   // D_260E4
  G.JDirFacing = [0, 1, 3, 0, 2, 5, 6, 0, 0, 4, 7];       // D_260FC
  G.hosp_escape = 0;                                      // D_26112
  G.staff_frames = [G.costume_shapes, G.doctor_shapes, G.nurse_shapes];  // D_26114
  G.door_w = [24, 24, 24, 32, 24, 8];       // D_26120
  G.door_h = [20, 20, 20, 20, 30, 36];      // D_2612C
  G.WheelSpotDX = [0, 16, 0, -16];          // D_26138
  G.WheelSpotDY = [-16, 0, 16, 0];          // D_26140
  G.probe_dx = [0, 0, 4, 0, -4, 4, 4, -4, -4];    // D_26148
  G.probe_dy = [0, -4, 0, 4, 0, -4, 4, 4, -4];    // D_2615A
  G.chase_px = [0, 1, 0, -1, 1, 1, -1, -1];       // D_2616C
  G.chase_py = [-1, 0, 1, 0, -1, 1, 1, -1];       // D_2617C
  G.chase_mx = [0, -1, 0, 1, -1, -1, 1, 1];       // D_2618C
  G.chase_my = [1, 0, -1, 0, 1, -1, -1, 1];       // D_2619C
  G.flee_px = [0, 1, 0, -1];                      // D_261AC
  G.flee_py = [-1, 0, 1, 0];                      // D_261B4
  G.flee2_px = [1, 1, -1, -1];                    // D_261BC
  G.flee2_py = [-1, 1, 1, -1];                    // D_261C4
  G.door_px = [0, 1, 0, -1, 1, 1, -1, -1];        // D_261CC
  G.door_py = [-1, 0, 1, 0, -1, 1, 1, -1];        // D_261DC
  G.door_mx = [0, -1, 0, 1, -1, -1, 1, 1];        // D_261EC
  G.door_my = [1, 0, -1, 0, 1, -1, -1, 1];        // D_261FC

  /* $1A47C (JT_071): absolute value of an int. @sync */
  function iabs(n){
    n = s16(n);
    if (n < 0)
      n = -n;
    return s16(n);
  }

  /* $1A492: park the floor's wheelchair at one of the WHEELSPOTS places,
   * each taken on a coin toss of NextRng, skipping a taken one. */
  async function PlaceWheels(){
    let other, placed, spot;

    placed = spot = 0;
    while (placed < WHEELS){
      if (await C.NextRng() & 1){
        G.WheelX[placed] = G.WheelSpotX[spot];
        G.WheelY[placed] = G.WheelSpotY[spot];
        let taken = false;
        for (other = 0; other < WHEELS; other++)
          if (placed !== other &&
              G.WheelX[placed] === G.WheelX[other] &&
              G.WheelY[placed] === G.WheelY[other]){ taken = true; break; }
        if (!taken)
          placed++;
      }
      /* taken: */
      if (++spot >= WHEELSPOTS)
        spot = 0;
    }
  }

  /* $1A53C: draw the parked wheelchair (HWHL 16) unless he rides it */
  async function DrawWheels(){
    let i, x;

    for (i = 0; i < WHEELS; i++){
      x = G.WheelX[i];
      if (x > 0)
        await C.BlitClip(s16(x - G.cam_x + WGRABX), s16(G.WheelY[i] - G.cam_y + WGRABY),
          G.WheelShapes[16]);
    }
  }

  /* $1A59A: a free spot 16 pixels up/right/down/left of (x, y) for the
   * wheelchair; the map position in PushX, PushY, PushX 0 if none. @sync */
  function FindWheelSpot(x, y){
    let blocked, sx, sy, pt, side;

    G.PushX = 0;
    for (side = 0; side < 4; side++){
      sx = s16(G.WheelSpotDX[side] + x - G.cam_x);
      sy = s16(G.WheelSpotDY[side] + y - G.cam_y);
      blocked = 0;
      for (pt = 0; pt < 9; pt++)
        if (ProbePen(G.probe_dx[pt] + sx, G.probe_dy[pt] + sy, WALL_MASK)){
          blocked = 1;
          break;
        }
      if (!blocked){
        G.PushX = s16(G.WheelSpotDX[side] + x);
        G.PushY = s16(G.WheelSpotDY[side] + y);
        return;
      }
    }
  }

  /* $1A676: move med n's goal into the lane on its right. @sync
   * (n not a staff index: see the header) */
  function KeepRight(n){
    let goal_x, goal_y, x, y;

    if (!(n >= 0 && n < MEDS))
      return;
    x = G.MedX[n];
    y = G.MedY[n];
    goal_x = G.MedGoalX[n];
    goal_y = G.MedGoalY[n];
    if (x < goal_x)
      goal_y = s16(goal_y + 30);
    if (x > goal_x)
      goal_y = s16(goal_y + 10);
    if (y < goal_y)
      goal_x = s16(goal_x + 12);
    if (y > goal_y)
      goal_x = s16(goal_x + 36);
    G.MedGoalX[n] = goal_x;
    G.MedGoalY[n] = goal_y;
  }

  function clampPush(){
    if (G.PushX < -1)
      G.PushX = -1;
    if (G.PushX > 1)
      G.PushX = 1;
    if (G.PushY < -1)
      G.PushY = -1;
    if (G.PushY > 1)
      G.PushY = 1;
  }

  /* $1A6FA: push away from walls probed in eight directions at dist
   * (dist + 1 across) round map (x, y); -1..1 in PushX, PushY. @sync */
  function WallPush(x, y, dist){
    let dir, sx, sy;

    sx = s16(x - G.cam_x);
    sy = s16(y - G.cam_y);
    G.PushY = 0;
    G.PushX = 0;
    for (dir = 0; dir < 8; dir++)
      if (ProbePen((dist + 1) * G.chase_px[dir] + sx,
          G.chase_py[dir] * dist + sy, WALL_MASK)){
        G.PushX += G.chase_mx[dir];
        G.PushY += G.chase_my[dir];
      }
    clampPush();
  }

  /* $1A7BE: as WallPush, the four straight directions at dist. @sync */
  function WallPush4(x, y, dist){
    let dir, sx, sy;

    sx = s16(x - G.cam_x);
    sy = s16(y - G.cam_y);
    G.PushY = 0;
    G.PushX = 0;
    for (dir = 0; dir < 4; dir++)
      if (ProbePen(G.flee_px[dir] * dist + sx, G.flee_py[dir] * dist + sy,
          WALL_MASK)){
        G.PushX -= G.flee_px[dir];
        G.PushY -= G.flee_py[dir];
      }
    clampPush();
  }

  /* $1A880 (not called): the four diagonals. @sync */
  function WallPushDiag(x, y, dist){
    let dir, sx, sy;

    sx = s16(x - G.cam_x);
    sy = s16(y - G.cam_y);
    G.PushY = 0;
    G.PushX = 0;
    for (dir = 0; dir < 4; dir++)
      if (ProbePen(G.flee2_px[dir] * dist + sx, G.flee2_py[dir] * dist + sy,
          WALL_MASK)){
        G.PushX -= G.flee2_px[dir];
        G.PushY -= G.flee2_py[dir];
      }
    clampPush();
  }

  /* $1A942 (not called): as WallPush with the door pens. @sync */
  function DoorPush(x, y, dist){
    let dir, sx, sy;

    sx = s16(x - G.cam_x);
    sy = s16(y - G.cam_y);
    G.PushY = 0;
    G.PushX = 0;
    for (dir = 0; dir < 8; dir++)
      if (ProbePen(G.door_px[dir] * dist + sx, G.door_py[dir] * dist + sy,
          DOOR_MASK)){
        G.PushX += G.door_mx[dir];
        G.PushY += G.door_my[dir];
      }
    clampPush();
  }

  /* $1AA04: is view pixel (x, y) of the buffer being drawn (DPlanes) in
   * one of the pens of mask? Off the view: no. @sync */
  function ProbePen(x, y, mask){
    let offset, pen, bit;

    x = s16(x); y = s16(y);
    if (x < 0 || x >= VIEW_W)
      return 0;
    if (y < 0 || y >= VIEW_H)
      return 0;
    offset = G.ScrWidth * y + cdiv(x, 8);
    bit = cmod(x, 8);                 /* 0x80 >> x % 8 */
    /* the pen from the five planes: the pixel's colour */
    pen = G.DPlanes.pix[offset * 8 + bit] & ((1 << VIEW_DEPTH) - 1);
    if ((1 << pen) & mask)
      return 1;
    return 0;
  }

  /* $1AAAC: every pixel of pen from in shape bm becomes pen to (planes
   * 0-4: the low five bits of the colour). @sync */
  function remap_colour(bm, from, to){
    let offset, pixel;

    from &= 31;
    to &= 31;
    for (offset = 0; offset < bm.pix.length; offset++){
      pixel = bm.pix[offset];
      if ((pixel & 31) === from)
        bm.pix[offset] = (pixel & ~31) | to;
    }
  }

  /* $1ABBE: make floor the current one: its map (border FloorBorderTile)
   * and its tables into hosp.c's working copies. Floor 0 keeps the
   * tables already there. */
  async function LoadFloor(floor){
    let step, i;

    G.CurrFloor = floor;
    G.NewFloor = floor;
    G.BlankTile = G.FloorBorderTile[G.CurrFloor];
    await C.LoadTMap(G.floor_tiles[G.CurrFloor]);
    switch (G.CurrFloor){
    case 1:
      for (i = 0; i < G.InterCount[1]; i++){
        for (step = 0; step < NEWINTERS; step++)
          G.CellLinks[i][step] = G.Fl1InterLinks[i][step];
        G.CellX[i] = G.Fl1InterX[i];
        G.CellY[i] = G.Fl1InterY[i];
      }
      for (i = 0; i < G.room_count[1]; i++){
        G.RoomX0[i] = G.Fl1RoomLeft[i];
        G.RoomY0[i] = G.Fl1RoomTop[i];
        G.RoomX1[i] = G.Fl1RoomRight[i];
        G.RoomY1[i] = G.Fl1RoomBottom[i];
        G.RoomDoor[i] = G.Fl1RoomDoor[i];
        for (step = 0; step < PATHS; step++){
          G.PathX[i][step] = G.Fl1PathX[i][step];
          G.PathY[i][step] = G.Fl1PathY[i][step];
          G.PathWait[i][step] = G.Fl1PathWait[i][step];
        }
      }
      for (i = 0; i < G.door_count[1]; i++){
        G.DoorKind[i] = G.Fl1DoorKind[i];
        G.DoorX[i] = G.Fl1DoorX[i];
        G.DoorY[i] = G.Fl1DoorY[i];
      }
      for (i = 0; i < G.FurnCount[1]; i++){
        G.FurnKind[i] = G.Fl1FurnKind[i];
        G.FurnX[i] = G.Fl1FurnX[i];
        G.FurnY[i] = G.Fl1FurnY[i];
      }
      break;
    case 2:
      for (i = 0; i < G.InterCount[2]; i++){
        for (step = 0; step < NEWINTERS; step++)
          G.CellLinks[i][step] = G.Fl2InterLinks[i][step];
        G.CellX[i] = G.Fl2InterX[i];
        G.CellY[i] = G.Fl2InterY[i];
      }
      for (i = 0; i < G.room_count[2]; i++){
        G.RoomX0[i] = G.Fl2RoomLeft[i];
        G.RoomY0[i] = G.Fl2RoomTop[i];
        G.RoomX1[i] = G.Fl2RoomRight[i];
        G.RoomY1[i] = G.Fl2RoomBottom[i];
        G.RoomDoor[i] = G.Fl2RoomDoor[i];
        for (step = 0; step < PATHS; step++){
          G.PathX[i][step] = G.Fl2PathX[i][step];
          G.PathY[i][step] = G.Fl2PathY[i][step];
          G.PathWait[i][step] = G.Fl2PathWait[i][step];
        }
      }
      for (i = 0; i < G.door_count[2]; i++){
        G.DoorKind[i] = G.Fl2DoorKind[i];
        G.DoorX[i] = G.Fl2DoorX[i];
        G.DoorY[i] = G.Fl2DoorY[i];
      }
      for (i = 0; i < G.FurnCount[2]; i++){
        G.FurnKind[i] = G.Fl2FurnKind[i];
        G.FurnX[i] = G.Fl2FurnX[i];
        G.FurnY[i] = G.Fl2FurnY[i];
      }
      break;
    }
  }

  G.floor_tiles = ['0flr.til', '1flr.til', '2flr.til'];   // D_2620C
  G.FloorBorderTile = [85, 86, 86];                       // D_26218

  /* $1B1C2: free the floor's tile map (the tile offsets stay) */
  async function FreeFloor(){
    /* FreeMem(TMap, TMapLen): the next LoadTMap replaces it */
  }

  /* $1B1D8: the lift's bell */
  async function play_bell(){
    await C.StartSample(G.sfx_bell, G.BellPeriod, G.sfx_bell_size, SFX_CHANNEL,
      SFX_VOLUME);
  }

  /* $1B1FC: a patient screams */
  async function play_scream(){
    await C.StartSample(G.sfx_scream, G.ScreamPeriod, G.sfx_scream_size, SFX_CHANNEL,
      SFX_VOLUME);
  }

  /* $1B220: the other patient, at period 190 */
  async function PlayScream2(){
    await C.StartSample(G.sfx_scream, SCREAM2_PERIOD, G.sfx_scream_size, SFX_CHANNEL,
      SFX_VOLUME);
  }

  /* $1B244: a doctor or nurse spots him */
  async function play_spotted(){
    if (await C.Range(1000) < 500)
      await C.StartSample(G.sfx_there, G.ThereGuyPeriod, G.sfx_there_size,
        SFX_CHANNEL, SFX_VOLUME);
    else
      await C.StartSample(G.sfx_get_him, G.GetHimPeriod, G.sfx_get_him_size,
        SFX_CHANNEL, SFX_VOLUME);
  }

  /* $1B296: an orderly spots him */
  async function play_seen(){
    if (await C.Range(1000) < 500)
      await C.StartSample(G.sfx_goes, G.GoesPeriod, G.sfx_goes_size, SFX_CHANNEL,
        SFX_VOLUME);
    else
      await C.StartSample(G.sfx_thats_him, G.ThatsHimPeriod, G.sfx_thats_him_size,
        SFX_CHANNEL, SFX_VOLUME);
  }

  /* $1B2E8: the hospital's shapes from the HOSP archive; the nurses are
   * the doctors recoloured */
  async function hosp_load_sprites(){
    let i;

    await C.LoadGroup('HDOR', 8, G.DoorShapes);
    await C.LoadGroup('HERO', 43, G.HeroBMaps);
    await C.LoadGroup('HIDE', 23, G.HideShapes);
    await C.LoadGroup('HWHL', 17, G.WheelShapes);
    await C.LoadGroup('MDOC', 40, G.doctor_shapes);
    await C.LoadGroup('MDOC', 40, G.nurse_shapes);
    await C.LoadGroup('MCST', 40, G.costume_shapes);
    await C.LoadGroup('HSAF', 16, G.safe_shapes);
    for (i = 0; i < 40; i++)
      remap_colour(G.nurse_shapes[i], 24, 12);
    for (i = 0; i < 40; i++)
      remap_colour(G.nurse_shapes[i], 25, 14);
    for (i = 0; i < 40; i++)
      remap_colour(G.nurse_shapes[i], 26, 11);
    for (i = 0; i < 40; i++)
      remap_colour(G.nurse_shapes[i], 27, 10);
    for (i = 0; i < 40; i++)
      remap_colour(G.nurse_shapes[i], 15, 14);
  }

  // ReadIFFSample(name, &period, &length): out-params as gref()s
  const readSample = (name, per, size) => C.ReadIFFSample(name, gref(per), gref(size));

  /* $1B49E: the six samples from Desert3:sfx, stopping at the first
   * failure. Returns 0. */
  async function hosp_load_sfx(){
    await C.CheckRead('Desert3:sfx', 'elbell', 1);
    if ((G.sfx_bell = await readSample('elbell', 'BellPeriod', 'sfx_bell_size')) &&
        (G.sfx_scream = await readSample('screeeems', 'ScreamPeriod',
          'sfx_scream_size')) &&
        (G.sfx_there = await readSample('dthatstheguy', 'ThereGuyPeriod',
          'sfx_there_size')) &&
        (G.sfx_get_him = await readSample('dgethim', 'GetHimPeriod',
          'sfx_get_him_size')) &&
        (G.sfx_goes = await readSample('therehegoes', 'GoesPeriod',
          'sfx_goes_size')))
      G.sfx_thats_him = await readSample('thatshim', 'ThatsHimPeriod',
        'sfx_thats_him_size');
    return 0;
  }

  /* $1B5AA: stop the sound and free the six samples */
  async function hosp_free_sfx(){
    await C.StopAllSound();
    E.audio.free(G.sfx_there, G.sfx_there_size);
    E.audio.free(G.sfx_get_him, G.sfx_get_him_size);
    E.audio.free(G.sfx_goes, G.sfx_goes_size);
    E.audio.free(G.sfx_thats_him, G.sfx_thats_him_size);
    E.audio.free(G.sfx_bell, G.sfx_bell_size);
    E.audio.free(G.sfx_scream, G.sfx_scream_size);
  }

  /* $1B60A: the alarm: the score, track 3 taken for the shouts,
   * volume 64 */
  async function StartAlarm(){
    await C.PlaySong(-1);
    await C.StealTrack(SFX_CHANNEL);
    G.SonixBase.tb_Volume = 64;
  }

  return { iabs, PlaceWheels, DrawWheels, FindWheelSpot, KeepRight, WallPush,
    WallPush4, WallPushDiag, DoorPush, ProbePen, remap_colour, LoadFloor,
    FreeFloor, play_bell, play_scream, PlayScream2, play_spotted, play_seen,
    hosp_load_sprites, hosp_load_sfx, hosp_free_sfx, StartAlarm };
});
