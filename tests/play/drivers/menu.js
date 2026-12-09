'use strict';
// tests/play/drivers/menu.js - the reference driver: menu choices (a
// scene's menu, Home Base's door menu, Dr Wells' menu, the home menu).
// Port of tests/emu pathways.py Run.do_input ("menu", "door", "wells",
// "homemenu") with recipes.choose and ui.hidden_choice.
//
// input: {decision, choice (DoMenu's raw index), position (the drawn
// position), label, shown (the drawn items), taps / initial (the oracle's
// stick taps from the initial selection), hidden}
const {norm, describe} = require('../play.js');

const DOWN = 2, UP = 1;

async function menu(ctx, inp){
  const p = ctx.player;
  const shown = (inp.shown || []).map(norm);
  const s = await ctx.next(['menu', 'wells']);
  // the port has no OCR: a menu is never a misread message, so any other
  // list of items is the game showing something else
  if (shown.length && JSON.stringify(s.items.map(norm)) !== JSON.stringify(shown))
    throw new ctx.Fail(`menu ${ctx.index} shows ${JSON.stringify(s.items)}, expected ${JSON.stringify(inp.shown)}`);
  if (inp.hidden) return hidden(ctx, inp, s);
  if (inp.position == null) throw new ctx.Skip('menu input without a position');
  const r = await p.choose(inp.position);
  // the oracle's "how": taps of the stick from the initial selection
  if (inp.taps !== undefined && Math.abs(inp.taps) !== r.steps)
    ctx.note(`menu ${ctx.index}: ${r.steps} stick pushes, the oracle says ${inp.taps} taps`);
  if (inp.choice !== undefined && p.G.menu_choice !== inp.choice)
    ctx.note(`menu ${ctx.index}: menu_choice ${p.G.menu_choice}, the oracle's choice ${inp.choice}`);
}

// ui.hidden_choice: a choice the oracle marks hidden (an empty text, or a
// '^' condition that fails): DoMenu draws nothing for it and its stick
// skips it, yet the selection can rest on it.
//  - taps > 0: past the last drawn item DoMenu clamps after skipping the
//    empty slots: push the stick that way until the declared selection is
//    the choice and no drawn item is lit, then fire;
//  - taps 0, choice 0: hold the stick up from the menu's first pass: sel
//    0 -> -1 (empty[-1] is outside the list: not skipped) -> clamped to 0,
//    so the hidden slot 0 stays selected while up is held; fire with up
//    still held, let go of fire, then of up.
async function hidden(ctx, inp, s){
  const p = ctx.player, G = p.G;
  const taps = inp.taps || 0;
  if (taps){
    let ok = false;
    p.steer = (mode, d) => {
      if (mode !== 'menu') return;
      if (d.sel === inp.choice){ p.inject({dirs: 0}); ok = true; }
      else p.inject({dirs: taps > 0 ? DOWN : UP});
    };
    try {
      for (let n = 0; !ok; n++){
        if (n > 2000) throw new ctx.Fail(`hidden choice ${inp.choice} not reached (sel ${p.lastMenu.data.sel})`);
        await p.step(1);
      }
    } finally { p.steer = null; p.inject({dirs: 0}); }
    const m = await p.waitFor(['menu', 'wells']);
    if (m.pens.includes(8) && m.data.sel !== inp.choice)
      throw new ctx.Fail(`a drawn item is lit (${describe(m)}), not the hidden choice`);
    await p.press();
  } else {
    if (inp.choice !== 0) throw new ctx.Skip(`hidden choice ${inp.choice} with no taps`);
    p.inject({dirs: UP});
    // up for at least two passes of the menu, then fire with up still held
    const seq = p.seq;
    for (let n = 0; n < 200 && p.seq < seq + 2; n++) await p.step(1);
    try { await p.press(); } finally { p.inject({dirs: 0}); }
    await p.step(1);
  }
  if (G.menu_choice !== inp.choice)
    throw new ctx.Fail(`menu_choice ${G.menu_choice}, not ${inp.choice}`);
  ctx.log(`hidden choice ${inp.choice} taken`);
}

module.exports = {
  family: 'menu',
  handles: {menu, door: menu, wells: menu, homemenu: menu},
};
