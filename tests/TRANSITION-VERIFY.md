# Transition lifecycle — manual verification

These steps exercise the unified transition lifecycle in `src/player.js` from the
browser console. Every scenario must end in the same "settled" state:

| Deck | Gain | Rate | EQ low/mid/high | Audio |
|------|------|------|-----------------|-------|
| active | `1` | `1` (glides back over ≤12 s if beatmatched) | `0 / 0 / 0` | playing |
| idle | `0` | `1` | `0 / 0 / 0` | paused |

`window.__autoDj.debugSnapshot()` prints exactly these fields for both decks:

```js
window.__autoDj.debugSnapshot()
// [
//   { deck: "A", active: true,  paused: false, gain: 1, rate: 1, playbackRate: 1,
//     gliding: false, eq: { low: 0, mid: 0, high: 0 } },
//   { deck: "B", active: false, paused: true,  gain: 0, rate: 1, playbackRate: 1,
//     gliding: false, eq: { low: 0, mid: 0, high: 0 } }
// ]
```

Automated equivalents run headless under Node:

```bash
npm test          # node --test tests/transition.test.mjs
```

The test harness swaps in `tests/fake-audio.mjs` (fake Web Audio + a virtual
clock), so the whole state machine runs in milliseconds without a browser.

## 1. Automatic transition taken over by the hardware crossfader

1. Import ≥3 tracks, press **Start**. Wait until a mix starts (log shows `Mix: …`).
2. While the crossfade is running, move the MIDI crossfader.

Expected:
- Log prints `Mix manuale in presa: <A> -> <B>`.
- The incoming deck does **not** jump back to silence — its gain resumes from
  where the automatic fade had reached (`debugSnapshot()` shows the idle→active
  deck's `gain` between 0 and 1, not 0).
- Push the fader to the far end; the mix finalizes and the state matches the table.

Watch it: `window.__autoDj.debugSnapshot()` before and after the takeover — the
incoming deck's `gain` should stay at its mid-fade value, not reset.

## 2. Skip while a transition is running

1. Start playback and let a mix begin.
2. Press **Skip mix** (`#skipBtn`) mid-transition.

Expected:
- The current fade is cancelled (old `transition` token gone) and a fresh
  `skip` transition starts. Because the aborted mix had already committed its
  incoming track (removing it from the queue), the skip advances to the new next
  track; if the mix had not committed yet, the same incoming track is reused.
- `debugSnapshot()` never shows both decks audible at gain > 0 once the fade has
  finished; the superseded fade's timer must never switch decks later.

Watch it: call `window.__autoDj.transition` right after the skip — it is a new
object with `source: "skip"` and a higher `token` than before.

## 3. No next track

Two variants:

a. **Skip with an empty queue.** Let the last track play with nothing queued,
   press **Skip mix**. Expected: log `Nessun prossimo brano disponibile…`, no
   transition starts, `debugSnapshot()` keeps exactly one deck audible at gain 1.

b. **Track ends with nothing queued.** Let the active track run out. Expected:
   the deck is paused and reset (rate 1, EQ 0), `currentTrack` becomes `null`, and
   the "now playing" header clears — no leftover glide timer or scheduled EQ.

Watch it: `window.__autoDj.transition === null`, `window.__autoDj.transitionTimer === null`,
and `debugSnapshot()` shows the idle deck `paused: true, gain: 0`.

## Reading a live crossfade

While a mix is running, `window.__autoDj.transition` is an object:

```js
{
  token: 7, source: "auto",   // "auto" | "manual" | "skip"
  fromIndex: 0, toIndex: 1,
  startTime: 12.4, duration: 8, armed: true,
  curve: "power", startGain: 1,
  nextTrack: { id, name, … }
}
```

- `token` increases on every new transition; a callback whose token is no
  longer `player.transition.token` is stale and is ignored.
- `source` tells you who owns the fade; a MIDI takeover flips it to `"manual"`.
- `armed` is false while the incoming deck is still loading, true once its
  curves are scheduled and a manual takeover is meaningful.
