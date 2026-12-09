# It Came From The Desert (JavaScript Port)

A standalone, zero-dependency JavaScript port of Cinemaware's *It Came From The Desert* (Amiga, 1989). The game runs directly in a modern browser using data and assets extracted from your own original Amiga `.adf` disk images - no emulator or copyrighted game data is included in this repository.

![main-menu.png](images/main-menu.png)

## Features

- **Native ES Module Port**: Unit-for-unit translation of the original 74 C/68000 game units (`src/`), backed by a custom browser engine (`runtime/engine/`).
- **Authentic Amiga Audio**: 4-channel Paula sample playback and the Sonix 2.0b music driver running inside a Web Audio `AudioWorklet`.
- **Start Menu & Direct Minigame Launcher**: Play the full campaign or jump straight into any minigame (Hospital Escape, Chicken, Airfield Biplane, Town Ant Battle, Giant Ant Shootout, Giant Ant Nightmare, Knife Fight, Firefighting, Ant Nest Maze).
- **Human-Readable YAML Save/Load**: Download and upload commented, pretty-printed `.save.yaml` files (`icft-YYYYMMDD-HHMMSS.save.yaml`) with named event flags, location outdoors flags, phone book mappings, and documented variable ranges.
- **Single-File Offline Packager**: Bundle the entire game, extracted data, PNG/WAV assets, and AudioWorklet into a single self-contained `game.html` that runs directly from `file://`.

## Quick Start

Requires **Node.js >= 22**.

1. **Extract data & assets from your 3 Amiga ADF disks**:
   ```bash
   node tools/extract.js "Disk1.adf" "Disk2.adf" "Disk3.adf"
   ```
   This extracts all 9 data kinds into `data/` and `assets/` (1,090 PNG/WAV files) and verifies every extracted item byte-for-byte against the disks.

2. **Play via local dev server**:
   ```bash
   npm start
   ```
   Open `http://127.0.0.1:8000` in your browser.

3. **Or package into a single self-contained `game.html`**:
   ```bash
   npm run bundle
   ```
   Double-click `game.html` to play offline with no server required.

4. **Controls**:
   - **Cursor Keys**: Joystick
   - **Space**: Fire

## Scripts

| Command | Description |
|---|---|
| `npm run extract -- <d1> <d2> <d3>` | Extracts game data and assets from the 3 ADF images into `data/` and `assets/`, then runs verification |
| `npm run verify -- <d1> <d2> <d3>` | Verifies extracted `data/` and `assets/` against the raw ADF disks |
| `npm run rawfiles -- <d1> <d2> <d3>` | Dumps raw disk files to `.cache/files.json` for the test suite |
| `npm run bundle` | Packages the entire game and extracted assets into a single self-contained `game.html` |
| `npm start` | Starts the local static HTTP server (`serve.js`) |
| `npm test` | Runs the Node test suite (`tests/*.test.js`) |

---

## Repository Structure

### Root Files

| File | Purpose |
|---|---|
| `index.html` | Main browser page: canvas, start menu, loading screen, in-game `SAVE GAME` / `LOAD GAME` / `PAUSE GAME` bar, and retro 8-bit styling |
| `main.js` | Browser entry point: loads `E.store`, manages integer pixel scaling (`watchScale`), menu navigation, and YAML save/load file upload/download |
| `serve.js` | Minimal zero-dependency Node HTTP server for local development |
| `package.json` | Project metadata and npm scripts (`extract`, `verify`, `rawfiles`, `bundle`, `start`, `test`) |
| `.gitignore` | Excludes copyrighted/generated files (`data/`, `assets/`, `.cache/`, `*.adf`, `game.html`, `node_modules/`) |

### `runtime/`  -  Game Runtime & Native Engine

| File | Purpose |
|---|---|
| `runtime/all.js` | Imports every engine and game unit in the exact original link order (`runtime/ORDER.txt`) |
| `runtime/ORDER.txt` | Authoritative load order for all game units |
| `runtime/core.js` | Shared namespaces (`G` globals, `C` functions, `E` engine, `os` C-lib), 68000 integer helpers (`s16`, `u16`, `cdiv`, `cstr`, `jstr`), and `defineUnit`/`startUnits` |
| `runtime/boot.js` | Starts the game or individual minigames, drives the audio-slaved frame loop, handles `PAUSE`/`RESUME`, and implements YAML save/load serialization |
| `runtime/shell.html` | Minimal shell template used by harnesses |
| `runtime/engine/assets.js` | Virtual AmigaDOS filesystem (`E.assets`): volume assigns (`Desert1:`–`Desert3:`, `DES4:`, `DSAVE:`), NewDos archive directory parsing, and store-mode guards |
| `runtime/engine/audio.js` | Main-thread Paula/Sonix audio interface (`E.audio`): 2 MB sound heap allocator, command queue, and AudioWorklet bridge |
| `runtime/engine/audio-worklet.js` | `AudioWorkletProcessor` implementing 4-channel Amiga Paula sample playback, A500 low-pass/LED filters, and Sonix tempo ticks |
| `runtime/engine/sonix-core.js` | Port of the Sonix 2.0b "tiny" music driver (sequencer, RFF instruments, and synth voices) |
| `runtime/engine/clock.js` | PAL vertical-blank frame clock (`E.clock`) slaved to the Web Audio sample clock |
| `runtime/engine/gfx.js` | Amiga planar bitmap & blitter graphics primitives (`E.gfx`) |
| `runtime/engine/screen.js` | Palette, copper, dual-playfield, and 384×272 overscan canvas presentation (`E.screen`) |
| `runtime/engine/input.js` | Keyboard/joystick/mouse input handler (`E.input`) |
| `runtime/engine/topaz8.js` | Built-in Amiga Topaz 8×8 fallback bitmap font |

### `lib/`  -  Store Loaders & Media Decoders

| File | Purpose |
|---|---|
| `lib/errors.js` | Shared `FormatError` class |
| `lib/png.js` | Indexed 8-bit and 1-bit PNG decoder (preserves exact Amiga palette indices) |
| `lib/wav.js` | Mono 8-bit PCM WAV decoder (returns exact signed 8-bit Amiga samples without resampling) |
| `lib/store/index.js` | Browser store loader: fetches/decodes all assets and builds each kind into `E.store` |
| `lib/store/node.js` | Synchronous Node store loader used by `tools/verify.js` and tests |
| `lib/store/disk.js` | Builds `E.store.disk` (file listing, archive directories, and boot assigns) |
| `lib/store/fonts.js` | Builds `E.store.fonts` from `data/fonts.js` and 1-bit glyph strike PNGs |
| `lib/store/pictures.js` | Builds `E.store.pictures` from `data/pictures.js` and 8-bit indexed PNGs |
| `lib/store/move.js` | Builds `E.store.move` (MovE animation/scene scripts) |
| `lib/store/sounds.js` | Builds `E.store.sounds` (IFF 8SVX sound effects from WAVs) |
| `lib/store/music.js` | Builds `E.store.music` (Sonix `.tiny` scores, `.rff`/`.synth` instruments, and `.ss` samples from WAVs) |
| `lib/store/tilemaps.js` | Builds `E.store.tilemaps` (`.til` maps, screen layouts, and `obs.dat` collision obstacles) |
| `lib/store/desert.js` | Builds `E.store.desert` (`desert.dat` location/dialogue database) |
| `lib/store/phone.js` | Builds `E.store.phone` (`phone.dat` telephone conversations) |

### `os/`  -  Amiga/C Standard Library

| File | Purpose |
|---|---|
| `os/clib.js` | C standard library string/memory helpers (`strcpy`, `strcat`, `strcmp`, `strlen`, `sprintf`, etc.) operating on `{buf, off}` pointers |

### `src/`  -  Game Units (74 Modules)

Direct ES module translations of the original Amiga C and 68000 assembly source files:

- **Core & Loop**: `main.js`, `game.js`, `vars.js`, `clock.js`, `flags.js`, `wsave.js`, `ending.js`, `opening.js`, `sleep.js`, `rand.js`, `wrandom.js`
- **Locations, Dialogue & Story**: `dbload.js`, `locdata.js`, `locmenu.js`, `scene.js`, `script.js`, `people.js`, `phone.js`, `evidence.js`, `items.js`, `inhand.js`, `map.js`, `outcome.js`
- **Minigames**: `hosp.js` / `hospmap.js` / `hospvbi.js` (Hospital Escape), `car.js` (Chicken), `bigant.js` (Giant Ant Shootout & Nightmare), `fight.js` (Knife Fight), `fire.js` (Firefighting), `maze.js` / `nest.js` (Ant Nest Maze), `wgamer.js` / `wio.js` / `wterrain.js` / `ants.js` / `dude.js` / `plane.js` / `jets.js` / `explode.js` (Overhead War Game & Biplane Flight)
- **Graphics, Animation & Compression**: `anims.js`, `blitter.js`, `listmask.js`, `loadsmas.js`, `lz.js`, `mblit.js`, `movefile.js`, `mvdisplay.js`, `objects.js`, `palette.js`, `picload.js`, `scrollmap.js`
- **Audio, Disk & Input**: `music.js`, `sfx.js`, `archive.js`, `diskreq.js`, `joy.js`, `joystick.js`

### `tools/`  -  Extraction, Verification & Bundling

| File | Purpose |
|---|---|
| `tools/extract.js` | Orchestrates all extractors in `tools/extract/`, writes `data/manifest.js`, and runs `tools/verify.js` |
| `tools/extract/<kind>.js` | Per-kind extractors (`disk`, `fonts`, `pictures`, `move`, `sounds`, `music`, `tilemaps`, `desert`, `phone`) |
| `tools/verify.js` | Runs all verifiers in `tools/verify/` to check extracted data against the raw disks via the headless oracle |
| `tools/verify/<kind>.js` | Per-kind byte-for-byte verifiers |
| `tools/bundle.js` | Packages `index.html`, all 122 JS modules, all 1,090 PNG/WAV assets, and the AudioWorklet into a single `game.html` |
| `tools/rawfiles.js` | Dumps raw disk files as base64 JSON to `.cache/files.json` for `npm test` |
| `tools/oracle.js` | Boots the game headless on raw disk files (no `E.store`) so extractors and verifiers can use the game's own decoders |
| `tools/emit.js`, `tools/png.js`, `tools/wav.js` | Writers for generated JS data modules, indexed/1-bit PNGs, and mono 8-bit WAVs |
| `tools/adf/*.js` | Amiga `.adf` reader, OFS filesystem parser, disk volume loader, and SHA-256 media verifier |

### `tests/`  -  Automated Test Suite

Unit, codec, store, audio (Sonix), and full playthrough tests (`tests/*.test.js` and `tests/play/`).

### Generated / Ignored Paths (Not in Git)

| Path | Purpose |
|---|---|
| `data/` | Extracted JS data modules (`manifest.js`, `disk.js`, `fonts.js`, `pictures.js`, `move.js`, `sounds.js`, `music.js`, `tilemaps.js`, `desert.js`, `phone.js`) |
| `assets/` | Flattened extracted PNGs (`assets/pictures/`, `assets/fonts/`) and WAVs (`assets/sounds/`, `assets/music/`) |
| `game.html` | Self-contained single-file HTML build generated by `npm run bundle` |
| `.cache/files.json` | Raw disk file cache generated by `npm run rawfiles` for `npm test` |
