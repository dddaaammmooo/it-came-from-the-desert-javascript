// src/phone.js - port of src/c/phone.c (CODE $060F0-$069D2,
// DATA D_22572-D_225AD).
//
// The telephone: the PHONECALL menu action (PhoneCall). PHONE.DAT is read
// whole at every call (LoadPhone) and cut into lines in place; the day's
// block, the number's block and the conversation for the hour are found by
// scanning the text (FindPhoner, FindPhoneEntry, NextPhoneLine); each
// conversation is heard once a day (CallsHeard[] ring, ForgetCalls at a
// new day). Format: docs/formats/phone.md.
//
// Owns DATA: PhoneFaces, PhoneSpeakers, UniversalFlag, section_index (set
// in the factory). PhoneSize .. CallsHeard and the other commons are
// vars.js's.
//
// @sync: ForgetCalls, RememberCall, NotHeard, CutLine, NextPhoneLine.
// Async: CheckPhoneFlags, FindPhoneEntry, FindPhoner (they reach
//        CheckEvent/SetEvent through C), LoadPhone, FreePhone, PhoneCall.
// char * into PhoneText is a C pointer {buf, off} (runtime/core.js);
// PhoneText is a copy of the file's bytes from E.assets (ENGINE.md). ForgetCalls is called
// from clock.c's ClockVBI and must stay @sync.
//
// Not ported faithfully:
// - PhoneCall's `who` and `colon` are stale stack values on a first line
//   without "WHO:" (the weather report); here they start as an empty
//   name and a scratch byte, so such a line shows no face and the
//   restore writes nowhere that matters.
// - Reads through a null line (*line after NextPhoneLine returned 0, and
//   FindPhoneEntry's CheckPhoneFlags after an '@' line at the end of a
//   block) read address 0 on the 68000 (not '@', not '+'); here they are
//   guarded with the same outcome.
// - FindPhoner on DDay 0 (no block in the file) runs past the end of the
//   buffer on the Amiga; here the scan stops at the end and the call
//   gets "they're not in right now".
//
// STORE (docs/PORT.md): with E.store.phone (data/phone.js) LoadPhone takes
// the text lib/store/phone.js writes back from the conversations (byte for
// byte the disk's) in place of the file's bytes; the scan, the cutting in
// place and the CallsHeard offsets are unchanged. The file path stays: it
// is the extractor's and verifier's oracle.
import { C, E, G, cbuf, cdiv, cstr, defineUnit, os, padd, pchar, s16, s8 } from "../runtime/core.js";

defineUnit('phone', () => {
  const pput = (p, i, v) => { p.buf[p.off + i] = v & 0xFF; };   // *(p + i) = v

  const CALLSPERDAY = 20;
  const NUMDAYS_LAST = 14;
  const NFACES = 7;
  const WHO_MAX = 4;

  const CMD_SHOW = 1;
  const CMD_REMOVE = 2;

  const FIX = n => n << 16;

  const BOOK_X = 38;
  const BOOK_SHOWN_Y = 119;
  const BOOK_HIDDEN_Y = 200;
  const BOOK_Z = 10;

  const FACE_X = 20;
  const FACE_Y = 30;
  const FACE_HIDDEN_Y = -70;
  const FACE_Z = 10;

  const ARROW_LEFT = 0x40;
  const ARROW_RIGHT = 0xAA;
  const ARROW_TOP = 0x97;
  const ARROW_BOTTOM = 0xCE;
  const ARROW_X0 = 0x5A;
  const ARROW_Y0 = 0x98;
  const ARROW_ROW = 8;
  const ARROW_Z = FIX(20);
  const ARROW_MAXSPEED = 8;

  const TEXT_TOP_NONE = 0xC8;
  const TEXT_BOX_BOTTOM = 0xC5;
  const TEXT_PEN = 8;

  const NL = 0x0A, SP = 0x20, STAR = 0x2A, HASH = 0x23, PLUS = 0x2B,
        GT = 0x3E, AT = 0x40, SLASH = 0x2F, COLON = 0x3A;

  const S_DESERT2 = cstr('Desert2:');
  const S_PHONEDAT = cstr('PHONE.DAT');
  const S_PEOPLE = cstr('Desert2:PEOPLE');
  const S_PBOK = cstr('PBOK');
  const S_AROW = cstr('AROW');
  const S_T = cstr('T');
  const S_NONAME = cstr('');
  // the built-in operator texts end in "\0#" for NextPhoneLine
  const S_YOURSELF = cstr("O:Trying to call yourself? Sorry Doc, it doesn't work that way.\0#");
  const S_NOTIN = cstr("O:Sorry Doc, they're not in right now.\0#");

  // DATA D_22572: the faces (Desert2:PEOPLE) and the speaker codes
  G.PhoneFaces = ['PCOP', 'PCPT', 'PCPK', 'PCWL', 'PCDT', 'PCKW', 'PCBT'].map(cstr);
  G.PhoneSpeakers = ['O', 'L', 'B', 'DW', 'D', 'PS', 'BE'].map(cstr);
  G.UniversalFlag = 0;      // D_225AA (locmenu.c, scene.c)
  G.section_index = 0;      // D_225AC (locmenu.c, scene.c)

  /* $06126: forget every conversation heard (new game, each midnight). */
  function ForgetCalls(){   /* @sync */
    let i;

    for (i = 0; i < CALLSPERDAY; i++)
      G.CallsHeard[i] = 0;
    G.NextHeard = 0;
  }

  /* $06152: record the conversation at text as heard, by its offset. */
  function RememberCall(text){   /* @sync */
    G.CallsHeard[G.NextHeard] = s16((text.off - G.PhoneText.off));
    G.NextHeard++;
    if (G.NextHeard > CALLSPERDAY - 1)
      G.NextHeard = 0;
  }

  /* $06182: text, remembered; or 0 if it was heard already today. */
  function NotHeard(text){   /* @sync */
    let i;

    if (text) {
      for (i = 0; i < CALLSPERDAY; i++)
        if (G.CallsHeard[i] == s16((text.off - G.PhoneText.off)))
          return 0;
      RememberCall(text);
    }
    return text;
  }

  /* $061CC: read the whole of PHONE.DAT (Desert2:) into PhoneText. */
  async function LoadPhone(){
    let data;

    await C.CheckRead(S_DESERT2, S_PHONEDAT, 1);
    // The original: fh = arc_open("PHONE.DAT"), its size by Seek to the
    // end and back, AllocMem(size, MEMF_PUBLIC | MEMF_CLEAR), Read, close.
    // The engine: a fresh copy of the file's bytes (PhoneCall cuts it into
    // lines in place). Reads past the end of the copy give 0; FindPhoner
    // stops at the end (see the header). STORE: the stored text (header).
    if ((data = E.store && E.store.phone ? E.store.phone.file(E.assets.resolve('Desert2:PHONE.DAT'))
                                         : E.assets.file('Desert2:PHONE.DAT'))) {
      G.PhoneSize = data.length;
      G.PhoneText = {buf: Uint8Array.from(data), off: 0};
    }
  }

  /* $06274: free the PHONE.DAT buffer. */
  async function FreePhone(){
    // FreeMem(PhoneText, PhoneSize): the copy is simply dropped next call
  }

  /* $0628A: end the line at p with a NUL in place of its '\n'. */
  function CutLine(p){   /* @sync */
    let c;
    do {
      c = pchar(p);
      p = padd(p, 1);
    } while (c != NL);
    p = padd(p, -1);
    pput(p, 0, 0);
  }

  /*
   * $062B0: step to the line after p, cut it and return it; 0 if it
   * starts with a character below '+' ('#', '*' or a NUL).
   */
  function NextPhoneLine(p){   /* @sync */
    while (pchar(p) != NL && pchar(p))
      p = padd(p, 1);
    p = padd(p, 1);
    if (s8(pchar(p)) < PLUS)
      return 0;
    CutLine(p);
    return p;
  }

  /*
   * $062F6: apply "+n " (keep only if event n is set) and ">n " (set
   * event n); return the length of the prefixes, or -1.
   */
  async function CheckPhoneFlags(p){
    let event;
    let skip;
    let c;

    skip = 0;
    if (pchar(p) == PLUS) {
      event = os.atoi(padd(p, 1));
      if (await C.CheckEvent(event)) {
        while ((c = pchar(p), p = padd(p, 1), c != SP))
          skip++;
        skip++;
      } else
        return -1;
    }
    if (pchar(p) == GT) {
      event = os.atoi(padd(p, 1));
      await C.SetEvent(event);
      while ((c = pchar(p), p = padd(p, 1), c != SP))
        skip++;
      skip++;
    }
    return skip;
  }

  /*
   * $0638C: from p, the first "@from/to" conversation whose hours hold
   * DHour and whose first line passes its flags; that line, or 0.
   */
  async function FindPhoneEntry(p){
    let searching;
    let skip;
    let c;

    searching = 1;
    while (searching) {
      if (pchar(p) == AT) {
        p = padd(p, 1);
        if (pchar(p) >= 0x30 && pchar(p) <= 0x39) {
          G.FromHour = os.atoi(p);
          do { c = pchar(p); p = padd(p, 1); } while (c != SLASH);
          G.ToHour = os.atoi(p);
          p = NextPhoneLine(p);
          if (G.FromHour <= G.DHour && G.ToHour > G.DHour)
            searching = 0;
        } else
          searching = 0;
      }
      if (!searching) {
        skip = p ? await CheckPhoneFlags(p) : 0;   // (null: reads 0 on the 68000)
        if (skip < 0)
          searching = 1;
        else if (p)
          p = padd(p, skip);
      }
      if (searching && p)
        p = NextPhoneLine(p);
      if (!p)
        return 0;
    }
    return NotHeard(p);
  }

  /*
   * $06478: today's conversation for phone book number `number`: skip
   * 14 - DDay '*'s, then number + 1 '#'s and the rest of that line.
   */
  async function FindPhoner(number){
    let p;
    let days;
    let c;
    const end = G.PhoneText.off + G.PhoneSize;

    p = G.PhoneText;
    days = NUMDAYS_LAST - G.DDay;
    number++;
    while (days) {
      if (p.off >= end) return 0;       // (past the end: see the header)
      c = pchar(p); p = padd(p, 1);
      if (c == STAR)
        days--;
    }
    while (number) {
      if (p.off >= end) return 0;
      c = pchar(p); p = padd(p, 1);
      if (c == HASH)
        number--;
    }
    do {
      if (p.off >= end) return 0;
      c = pchar(p); p = padd(p, 1);
    } while (c != NL);
    return await FindPhoneEntry(p);
  }

  /*
   * $064E2: the PHONECALL action on the location view `screen`: the phone
   * book, the arrow, then the conversation of the number dialled, a face
   * and a click per line.
   */
  async function PhoneCall(screen){
    let book;
    let arrow;
    let face;
    let x;
    let y;
    let number;
    let speed;
    let i;
    let face_no;
    let skip;
    let line;
    let who = S_NONAME;             // (stale on the Amiga, see the header)
    let colon = cbuf(1);        // (stale on the Amiga)
    let colon_char = 0;
    let first_face;
    let narrating;

    narrating = 0;
    await LoadPhone();
    await C.OpenNewDos(S_PEOPLE);
    face = 0;
    arrow = 0;
    book = 0;
    book = await C.UtilLoadBrush(S_PBOK);
    arrow = await C.UtilLoadBrush(S_AROW);
    await C.WaitRelease();
    if (book && arrow) {
      G.CmdDLE = screen;
      x = ARROW_X0;
      y = ARROW_Y0;
      speed = 0;
      // book up from below the screen
      await C.slide_image(book, 0, BOOK_X, BOOK_HIDDEN_Y, BOOK_X, BOOK_SHOWN_Y,
                          BOOK_Z, screen, -1);
      G.FromHour = 0;
      G.ToHour = 24;
      // dialling: one frame per round until fire is pressed
      while (!G.FireDown) {
        if (!G.JoyX && !G.JoyY)
          speed = 0;
        else if (speed < ARROW_MAXSPEED)
          speed++;
        x += G.JoyX * speed;
        y += G.JoyY * speed;
        if (x < ARROW_LEFT)
          x = ARROW_LEFT;
        if (x > ARROW_RIGHT)
          x = ARROW_RIGHT;
        if (y < ARROW_TOP)
          y = ARROW_TOP;
        if (y > ARROW_BOTTOM)
          y = ARROW_BOTTOM;
        E.input?.declare?.('phone', {x, y, speed});   // port: the mouse (runtime/mouse/phone.js)
        G.CmdDLE = screen;
        await C.Command(CMD_SHOW, arrow, 0, x << 16, y << 16, ARROW_Z);
        await C.show_frame(screen);
      }
      number = cdiv(y - ARROW_TOP, ARROW_ROW);
      G.CmdDLE = screen;
      await C.Command(CMD_REMOVE, arrow, 0);
      await C.slide_image(book, 0, BOOK_X, BOOK_SHOWN_Y, BOOK_X, BOOK_HIDDEN_Y,
                          BOOK_Z, screen, 1);
      await C.Command(CMD_REMOVE, book, 0);
      first_face = 1;
      if (G.PhonePlaces[number] == G.CurrMapLoc)
        line = S_YOURSELF;
      else {
        line = await FindPhoner(number);
        if (!line)
          line = S_NOTIN;
      }
      // one round per line of the conversation
      while (line) {
        skip = await CheckPhoneFlags(line);
        if (skip > -1) {
          line = padd(line, skip);
          // split "WHO:text"
          for (i = 0; i < WHO_MAX; i++) {
            if (pchar(line, i) == COLON) {
              colon = padd(line, i);
              colon_char = pchar(line, i);
              pput(line, i, 0);
              who = line;
              line = padd(line, i + 1);
              i = WHO_MAX;
            }
          }
          if (os.strcmp(who, S_T) == 0)
            narrating = 1;
          G.CmdDLE = screen;
          if (narrating) {
            await C.slide_image(face, 0, FACE_X, FACE_Y, FACE_X, FACE_HIDDEN_Y,
                                FACE_Z, screen, -1);
            G.CmdDLE = screen;
          }
          if (face) {
            await C.Command(CMD_REMOVE, face, 0);
            face = 0;
          }
          face_no = -1;
          for (i = 0; i < NFACES; i++) {
            if (os.strcmp(who, G.PhoneSpeakers[i]) == 0) {
              face_no = i;
              i = NFACES;
            }
          }
          if (face_no > -1) {
            face = await C.UtilLoadBrush(G.PhoneFaces[face_no]);
            if (face) {
              if (first_face) {
                first_face = 0;
                await C.slide_image(face, 0, FACE_X, FACE_HIDDEN_Y,
                                    FACE_X, FACE_Y, FACE_Z, screen, 1);
              } else
                await C.Command(CMD_SHOW, face, 0, FIX(FACE_X),
                                FIX(FACE_Y), FIX(FACE_Z));
            }
          }
          if (narrating)
            await C.DoThought(screen, line);
          else {
            G.text_top = TEXT_BOX_BOTTOM - await C.ParaHeight(line);
            await C.ScreenPrint(line, TEXT_PEN);
            await C.show_frame(screen);
            await C.WaitButton();
            pput(colon, 0, colon_char);
            G.text_top = TEXT_TOP_NONE;
          }
        }
        line = NextPhoneLine(line);
        if (line && pchar(line) == AT)    // (null: address 0 is not '@')
          line = 0;
      }
      // hang up: the last face slides away
      if (!first_face && !narrating) {
        G.CmdDLE = screen;
        await C.slide_image(face, 0, FACE_X, FACE_Y, FACE_X, FACE_HIDDEN_Y,
                            FACE_Z, screen, -1);
      }
    }
    await FreePhone();
  }

  return { ForgetCalls, RememberCall, NotHeard, LoadPhone, FreePhone, CutLine,
           NextPhoneLine, CheckPhoneFlags, FindPhoneEntry, FindPhoner, PhoneCall };
});
