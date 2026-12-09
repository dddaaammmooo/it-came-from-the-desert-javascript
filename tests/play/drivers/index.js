'use strict';
// tests/play/drivers/index.js - the driver plug-in contract of the pathway
// runner (tests/play/pathways.js).
//
// A driver is a file tests/play/drivers/<family>.js:
//
//   module.exports = {
//     family: 'menu',
//     handles: {
//       // decision kind (pathways.json inputs[k].decision) -> handler;
//       // action games register 'game:<name>' (or 'game' for all of them)
//       menu: async (ctx, input) => { ... },
//     },
//     // optional: why a pathway's input cannot be driven (it is skipped)
//     skip: input => null | 'reason',
//   };
//
// A handler performs ONE input of the pathway through ctx.player (the
// play API, tests/play/play.js): it waits for the input's screen (ctx.next
// presses through the text on the way and takes the route's map trips),
// makes the choice with the stick and fire, and returns once the game has
// taken it. It does not wait for what follows unless it needs to (the next
// input's handler does that) - and never when ctx.gameNext is set: an
// action game follows, and its outcome must be forced from its start.
// A handler throws ctx.Fail(msg) when the game does not show what the
// input expects (that is a finding), ctx.Skip(msg) when it cannot drive
// the input; any other error is a harness error.
//
// ctx:
//   player       the Player (screen(), choose(), travel(), dial(), ...)
//   pathway      the pathway (pathways.json entry); inputs, index (k)
//   route        the remaining map trips (mutable; ctx.next takes them)
//   gameNext     the next input is an action game: do not wait after the
//                choice
//   next(kinds)  press through text to a screen of kinds; a town map on
//                the way takes the next route trip (pathways.py
//                Run.next_screen); returns the screen
//   trip(loc)    the map trip to loc (pathways.py Run.trip); 'save' = the
//                save sign
//   note(msg)    a finding that is not a failure (e.g. a menu needed a
//                different number of stick pushes than the oracle's taps)
//   log(msg)     the run's log
//   Fail, Skip   error classes
//   gameRun      for 'game' inputs: [{game, outcome, next}] - the games
//                that play without the shell in between from this input
//                on (games.py game_run); the runner skips the inputs a
//                run used
const fs = require('fs'), path = require('path');

function load(dir = __dirname){
  const handlers = {}, skips = [], families = [];
  for (const f of fs.readdirSync(dir).sort()){
    if (!f.endsWith('.js') || f === 'index.js') continue;
    const d = require(path.join(dir, f));
    families.push(d.family || f.replace(/\.js$/, ''));
    for (const [k, fn] of Object.entries(d.handles || {})){
      if (handlers[k]) throw new Error(`decision ${k} is handled by two drivers (${f})`);
      handlers[k] = fn;
    }
    if (d.skip) skips.push(d.skip);
  }
  const handler = inp => inp.decision === 'game'
    ? handlers['game:' + inp.game] || handlers.game : handlers[inp.decision];
  const skipReason = inp => {
    if (!handler(inp)) return `input kind ${inp.decision}${inp.decision === 'game' ? ' ' + inp.game : ''} not driven`;
    for (const s of skips){ const r = s(inp); if (r) return r; }
    return null;
  };
  return {handlers, handler, skipReason, families};
}

module.exports = {load};
