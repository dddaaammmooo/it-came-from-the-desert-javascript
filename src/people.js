// src/people.js - port of src/c/people.c (CODE $069D2-$070A2).
//
// The portraits of the people at a location: a cache of up to
// SPKRSINSCENE MovE animations "!name" from Desert2:PEOPLE (PeopleMoves[],
// PeopleNames[]), drawing the speaker and the cast into the scene's draw
// list, and the ant attack (scream and blur) before the giant ant game.
//
// Owns no initialised DATA. Its BSS (PeopleMoves .. SceneHasSpeaker) and
// the commons it defines (NewBackGround .. LastMessage) are commons in
// vars.js; PeopleNames is expected as 10 char[10] buffers (storyA
// pointers {buf, off}), PeopleMoves as an array of 10.
//
// @sync: ResetPeople, FindPerson, PersonRemovable (pure; callers await).
//
// Not ported faithfully:
// - PlaceCast/LoadCast read cast[i] for i up to SPKRSINSCENE although
//   cast[] has 4 entries; past it the 68000 reads the DScene fields that
//   follow (backGround, pad, startHour, endHour, then eventToSet...).
//   cast_entry() rebuilds those bytes from the fields; no scene of the
//   shipped desert.dat has four people, so it is never reached.
// - SetUpPeople calls PlaceCast without its third argument (the speaker
//   to leave out is stack garbage); here it is an empty name, so nobody
//   is left out.
// - SetUpPeople / SceneHasDilog read sc->numBranches through a null sc
//   when the scene does not exist; here it reads 0.
import { C, G, cbuf, cstr, defineUnit, os, padd, pchar, ref } from "../runtime/core.js";

defineUnit('people', () => {
  const pput = (p, i, v) => { p.buf[p.off + i] = v & 0xFF; };   // *(p + i) = v
  const SPKRSINSCENE = 10;
  const DILOG = 0x64;          // 'd'

  // MovE player commands (MOVE.H)
  const CM_DRAW = 1;
  const CM_UNDRAW = 2;
  const CM_CLEAR = 3;

  // draw priorities (16.16 after << 16)
  const PRI_SPEAKER = 5;
  const PRI_CAST = 6;
  const PRI_BACK = 8;
  const PRI_BLUR = 10;

  const JILL_DX = -70;
  const BLUR2_X = 70;

  const LOC_COOKS_FARM = 5;
  const LOC_SW_CONE = 17;

  const SCREAM_PERIOD = 220;
  const SCREAM_FRAMES = 10;
  const MAX_VOLUME = 64;

  const S_GSD = cstr('GSD');
  const S_GDE = cstr('GDE');
  const S_PEOPLE = cstr('Desert2:PEOPLE');
  const S_SFX = cstr('Desert2:sfx');
  const S_SCREAM = cstr('screeeems');
  const S_BLR = cstr('!Blr');
  const S_NONAME = cstr('');

  // PeopleNames[slot] as a char pointer (allocated if vars.js left 0)
  function names(slot){
    if (!G.PeopleNames[slot]) G.PeopleNames[slot] = cbuf(10);
    return G.PeopleNames[slot];
  }

  // sc->cast[i], reading on past cast[4] into the fields that follow it
  function cast_entry(sc, i){
    if (i < 4) return sc.cast[i];
    if (i == 4) return {buf: Uint8Array.from([sc.backGround, 0, sc.startHour, sc.endHour, 0], v => v & 0xFF), off: 0};
    if (i == 5) return {buf: Uint8Array.from([sc.eventToSet, sc.numEvents, 0]), off: 0};
    return S_NONAME;
  }

  /* $069D2: forget every loaded portrait and reset the drawing state. */
  function ResetPeople(){   /* @sync */
    let slot;

    G.NumPeople = 0;
    for (slot = 0; slot < SPKRSINSCENE; slot++) {
      pput(names(slot), 0, 0);
      G.PeopleMoves[slot] = 0;
    }
    G.PlacingCast = 0;
    G.GSDLoaded = 0;
    G.PersonDX = 0;
  }

  /* $06A1A: the slot of the loaded portrait called name, or -1. */
  function FindPerson(name){   /* @sync */
    let slot;

    if (pchar(name))
      for (slot = 0; slot < SPKRSINSCENE; slot++)
        if (!os.strcmp(name, names(slot)))
          return slot;
    return -1;
  }

  /*
   * $06A60: make sure portrait name is loaded ("!name" from
   * Desert2:PEOPLE) and leave its slot in CurrPerson.
   */
  async function LoadPerson(name){
    const file = cbuf(20);

    if (name) {
      if (!os.strcmp(name, S_GSD))
        G.GSDLoaded = 1;
      G.CurrPerson = FindPerson(name);
      if (G.CurrPerson < 0) {
        await C.OpenNewDos(S_PEOPLE);
        pput(file, 0, 0x21);     // '!'
        pput(file, 1, 0);
        os.strcat(file, name);
        if ((G.PeopleMoves[G.NumPeople] = await C.LoadMovE(file))) {
          os.strcpy(names(G.NumPeople), name);
          await C.ReadyObjects();
          G.CurrPerson = G.NumPeople;
          G.NumPeople++;
          G.NewPeople++;
        }
      }
    }
  }

  /*
   * $06B18: draw loaded portrait name into disp at the cast offset moved
   * by PersonDX; returns its animation, or 0 if it is not loaded.
   */
  async function ShowPerson(name, disp){
    let pri;
    let front;
    let moved;

    G.CurrPerson = FindPerson(name);
    if (G.CurrPerson >= 0) {
      G.CmdDLE = disp;
      // Geez with his donkey fills the place of the whole cast
      if (!os.strcmp(S_GDE, name)) {
        G.SkipCast = 1;
        await ClearPeople(disp);
      }
      front = PersonRemovable(name);
      moved = 0;
      // at Cook's Stud Farm on June 7 (DDay 8) Jackie goes further left
      if (pchar(name) == 0x4A /* 'J' */ && G.DDay == 8 && G.CurrMapLoc == LOC_COOKS_FARM) {
        G.PersonDX = JILL_DX;
        moved = 1;
      }
      name = padd(name, os.strlen(name) - 1);   // its last letter
      if (G.PlacingCast)
        pri = PRI_CAST;
      else if (pchar(name) == 0x50 /* 'P' */ || !front)
        pri = PRI_BACK;
      else
        pri = PRI_SPEAKER;
      if (front)
        G.speaker = G.CurrPerson;
      await C.Command(CM_DRAW, G.PeopleMoves[G.CurrPerson], 0,
                      (G.CastXOff + G.PersonDX) << 16, G.CastYOff << 16, pri << 16);
      if (moved)
        G.PersonDX = 0;
      return G.PeopleMoves[G.CurrPerson];
    }
    return 0;
  }

  /* $06C4C: all but a kept GSD may be taken off the screen. */
  function PersonRemovable(name){   /* @sync */
    if (G.GSDLoaded && !os.strcmp(name, S_GSD))
      return 0;
    return 1;
  }

  /* $06C76: take every loaded portrait but a kept GSD off disp. */
  async function ClearPeople(disp){
    let slot;

    slot = 0;
    G.CmdDLE = disp;
    while (G.PeopleMoves[slot]) {
      if (PersonRemovable(names(slot)))
        await C.Command(CM_UNDRAW, G.PeopleMoves[slot], 0);
      slot++;
    }
  }

  /*
   * $06CD4: draw the cast of sc around speaker name (all but the speaker,
   * compared on the first two letters), unless GDE was just shown alone.
   */
  async function PlaceCast(sc, disp, name){
    let i;
    let saved;
    let unused;
    let who;

    if (G.SkipCast) {
      G.SkipCast = 0;
    } else {
      saved = G.speaker;
      if (sc && pchar(sc.cast[0])) {
        i = 0;
        G.PlacingCast = 1;
        while (pchar(cast_entry(sc, i)) && i < SPKRSINSCENE) {
          who = cast_entry(sc, i);
          if (pchar(name, 0) != pchar(who, 0) || pchar(name, 1) != pchar(who, 1)) {
            if (pchar(who) == 0x4A /* 'J' */ && G.SceneHasSpeaker)
              G.PersonDX = JILL_DX;
            await ShowPerson(who, disp);
            G.PersonDX = 0;
          }
          i++;
        }
        G.PlacingCast = 0;
      }
      G.speaker = saved;
    }
  }

  /* $06D9C: load the portraits of the cast of sc. */
  async function LoadCast(sc){
    let i;

    if (sc && pchar(sc.cast[0])) {
      i = 0;
      while (pchar(cast_entry(sc, i)) && i < SPKRSINSCENE) {
        await LoadPerson(cast_entry(sc, i));
        i++;
      }
    }
  }

  /* $06DF2: whether scene id has a dialogue line (1) or only narration. */
  async function SceneHasDilog(id){
    let sc;
    let branch;
    let dilog;
    let thought;
    let left;

    sc = await C.FindScene(id);
    left = sc ? sc.numBranches : 0;
    branch = sc ? sc.firstBranch : 0;
    while (left--) {
      if (branch.branchType == DILOG) {
        return 1;
        branch = dilog.nextBranch;    // dead code, as in the original
      } else {
        thought = branch.branchPtr;
        branch = thought.nextBranch;
      }
    }
    return 0;
  }

  /*
   * $06E60: set up the people of scene id before it plays: load the cast
   * and every speaker, clear the old portraits if anything is new, draw
   * the first speaker and the cast around it.
   */
  async function SetUpPeople(disp, id){
    let unused;
    let sc;
    let branch;
    let dilog;
    let thought;
    let first;
    let left;
    let is_first;

    G.NewPeople = 0;
    G.SceneHasSpeaker = 0;
    G.SkipCast = 0;
    is_first = 1;
    sc = await C.FindScene(id);
    G.speaker = -1;
    left = sc ? sc.numBranches : 0;
    branch = sc ? sc.firstBranch : 0;
    await LoadCast(sc);
    first = 0;
    while (left--) {
      if (branch.branchType == DILOG) {
        dilog = branch.branchPtr;
        await LoadPerson(dilog.speaker);
        if (is_first) {
          is_first = 0;
          first = dilog.speaker;
          G.SceneHasSpeaker = 1;
        }
        branch = dilog.nextBranch;
      } else {
        thought = branch.branchPtr;
        branch = thought.nextBranch;
      }
    }
    if (G.NewPeople || G.NewBackGround)
      await ClearPeople(disp);
    if (first)
      await ShowPerson(first, disp);
    await PlaceCast(sc, disp, S_NONAME);   // (third argument missing in C)
  }

  /*
   * $06F58: the ants attack: portraits off, the scream, the "!Blr" blur
   * (none at the S.W. Volcanic Cone on DDay 4), then everything cleared.
   */
  async function AntAttack(disp){
    let blur;
    let i;
    let sample;
    const period = ref(0);     // &period
    const length = ref(0);     // &length

    await ClearPeople(disp);
    await C.CheckRead(S_SFX, S_SCREAM, 1);
    sample = await C.ReadIFFSample(S_SCREAM, period, length);
    if (G.CurrMapLoc == LOC_SW_CONE && G.DDay == 4)
      period.v = SCREAM_PERIOD;
    else {
      await C.OpenNewDos(S_PEOPLE);
      blur = await C.LoadMovE(S_BLR);
      await C.ReadyObjects();
      G.CmdDLE = disp;
      await C.Command(CM_DRAW, blur, 0, 0, 0, PRI_BLUR << 16);
      // BLUR2_X is not shifted to 16.16: the second blur lands on the first
      if (G.NewPeople > 1)
        await C.Command(CM_DRAW, blur, 1, BLUR2_X, 0, PRI_BLUR << 16);
    }
    await C.UnloadSong();
    await C.PlaySample(sample, period.v, length.v, 0, MAX_VOLUME);
    for (i = 0; i < SCREAM_FRAMES; i++)
      await C.show_frame(disp);
    G.CmdDLE = disp;
    await C.Command(CM_CLEAR);
    await C.StopAllSound();
    // FreeMem(sample, length): the engine's sample needs no freeing
  }

  return { ResetPeople, FindPerson, LoadPerson, ShowPerson, PersonRemovable,
           ClearPeople, PlaceCast, LoadCast, SceneHasDilog, SetUpPeople, AntAttack };
});
