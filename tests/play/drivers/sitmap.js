'use strict';
// tests/play/drivers/sitmap.js - the situation map (map.c SitMap):
// pathways.py "sitmap" -> ui.sitmap: no deployment, DONE.
// input: {decision: 'sitmap', choice: null}
async function sitmap(ctx, inp){
  if (inp.choice != null) throw new ctx.Skip('deployments are not driven');
  await ctx.next(['sitmap']);
  await ctx.player.sitmapDone();
}
module.exports = {family: 'sitmap', handles: {sitmap}};
