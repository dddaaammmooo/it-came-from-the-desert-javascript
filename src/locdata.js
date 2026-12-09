// src/locdata.js - port of src/c/locdata.c (CODE $051B6-$05406: only the
// place-name strings; DATA D_21FCE-D_22571).
//
// The town's 39 places: MapLocs[] (DESERT.H struct MapLoc: name, hot
// rectangle x, y, x1, y1 on the town map, default backdrop locType, box
// icon letter, opening hours open/close, okToClose, okForPeople) and the
// triangular travel-time table LocDistances[] (units of 5 minutes; row i
// holds j = i+1 .. 38, map.c reads (lo, hi) as row lo, column hi - lo - 1).
// Pure data, read-only; the unit has no functions. See locdata.c for how
// map.c, clock.c, scene.c and script.c use each field.
//
// Representation: MapLocs[n] is an object with the field names of struct
// MapLoc; name is a storyA C pointer {buf, off} (cstr); icon is the
// character code. LocDistances is a Uint8Array(741).
// @sync: none (no functions). Not ported faithfully: nothing.
import { G, cstr, defineUnit } from "../runtime/core.js";

defineUnit('locdata', () => {
  const NUMLOCS = 39;   // DESERT.H: number of places

  const ML = (name, x, y, x1, y1, locType, icon, open, close, okToClose, okForPeople) => ({
    name: cstr(name), x, y, x1, y1, locType, icon: icon.charCodeAt(0),
    open, close, okToClose, okForPeople,
  });

  // D_21FCE: the places, indexed by location number.
  //   { name, x, y, x1, y1, locType, icon, open, close, okToClose, okForPeople }
  G.MapLocs = [
    /*  0 mine 1 */
    ML('Mine 1', 103, 373, 116, 387, 1, '6', 0, 25, 0, 1),
    /*  1 mine 2 */
    ML('Mine 2', 32, 216, 46, 227, 2, '6', 0, 25, 0, 1),
    /*  2 mine 3 */
    ML('Mine 3', 228, 17, 241, 31, 3, '6', 0, 25, 0, 1),
    /*  3 mine 4 */
    ML('Mine 4', 385, 17, 396, 34, 4, '6', 0, 25, 0, 1),
    /*  4 mine 5 */
    ML('Mine 5', 510, 15, 524, 32, 5, '6', 0, 25, 0, 1),
    /*  5 South Farm */
    ML("Cook's Stud Farm", 422, 356, 477, 396, 6, '7', 0, 25, 1, 1),
    /*  6 West Farm */
    ML("J.D.'s Farm", 165, 255, 209, 294, 6, '7', 0, 25, 1, 1),
    /*  7 North Farm */
    ML('McWilliams Dairy', 170, 140, 231, 190, 6, '7', 0, 25, 1, 1),
    /*  8 Nest 1 */
    ML('Creature Cave A', 0, 0, 0, 0, 0, 'B', 0, 25, 0, 0),
    /*  9 Bogus */
    ML('Creature Cave B', 0, 0, 0, 0, 0, 'B', 0, 25, 0, 0),
    /* 10 Bogus */
    ML('Creature Cave C', 0, 0, 0, 0, 0, 'B', 0, 25, 0, 0),
    /* 11 Ore Plant */
    ML('Ore Plant', 73, 84, 101, 118, 7, '8', 0, 25, 0, 1),
    /* 12 Pump Station 1 */
    ML('PumpStation 1', 197, 79, 204, 83, 8, 'J', 0, 25, 1, 1),
    /* 13 Pump Station 2 */
    ML('PumpStation 2', 336, 79, 342, 83, 9, 'J', 0, 25, 1, 1),
    /* 14 Pump Station 3 */
    ML('PumpStation 3', 495, 89, 504, 95, 10, 'J', 0, 25, 1, 1),
    /* 15 Mine Tunnel */
    ML('Mine Tunnel', 48, 88, 63, 227, 11, '6', 0, 25, 0, 1),
    /* 16 North Volcano */
    ML('North Volcanic Cone', 290, 33, 318, 57, 12, 'B', 0, 25, 1, 1),
    /* 17 Southwest Volcano */
    ML('S.W. Volcanic Cone', 163, 347, 204, 378, 12, 'B', 0, 25, 1, 1),
    /* 18 Northeast Volcano */
    ML('N.E. Volcanic Cone', 580, 33, 615, 62, 12, 'B', 0, 25, 1, 1),
    /* 19 Quarry */
    ML('Quarry', 102, 310, 143, 334, 13, 'A', 0, 25, 1, 1),
    /* 20 Airport */
    ML('Hilbers Field', 533, 181, 547, 186, 14, '5', 8, 24, 1, 1),
    /* 21 Weapons Depot */
    ML('National Guard Armory', 528, 279, 565, 302, 15, 'L', 0, 25, 1, 1),
    /* 22 Gypsy */
    ML('Fortune Teller', 276, 212, 280, 214, 16, 'E', 9, 18, 1, 0),
    /* 23 Home */
    ML('Home Base', 313, 221, 315, 223, 28, '9', 0, 25, 0, 0),
    /* 24 Hot Springs */
    ML("Godfrey's Hot Springs", 395, 189, 429, 208, 18, 'I', 0, 25, 1, 1),
    /* 25 Lab */
    ML('Platt University Lab', 375, 125, 393, 139, 19, 'H', 9, 18, 0, 1),
    /* 26 Neptune Hall */
    ML('Neptune Hall', 263, 334, 274, 339, 20, 'D', 0, 25, 1, 1),
    /* 27 Radio Station */
    ML('KBUG Radio', 295, 124, 305, 137, 21, '3', 8, 23, 1, 1),
    /* 28 Bar */
    ML("O'Riordan's Pub", 311, 183, 315, 187, 22, 'F', 10, 2, 1, 0),
    /* 29 Hospital */
    ML('Melville Memorial Hospital', 288, 218, 300, 226, 23, '1', 0, 26, 0, 0),
    /* 30 Gas */
    ML("Elmer's Service Station", 290, 182, 303, 189, 24, 'C', 8, 20, 1, 0),
    /* 31 Police */
    ML('Lizard Breath Police', 299, 203, 304, 207, 25, '2', 0, 25, 0, 0),
    /* 32 Newspaper */
    ML('Lizard Breath Star', 299, 198, 304, 202, 26, '4', 9, 18, 1, 0),
    /* 33 Mayor */
    ML("Mayor's Office", 327, 213, 332, 218, 27, 'G', 10, 17, 1, 0),
    /* 34 Main Street North */
    ML('Main Street', 303, 207, 309, 211, 29, 'M', 0, 25, 1, 1),
    /* 35 Main Street South */
    ML('Main Street South', 304, 208, 308, 210, 30, 'M', 0, 25, 1, 0),
    /* 36 Main Street West */
    ML('Main Street West', 304, 208, 308, 210, 31, 'M', 0, 25, 1, 0),
    /* 37 Main Street East */
    ML('Main Street East', 304, 208, 308, 210, 32, 'M', 0, 25, 1, 0),
    /* 38 Drive In */
    ML("Beverly's Drive-In", 384, 288, 421, 313, 33, 'K', 18, 24, 1, 1),
  ];

  // D_2228C: the travel time between places i < j, in units of 5 minutes.
  G.LocDistances = Uint8Array.from([
    /*  0 */ 5, 10, 26, 39, 42, 31, 31, 0, 0, 0, 23, 14, 19, 25, 23, 8, 39, 4, 36, 43, 42, 31, 33, 35, 39, 40, 36, 33, 32, 33, 32, 32, 32, 32, 32, 32, 32, 43,
    /*  1 */ 6, 22, 35, 39, 27, 27, 0, 0, 0, 19, 10, 15, 21, 19, 4, 35, 8, 32, 39, 38, 27, 29, 31, 35, 36, 32, 29, 28, 29, 28, 28, 28, 28, 28, 28, 28, 39,
    /*  2 */ 17, 30, 34, 22, 22, 0, 0, 0, 14, 5, 10, 16, 14, 3, 30, 13, 27, 34, 33, 22, 24, 26, 30, 31, 27, 24, 23, 24, 23, 23, 23, 23, 23, 23, 23, 34,
    /*  3 */ 16, 38, 26, 26, 0, 0, 0, 18, 17, 22, 28, 18, 19, 34, 29, 31, 38, 37, 26, 28, 30, 34, 35, 31, 28, 27, 28, 27, 27, 27, 27, 27, 27, 27, 38,
    /*  4 */ 51, 39, 39, 0, 0, 0, 31, 30, 35, 41, 31, 32, 47, 42, 44, 49, 48, 39, 41, 43, 47, 48, 44, 41, 40, 41, 40, 40, 40, 40, 40, 40, 40, 51,
    /*  5 */ 19, 17, 0, 0, 0, 23, 34, 39, 45, 23, 36, 27, 46, 24, 19, 18, 13, 11, 15, 19, 6, 16, 13, 11, 13, 12, 12, 12, 12, 12, 12, 12, 5,
    /*  6 */ 7, 0, 0, 0, 11, 22, 27, 33, 11, 24, 13, 34, 10, 19, 18, 7, 9, 11, 15, 16, 12, 9, 8, 9, 8, 8, 8, 8, 8, 8, 8, 19,
    /*  7 */ 0, 0, 0, 11, 22, 27, 33, 11, 24, 13, 34, 12, 17, 16, 5, 7, 9, 13, 14, 10, 7, 6, 7, 6, 6, 6, 6, 6, 6, 6, 17,
    /*  8 */ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    /*  9 */ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    /* 10 */ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    /* 11 */ 14, 19, 25, 1, 16, 19, 26, 16, 23, 22, 11, 13, 15, 19, 20, 16, 13, 12, 13, 12, 12, 12, 12, 12, 12, 12, 23,
    /* 12 */ 6, 12, 15, 7, 30, 17, 27, 34, 33, 22, 24, 26, 30, 31, 27, 24, 23, 24, 23, 23, 23, 23, 23, 23, 23, 35,
    /* 13 */ 7, 19, 12, 35, 22, 32, 39, 38, 27, 29, 31, 35, 36, 32, 29, 28, 29, 28, 28, 28, 28, 28, 28, 28, 39,
    /* 14 */ 25, 18, 41, 28, 38, 45, 44, 33, 35, 37, 41, 42, 37, 35, 34, 35, 34, 34, 34, 34, 34, 34, 34, 45,
    /* 15 */ 16, 19, 26, 16, 23, 22, 11, 13, 15, 19, 20, 16, 13, 12, 13, 12, 12, 12, 12, 12, 12, 12, 23,
    /* 16 */ 32, 11, 29, 36, 35, 24, 26, 28, 32, 33, 29, 26, 25, 26, 25, 25, 25, 25, 25, 25, 25, 36,
    /* 17 */ 42, 4, 27, 26, 15, 17, 27, 23, 24, 20, 17, 16, 17, 16, 16, 16, 16, 16, 16, 16, 27,
    /* 18 */ 39, 46, 45, 34, 36, 15, 42, 43, 39, 36, 35, 36, 35, 35, 35, 35, 35, 35, 35, 46,
    /* 19 */ 24, 23, 12, 14, 21, 20, 21, 17, 14, 13, 14, 13, 13, 13, 13, 13, 13, 13, 24,
    /* 20 */ 6, 13, 11, 15, 19, 16, 16, 13, 11, 13, 12, 12, 12, 12, 12, 12, 12, 19,
    /* 21 */ 12, 10, 14, 18, 15, 15, 12, 10, 12, 11, 11, 11, 11, 11, 11, 11, 18,
    /* 22 */ 3, 5, 9, 10, 6, 3, 2, 3, 2, 2, 2, 2, 2, 2, 2, 13,
    /* 23 */ 5, 9, 8, 6, 3, 1, 3, 2, 2, 2, 2, 2, 2, 2, 11,
    /* 24 */ 11, 12, 8, 5, 5, 5, 4, 4, 4, 4, 4, 4, 4, 15,
    /* 25 */ 16, 6, 7, 9, 7, 8, 8, 8, 8, 8, 8, 8, 19,
    /* 26 */ 13, 10, 8, 10, 9, 9, 9, 9, 9, 9, 9, 6,
    /* 27 */ 4, 6, 4, 5, 5, 5, 5, 5, 5, 5, 16,
    /* 28 */ 3, 1, 2, 2, 2, 2, 2, 2, 2, 13,
    /* 29 */ 3, 2, 2, 2, 2, 2, 2, 2, 11,
    /* 30 */ 2, 2, 2, 2, 2, 2, 2, 13,
    /* 31 */ 1, 1, 1, 1, 1, 1, 12,
    /* 32 */ 1, 1, 1, 1, 1, 12,
    /* 33 */ 1, 1, 1, 1, 12,
    /* 34 */ 1, 1, 1, 12,
    /* 35 */ 1, 1, 12,
    /* 36 */ 1, 12,
    /* 37 */ 12,
  ]);

  if (G.MapLocs.length != NUMLOCS || G.LocDistances.length != NUMLOCS * (NUMLOCS - 1) / 2)
    throw new Error('locdata: table sizes');
  return {};
});
