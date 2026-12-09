'use strict';
// tests/play/drivers/game.js - action games, forced as tests/emu/games.py
// force_game did (Player.forceOutcome; the program points and the
// globals are in tests/play/play.js GAMES). The runner hands the whole run
// of games that follow each other without the shell in between
// (ctx.gameRun: a killed giant ant and its battle, a battle into the nest
// and its maze, a flight and its second half) to one call; the inputs it
// used are skipped.
// input: {decision: 'game', game, outcome}
async function game(ctx, inp){
  const run = ctx.gameRun || [{game: inp.game, outcome: String(inp.outcome), next: null}];
  const [first, ...then] = run;
  await ctx.player.forceOutcome(first.game, first.outcome, {next: first.next, then});
}
module.exports = {family: 'game', handles: {game}};
