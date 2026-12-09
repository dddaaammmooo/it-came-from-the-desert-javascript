'use strict';
// tests/play/drivers/look.js - Main Street's look menu (locmenu LookMenu):
// pathways.py "look" -> ui.look: the label among the drawn items (the
// view being faced is not drawn), chosen with the stick.
// input: {decision: 'look', choice (0..3 a direction, 4 the map), label, taps}
async function look(ctx, inp){
  const p = ctx.player;
  await ctx.next(['look']);
  const r = await p.choose(inp.label != null ? inp.label : inp.choice, {kinds: ['look']});
  if (inp.taps !== undefined && Math.abs(inp.taps) !== r.steps)
    ctx.note(`look ${ctx.index}: ${r.steps} stick pushes, the oracle says ${inp.taps} taps`);
}
module.exports = {family: 'look', handles: {look}};
