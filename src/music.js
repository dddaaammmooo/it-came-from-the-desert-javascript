// src/music.js - music.c (CODE $0E2C0-$0EE78): the song tables, LoadSong and the
// Sonix start-up. Scores, instruments and samples are loaded into the sound heap
// (E.audio), where the music driver in the audio worklet reads them, at the addresses
// AllocMem would have handed out; every block is synced to the worklet before the
// driver is told about it (commands keep their order).
// SonixBase is a JS object: tb_Volume (write) goes to the driver, tb_PlayMode
// reads the state the worklet reports.
// Not ported: the synth technique is not in the worklet yet (IdaSong's two synth
// voices are silent); see hw/worklet/sonix-core.js.
import { C, E, G, cdiv, defineUnit, ref, s16 } from "../runtime/core.js";
defineUnit('music', () => {
  const RFF_HEADER = 62, SEGMENT_SHIFT = 5, LOWOCTAVE = 5, ONE_OCTAVE = 0xFF, THREE_OCTAVES = 6;
  const FILTER_TABLE_SIZE = 0x2000, FILTER_TABLE_INIT = 0x80, O_RFF = 'o.rff', O_RFF_SIZE = 0x20, O_SS_SIZE = 0x1622;
  const MODE_OLDFILE = 1005, OFFSET_CURRENT = 0, SONIX_BASE_SIZE = 490, SONIX_BUFFER_SIZE = 1032, MAXINSTS = 10;
  const song = (scoreName, numInst, instData) => ({scoreName, numInst, instData: instData.map(([rffName, ssName, slot]) => ({rffName, ssName, slot}))});
  G.ElmerSong = song('Elmer.tiny', 3, [['basoon.rff', 'basoon.ss', 4], ['sax2.rff', 'sx.ss', 8], ['flute.rff', 'flut.ss', 12]]);
  G.EndSong = song('end.tiny', 2, [['3octstr.rff', '3ostr.ss', 0], ['cello.rff', 'cello.ss', 4]]);
  G.FarmersSong = song('Farmers.tiny', 3, [['3octstr.rff', '3ostr.ss', 0], ['basoon2.rff', 'basoon.ss', 4], ['xcello2.rff', 'cello2.ss', 16]]);
  G.FightSong = song('Fight.tiny', 2, [['tympany.rff', 'tympany.ss', 0], ['percflute2.rff', 'pf.ss', 8]]);
  G.Generic0Song = song('Generic0.tiny', 2, [['7thdimstr.rff', '7thdimstr.ss', 0], ['cello.rff', 'cello.ss', 8]]);
  G.Generic1Song = song('Generic1.tiny', 2, [['7thdimstr.rff', '7thdimstr.ss', 0], ['cello.rff', 'cello.ss', 8]]);
  G.Generic2Song = song('Generic2.tiny', 3, [['7thdimstr.rff', '7thdimstr.ss', 0], ['tympany.rff', 'tympany.ss', 4], ['cello.rff', 'cello.ss', 8]]);
  G.Generic3Song = song('Generic3.tiny', 3, [['7thdimstr.rff', '7thdimstr.ss', 0], ['tympany.rff', 'tympany.ss', 4], ['cello.rff', 'cello.ss', 8]]);
  G.Generic4Song = song('Generic4.tiny', 4, [['CELLO.rff', 'cello.ss', 0], ['7thdimstr.rff', '7thdimstr.ss', 4], ['TYMPANY.rff', 'tympany.ss', 8], ['a3octstr.rff', '3ostr.ss', 12]]);
  G.HospSong = song('Hospital.tiny', 3, [['QUICKHORNS.rff', 'hrns.ss', 0], ['flute.rff', 'flut.ss', 8], ['tympany.rff', 'tympany.ss', 12]]);
  G.IceSong = song('Ice.tiny', 3, [['stringbass.rff', 'sbass.ss', 0], ['snaps2.rff', 'snaps2.ss', 8], ['QUICKHORNS.rff', 'hrns.ss', 16]]);
  G.IdaSong = song('Ida.tiny', 2, [['gypsy.synth', 'FT', 0], ['dream2.synth', 'FT', 8]]);
  G.TitleSong = song('MAINTITLE.tiny', 7, [['quickhorns.rff', 'hrns.ss', 0], ['tympany.rff', 'tympany.ss', 8], ['horns.rff', 'hrns.ss', 16],
    ['snare.rff', 'snare.ss', 20], ['o.rff', 'o.ss', 24], ['7thdimstr.rff', '7thdimstr.ss', 28], ['acello.rff', 'cello.ss', 44]]);
  G.MapSong = song('Map.tiny', 5, [['a3octstr.rff', '3ostr.ss', 0], ['5thaugrel.rff', '5thaugstr.ss', 4], ['acello.rff', 'cello.ss', 8],
    ['flute.rff', 'flut.ss', 12], ['cello.rff', 'cello.ss', 20]]);
  G.MilitarySong = song('Military.tiny', 2, [['horns.rff', 'hrns.ss', 0], ['snare.rff', 'snare.ss', 8]]);
  G.OverSong = song('Overhead2.tiny', 4, [['acello2.rff', 'cello2.ss', 0], ['3octstr.rff', '3ostr.ss', 4], ['flute.rff', 'flut.ss', 8], ['CELLO.rff', 'cello.ss', 24]]);
  G.WindSong = song('WindMusic.tiny', 1, [['cello.rff', 'cello.ss', 12]]);

  G.score_data = 0; G.num_insts = 0; G.SonixBase = 0;
  G.score_size = 0; G.inst_size = new Array(MAXINSTS).fill(0); G.ss_size = new Array(MAXINSTS).fill(0);
  G.ss_data = new Array(MAXINSTS).fill(0); G.inst_data = new Array(MAXINSTS).fill(0);
  if (G.arc_length === undefined) G.arc_length = 0;
  G.SonixBuffer = 0; G.SonixDriver = 0; G.CiaaBase = 0;

  const ram = () => E.audio.heap;
  function poke32(a, v){ const r = ram(); r[a] = v >>> 24; r[a + 1] = (v >>> 16) & 255; r[a + 2] = (v >>> 8) & 255; r[a + 3] = v & 255; }

  // split_samples (#asm): up[k] = raw[2k]; down[2k] = down[2k+1] = raw[k]
  function split_samples(raw, up, down, len){
    const r = ram();
    for (let k = 0, n = len >>> 1; k < n; k++) r[up + k] = r[raw + 2 * k];
    for (let k = 0; k < len; k++){ r[down + 2 * k] = r[raw + k]; r[down + 2 * k + 1] = r[raw + k]; }
  }

  async function LoadSong(song){
    let fh, i;
    const segments = ref(0);
    const rff_hdr = {buf: new Uint8Array(10), off: 0};
    let up, raw, len, rff, ss, local;
    if (G.score_data) return;
    C.StopAllSound();
    const scoreName = song && song.buf ? null : song.scoreName;
    if (E.store && E.store.music) {
      const sc = scoreName ? E.store.music.score(scoreName) : null;
      if (!sc) return 0;
      G.score_size = sc.length;
      G.score_data = E.audio.alloc(G.score_size);
      ram().set(sc, G.score_data);
      G.num_insts = song.numInst;
      for (i = 0; i < G.num_insts; i++) {
        rff = song.instData[i].rffName;
        ss = song.instData[i].ssName;
        const instBytes = E.store.music.inst(rff);
        if (!instBytes) return 0;
        G.inst_size[i] = instBytes.length;
        G.inst_data[i] = E.audio.alloc(G.inst_size[i]);
        poke32(G.score_data + 0x40 + 4 * (song.instData[i].slot >> 2), G.inst_data[i]);
        if (G.inst_data[i]) ram().set(instBytes, G.inst_data[i]);
        if (ss !== 'FT') {
          const ssBytes = E.store.music.sample(ss);
          if (!ssBytes) return 0;
          if (ssBytes[LOWOCTAVE] === ONE_OCTAVE) {
            const segs = (ssBytes[0] << 8) | ssBytes[1];
            len = s16(s16(segs) << SEGMENT_SHIFT);
            G.ss_size[i] = cdiv(len, 2) + len * 2 + len + RFF_HEADER;
            G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
            ram().set(ssBytes.subarray(0, RFF_HEADER), G.ss_data[i]);
            ram()[G.ss_data[i] + LOWOCTAVE] = THREE_OCTAVES;
            up = G.ss_data[i] + RFF_HEADER;
            raw = cdiv(len, 2) + up;
            ram().set(ssBytes.subarray(RFF_HEADER, RFF_HEADER + len), raw);
            split_samples(raw, up, raw + len, len);
          } else {
            G.ss_size[i] = ssBytes.length;
            G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
            ram().set(ssBytes, G.ss_data[i]);
          }
        } else {
          G.ss_size[i] = FILTER_TABLE_SIZE;
          G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
          ram()[G.ss_data[i]] = FILTER_TABLE_INIT;
        }
        E.audio.sync(G.score_data, G.score_size);
        if (G.inst_data[i]) E.audio.sync(G.inst_data[i], G.inst_size[i]);
        if (G.ss_data[i]) E.audio.sync(G.ss_data[i], G.ss_size[i]);
        C.InitInstrument(G.inst_data[i], G.ss_data[i]);
      }
      return;
    }
    await C.OpenNewDos('DES4:SCORES');
    // locmenu.c passes the string "COMJINGLE" where a DScore belongs: scoreName is then
    // its first four bytes, "COMJ" = $434F4D4A, $4F4D4A on the 24-bit bus, unmapped on an
    // A500, so the open fails and LoadSong returns 0 (after StopAllSound, above).
    if (scoreName && (fh = await C.arc_open(scoreName, MODE_OLDFILE))){
      G.score_size = G.arc_length;
      G.score_data = E.audio.alloc(G.score_size);
      await E.assets.read(fh, E.audio.ptr(G.score_data), G.score_size);
      await C.arc_close(fh);
    } else return 0;
    await C.FreeNewDos();
    G.num_insts = song.numInst;
    for (i = 0; i < G.num_insts; i++){
      rff = song.instData[i].rffName;
      ss = song.instData[i].ssName;
      if (rff !== O_RFF){                                   // strcmp(rff, O_RFF)
        await C.OpenNewDos('DES4:INSTS');
        local = 0;
      } else {
        rff = 'Desert1:sfx/o.rff';
        ss = 'Desert1:sfx/o.ss';
        local = 1;
        G.arc_length = O_RFF_SIZE;                         // lost: arc_open zeroes it for a name the archive lacks
      }
      if ((fh = await C.arc_open(rff, MODE_OLDFILE))){
        G.inst_size[i] = G.arc_length;
        G.inst_data[i] = E.audio.alloc(G.inst_size[i]);
        poke32(G.score_data + 0x40 + 4 * (song.instData[i].slot >> 2), G.inst_data[i]);
        if (G.inst_data[i]) await E.assets.read(fh, E.audio.ptr(G.inst_data[i]), G.inst_size[i]);
        await C.arc_close(fh);
      } else return 0;
      if (ss !== 'FT'){
        if ((fh = await C.arc_open(ss, MODE_OLDFILE))){
          await E.assets.read(fh, segments, 2);
          await E.assets.read(fh, rff_hdr, 4);
          await E.assets.seek(fh, -6, OFFSET_CURRENT);
          if (rff_hdr.buf[LOWOCTAVE - 2] === ONE_OCTAVE){
            len = s16(s16(segments.v) << SEGMENT_SHIFT);
            G.ss_size[i] = cdiv(len, 2) + len * 2 + len + RFF_HEADER;
            G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
            await E.assets.read(fh, E.audio.ptr(G.ss_data[i]), RFF_HEADER);
            ram()[G.ss_data[i] + LOWOCTAVE] = THREE_OCTAVES;
            up = G.ss_data[i] + RFF_HEADER;
            raw = cdiv(len, 2) + up;
            await E.assets.read(fh, E.audio.ptr(raw), len);
            split_samples(raw, up, raw + len, len);
          } else {
            if (local) G.arc_length = O_SS_SIZE;
            G.ss_size[i] = G.arc_length;
            G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
            await E.assets.read(fh, E.audio.ptr(G.ss_data[i]), G.ss_size[i]);
          }
          await C.arc_close(fh);
        } else return 0;
      } else {
        G.ss_size[i] = FILTER_TABLE_SIZE;
        G.ss_data[i] = E.audio.alloc(G.ss_size[i]);
        ram()[G.ss_data[i]] = FILTER_TABLE_INIT;            // InitInstrument computes the table
      }
      E.audio.sync(G.score_data, G.score_size);
      if (G.inst_data[i]) E.audio.sync(G.inst_data[i], G.inst_size[i]);
      if (G.ss_data[i]) E.audio.sync(G.ss_data[i], G.ss_size[i]);
      C.InitInstrument(G.inst_data[i], G.ss_data[i]);
    }
    await C.FreeNewDos();
  }

  function UnloadSong(){
    let i;
    if (G.score_data){
      C.StopSound();
      E.audio.free(G.score_data, G.score_size);
      for (i = 0; i < G.num_insts; i++){
        E.audio.free(G.inst_data[i], G.inst_size[i]);
        E.audio.free(G.ss_data[i], G.ss_size[i]);
      }
      G.score_data = 0;
    }
    if (G.RadioSound){
      C.StopAllSound();
      E.audio.free(G.RadioSound, G.RadioLength);
      G.RadioSound = 0;
    }
  }

  function QuitSonix(){
    if (G.SonixDriver){ C.StopSonix(); G.SonixDriver = 0; }
    if (G.SonixBase) G.SonixBase = 0;
    if (G.SonixBuffer){ E.audio.free(G.SonixBuffer, SONIX_BUFFER_SIZE); G.SonixBuffer = 0; }
  }

  // The TinyBase as the C code sees it: tb_Volume is poked, tb_PlayMode polled.
  function makeTinyBase(){
    let vol = 255;
    return {
      get tb_Volume(){ return vol; },
      set tb_Volume(v){ vol = v & 0xFFFF; E.audio.music('tb_Volume', vol); },
      get tb_PlayMode(){ return E.audio.tb.PlayMode; },
      // The score lives in public memory, which on a 512K + 512K A500 is above $80000
      // in this port's address numbering - so its high word is never 0, as on the Amiga.
      get tb_Score(){ return G.SonixScoreAddr ? (0x80000 + G.SonixScoreAddr) >>> 0 : 0; },
      get tb_Count(){ return E.audio.tb.Count; },
    };
  }
  function InitSonix(){
    G.SonixBase = makeTinyBase();                           // AllocMem(SONIX_BASE_SIZE)
    if (G.SonixBase){
      G.SonixBuffer = E.audio.alloc(SONIX_BUFFER_SIZE);
      if (G.SonixBuffer){
        E.audio.sync(G.SonixBuffer, SONIX_BUFFER_SIZE);
        G.CiaaBase = 1;                                     // OpenResource("ciaa.resource")
        G.SonixDriver = 1;                                  // AddICRVector succeeded
        C.StartSonix(G.SonixBuffer);                        // the CIA-A timer A interrupt runs in the worklet
      }
    }
    if (!G.SonixDriver) QuitSonix();
    return G.SonixDriver ? 1 : 0;
  }
  function SonixBusy(){ return G.SonixBase.tb_PlayMode ? 1 : 0; }
  async function SonixWait(){ while (G.SonixBase.tb_PlayMode) await E.clock.wait(1); }

  return {split_samples, LoadSong, UnloadSong, QuitSonix, InitSonix, SonixBusy, SonixWait};
});
