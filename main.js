// main.js: the page's entry point. It loads the store (lib/store/index.js: every data module and asset that
// npm run extract wrote), puts it on E.store, waits for a click or key (sound may only start after one), then starts
// the game through runtime/boot.js. The canvas is scaled to the largest whole number of device pixels per Amiga
// pixel that fits the window.
import "./runtime/all.js";
import { E } from "./runtime/core.js";
import { BOOT } from "./runtime/boot.js";
import { loadStore } from "./lib/store/index.js";

const stage = document.getElementById("screen");
const canvas = document.getElementById("cv");
const cover = document.querySelector(".cover");
const status = document.getElementById("status");
const substatus = document.getElementById("substatus");

/** Show an error that stops the page. */
function fail(message) {
  const el = document.getElementById("fatal");
  el.hidden = false;
  el.textContent = message;
}

/** Integer scaling: each Amiga pixel becomes exactly k x k device pixels, k as large as fits. */
function watchScale() {
  let last = "";
  const fit = () => {
    const dpr = window.devicePixelRatio || 1;
    const k = Math.max(1, Math.floor(Math.min(stage.clientWidth * dpr / canvas.width, stage.clientHeight * dpr / canvas.height)));
    const key = `${canvas.width}x${canvas.height}@${k}/${dpr}`;
    if (key === last) return;
    last = key;
    const ch = `${canvas.height * k / dpr}px`;
    canvas.style.width = `${canvas.width * k / dpr}px`;
    canvas.style.height = ch;
    const gw = `${320 * k / dpr}px`, gh = `${200 * k / dpr}px`;
    stage.style.setProperty("--canvas-h", ch);
    stage.style.setProperty("--game-h", gh);
    if (cover) {
      cover.style.width = gw;
      cover.style.height = gh;
    }
  };
  new ResizeObserver(fit).observe(stage);
  // the game can change the display size, and the screen's density can change
  (function watch() { fit(); requestAnimationFrame(watch); })();
}

/** Format a save slot label for the 5-slot picker. */
function slotLabel(slot, meta) {
  if (!meta) return `SLOT ${slot}: EMPTY`;
  const h = meta.hour % 12 || 12;
  const ap = meta.hour >= 12 ? "PM" : "AM";
  return `SLOT ${slot}: JUNE ${meta.day} ${h}${ap}`;
}

/** Open the 5-slot Save or Load modal; calls onPick(slot) or closes on cancel. */
function openSlotModal(action, onPick) {
  const modal = document.getElementById("slot-modal");
  const title = document.getElementById("slot-title");
  const list = document.getElementById("slot-list");
  const cancel = document.getElementById("slot-cancel");
  title.textContent = action === "save" ? "SAVE TO SLOT" : "LOAD FROM SLOT";
  list.innerHTML = "";
  for (const { slot, meta } of BOOT.saves.list()) {
    const btn = document.createElement("button");
    btn.textContent = slotLabel(slot, meta);
    if (action === "load" && !meta) btn.disabled = true;
    btn.addEventListener("click", () => {
      modal.hidden = true;
      onPick(slot);
    });
    list.appendChild(btn);
  }
  const close = () => { modal.hidden = true; stage.focus({ preventScroll: true }); };
  cancel.onclick = close;
  modal.hidden = false;
}

/** Wait for a menu choice (mouse or Arrow keys + Space/Enter), then start. */
function gate() {
  let started = false;
  const menu = document.getElementById("menu");
  const loadItem = document.getElementById("menu-load");
  const gameBar = document.getElementById("game-bar");
  const btnPause = document.getElementById("btn-pause");
  const btnSave = document.getElementById("btn-save");
  const btnLoad = document.getElementById("btn-load");

  const refreshLoadState = () => {
    const any = BOOT.saves.hasAny();
    loadItem.classList.toggle("disabled", !any);
    btnLoad.disabled = !any;
  };
  refreshLoadState();

  const enabledItems = () => [...menu.querySelectorAll(".menu-item:not(.disabled)")];
  let idx = 0;
  const select = (n) => {
    const items = enabledItems();
    items.forEach((el) => el.classList.remove("active"));
    idx = (n + items.length) % items.length;
    items[idx].classList.add("active");
  };
  const pickSaveFile = (onLoaded) => {
    const input = document.getElementById("save-upload");
    input.value = "";
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const entry = BOOT.saves.parseSaveText(await file.text());
        if (entry && (entry.state || entry.data)) onLoaded(entry);
      } catch (e) { console.error("invalid save file", e); }
    };
    input.click();
  };
  const begin = async (mode) => {
    if (started) return;
    if (mode === "load") {
      if (BOOT.saves.isFileMode()) {
        pickSaveFile((entry) => {
          BOOT.saves.pendingEntry = entry;
          begin("load:file");
        });
        return;
      }
      if (!BOOT.saves.hasAny()) return;
      openSlotModal("load", (slot) => begin(`load:${slot}`));
      return;
    }
    started = true;
    stage.classList.remove("waiting");
    document.getElementById("panel").hidden = true;
    if (mode === "full" || mode.startsWith("load:")) {
      refreshLoadState();
      gameBar.hidden = false;
    }
    stage.focus({ preventScroll: true });
    if (E.input) E.input.scheme = "original";
    await BOOT.start(canvas, mode);
  };

  btnPause.addEventListener("click", (e) => {
    e.stopPropagation();
    const p = BOOT.togglePause();
    btnPause.textContent = p ? "RESUME GAME" : "PAUSE GAME";
    stage.focus({ preventScroll: true });
  });
  btnSave.addEventListener("click", (e) => {
    e.stopPropagation();
    if (BOOT.saves.isFileMode()) {
      const ok = BOOT.saves.downloadFile();
      btnSave.textContent = ok ? "SAVED" : "SAVE ERR";
      setTimeout(() => { btnSave.textContent = "SAVE GAME"; }, 1500);
      stage.focus({ preventScroll: true });
      return;
    }
    openSlotModal("save", (slot) => {
      const ok = BOOT.saves.save(slot);
      refreshLoadState();
      btnSave.textContent = ok ? `SAVED ${slot}` : "SAVE ERR";
      setTimeout(() => { btnSave.textContent = "SAVE"; }, 1500);
      stage.focus({ preventScroll: true });
    });
  });
  btnLoad.addEventListener("click", (e) => {
    e.stopPropagation();
    if (BOOT.saves.isFileMode()) {
      pickSaveFile((entry) => {
        BOOT.saves.kvSet("icftd.autoload.file", JSON.stringify(entry));
        location.reload();
      });
      return;
    }
    openSlotModal("load", (slot) => {
      BOOT.saves.kvSet("icftd.autoload", String(slot));
      location.reload();
    });
  });

  menu.addEventListener("pointermove", (e) => {
    const item = e.target.closest(".menu-item:not(.disabled)");
    if (item) select(enabledItems().indexOf(item));
  });
  menu.addEventListener("click", (e) => {
    const item = e.target.closest(".menu-item:not(.disabled)");
    if (item) begin(item.dataset.mode);
  });
  document.addEventListener("keydown", (e) => {
    if (started || !document.getElementById("slot-modal").hidden) return;
    if (e.code === "ArrowUp") { e.preventDefault(); select(idx - 1); }
    else if (e.code === "ArrowDown") { e.preventDefault(); select(idx + 1); }
    else if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); begin(enabledItems()[idx].dataset.mode); }
  });
  // any later click puts the focus back on the game, so keys reach it
  document.addEventListener("pointerdown", (e) => {
    if (started && !e.target.closest("#game-bar") && !e.target.closest("#slot-modal")) {
      stage.focus({ preventScroll: true });
    }
  });

  // If reloaded from in-game LOAD button, jump straight into that slot or uploaded file
  const autoFile = BOOT.saves.kvGet("icftd.autoload.file");
  if (autoFile) {
    BOOT.saves.kvDel("icftd.autoload.file");
    try { BOOT.saves.pendingEntry = JSON.parse(autoFile); begin("load:file"); } catch {}
    return;
  }
  const autoSlot = BOOT.saves.kvGet("icftd.autoload");
  if (autoSlot) {
    BOOT.saves.kvDel("icftd.autoload");
    begin(`load:${autoSlot}`);
  }
}

watchScale();
try {
  E.store = await loadStore({
    onProgress(done, total) {
      status.textContent = "LOADING";
      substatus.textContent = `${Math.round(100 * done / total)}%`;
    },
  });
  status.hidden = true;
  substatus.hidden = true;
  if (cover) cover.hidden = false;
  document.getElementById("menu").hidden = false;
  gate();
} catch (e) {
  console.error(e);
  status.textContent = "The game data is missing or incomplete.";
  fail(`${e && e.message || e}\n\nRun  npm run extract  in this folder (it reads your three disk images), then reload.`);
}
