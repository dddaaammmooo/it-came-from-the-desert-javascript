// src/evidence.js - port of src/c/evidence.c (CODE $091AC-$09630).
//
// Dr. Wells and the evidence: InitEvidence (new game), WellsMenu (his
// menu, built on the stack) and VisitWells (the visit to his lab: hand in
// what is carried, tell the findings on what was handed in on earlier
// days, the ant-info talks, the last-day talk).
//
// Owns no DATA. WellsVisits, EvidenceGiven[16], EvidenceSeen[5],
// AntInfoChoice, NextAntInfo are commons (vars.js).
//
// @sync: InitEvidence. WellsMenu and VisitWells wait.
//
// Not ported faithfully:
// - WellsMenu's extra items have stack-garbage bInfo and eventToSet in
//   the original (DoMenu acts on them). Here bInfo is 0 (no branch) and
//   eventToSet is 0, except "Show new evidence": its eventToSet byte
//   (-36(A5) of $091FE) holds 167 whenever VisitWells calls WellsMenu, in
//   every emulator run (tests/emu/triage.json), so DoMenu sets event 167;
//   here show_item starts with that value (GARBAGE_SHOW_EVENT).
// - VisitWells passes the int scene number to DoDilog where a DScene
//   pointer is expected (a non-null pointer made of the number and the
//   next stack word, through which PlaceCast reads garbage cast names);
//   here it passes 0 (no cast drawn around Wells).
import { C, G, cstr, defineUnit } from "../runtime/core.js";

defineUnit('evidence', () => {
  const NUM_EVIDENCE = 4;
  const FIRST_DDAY = 14;

  // story flags
  const EV_WELLS_SAVED = 0x24;
  const EV_ANALYSED = 0xE1;
  const EV_CARRIED = 0xEB;
  const STARTRESFLAG = 0xF0;
  const EV_SAW_GIANT_ANT = 0xDC;

  // DWL scenes of Wells's section "*26"
  const SC_GREET_EARLY = 0;
  const SC_GREET_ANT = 1;
  const SC_GREET = 2;
  const SC_NEW_EVIDENCE = 3;
  const SC_FINDINGS = 4;
  const SC_FINDINGS_AGAIN = 8;
  const SC_SHOW_NEW = 12;
  const SC_ANT_INFO = 13;
  const SC_ANT_INFO_END = 17;
  const SC_LAST_DAY = 17;

  const NEVER = 1000;

  // the stack byte WellsMenu leaves in show_item.eventToSet: 167 in
  // every emulator run (see the header; tools/story GARBAGE_SHOW_EVENT)
  const GARBAGE_SHOW_EVENT = 167;

  const CHOICE_SHOW = 2;
  const ACT_CALL = 1;

  const S_WELLS_SECTION = cstr('26');
  const S_DESERT2 = cstr('Desert2:');
  const S_DESERTDAT = cstr('desert.dat');
  const S_BAR = cstr('|');
  const S_TILDE = cstr('~');
  const S_SHOW = cstr('Show new evidence');
  const S_ANTINFO = cstr('Want ant info?');
  const S_DWL = cstr('DWL');
  const S_OTHER = cstr('Now about this other evidence you brought...');

  /* $091AC: reset the evidence bookkeeping at the start of a game. */
  function InitEvidence(){   /* @sync */
    let i;

    G.WellsVisits = 0;
    G.NextAntInfo = SC_ANT_INFO;
    for (i = 0; i < 16; i++)
      G.EvidenceGiven[i] = 0;
    for (i = 0; i < 5; i++)
      G.EvidenceSeen[i] = 0;
  }

  /*
   * $091FE: Wells's menu: Go to Map, Make a Call, then "Show new
   * evidence" if show and "Want ant info?" if asks (its position kept in
   * AntInfoChoice). A call comes back to the menu.
   */
  async function WellsMenu(disp, show, asks){
    const bi = () => ({branchNum: 0, day: 0, loc: 0, scen: 0});
    const menu = {pad: 0, numresp: 0, firstItem: 0};
    const map_item = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    const call_item = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    // eventToSet never written: what the original's stack holds there
    const show_item = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: GARBAGE_SHOW_EVENT};
    const ant_item = {text: 0, bInfo: bi(), nextItem: 0, eventToSet: 0};
    let result;

    map_item.text = S_BAR;
    map_item.eventToSet = 0;
    map_item.nextItem = call_item;
    call_item.text = S_TILDE;
    call_item.eventToSet = 0;
    call_item.nextItem = 0;
    menu.numresp = 2;
    if (show) {
      call_item.nextItem = show_item;
      show_item.text = S_SHOW;
      show_item.nextItem = 0;
      menu.numresp++;
    }
    if (asks) {
      if (call_item.nextItem) {
        show_item.nextItem = ant_item;
        G.AntInfoChoice = 3;
      } else {
        G.AntInfoChoice = 2;
        call_item.nextItem = ant_item;
      }
      ant_item.text = S_ANTINFO;
      ant_item.nextItem = 0;
      menu.numresp++;
    }
    menu.firstItem = map_item;
    result = 1;
    while (result > 0) {
      await C.DoMenu(menu, disp);
      result = await C.DoMenuAction(disp, -1, 0);
      if (G.menu_action == ACT_CALL)
        result = 1;
      if (G.DayOver)
        result = 0;
    }
  }

  /*
   * $092FE: a visit to Dr. Wells (script.js RunScenes, at the end of a
   * visit to the lab). See evidence.c for the whole story.
   */
  async function VisitWells(disp){
    let wells;
    let scene, i, handed_in, results, talking, asks, show;

    if (G.DDay <= 6 && !await C.CheckEvent(EV_WELLS_SAVED))
      return;
    wells = await C.NthULoc(await C.FindULoc(S_WELLS_SECTION));
    await C.FreeLocation();
    await C.CheckRead(S_DESERT2, S_DESERTDAT, 1);
    await C.LoadLocation(S_DESERTDAT, wells.fileOffset);

    // collect everything handed in on earlier days (higher DDay)
    results = 0;
    handed_in = 0;
    i = FIRST_DDAY - G.DDay;
    while (i) {
      results |= G.EvidenceGiven[G.DDay + i];
      G.EvidenceGiven[G.DDay + i] = 0;
      i--;
    }

    // take what the player carries in now
    for (i = 0; i < NUM_EVIDENCE; i++)
      if (await C.CheckEvent(i + EV_CARRIED) && !await C.CheckEvent(i + EV_ANALYSED)) {
        handed_in |= 1 << i;
        await C.ClearEvent(i + EV_CARRIED);
        await C.ClearEvent(i + STARTRESFLAG);
      }

    // the opening scene
    scene = 0;
    if (G.last_day == G.DDay) {
      G.last_day = NEVER;
      scene = SC_LAST_DAY;
    } else if (!handed_in && !G.WellsVisits) {
      if (!G.talk_state)
        return;
      if (G.DDay > 12) {
        if (await C.CheckEvent(EV_SAW_GIANT_ANT))
          scene = SC_GREET_ANT;
        else
          scene = SC_GREET_EARLY;
      } else
        scene = SC_GREET;
    }
    talking = 1;
    show = 0;
    asks = 0;
    if (handed_in) {
      G.EvidenceGiven[G.DDay] |= handed_in;
      scene = SC_NEW_EVIDENCE;
      show = 1;
    }

    // the talk: one scene per round
    while (talking) {
      if (results) {
        for (i = 0; i < NUM_EVIDENCE; i++)
          if ((1 << i) & results) {
            results -= 1 << i;
            if (G.NextAntInfo < SC_ANT_INFO_END)
              asks++;
            if (G.EvidenceSeen[i])
              scene = i + SC_FINDINGS_AGAIN;
            else {
              G.EvidenceSeen[i] = 1;
              await C.SetEvent(i + EV_ANALYSED);
              scene = i + SC_FINDINGS;
            }
            i = NUM_EVIDENCE + 1;
          }
      } else
        show = 0;
      if (G.talk_active && !scene)
        return;
      await C.DoScene(scene, disp);
      if (results)
        await C.DoDilog(disp, S_DWL, S_OTHER, 0 /* the int scene: see header */);
      else {
        talking = 0;
        await WellsMenu(disp, show, asks);
        if (show && G.menu_choice == CHOICE_SHOW) {
          show = 0;
          talking = 1;
          scene = SC_SHOW_NEW;
        }
        if (asks && G.menu_choice == G.AntInfoChoice) {
          asks--;
          talking = 1;
          scene = G.NextAntInfo++;
        }
      }
    }
    G.WellsVisits++;
  }

  return { InitEvidence, WellsMenu, VisitWells };
});
