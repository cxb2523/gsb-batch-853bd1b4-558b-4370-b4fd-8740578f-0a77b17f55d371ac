import { test } from "node:test";
import assert from "node:assert/strict";
import { EMOTES, emoteIndex, EMOTE_MS, EMOTE_EVERY_MS } from "../src/emote-list.js";

test("there are six emotes, one per number key, with unique ids", () => {
  assert.equal(EMOTES.length, 6);
  assert.equal(new Set(EMOTES.map((e) => e.id)).size, EMOTES.length);
  for (const e of EMOTES) assert.ok(e.label && typeof e.label === "string");
});

test("every picture is a rectangle drawn only with its own colours", () => {
  for (const { id, rows, colors } of EMOTES) {
    assert.ok(rows.length > 0 && rows.length <= 12, id);
    const w = rows[0].length;
    assert.ok(w > 0 && w <= 12, id);
    for (const row of rows) {
      assert.equal(row.length, w, `${id}: every row as wide as the first`);
      for (const k of row) assert.ok(k === "." || k in colors, `${id}: "${k}" has a colour`);
    }
    for (const c of Object.values(colors)) assert.match(c, /^#[0-9a-f]{6}$/i, id);
  }
});

test("emoteIndex: only the emotes' numbers pass", () => {
  EMOTES.forEach((_, i) => assert.equal(emoteIndex(i), i));
  for (const bad of [-1, EMOTES.length, 1.5, "1", null, undefined, NaN, Infinity, {}, [0], true])
    assert.equal(emoteIndex(bad), -1, String(bad));
});

test("the wait between emotes is shorter than one stays up", () => {
  assert.ok(EMOTE_EVERY_MS > 0 && EMOTE_EVERY_MS < EMOTE_MS);
});
