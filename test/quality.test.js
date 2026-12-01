import { test } from "node:test";
import assert from "node:assert/strict";
import {
  QUALITY_MODES,
  QUALITY_PRESETS,
  QUALITY_ROWS,
  activeOption,
  detectPreset,
  effectiveFps,
  isLowPreset,
  isQualityMode,
  loadQuality,
  nextFrameDue,
  normalizeQuality,
  qualityPreset,
  saveQuality,
  scaledCount,
} from "../src/quality.js";

const memory = (init = {}) => {
  const data = { ...init };
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => (data[k] = String(v)), data };
};

test("two presets; full keeps the game as it was, low is lighter on every setting", () => {
  assert.deepEqual(QUALITY_MODES, ["full", "low"]);
  const { full, low } = QUALITY_PRESETS;
  assert.deepEqual(full, {
    shadows: true,
    lights: true,
    rain: 1,
    ambient: true,
    renderScale: 1,
    fpsCap: "off",
  });
  assert.equal(low.shadows, false);
  assert.equal(low.lights, false);
  assert.equal(low.ambient, false);
  assert.ok(low.renderScale > 0.5 && low.renderScale < 1);
  assert.ok(low.rain > 0 && low.rain < 1);
  assert.equal(low.fpsCap, "30");
  assert.ok(Object.isFrozen(full) && Object.isFrozen(low));
});

test("unknown modes and invalid fields fall back safely to full defaults", () => {
  assert.equal(isQualityMode("low"), true);
  assert.equal(isQualityMode("ultra"), false);
  assert.equal(qualityPreset("ultra"), QUALITY_PRESETS.full);
  assert.equal(qualityPreset(undefined), QUALITY_PRESETS.full);

  assert.deepEqual(normalizeQuality({ shadows: false, rain: 99, renderScale: 4, fpsCap: "999" }), {
    ...QUALITY_PRESETS.full,
    shadows: false,
  });
  assert.equal(detectPreset(QUALITY_PRESETS.full), "full");
  assert.equal(detectPreset(QUALITY_PRESETS.low), "low");
  assert.equal(detectPreset({ ...QUALITY_PRESETS.full, shadows: false }), "custom");
});

test("isLowPreset is true only for the exact low preset, not for custom mixes", () => {
  assert.equal(isLowPreset(QUALITY_PRESETS.low), true);
  assert.equal(isLowPreset(QUALITY_PRESETS.full), false);
  assert.equal(isLowPreset({ ...QUALITY_PRESETS.low, rain: 1 }), false); // light but not the preset
  assert.equal(isLowPreset({ ...QUALITY_PRESETS.low, fpsCap: "mobile" }), false);
  assert.equal(isLowPreset({ ...QUALITY_PRESETS.full, shadows: false }), false);
  // canonicalizes first: garbage falls back to full, which is not low
  assert.equal(isLowPreset({ rain: 99, renderScale: 4 }), false);
});

test("activeOption lights the button whose value is the effective one, even for a hand-picked mix", () => {
  const custom = { ...QUALITY_PRESETS.full, shadows: false, fpsCap: "mobile" };
  assert.equal(activeOption(custom, "shadows", false), true);
  assert.equal(activeOption(custom, "shadows", true), false);
  assert.equal(activeOption(custom, "fpsCap", "mobile"), true);
  assert.equal(activeOption(custom, "fpsCap", "30"), false);
  assert.equal(activeOption(custom, "rain", 1), true);
  assert.equal(activeOption(QUALITY_PRESETS.low, "renderScale", 0.75), true);
  // invalid values in storage normalize to the full default before the comparison
  assert.equal(activeOption({ shadows: "nope" }, "shadows", true), true);
});

test("the panel rows agree with the presets: every key and every used value is offered", () => {
  // one row per setting, in the same keys
  assert.deepEqual(QUALITY_ROWS.map((r) => r.key).sort(), Object.keys(QUALITY_PRESETS.full).sort());
  for (const row of QUALITY_ROWS) {
    const offered = row.options.map((o) => o.value);
    for (const mode of QUALITY_MODES) {
      // every preset value is one the row can select, so the highlight can always land on it
      assert.ok(offered.includes(QUALITY_PRESETS[mode][row.key]), `${mode}.${row.key} = ${QUALITY_PRESETS[mode][row.key]}`);
    }
    // values are unique within a row (two buttons never mean the same thing)
    assert.equal(new Set(offered.map((v) => JSON.stringify(v))).size, offered.length, row.key);
  }
  assert.ok(Object.isFrozen(QUALITY_ROWS));
});

test("presets and custom mixes persist cleanly in storage", () => {
  assert.deepEqual(loadQuality(memory()), QUALITY_PRESETS.full);
  assert.deepEqual(loadQuality(memory({ quality: "garbage" })), QUALITY_PRESETS.full);
  assert.deepEqual(loadQuality(memory({ quality: "{not json" })), QUALITY_PRESETS.full);
  assert.deepEqual(loadQuality(null), QUALITY_PRESETS.full);

  const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(loadQuality(throwing), QUALITY_PRESETS.full);
  assert.doesNotThrow(() => saveQuality(throwing, QUALITY_PRESETS.low));

  const s = memory();
  saveQuality(s, QUALITY_PRESETS.low);
  assert.equal(s.data.quality, "low");
  assert.deepEqual(loadQuality(s), QUALITY_PRESETS.low);

  const custom = { ...QUALITY_PRESETS.full, shadows: false, fpsCap: "mobile" };
  saveQuality(s, custom);
  assert.deepEqual(loadQuality(s), custom);
});

test("fps cap supports off, mobile-only 30fps, and global 30fps", () => {
  assert.equal(effectiveFps("off", false), 0);
  assert.equal(effectiveFps("off", true), 0);
  assert.equal(effectiveFps("mobile", false), 0);
  assert.equal(effectiveFps("mobile", true), 30);
  assert.equal(effectiveFps("30", false), 30);
  assert.equal(effectiveFps("30", true), 30);
});

test("particle counts scale and never drop to zero while there are any", () => {
  assert.equal(scaledCount(1800, 1), 1800);
  assert.equal(scaledCount(1800, 0.35), 630);
  assert.equal(scaledCount(3, 0.01), 1);
  assert.equal(scaledCount(0, 0.5), 0);
  assert.equal(scaledCount(100, 2), 100);
});

test("frame limiter: no cap draws every frame, a cap keeps a steady schedule", () => {
  assert.equal(nextFrameDue(1000, 0, 0), 1000); // uncapped: always draw

  // a 144 Hz screen (~6.94 ms a frame) capped at 30 draws close to 30 a second
  let due = 0;
  let drawn = 0;
  for (let i = 0; i < 144; i++) {
    const next = nextFrameDue(i * (1000 / 144), due, 30);
    if (next !== null) (due = next), drawn++;
  }
  assert.ok(drawn >= 29 && drawn <= 31, `drew ${drawn}`);

  // back after a long pause: the schedule starts again instead of drawing a burst
  assert.equal(nextFrameDue(10_000, 1000, 30), 10_000 + 1000 / 30);
});
