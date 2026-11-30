// Graphics settings popover UI: preset switcher (full / low) + per-feature toggles.
import "./quality.css";
import { detectPreset, QUALITY_PRESETS } from "./quality.js";

const ROWS = [
  {
    key: "shadows",
    label: "shadows",
    title: "dynamic moon, sun and lamp shadows",
    options: [
      { value: true, text: "on" },
      { value: false, text: "off" },
    ],
  },
  {
    key: "lights",
    label: "lighting fx",
    title: "lamp halos, candle light and wet-ground shine",
    options: [
      { value: true, text: "on" },
      { value: false, text: "off" },
    ],
  },
  {
    key: "rain",
    label: "rain drops",
    title: "number of rain streaks and splashes",
    options: [
      { value: 1, text: "full" },
      { value: 0.35, text: "light" },
    ],
  },
  {
    key: "ambient",
    label: "ambient fx",
    title: "fireflies, candle flicker, water motion and owl flight",
    options: [
      { value: true, text: "on" },
      { value: false, text: "off" },
    ],
  },
  {
    key: "renderScale",
    label: "resolution",
    title: "render scale (75% is lighter on the GPU)",
    options: [
      { value: 1, text: "100%" },
      { value: 0.75, text: "75%" },
    ],
  },
  {
    key: "fpsCap",
    label: "fps limit",
    title: "cap frame rate to save battery and GPU",
    options: [
      { value: "off", text: "off" },
      { value: "mobile", text: "phones" },
      { value: "30", text: "30" },
    ],
  },
];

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
    badge.textContent = preset;
    badge.classList.toggle("low", preset !== "full");
    for (const mode of Object.keys(QUALITY_PRESETS)) {
      const active = preset === mode;
      presetBtns[mode].classList.toggle("on", active);
      presetBtns[mode].setAttribute("aria-pressed", String(active));
    }
    for (const [key, list] of optionBtns) {
      for (const item of list) {
        const active = q[key] === item.value;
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
