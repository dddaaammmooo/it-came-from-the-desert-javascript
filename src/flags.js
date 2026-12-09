// src/flags.js - port of src/c/flags.c (CODE $070A2-$073A8).
//
// The 256 story event flags (Events[], a common in vars.js), the '^' flag
// expressions of desert.dat's text (ParseEvents), the one random plot
// event (RandomDayEvent) and the universal-location list walk (FreeULocs,
// FindULoc, NthULoc). Owns no DATA or BSS.
//
// @sync: ClearEvents, SetEvent, ClearEvent, CheckEvent, ParseEvents,
//        RandomDayEvent (called from clock.c's ClockVBI; Range is @sync),
//        FindULoc, NthULoc. Callers from async code still await them.
// Async: FreeULocs (only walks the list: FreeMem has no JS counterpart).
//
// Strings are C pointers {buf, off} (runtime/core.js cstr/pchar/padd); UnivLocs
// nodes are {name: char *, fileOffset, nextULoc} built by dbload.js.
// Not ported faithfully: nothing.
import { C, G, defineUnit, os, padd, pchar, s16, s8, u8 } from "../runtime/core.js";

defineUnit('flags', () => {
  const EVENTABSIZE = 256;      // number of event flags (DESERT.H)
  const FUEL_EVENT = 51;        // Elmer's batch of flamethrower fuel
  const NEW_RES_OFFSET = 5;     // 240-243 also set 235-238
  const STARTRESFLAG = 240;     // first resource (evidence) flag
  const CLEARFLAGS = 244;       // from here up flags are one-shot
  const ONESHOT_FIRST = 195;    // 195-197: hospital reasons, also one-shot
  const ONESHOT_LAST = 197;
  const RANDOM_DAY = 8;         // DDay (days left) of the random event
  const EV_JACKIE_AT_FARM = 31; // Jackie hides at Cook's Stud Farm, or
  const EV_JACKIE_AT_QUARRY = 44; // at the Quarry
  const SP = 0x20, PLUS = 0x2B, MINUS = 0x2D, GT = 0x3E, CARET = 0x5E;

  /* $070A2: new game: every event flag off, no random event yet. */
  function ClearEvents(){   /* @sync */
    let i;

    for (i = 0; i < EVENTABSIZE; i++)
      G.Events[i] = 0;
    G.RandomEventDone = 0;
  }

  /*
   * $070CA: set an event flag. FUEL_EVENT also counts FuelBatches; a
   * resource flag 240-243 also sets its "item carried" flag 235-238.
   */
  function SetEvent(event){   /* @sync */
    if (event == FUEL_EVENT)
      G.FuelBatches = s16(G.FuelBatches + 1);
    // 240..243 (written as > 239 && < 244): mirror into 235..238
    if (event > STARTRESFLAG - 1 && event < CLEARFLAGS)
      SetEvent(event - NEW_RES_OFFSET);
    G.Events[event] = 1;
  }

  /* $07108: clear an event flag. */
  function ClearEvent(event){   /* @sync */
    G.Events[event] = 0;
  }

  /*
   * $0711C: 1 if the flag is set, else 0. One-shot flags (244 and up,
   * and 195-197) are cleared as they are reported.
   */
  function CheckEvent(event){   /* @sync */
    if (G.Events[event]) {
      if (event >= CLEARFLAGS ||
          event > ONESHOT_FIRST - 1 && event < ONESHOT_LAST + 1)
        G.Events[event] = 0;
      return 1;
    }
    return 0;
  }

  /*
   * $0715C: interpret the "^ >n -n +n" flag expression at the start of a
   * line of script text; return the text to show (a pointer into text),
   * or 0 to hide the line. Only the last operation decides. See flags.c.
   */
  function ParseEvents(text){   /* @sync */
    let event;
    let op;
    let result;

    G.ResEvent = 0;
    result = text;          // no '^': show the line unchanged
    if (pchar(text) == CARET) {
      // "*text++" in the original: just text++
      text = padd(text, 1);
      while (pchar(text) == SP)
        text = padd(text, 1);
      // one round per "+n", "-n" or ">n" operation
      while (pchar(text) == PLUS || pchar(text) == MINUS || pchar(text) == GT) {
        event = 0;
        result = 0;           // hide, unless the operation passes
        op = pchar(text);
        text = padd(text, 1);
        event = os.atoi(text);  // the decimal flag number
        for (;;) {            // skip the number and its space
          const c = pchar(text);
          text = padd(text, 1);
          if (c == SP)
            break;
        }
        while (pchar(text) == SP)
          text = padd(text, 1);
        switch (op) {
        case MINUS:
          ClearEvent(event);
          result = text;
          break;
        case GT:
          SetEvent(event);
          result = text;
          break;
        case PLUS:
          // a test of an evidence flag marks today's evidence bit here
          if (event > STARTRESFLAG - 1 && event < CLEARFLAGS) {
            G.LocTable[G.DDay][G.CurrMapLoc].evidence |=
              u8(1 << (event - STARTRESFLAG));
            G.ResEvent = event;
          }
          // flag 0 is never tested, so "+0" always hides
          if (event && CheckEvent(event))
            result = text;
          break;
        }
      }
    }
    return result;
  }

  /*
   * $072A2: at midnight, with 8 days left, once per game: Jackie hides
   * at Cook's Stud Farm or at the Quarry, even odds.
   */
  function RandomDayEvent(){   /* @sync */
    let event;

    if (G.DDay == RANDOM_DAY && !G.RandomEventDone) {
      G.RandomEventDone = 1;
      // Range(5000) gives 0..4999
      if (C.Range(5000) < 2500)   // @sync: no await (interrupt time)
        event = EV_JACKIE_AT_FARM;
      else
        event = EV_JACKIE_AT_QUARRY;
      SetEvent(event);
    }
  }

  /*
   * $072E6: free the universal-location list (each name, strlen + 1
   * bytes, and each 12-byte node). UnivLocs is left dangling.
   */
  async function FreeULocs(){
    let uloc, dead;

    uloc = G.UnivLocs;
    while (uloc) {
      // FreeMem(uloc->name, strlen + 1): JS memory is collected
      // read the link before freeing the node that holds it
      dead = uloc;
      uloc = uloc.nextULoc;
      // FreeMem(dead, 12L): likewise
    }
  }

  /*
   * $07338: the index in the universal-location list of the record
   * named name, or -1. The index is counted in a char.
   */
  function FindULoc(name){   /* @sync */
    let index;
    let uloc;

    index = 0;
    uloc = G.UnivLocs;
    while (uloc) {
      if (!os.strcmp(uloc.name, name))
        return index;
      index = s8(index + 1);
      uloc = uloc.nextULoc;
    }
    return -1;
  }

  /*
   * $0737E: the universal location at index (no bounds check: an index
   * past the end, or -1, runs off the list; in JS that throws).
   */
  function NthULoc(index){   /* @sync */
    let uloc;

    uloc = G.UnivLocs;
    while (index--)         // follow index links from the head
      uloc = uloc.nextULoc;
    return uloc;
  }

  return { ClearEvents, SetEvent, ClearEvent, CheckEvent, ParseEvents,
           RandomDayEvent, FreeULocs, FindULoc, NthULoc };
});
