// Graphics settings popover UI: preset switcher (full / low) + per-feature toggles.
import "./quality.css";
import { activeOption, detectPreset, QUALITY_PRESETS, QUALITY_ROWS } from "./quality.js";

const ROWS = QUALITY_ROWS;

export function createQualityPanel({ button, getQuality, onPreset, onChange }) {
  const panel = document.createElement("div");
  panel.id = "quality-panel";
  panel.className = "glass";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "graphics settings");

  const header = document.createElement("header");
  const title = Object.assign(document.createElement("b"), { textContent: "graphics" });
  const badge = Object.assign(document.createElement("span"), { className: "badge", textContent: "full" });
  const close = Object.assign(document.createElement("button"), {
    type: "button",
    className: "q-close",
    textContent: "×",
    title: "close",
  });
  close.setAttribute("aria-label", "close graphics settings");
  header.append(title, badge, close);

  const presets = document.createElement("div");
  presets.className = "presets";
  const presetBtns = {};
  for (const [mode, text] of [["full", "full"], ["low", "low (L)"]]) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: "q-btn", textContent: text });
    b.dataset.mode = mode;
    b.addEventListener("click", (e) => {
      onPreset(mode);
      e.currentTarget.blur();
    });
    presetBtns[mode] = b;
    presets.append(b);
  }

  const rowsEl = document.createElement("div");
  rowsEl.className = "rows";
  const optionBtns = new Map();

  for (const row of ROWS) {
    const line = document.createElement("div");
    line.className = "row";
    line.title = row.title;
    line.dataset.key = row.key;
    const label = Object.assign(document.createElement("span"), { textContent: row.label });
    const seg = document.createElement("div");
    seg.className = "seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", row.label);
    const list = [];
    for (const opt of row.options) {
      const b = Object.assign(document.createElement("button"), {
        type: "button",
        className: "q-btn",
        textContent: opt.text,
      });
      b.dataset.value = JSON.stringify(opt.value);
      b.addEventListener("click", (e) => {
        onChange({ [row.key]: opt.value });
        e.currentTarget.blur();
      });
      list.push({ btn: b, value: opt.value });
      seg.append(b);
    }
    optionBtns.set(row.key, list);
    line.append(label, seg);
    rowsEl.append(line);
  }

  panel.append(header, presets, rowsEl);
  document.body.append(panel);

  const placeEl = document.querySelector("#place");
  function placePanel() {
    if (!placeEl) return;
    const rect = placeEl.getBoundingClientRect();
    panel.style.setProperty("--quality-top", `${Math.round(rect.bottom + 10)}px`);
  }
  placePanel();
  if (placeEl && typeof ResizeObserver === "function") new ResizeObserver(placePanel).observe(placeEl);
  addEventListener("resize", placePanel);

  function sync() {
    const q = getQuality();
    const preset = detectPreset(q);
    panel.dataset.preset = preset;
    badge.textContent = preset;
    badge.classList.toggle("low", preset !== "full");
    for (const mode of Object.keys(QUALITY_PRESETS)) {
      const active = preset === mode;
      presetBtns[mode].classList.toggle("on", active);
      presetBtns[mode].setAttribute("aria-pressed", String(active));
    }
    for (const [key, list] of optionBtns) {
      for (const item of list) {
        const active = activeOption(q, key, item.value);
        item.btn.classList.toggle("on", active);
        item.btn.setAttribute("aria-pressed", String(active));
      }
    }
    button.classList.toggle("on", preset !== "full");
    button.setAttribute("aria-expanded", String(!panel.hidden));
  }

  function setOpen(open) {
    panel.hidden = !open;
    if (open) {
      placePanel();
      const hint = document.querySelector("#hint");
      if (hint && !hint.hidden) {
        hint.classList.remove("fade");
        hint.hidden = true;
        document.querySelector("#help")?.classList.remove("on");
      }
    }
    sync();
  }

  button.addEventListener("click", (e) => {
    setOpen(panel.hidden);
    e.currentTarget.blur();
  });
  close.addEventListener("click", (e) => {
    setOpen(false);
    e.currentTarget.blur();
  });
  document.querySelector("#help")?.addEventListener("click", () => {
    if (!panel.hidden) setOpen(false);
  });

  addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !button.contains(e.target)) setOpen(false);
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) setOpen(false);
  });

  sync();
  return { sync, setOpen, isOpen: () => !panel.hidden };
}
