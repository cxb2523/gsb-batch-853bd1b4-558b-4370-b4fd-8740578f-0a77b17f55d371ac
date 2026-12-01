// Transition-lifecycle tests for src/player.js.
//
// Runs in Node against a fake Web Audio environment (tests/fake-audio.mjs), so
// the full auto/manual/skip state machine executes without a browser. Covers the
// three regressions from the task:
//   1. an automatic transition taken over by the manual crossfader,
//   2. a skip while a transition is running,
//   3. no next track.
// Plus the invariant every path must reach: single audible deck, active deck at
// gain 1 / rate 1 / flat EQ, idle deck silent and paused, no glide timer left.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeEnvironment } from "./fake-audio.mjs";

const clock = installFakeEnvironment();
// The player imports globals at construction time, so install first.
const { AutoDjPlayer } = await import("../src/player.js");

const EPS = 1e-6;

function makeTrack(id, extra = {}) {
  return {
    id,
    name: `Track ${id}`,
    url: `blob:${id}`,
    status: "ready",
    analysis: {
      duration: 300,
      cueIn: 0,
      cueOut: 290,
      bpm: 124,
      energy: 0.5,
      bandEnergy: { low: 0.6, mid: 0.5, high: 0.4 },
      phraseAnchor: 0,
      phraseInterval: 60 / 124 * 16,
      ...extra
    }
  };
}

// Queue-based next-track provider mirroring main.js popNextTrack: peek returns
// the head without consuming, commitId consumes it. `firstId` is the track
// already on air (main.js pops it before calling start), so it is not queued.
function makeLibrary(ids, firstId = null) {
  const tracks = new Map(ids.map((id) => [id, makeTrack(id)]));
  const queue = ids.filter((id) => id !== firstId);
  const provider = (current, options = {}) => {
    if (options.commitId) {
      const track = tracks.get(options.commitId) ?? null;
      const at = queue.indexOf(options.commitId);
      if (at >= 0) queue.splice(at, 1);
      return track;
    }
    const head = queue.find((id) => id !== current?.id);
    return head ? tracks.get(head) : null;
  };
  provider.remaining = () => queue;
  return provider;
}

async function makePlayer(ids, firstId) {
  const player = new AutoDjPlayer({ onLog: () => {}, onNowPlaying: () => {} });
  player.setAutoCrossfade(false);
  player.crossfadeSeconds = 8;
  player.radioEditMode = false;
  await player.start(makeTrack(firstId), makeLibrary(ids, firstId), 8);
  return player;
}

// Assert the invariants that must hold after any completed/cancelled mix:
// exactly one audible deck at unity gain / flat EQ, the idle deck silent and
// paused, no stale timers.
function assertSettled(player, message) {
  const active = player.decks[player.activeDeckIndex];
  const idle = player.decks[player.activeDeckIndex === 0 ? 1 : 0];
  assert.ok(Math.abs(active.gain.gain.value - 1) < EPS, `${message}: active gain ${active.gain.gain.value}`);
  assert.ok(idle.gain.gain.value < EPS, `${message}: idle gain ${idle.gain.gain.value}`);
  assert.ok(idle.audio.paused, `${message}: idle deck still playing`);
  assert.ok(!idle.glideTimer, `${message}: idle deck glide timer still armed`);
  assert.ok(!player.transitionTimer, `${message}: stale transitionTimer`);
  assert.ok(!player.transition, `${message}: transition token still set after settle`);

  for (const deck of player.decks) {
    for (const band of ["low", "mid", "high"]) {
      assert.ok(Math.abs(deck.eq[band].gain.value) < EPS, `${message}: ${deck.name} ${band} EQ ${deck.eq[band].gain.value}`);
    }
  }
  return { active, idle };
}

test("auto transition taken over by manual crossfader keeps its blend and settles", async () => {
  const player = await makePlayer(["t1", "t2", "t3"], "t1");
  assert.equal(player.activeDeckIndex, 0);

  // Start the automatic crossfade (8s) and let it run ~2s.
  clock.advance(500);
  const before = player.decks[1].gain.gain.value;
  await player.transitionNow("auto");
  const auto = player.transition;
  assert.equal(auto.source, "auto");
  clock.advance(2000);
  const midGain = player.decks[1].gain.gain.value;
  assert.ok(midGain > 0.05 && midGain < 0.95, `auto fade should be mid-way, got ${midGain}`);

  // A fader gesture at the resting position then a push: this must take over.
  player.setManualCrossfade(0.1); // register resting position
  player.setManualCrossfade(0.2); // small move -> takeover, no additional blend jump
  assert.ok(player.transition, "manual takeover should own a transition");
  assert.equal(player.transition.source, "manual");
  assert.equal(player.transition.token, auto.token + 1);

  // Takeover must NOT snap the incoming deck back to 0: it resumes at (or just
  // above) the gain the automatic fade had reached.
  const afterTakeover = player.decks[1].gain.gain.value;
  assert.ok(afterTakeover >= midGain - 0.02, `takeover dropped the blend: ${midGain} -> ${afterTakeover}`);

  // Ride the fader to the far end; the manual transition should finalize.
  for (let p = 0.2; p <= 1.0001; p += 0.05) player.setManualCrossfade(Math.min(1, p));
  clock.advance(50);

  assert.equal(player.transition, null, "transition should be finalized");
  assert.equal(player.activeDeckIndex, 1, "incoming deck should now be active");
  assert.equal(player.currentTrack.id, "t2");
  // The superseded auto timer must not be able to move the decks later.
  const tokenAfter = player.transitionSeq;
  clock.advance(20000);
  assert.equal(player.activeDeckIndex, 1, "stale auto timer must not switch decks");
  assert.equal(player.transitionSeq, tokenAfter, "no new transitions spawned by stale timers");
  assertSettled(player, "after manual takeover");
});

test("skip during a transition cancels it and restarts into the next track", async () => {
  const player = await makePlayer(["t1", "t2", "t3"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  const aborted = player.transition;
  clock.advance(1500);
  assert.ok(player.decks[1].gain.gain.value > 0, "auto fade started on deck B");
  assert.deepEqual(player.getNextTrack.remaining(), ["t3"], "t2 was committed out of the queue");

  await player.skip();
  // The skip must invalidate the auto token and create a fresh transition.
  assert.ok(player.transition, "skip restarts a transition");
  assert.equal(player.transition.source, "skip");
  assert.notEqual(player.transition.token, aborted.token);
  // t2 was already committed, so skip advances to the genuinely new next track.
  assert.equal(player.transition.nextTrack.id, "t3", "skip advances to the new next track");

  // Let the new transition run to completion; only one deck may be audible.
  clock.advance(9000);
  assert.equal(player.transition, null, "restarted transition finalized");
  assert.equal(player.activeDeckIndex, 1, "new track plays on the free deck");
  assert.equal(player.currentTrack.id, "t3", "track flows on the active deck");
  assertSettled(player, "after skip");
});

test("skip after a transition finalized starts a clean new fade", async () => {
  const player = await makePlayer(["t1", "t2", "t3"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  clock.advance(9000); // auto fade completes
  assert.equal(player.activeDeckIndex, 1);
  assert.equal(player.currentTrack.id, "t2");

  await player.skip();
  assert.ok(player.transition, "skip begins a new transition");
  assert.equal(player.transition.nextTrack.id, "t3");
  clock.advance(9000);
  assert.equal(player.activeDeckIndex, 0, "decks alternate again");
  assert.equal(player.currentTrack.id, "t3");
  assertSettled(player, "after post-finalize skip");
});

test("no next track cancels any in-flight transition and leaves one audible deck", async () => {
  const player = await makePlayer(["t1", "t2"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  clock.advance(1500);
  assert.ok(player.decks[1].gain.gain.value > 0, "fade in progress");

  // t2 was committed out of the queue; skipping mid-mix now has nothing to mix
  // into, so it must cancel the fade cleanly and leave exactly one audible deck.
  await player.skip();
  assert.equal(player.transition, null, "no transition without a next track");
  assert.equal(player.activeDeckIndex, 0, "active deck unchanged");
  assertSettled(player, "no next track mid-mix");
  assert.equal(player.currentTrack.id, "t1", "current track keeps playing");
});

test("auto transition reaching cue-out with no next track still cleans up", async () => {
  const player = await makePlayer(["t1"], "t1");
  clock.advance(500);
  // Simulate the track ending with an empty queue.
  player.handleDeckEnded(player.decks[player.activeDeckIndex]);
  assert.equal(player.currentTrack, null);
  assert.equal(player.transition, null);
  for (const deck of player.decks) {
    assert.equal(deck.rate, 1);
    assert.equal(deck.audio.playbackRate, 1);
    assert.ok(!deck.glideTimer);
    for (const band of ["low", "mid", "high"]) {
      assert.equal(deck.eq[band].gain.value, 0);
    }
  }
});

test("stop during a transition clears timers, gains, rates and EQ", async () => {
  const player = await makePlayer(["t1", "t2"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  clock.advance(1200);
  player.stop();
  assert.equal(player.transition, null);
  assert.equal(player.isTransitioning, false);
  assert.equal(player.transitionTimer, null);
  for (const deck of player.decks) {
    assert.ok(deck.audio.paused, `${deck.name} should be paused`);
    assert.equal(deck.rate, 1);
    assert.equal(deck.audio.playbackRate, 1);
    assert.ok(deck.gain.gain.value === 0);
    assert.ok(!deck.glideTimer);
    for (const band of ["low", "mid", "high"]) {
      assert.equal(deck.eq[band].gain.value, 0);
    }
  }
});

test("stale finalize callback for an invalidated transition is ignored", async () => {
  const player = await makePlayer(["t1", "t2"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  const stale = player.transition;
  clock.advance(1000);
  player.cancelTransition();
  const idx = player.activeDeckIndex;
  // Simulate the old timer firing after the token was invalidated.
  const handled = player.finalizeTransition(stale, stale.nextTrack);
  assert.equal(handled, false, "stale finalize must return false");
  assert.equal(player.activeDeckIndex, idx, "stale finalize must not swap decks");
});

test("manual takeover survives the automatic timer's original deadline", async () => {
  const player = await makePlayer(["t1", "t2"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  const auto = player.transition;
  clock.advance(1000);

  // Take over: fader rests then moves.
  player.setManualCrossfade(0.3);
  player.setManualCrossfade(0.45);
  assert.equal(player.transition.source, "manual");
  const manual = player.transition;

  // Ride only halfway (blend stays < 1) and then let the old auto deadline pass.
  player.setManualCrossfade(0.5);
  clock.advance((auto.duration + 5) * 1000);

  // The auto timer was cleared on takeover, so the deal decks did not switch.
  assert.equal(player.transition, manual, "manual transition still owns the decks");
  assert.equal(player.activeDeckIndex, 0, "auto deadline must not finalize the takeover");
  // Idle deck is audible mid-fade but was not promoted to gain 1.
  assert.ok(player.decks[1].gain.gain.value < 0.999, "incoming deck not silently promoted");
});

test("skip during a manual takeover cancels it and starts clean", async () => {
  const player = await makePlayer(["t1", "t2", "t3"], "t1");
  clock.advance(500);
  await player.transitionNow("auto");
  clock.advance(1000);
  player.setManualCrossfade(0.3);
  player.setManualCrossfade(0.45);
  assert.equal(player.transition.source, "manual");

  await player.skip();
  assert.equal(player.transition?.source, "skip");
  assert.equal(player.transition.nextTrack.id, "t3", "committed t2 is skipped, t3 takes over");
  clock.advance(9000);
  assert.equal(player.currentTrack.id, "t3");
  assertSettled(player, "skip during manual takeover");
});
