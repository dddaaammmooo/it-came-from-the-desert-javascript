// src/items.js - port of src/c/items.c (CODE $090DC-$091AC).
//
// The event flags of the four kinds of evidence for Dr Wells: 240+k
// "can be collected", 235+k "carried", 225+k "examined"; the summary
// flags 232 / 150 / 234 the scripts test. NumEvidence is a common
// (vars.js). Owns no DATA, BSS or strings.
//
// @sync: InitResFlags (writes G only). ClearResFlags and CountEvidence
// call flags.js through C and are async.
// Not ported faithfully: nothing.
import { C, G, defineUnit } from "../runtime/core.js";

defineUnit('items', () => {
  const NUM_EVIDENCE = 4;     // kinds of evidence
  const STARTRESFLAG = 240;   // first "can be collected" flag
  const EXAMINED_FLAG = 225;  // first "Dr Wells has examined it" flag
  const SOME_EXAMINED = 232;  // at least one kind examined
  const MANY_EXAMINED = 150;  // more than one kind examined
  const ALL_EXAMINED = 234;   // every kind examined

  /*
   * $090DC: new game: NumEvidence = 4, Events[240..243] = 1 (written
   * directly, not through SetEvent, which would also mark them carried).
   */
  function InitResFlags(){   /* @sync */
    let kind;

    G.NumEvidence = NUM_EVIDENCE;
    for (kind = 0; kind < G.NumEvidence; kind++)
      G.Events[kind + STARTRESFLAG] = 1;
  }

  /* $09110: the ants have attacked: no evidence can be collected any more. */
  async function ClearResFlags(){
    let kind;

    for (kind = 0; kind < G.NumEvidence; kind++)
      await C.ClearEvent(kind + STARTRESFLAG);
  }

  /*
   * $0913C: before each scene, count the kinds examined (225..228) and
   * set the summary flags. Returns the count (the caller ignores it).
   */
  async function CountEvidence(){
    let kind;
    let examined;

    examined = 0;
    for (kind = 0; kind < G.NumEvidence; kind++)
      if (await C.CheckEvent(kind + EXAMINED_FLAG))
        examined++;
    if (examined)
      await C.SetEvent(SOME_EXAMINED);
    if (examined > 1)
      await C.SetEvent(MANY_EXAMINED);
    if (examined == NUM_EVIDENCE)
      await C.SetEvent(ALL_EXAMINED);
    return examined;
  }

  return { InitResFlags, ClearResFlags, CountEvidence };
});
