// src/songsel.js - songsel.c (CODE $09CAE-$09FAE): which song plays where.
// DonkeyBray's busy loop (10000 empty iterations, about 35 ms of 68000 time) takes
// no emulated time here: Quiet only replaces the loop part, so the bray still plays
// once, as in the original.
import { C, E, G, defineUnit, gref, jstr } from "../runtime/core.js";
defineUnit('songsel', () => {
  const FULL_VOLUME = 0xFF, WIND_VOLUME = 0x50, FOREVER = -1;
  const RADIO_LEFT = 0, RADIO_RIGHT = 1, RADIO_VOLUME = 0x30, DONKEY_CHANNEL = 2, DONKEY_VOLUME = 0x3F;
  const LOC_COOKS_FARM = 5, LOC_JDS_FARM = 6, LOC_DAIRY = 7, LOC_ARMORY = 21, LOC_FORTUNE_TELLER = 22, LOC_HOME_BASE = 23,
        LOC_NEPTUNE_HALL = 26, LOC_KBUG_RADIO = 27, LOC_PUB = 28, LOC_ELMERS = 30, LOC_DRIVE_IN = 38;
  const BACK_FRONT_DOOR = 17, NGENERIC = 4, DONKEY_DELAY = 10000;
  G.RadioSound = 0; G.GenericSong = 0; G.RadioPeriod = 0; G.RadioLength = 0;

  function ResetMusic(){ G.score_data = 0; G.MusicOff = 0; G.MusicVolume = FULL_VOLUME; }
  function PlaySong(repeat){
    if (!G.MusicOff) C.PlayScore(G.score_data, 0, -1, repeat, 0);
    G.SonixBase.tb_Volume = G.MusicVolume;
  }
  async function PlayNewSong(song, repeat){
    await C.LoadSong(song);
    PlaySong(repeat);
  }
  async function LocationMusic(){
    let song;
    G.MusicVolume = FULL_VOLUME;
    song = 0;
    switch (G.CurrMapLoc){
      case LOC_COOKS_FARM: case LOC_JDS_FARM: case LOC_DAIRY: song = G.FarmersSong; break;
      case LOC_ARMORY: song = G.MilitarySong; break;
      case LOC_FORTUNE_TELLER: song = G.IdaSong; break;
      case LOC_HOME_BASE:
        if (G.CurrBackGround === BACK_FRONT_DOOR){ song = G.WindSong; G.MusicVolume = WIND_VOLUME; }
        break;
      case LOC_NEPTUNE_HALL: song = G.Generic4Song; break;
      case LOC_KBUG_RADIO: case LOC_PUB:
        await C.CheckRead('Desert2:', 'rs', 1);
        G.RadioSound = await C.ReadIFFSample('rs', gref('RadioPeriod'), gref('RadioLength'));
        C.PlaySample(G.RadioSound, G.RadioPeriod, G.RadioLength, RADIO_LEFT, RADIO_VOLUME);
        C.PlaySample(G.RadioSound, G.RadioPeriod, G.RadioLength, RADIO_RIGHT, RADIO_VOLUME);
        break;
      case LOC_ELMERS: song = G.ElmerSong; break;
      case LOC_DRIVE_IN: song = G.IceSong; break;
      default:
        switch (G.GenericSong){
          case 0: song = G.Generic0Song; break;
          case 1: song = G.Generic1Song; break;
          case 2: song = G.Generic2Song; break;
          case 3: song = G.Generic3Song; break;
        }
        if (++G.GenericSong > NGENERIC - 1) G.GenericSong = 0;
        break;
    }
    if (song) await PlayNewSong(song, FOREVER);
  }
  function no_music(){}
  async function DonkeyBray(name){
    let delay, file;
    G.donkey_sound = 0;
    file = 0;
    if (jstr(name) === 'GLF'){
      await C.CheckRead('desert2:sfx', 'donkey', 1);
      file = 'desert2:sfx/donkey';
    }
    if (file){
      C.StealTrack(DONKEY_CHANNEL);
      G.donkey_sound = await C.ReadIFFSample(file, gref('donkey_period'), gref('donkey_length'));
      C.PlaySample(G.donkey_sound, G.donkey_period, G.donkey_length, DONKEY_CHANNEL, DONKEY_VOLUME);
      for (delay = 0; delay < DONKEY_DELAY; delay++) ;
      C.Quiet(DONKEY_CHANNEL);
      C.ResumeTrack(DONKEY_CHANNEL);
    }
  }
  function FreeDonkey(){ if (G.donkey_sound) E.audio.free(G.donkey_sound, G.donkey_length); }
  return {ResetMusic, PlaySong, PlayNewSong, LocationMusic, no_music, DonkeyBray, FreeDonkey};
});
