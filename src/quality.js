// Graphics quality settings: "full" (the game as it always looked), "low" (for weaker
// computers and phones), or any custom mix chosen in the settings panel.
// Pure data and helpers with no DOM or three.js in them, so the tests can import them.
// Only for you and remembered in the browser; nothing goes to the server.

export const QUALITY_MODES = ["full", "low"];
export const FPS_CAPS = ["off", "mobile", "30"];

export const QUALITY_PRESETS = Object.freeze({
  full: Object.freeze({
    shadows: true, // real-time moon (sun) and lamp shadows
    lights: true, // lamp halos, candle light and wet-ground specular shine
    rain: 1, // share of rain drops and splashes drawn
    ambient: true, // fireflies, candle flicker, water motion, waterfalls and owl flight
    renderScale: 1, // canvas pixels per CSS pixel
    fpsCap: "off", // "off" | "mobile" (30 fps on touch devices) | "30"
  }),
  low: Object.freeze({
    shadows: false,
    lights: false,
    rain: 0.35,
    ambient: false,
    renderScale: 0.75, // ~44% fewer pixels to fill; the pixel art hides the softer edges
    fpsCap: "30",
  }),
});

export const QUALITY_KEY = "quality";

// The settings panel's rows, kept here (not in the UI) so the options can be checked against the
// presets and the tests can read them. Each option's value is exactly what the setting stores.
export const QUALITY_ROWS = Object.freeze(
  [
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
  ].map((row) => Object.freeze({ ...row, options: Object.freeze(row.options.map((o) => Object.freeze({ ...o }))) })),
);

export const isQualityMode = (mode) => QUALITY_MODES.includes(mode);

export const qualityPreset = (mode) => QUALITY_PRESETS[isQualityMode(mode) ? mode : "full"];

export function normalizeQuality(raw) {
  if (typeof raw === "string") return { ...qualityPreset(raw) };
  if (!raw || typeof raw !== "object") return { ...QUALITY_PRESETS.full };
  const base = QUALITY_PRESETS.full;
  return {
    shadows: typeof raw.shadows === "boolean" ? raw.shadows : base.shadows,
    lights: typeof raw.lights === "boolean" ? raw.lights : base.lights,
    rain: raw.rain === 0.35 || raw.rain === 1 ? raw.rain : base.rain,
    ambient: typeof raw.ambient === "boolean" ? raw.ambient : base.ambient,
    renderScale: raw.renderScale === 0.75 || raw.renderScale === 1 ? raw.renderScale : base.renderScale,
    fpsCap: FPS_CAPS.includes(raw.fpsCap) ? raw.fpsCap : base.fpsCap,
  };
}

export function detectPreset(settings) {
  const s = normalizeQuality(settings);
  for (const mode of QUALITY_MODES) {
    const p = QUALITY_PRESETS[mode];
    if (Object.keys(p).every((k) => s[k] === p[k])) return mode;
  }
  return "custom";
}

// True when every setting is exactly the "low" preset (what the L key leaves behind). Custom
// mixes that happen to be light are not the preset, so the toggle keeps meaning "full vs low".
export function isLowPreset(settings) {
  const s = normalizeQuality(settings);
  const low = QUALITY_PRESETS.low;
  return Object.keys(low).every((k) => s[k] === low[k]);
}

// Which option of a row is the effective one. The panel highlights a button from this, so what
// is lit always matches the value that is actually applied (including a hand-picked custom mix).
export function activeOption(settings, key, value) {
  return normalizeQuality(settings)[key] === value;
}

// The saved choice, or "full": nobody's game changes until they ask for it.
export function loadQuality(storage) {
  try {
    const saved = storage?.getItem(QUALITY_KEY);
    if (!saved) return { ...QUALITY_PRESETS.full };
    if (isQualityMode(saved)) return { ...QUALITY_PRESETS[saved] };
    return normalizeQuality(JSON.parse(saved));
  } catch {
    return { ...QUALITY_PRESETS.full };
  }
}

export function saveQuality(storage, settings) {
  try {
    const s = normalizeQuality(settings);
    const preset = detectPreset(s);
    storage?.setItem(QUALITY_KEY, preset === "custom" ? JSON.stringify(s) : preset);
  } catch {}
}

export function effectiveFps(fpsCap, isMobile) {
  if (fpsCap === "30") return 30;
  if (fpsCap === "mobile") return isMobile ? 30 : 0;
  return 0;
}

// How many of `total` particles to draw: at least one while there are any.
export const scaledCount = (total, share) => (total > 0 ? Math.max(1, Math.min(total, Math.round(total * share))) : 0);

// Frame limiter on a fixed schedule: a 144 Hz screen capped at 30 gets 30, not every 5th frame (28.8).
// Returns the next `due` time, or null when this frame should be skipped.
export function nextFrameDue(now, due, fps) {
  if (!(fps > 0)) return now;
  const step = 1000 / fps;
  if (now + 1 < due) return null; // 1 ms of slack for requestAnimationFrame jitter
  // behind by more than a frame (hidden tab, a long task): start the schedule again from now
  return now - due > step ? now + step : due + step;
}
