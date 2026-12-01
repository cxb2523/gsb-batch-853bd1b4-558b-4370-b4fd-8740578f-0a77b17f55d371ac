// Professional auto-mix engine.
//
// Per-deck Web Audio graph:
//   <audio> -> source -> low -> mid -> high (EQ) -> trim(gain) -> fader(gain) -> analyser -> out
//     low/mid/high : 3-band EQ for spectral-overlap-aware band swapping
//     trim         : per-track loudness normalization (from EBU R128 analysis)
//     fader        : selectable crossfader curve (power/smooth/cut)
//
// Transitions tempo-match (beatmatch) the incoming deck to the outgoing one using
// time-stretch at constant pitch (key preserved), start on a phrase boundary, and
// swap EQ bands to avoid clashes, then glide the new deck back to native tempo.

const CURVE_POINTS = 64;
// 3-band EQ corners.
const LOW_FREQ = 150;           // lowshelf  — kick/bass
const MID_FREQ = 1000;          // peaking   — body/vocals/leads
const HIGH_FREQ = 5000;         // highshelf — hats/air
const BASS_CUT_DB = -26;        // deep low cut on the incoming track (bass swap)
const MID_MAX_DB = 9;           // max mid cut, scaled by how much the mids clash
const HIGH_MAX_DB = 5;          // max high cut, scaled by clash
const TEMPO_TOLERANCE = 0.06;   // max ±6% time-stretch before we give up beatmatching
const RESYNC_SECONDS = 12;      // glide new deck back to native tempo over this long
const PLAYBACK_TARGET_LUFS = -14; // every track is trimmed toward this loudness
const MAX_BOOST_DB = 12;        // how far a quiet track may be raised (limiter catches peaks)
const MIN_AUTO_PLAY_FRACTION = 0.78; // automix will not start before this much has played

export class AutoDjPlayer {
  constructor({ onLog, onNowPlaying, onMeter, onProgress }) {
    this.context = null;
    this.decks = [];
    this.activeDeckIndex = 0;
    this.currentTrack = null;
    this.isTransitioning = false;
    this.monitorTimer = null;
    // Single owner of an in-flight crossfade. `transition` holds the token that
    // identifies it plus where it came from, so every deferred callback (timer,
    // MIDI fader, skip) can be validated against the transition it belongs to.
    this.transition = null;
    this.transitionSeq = 0;
    this.transitionTimer = null;
    this.manualTransition = false;
    this.manualLoading = false;
    this.manualNext = null;
    this.manualOrigin = 0;
    this.manualBlendBase = 0;
    this.manualStartGain = 1;
    this.manualCurve = "power";
    this.manualContinued = false;
    this.faderRaw = null;
    this.nudgeTimer = null;
    this.onLog = onLog;
    this.onNowPlaying = onNowPlaying;
    this.onMeter = onMeter;
    this.onProgress = onProgress;
    this.getNextTrack = null;
    this.crossfadeSeconds = 24;
    this.autoCrossfade = true;
    this.beatmatch = true;
    this.bassSwap = true;
    this.tempoTolerance = TEMPO_TOLERANCE;
    this.leveler = true;
    this.crossfadeCurve = "power";
    this.radioEditMode = true;
    this.noNextNoticeTrackId = null;
    this.heldDecks = new WeakMap();
    // Shared mix decision assembled by the frontend (scoreTransition). When set
    // for the upcoming pair, the player follows its entry/mix/duration/curve/EQ;
    // otherwise it falls back to its own per-track heuristics.
    this.plannedTransition = null;
  }

  async start(firstTrack, getNextTrack, crossfadeSeconds) {
    await this.ensureAudio();
    this.getNextTrack = getNextTrack;
    this.crossfadeSeconds = crossfadeSeconds;

    if (!this.currentTrack) {
      await this.playOnDeck(this.activeDeckIndex, firstTrack, firstTrack.analysis?.cueIn ?? 0, 1, 1);
      this.currentTrack = firstTrack;
      this.noNextNoticeTrackId = null;
      this.onNowPlaying?.(firstTrack);
      this.log(`Start: ${firstTrack.name}`);
    }

    this.startMonitor();
  }

  stop() {
    this.stopMonitor();
    window.clearTimeout(this.nudgeTimer);
    this.nudgeTimer = null;
    this.faderRaw = null;
    // Same teardown path as any aborted mix, then silence everything.
    this.cancelTransition();
    const now = this.context?.currentTime ?? 0;
    for (const deck of this.decks) {
      this.clearGlide(deck);
      deck.audio.pause();
      deck.audio.currentTime = 0;
      deck.audio.playbackRate = 1;
      deck.rate = 1;
      deck.gain.gain.cancelScheduledValues(now);
      deck.gain.gain.value = 0;
      this.resetEq(deck, now);
    }
    this.currentTrack = null;
    this.noNextNoticeTrackId = null;
    this.onNowPlaying?.(null);
    this.log("Stop");
  }

  async skip() {
    if (!this.currentTrack) return;
    // Skip during a mix: cancel the running crossfade (outgoing deck restored to
    // unity, incoming deck silenced) and start a fresh transition into the next
    // track. If the aborted mix had not committed yet the incoming track is
    // still queued and is reused; once committed it has left the queue, so this
    // advances to a genuinely new next track.
    if (this.transition) this.cancelTransition();
    await this.transitionNow("skip");
  }

  setCrossfade(seconds) {
    this.crossfadeSeconds = seconds;
  }

  setCrossfadeCurve(curve) {
    this.crossfadeCurve = ["power", "smooth", "cut"].includes(curve) ? curve : "power";
  }

  setRadioEditMode(enabled) {
    this.radioEditMode = !!enabled;
  }

  setAutoCrossfade(enabled) {
    this.autoCrossfade = enabled;
  }

  setBeatmatch(enabled) {
    this.beatmatch = enabled;
  }

  setBassSwap(enabled) {
    this.bassSwap = enabled;
  }

  setTempoTolerance(value) {
    this.tempoTolerance = Math.max(0.005, value);
  }

  async ensureAudio() {
    if (this.context) {
      if (this.context.state === "suspended") await this.context.resume();
      return;
    }

    this.context = new AudioContext();

    // Master bus: deck mix -> masterGain -> limiter -> output. The limiter keeps
    // the global level constant and prevents clipping when two tracks overlap or
    // have different recording levels.
    this.masterGain = this.context.createGain();
    this.masterGain.gain.value = 1;
    this.limiter = this.context.createDynamicsCompressor();
    this.limiter.threshold.value = -10; // dB
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;      // limiter-like
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.25;
    this.limiter.connect(this.context.destination);
    this.masterGain.connect(this.leveler ? this.limiter : this.context.destination);

    this.decks = [this.createDeck("A"), this.createDeck("B")];
  }

  // Toggle the master leveler/limiter (bypass routes the mix straight to output).
  setLeveler(enabled) {
    this.leveler = enabled;
    if (!this.context) return;
    this.masterGain.disconnect();
    // limiter -> destination stays wired from setup; just route the mix through
    // the limiter (on) or straight to the output (bypass).
    this.masterGain.connect(enabled ? this.limiter : this.context.destination);
  }

  createDeck(name) {
    const audio = new Audio();
    audio.preload = "auto";
    audio.crossOrigin = "anonymous";
    audio.preservesPitch = true; // time-stretch without shifting key

    const source = this.context.createMediaElementSource(audio);

    const lowEq = this.context.createBiquadFilter();
    lowEq.type = "lowshelf";
    lowEq.frequency.value = LOW_FREQ;
    lowEq.gain.value = 0;

    const midEq = this.context.createBiquadFilter();
    midEq.type = "peaking";
    midEq.frequency.value = MID_FREQ;
    midEq.Q.value = 0.7;
    midEq.gain.value = 0;

    const highEq = this.context.createBiquadFilter();
    highEq.type = "highshelf";
    highEq.frequency.value = HIGH_FREQ;
    highEq.gain.value = 0;

    const trim = this.context.createGain();
    trim.gain.value = 1;

    const gain = this.context.createGain();
    gain.gain.value = 0;

    const analyser = this.context.createAnalyser();
    analyser.fftSize = 512;

    source
      .connect(lowEq).connect(midEq).connect(highEq)
      .connect(trim).connect(gain).connect(analyser).connect(this.masterGain);

    const deck = {
      name,
      audio,
      eq: { low: lowEq, mid: midEq, high: highEq },
      trim,
      gain,
      analyser,
      rate: 1,
      glideTimer: null,
      meterData: new Uint8Array(analyser.frequencyBinCount)
    };

    audio.addEventListener("ended", () => this.handleDeckEnded(deck));
    audio.addEventListener("error", () => this.handleDeckError(deck));
    return deck;
  }

  handleDeckEnded(deck) {
    if (!this.currentTrack || deck !== this.decks[this.activeDeckIndex] || this.isTransitioning) return;
    const nextTrack = this.getNextTrack?.(this.currentTrack, { peek: true });
    if (nextTrack) {
      void this.transitionNow();
      return;
    }
    // Nothing to mix into: clear the deck state through the normal teardown so a
    // stale rate/gain/EQ never survives the track.
    this.settleDeck(deck);
    this.currentTrack = null;
    this.noNextNoticeTrackId = null;
    this.onNowPlaying?.(null);
    this.log("Fine riproduzione: nessun prossimo brano disponibile.");
  }

  handleDeckError(deck) {
    const code = deck.audio.error?.code;
    this.log(`Errore deck ${deck.name}${code ? ` (media code ${code})` : ""}.`);
    // An error on either deck of a running mix aborts it through the shared
    // teardown so the other deck does not stay half-faded or low-cut.
    if (this.transition && (deck === this.decks[this.transition.fromIndex] || deck === this.decks[this.transition.toIndex])) {
      this.cancelTransition();
    }
    if (deck === this.decks[this.activeDeckIndex]) {
      this.settleDeck(deck);
      this.handleDeckEnded(deck);
    }
  }

  resetEq(deck, at) {
    for (const band of [deck.eq.low, deck.eq.mid, deck.eq.high]) {
      band.gain.cancelScheduledValues(at);
      band.gain.value = 0;
    }
  }

  // Per-track loudness trim toward PLAYBACK_TARGET_LUFS. Computed live from the
  // measured loudness so quiet tracks are actually brought up (the master limiter
  // protects against clipping). Falls back to the precomputed gain, then unity.
  computeTrim(analysis) {
    const lufs = analysis?.loudnessLufs;
    if (Number.isFinite(lufs)) {
      const db = clamp(PLAYBACK_TARGET_LUFS - lufs, -24, MAX_BOOST_DB);
      return clamp(Math.pow(10, db / 20), 0.2, 6);
    }
    return clamp(analysis?.gain ?? 1, 0.2, 6);
  }

  async playOnDeck(deckIndex, track, startAt, faderVolume, rate) {
    const deck = this.decks[deckIndex];
    deck.audio.pause();
    deck.audio.src = track.url;
    deck.audio.preservesPitch = true;
    deck.audio.playbackRate = rate;
    deck.rate = rate;
    deck.audio.currentTime = Math.max(0, Math.min(startAt, (track.analysis?.duration ?? 0) - 0.5));

    const now = this.context.currentTime;
    deck.trim.gain.cancelScheduledValues(now);
    deck.trim.gain.value = this.computeTrim(track.analysis);
    this.resetEq(deck, now);
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.value = faderVolume;

    await playWithTimeout(deck.audio, 8000);
  }

  startMonitor() {
    if (this.monitorTimer) return;

    this.monitorTimer = window.setInterval(() => {
      this.updateMeters();
      this.reportProgress();
      if (!this.currentTrack || this.isTransitioning) return;

      const deck = this.decks[this.activeDeckIndex];
      const analysis = this.currentTrack.analysis;
      if (!analysis) return;

      const duration = deck.audio.duration || analysis.duration || 0;
      const cueIn = analysis.cueIn ?? 0;
      const cueOut = analysis.cueOut || duration;
      const conservativeCueOut = duration
        ? Math.min(duration, Math.max(cueOut, cueIn + (duration - cueIn) * MIN_AUTO_PLAY_FRACTION))
        : cueOut;
      // Crossfade length is capped to the vocal-free outro so we never fade over vocals.
      const fade = this.transitionLength(this.currentTrack, null);
      // currentTime advances in real seconds; convert the fade lead-in by playback rate.
      const latest = Math.max(cueIn, conservativeCueOut - fade * deck.rate);
      // Where to begin the fade. Priority: shared plan mix point, then a user
      // mix point, then the outgoing track's last phrase boundary before `latest`.
      const nextPeek = this.getNextTrack?.(this.currentTrack, { peek: true });
      const planMix = this.planFor(nextPeek)?.fromMixPoint;
      const mixPoint = Number.isFinite(planMix) ? planMix : analysis.mixPoint;
      const transitionAt = this.radioEditMode && this.isUsableMixPoint(analysis, mixPoint, latest, duration)
        ? Math.max(cueIn, mixPoint)
        : this.phraseBoundaryBefore(analysis, latest);

      if (deck.audio.currentTime >= transitionAt) {
        this.transitionNow();
      }
    }, 160);
  }

  reportProgress() {
    if (!this.currentTrack) {
      this.onProgress?.(0, 0, null);
      return;
    }
    const deck = this.decks[this.activeDeckIndex];
    const duration = deck.audio.duration || this.currentTrack.analysis?.duration || 0;
    this.onProgress?.(deck.audio.currentTime || 0, duration, this.currentTrack, deck.name);
  }

  // Jump the playing deck to an absolute position (seconds).
  seek(seconds) {
    if (!this.currentTrack) return;
    const deck = this.decks[this.activeDeckIndex];
    const duration = deck.audio.duration || this.currentTrack.analysis?.duration || 0;
    if (!duration) return;
    deck.audio.currentTime = clamp(seconds, 0, duration - 0.05);
    this.reportProgress();
  }

  stopMonitor() {
    if (!this.monitorTimer) return;
    window.clearInterval(this.monitorTimer);
    this.monitorTimer = null;
  }

  clearGlide(deck) {
    if (!deck?.glideTimer) return;
    window.clearInterval(deck.glideTimer);
    deck.glideTimer = null;
  }

  // Step a deck's playback rate toward a target over `seconds` (HTMLMediaElement
  // playbackRate is not an AudioParam, so we ramp it with a timer).
  glideRate(deck, targetRate, seconds) {
    this.clearGlide(deck);
    const startRate = deck.rate;
    const steps = Math.max(1, Math.round((seconds * 1000) / 100));
    let step = 0;
    deck.glideTimer = window.setInterval(() => {
      step += 1;
      const t = step / steps;
      const rate = startRate + (targetRate - startRate) * t;
      deck.audio.playbackRate = rate;
      deck.rate = rate;
      if (step >= steps) {
        deck.audio.playbackRate = targetRate;
        deck.rate = targetRate;
        this.clearGlide(deck);
      }
    }, 100);
  }

  // === Transition lifecycle ===
  //
  // Exactly one crossfade may own the decks at a time. Each one gets a fresh
  // token; every deferred path (the auto-finish timer, the MIDI fader, a skip)
  // checks that token before touching audio. `cancelTransition` is the single
  // teardown: it invalidates the token, clears timers/glides, cancels scheduled
  // gain/EQ automation, restores sane EQ/rate values and silences the incoming
  // deck so an abandoned mix cannot leave two audible decks.

  beginTransition(source) {
    this.transitionSeq += 1;
    const now = this.context?.currentTime ?? 0;
    this.transition = {
      token: this.transitionSeq,
      source, // "auto" | "manual" | "skip"
      fromIndex: this.activeDeckIndex,
      toIndex: this.activeDeckIndex === 0 ? 1 : 0,
      startTime: now,
      duration: 0,
      startGain: 1,
      curve: this.crossfadeCurve,
      armed: false // true once the fade timer/curves are scheduled
    };
    this.isTransitioning = true;
    this.manualTransition = source === "manual";
    this.manualContinued = false;
    return this.transition;
  }

  isCurrentTransition(transition) {
    return !!transition && this.transition === transition;
  }

  // Invalidate whatever transition is in flight and put the decks back into a
  // clean state. Idempotent; safe to call when nothing is running.
  cancelTransition() {
    const transition = this.transition;
    this.transition = null;
    this.isTransitioning = false;
    this.manualTransition = false;
    this.manualLoading = false;
    this.manualNext = null;
    this.manualBlendBase = 0;
    this.manualContinued = false;
    if (this.transitionTimer) {
      window.clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }

    const now = this.context?.currentTime ?? 0;
    // If a transition was running, the incoming deck must not stay audible and
    // the outgoing deck must not keep a half-applied fade/EQ/rate.
    if (transition) {
      const fromDeck = this.decks[transition.fromIndex];
      const toDeck = this.decks[transition.toIndex];
      this.clearGlide(fromDeck);
      this.clearGlide(toDeck);
      this.settleDeck(toDeck);
      // The outgoing deck keeps playing, so restore it to unity gain, native
      // tempo and flat EQ rather than leaving it mid-fade and pitch-bent.
      this.restoreDeckGain(fromDeck, now);
      fromDeck.audio.playbackRate = 1;
      fromDeck.rate = 1;
      this.resetEq(fromDeck, now);
    }
    return transition;
  }

  // Put a deck into a silent, native-tempo state without touching its src.
  settleDeck(deck) {
    if (!deck) return;
    const now = this.context?.currentTime ?? 0;
    this.clearGlide(deck);
    deck.audio.pause();
    deck.audio.playbackRate = 1;
    deck.rate = 1;
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.value = 0;
    this.resetEq(deck, now);
  }

  // After an aborted mix the outgoing deck may be part-way through a fade. Drop
  // the scheduled curve and leave it at a sane audible level (unity) so the
  // still-playing track does not go silent.
  restoreDeckGain(deck, now) {
    if (!deck) return;
    deck.gain.gain.cancelScheduledValues(now);
    deck.gain.gain.value = 1;
  }

  // Crossfade length, clamped so it fits inside both the outgoing vocal-free outro
  // and (when known) the incoming vocal-free intro. In auto mode the base length
  // adapts to the track; otherwise it is the user's fixed setting.
  transitionLength(fromTrack, toTrack) {
    // A shared plan's duration (radio-edit crossfade, independent from the club
    // crossfade slider) wins when present and we have an incoming track to match.
    const plan = toTrack ? this.planFor(toTrack) : null;
    let fade = Number.isFinite(plan?.durationSeconds)
      ? plan.durationSeconds
      : this.autoCrossfade
      ? this.autoFade(fromTrack, toTrack)
      : Math.max(2, this.crossfadeSeconds);
    const outro = fromTrack?.analysis?.mixableOutro;
    if (Number.isFinite(outro) && outro > 0) fade = Math.min(fade, outro);
    const intro = toTrack?.analysis?.mixableIntro;
    if (Number.isFinite(intro) && intro > 0) fade = Math.min(fade, intro);
    return Math.max(2, fade);
  }

  // Auto crossfade: a whole number of phrases/bars, chosen by energy, in seconds
  // at the outgoing track's effective tempo. Calm tracks blend long, hot tracks cut
  // short. The user's crossfade value acts as the upper cap.
  autoFade(fromTrack, toTrack) {
    const a = fromTrack?.analysis;
    if (!a?.bpm) return Math.max(2, this.crossfadeSeconds);
    const beatSec = 60 / (a.bpm * (this.decks[this.activeDeckIndex]?.rate || 1));
    const energyFrom = a.energy ?? 0.5;
    const energyTo = toTrack?.analysis?.energy ?? energyFrom;
    const energy = (energyFrom + energyTo) / 2;
    // 16 beats hot, 32 medium, 48 calm. This intentionally avoids rushed mixes.
    const beats = energy > 0.66 ? 16 : energy > 0.4 ? 32 : 48;
    const cap = this.crossfadeSeconds > 0 ? this.crossfadeSeconds : 32;
    return clamp(beats * beatSec, 8, Math.max(8, cap));
  }

  // Symmetric beatmatch: the two tracks meet at the geometric-mean tempo, each
  // bending half the (octave-folded) difference. Returns the outgoing deck's new
  // rate and the incoming deck's rate. Outside tolerance, neither is stretched.
  matchRatesSymmetric(fromTrack, toTrack) {
    const fromDeck = this.decks[this.activeDeckIndex];
    const noChange = { fromRate: fromDeck.rate, toRate: 1 };
    // The shared plan can explicitly disable beatmatch (e.g. far-apart BPMs).
    const plan = this.planFor(toTrack);
    if (plan && plan.beatmatch === false) return noChange;
    if (!this.beatmatch) return noChange;

    const fromBpm = fromTrack?.analysis?.bpm;
    const toBpm = toTrack?.analysis?.bpm;
    if (!fromBpm || !toBpm) return noChange;

    const fromEff = fromBpm * fromDeck.rate;
    let ratio = fromEff / toBpm; // total stretch the incoming would need to match
    while (ratio > 1.41) ratio /= 2;
    while (ratio < 0.71) ratio *= 2;
    if (Math.abs(ratio - 1) > this.tempoTolerance) return noChange;

    const half = Math.sqrt(ratio);
    return {
      fromRate: fromDeck.rate / half, // outgoing bends toward the meeting tempo
      toRate: half                    // incoming bends the other half
    };
  }

  // Latest phrase boundary at or before time `t` (falls back to the beat grid,
  // then to `t` itself when no grid is available).
  phraseBoundaryBefore(analysis, t) {
    const anchor = analysis?.phraseAnchor ?? analysis?.downbeat;
    const interval = analysis?.phraseInterval ?? analysis?.barInterval;
    const floor = analysis?.cueIn ?? 0;
    if (anchor == null || !interval) return t;
    const k = Math.floor((t - anchor) / interval);
    const boundary = anchor + k * interval;
    return boundary >= floor ? boundary : t;
  }

  isUsableMixPoint(analysis, point, latest, duration) {
    if (!Number.isFinite(point) || !analysis) return false;
    const cueIn = analysis.cueIn ?? 0;
    const cueOut = analysis.cueOut ?? duration ?? 0;
    const playable = Math.max(1, cueOut - cueIn);
    const earliest = cueIn + playable * 0.5;
    return point >= earliest && point <= latest + 0.5 && point < cueOut;
  }

  // Choose the incoming track's start so it begins on a phrase boundary near its
  // cue-in. Combined with tempo matching this keeps the two tracks phrase-locked.
  phraseAlignedStart(fromTrack, toTrack, startAt) {
    const to = toTrack?.analysis;
    const anchor = to?.phraseAnchor ?? to?.downbeat ?? to?.firstBeat;
    const interval = to?.phraseInterval ?? to?.barInterval ?? to?.beatInterval;
    if (anchor == null || !interval) return startAt;

    // Nearest phrase boundary to the cue-in, but never before it.
    const k = Math.max(0, Math.round((startAt - anchor) / interval));
    let aligned = anchor + k * interval;
    if (aligned < startAt) aligned += interval;
    // Don't skip more than one phrase past the cue-in.
    if (aligned - startAt > interval) aligned -= interval;
    return aligned >= 0 ? aligned : startAt;
  }

  // The shared plan, if it was assembled for this exact incoming track.
  planFor(nextTrack) {
    const plan = this.plannedTransition;
    if (!plan || !nextTrack?.analysis) return null;
    return plan;
  }

  // Entry point for an incoming track: the manual override if the user set one,
  // then the shared plannedTransition entry, then the phrase-aligned auto start.
  entryFor(nextTrack) {
    const manual = nextTrack.analysis?.entryPoint;
    const plan = this.planFor(nextTrack);
    if (this.radioEditMode && Number.isFinite(plan?.toEntryPoint)) return plan.toEntryPoint;
    if (this.radioEditMode && Number.isFinite(manual)) return manual;
    return this.phraseAlignedStart(this.currentTrack, nextTrack, nextTrack.analysis?.cueIn ?? 0);
  }

  async transitionNow(source = "auto") {
    const nextTrack = this.getNextTrack?.(this.currentTrack, { peek: true });
    if (!nextTrack) {
      // No next track: nothing to mix, but never leave a half-finished
      // transition (stale timer, glide, scheduled EQ) running.
      this.cancelTransition();
      if (this.noNextNoticeTrackId !== this.currentTrack?.id) {
        this.noNextNoticeTrackId = this.currentTrack?.id ?? null;
        this.log("Nessun prossimo brano disponibile, continuo fino al cue out.");
      }
      return;
    }

    // Auto and skip both begin with a clean slate: any earlier mix is replaced,
    // never overlaid. Manual takeovers go through takeOverTransitionForManual,
    // which does its own hand-off before reaching this point.
    this.cancelTransition();
    this.noNextNoticeTrackId = null;
    const transition = this.beginTransition(source);
    transition.nextTrack = nextTrack;
    this.manualNext = nextTrack; // remembered so a manual takeover can finalize

    const fromIndex = transition.fromIndex;
    const toIndex = transition.toIndex;
    const fromDeck = this.decks[fromIndex];
    const toDeck = this.decks[toIndex];
    const duration = this.transitionLength(this.currentTrack, nextTrack);

    // Symmetric beatmatch: incoming starts at its meeting rate; outgoing bends
    // toward the same meeting tempo across its outro (the crossfade window).
    this.clearGlide(fromDeck);
    this.clearGlide(toDeck);
    const { fromRate, toRate } = this.matchRatesSymmetric(this.currentTrack, nextTrack);
    const startAt = this.entryFor(nextTrack);
    transition.duration = duration;
    transition.fromRate = fromRate;

    try {
      await this.playOnDeck(toIndex, nextTrack, startAt, 0, toRate);
      // A skip/takeover may have replaced this transition while play() resolved.
      if (!this.isCurrentTransition(transition)) return;
      this.getNextTrack?.(this.currentTrack, { commitId: nextTrack.id });
    } catch (error) {
      if (this.isCurrentTransition(transition)) {
        this.cancelTransition();
        toDeck.audio.src = "";
        this.log(`Mix annullato: ${nextTrack.name} non parte (${error?.message ?? error})`);
      }
      return;
    }

    // Schedule from "now" — after play() resolves — so media-start latency does
    // not put the whole fade curve in the past.
    const now = this.context.currentTime;
    transition.startTime = now;

    if (Math.abs(fromRate - fromDeck.rate) > 0.0005) {
      this.glideRate(fromDeck, fromRate, duration);
    }

    // Selectable crossfader curve. The shared plan may override it (e.g. "cut"
    // when both tracks have vocals); otherwise use the user's setting. "power"
    // is the DJ default for avoiding the perceived centre dip.
    const plan = this.planFor(nextTrack);
    const curve = ["power", "smooth", "cut"].includes(plan?.curve) ? plan.curve : this.crossfadeCurve;
    const fadeOut = new Float32Array(CURVE_POINTS);
    const fadeIn = new Float32Array(CURVE_POINTS);
    const startGain = fromDeck.gain.gain.value;
    transition.curve = curve;
    transition.startGain = startGain;
    for (let i = 0; i < CURVE_POINTS; i += 1) {
      const x = i / (CURVE_POINTS - 1);
      const [outGain, inGain] = crossfadeGains(x, curve);
      fadeOut[i] = outGain * startGain;
      fadeIn[i] = inGain;
    }
    fromDeck.gain.gain.cancelScheduledValues(now);
    toDeck.gain.gain.cancelScheduledValues(now);
    fromDeck.gain.gain.setValueCurveAtTime(fadeOut, now, duration);
    toDeck.gain.gain.setValueCurveAtTime(fadeIn, now, duration);

    // 3-band EQ swap, driven by how much each band of the two tracks overlaps.
    // Low band always swaps (two basslines must never coexist); mid/high are cut
    // on the incoming track in proportion to the spectral clash, then restored.
    if (this.bassSwap) {
      const clash = this.bandClash(this.currentTrack, nextTrack);
      const midCut = -MID_MAX_DB * clash.mid;
      const highCut = -HIGH_MAX_DB * clash.high;

      // Low: deep swap.
      toDeck.eq.low.gain.cancelScheduledValues(now);
      toDeck.eq.low.gain.setValueAtTime(BASS_CUT_DB, now);
      toDeck.eq.low.gain.setValueAtTime(BASS_CUT_DB, now + duration * 0.45);
      toDeck.eq.low.gain.linearRampToValueAtTime(0, now + duration);
      fromDeck.eq.low.gain.cancelScheduledValues(now);
      fromDeck.eq.low.gain.setValueAtTime(0, now);
      fromDeck.eq.low.gain.linearRampToValueAtTime(BASS_CUT_DB, now + duration * 0.55);

      // Mid: duck the incoming mids while the outgoing lead/vocal is still present.
      if (midCut < -0.5) {
        toDeck.eq.mid.gain.cancelScheduledValues(now);
        toDeck.eq.mid.gain.setValueAtTime(midCut, now);
        toDeck.eq.mid.gain.setValueAtTime(midCut, now + duration * 0.4);
        toDeck.eq.mid.gain.linearRampToValueAtTime(0, now + duration);
      }

      // High: gentle early dip on the incoming highs to avoid harsh hat clash.
      if (highCut < -0.5) {
        toDeck.eq.high.gain.cancelScheduledValues(now);
        toDeck.eq.high.gain.setValueAtTime(highCut, now);
        toDeck.eq.high.gain.linearRampToValueAtTime(0, now + duration * 0.6);
      }
    }

    const rateNote = toRate !== 1 ? ` | beatmatch ×${toRate.toFixed(3)}` : "";
    this.log(`Mix: ${this.currentTrack.name} -> ${nextTrack.name} (${duration.toFixed(1)}s${rateNote})`);

    this.transitionTimer = window.setTimeout(() => {
      this.transitionTimer = null;
      this.finalizeTransition(transition, nextTrack);
    }, duration * 1000);
    transition.armed = true;
  }

  // Swap decks once a transition (auto or manual) reaches the incoming track.
  // Only the transition that still owns the decks may finalize; a timer or fader
  // that lost the race is dropped. This is the single place that hand-off ends:
  // the outgoing deck is silenced/reset and the incoming deck sits at gain 1,
  // native tempo, flat EQ.
  finalizeTransition(transition, nextTrack = null) {
    if (!this.isCurrentTransition(transition)) return false;
    const next = nextTrack ?? transition.nextTrack;
    if (!next) return false;

    const fromIndex = transition.fromIndex;
    const toIndex = transition.toIndex;
    const fromDeck = this.decks[fromIndex];
    const toDeck = this.decks[toIndex];
    const now = this.context.currentTime;

    // Single ownership is released before we touch state, so a late duplicate
    // callback sees a null token and returns immediately.
    this.transition = null;
    this.isTransitioning = false;
    this.manualTransition = false;
    this.manualLoading = false;
    this.manualNext = null;
    this.manualBlendBase = 0;
    this.manualContinued = false;
    if (this.transitionTimer) {
      window.clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }

    this.clearGlide(fromDeck);
    fromDeck.audio.pause();
    fromDeck.audio.currentTime = 0;
    fromDeck.audio.playbackRate = 1;
    fromDeck.rate = 1;
    fromDeck.gain.gain.cancelScheduledValues(now);
    fromDeck.gain.gain.value = 0;
    this.resetEq(fromDeck, now);

    // Incoming deck: kill any remaining curve, restore flat EQ, unity gain.
    this.clearGlide(toDeck);
    toDeck.gain.gain.cancelScheduledValues(now);
    toDeck.gain.gain.value = 1;
    this.resetEq(toDeck, now);

    this.activeDeckIndex = toIndex;
    this.currentTrack = next;
    this.noNextNoticeTrackId = null;
    this.onNowPlaying?.(next);
    // Body of the track plays native: ease the new deck from its meeting rate
    // back to 1.0 over the resync window.
    if (Math.abs(toDeck.rate - 1) > 0.0005) this.glideRate(toDeck, 1, RESYNC_SECONDS);
    else {
      toDeck.audio.playbackRate = 1;
      toDeck.rate = 1;
    }
    this.log(`In onda: ${next.name}`);
    return true;
  }

  // === Live manual control from a hardware controller (overrides auto on touch) ===

  // Crossfader: ride the blend by hand. The fader auto-orients — push it from
  // wherever it rests toward the far end to bring in the next track.
  //
  //   • nothing running      -> start a fresh manual transition from this move
  //   • auto transition live -> take it over, continuing from the gain it has
  //                             already reached instead of restarting at 0
  //   • manual transition    -> update the blend as the fader travels
  setManualCrossfade(raw) {
    if (!this.context || !this.currentTrack || this.manualLoading) return;
    const pos = clamp(raw, 0, 1);

    // First message just registers the resting position; no action.
    if (this.faderRaw === null) {
      this.faderRaw = pos;
      return;
    }
    const moved = pos - this.faderRaw;
    this.faderRaw = pos;
    if (Math.abs(moved) < 0.004) return;

    // No transition: a manual fade may begin whenever a next track exists.
    if (!this.transition) {
      const nextTrack = this.getNextTrack?.(this.currentTrack, { peek: true });
      if (!nextTrack) return;
      const fromDeck = this.decks[this.activeDeckIndex];
      this.manualStartGain = fromDeck.gain.gain.value || 1;
      this.manualCurve = this.crossfadeCurve;
      this.manualOrigin = pos - moved;
      this.manualBlendBase = 0;
      this.manualContinued = false;
      void this.beginManualTransition(nextTrack);
      return;
    }

    // A running non-manual transition (auto or skip) is taken over here, but only
    // once it has armed (its fade curves are scheduled). Before that point the
    // incoming deck is still loading and there is nothing meaningful to take
    // over; the next fader move after arming will pick it up.
    if (this.transition.source !== "manual") {
      if (!this.transition.armed) return;
      this.takeOverTransitionForManual(pos, moved);
    }
    if (!this.isCurrentTransition(this.transition) || this.transition?.source !== "manual") return;

    const transition = this.transition;
    const fromDeck = this.decks[transition.fromIndex];
    const toDeck = this.decks[transition.toIndex];
    const now = this.context.currentTime;

    const blend = this.manualBlendForPosition(pos);
    const [outGain, inGain] = crossfadeGains(blend, this.manualCurve);
    fromDeck.gain.gain.cancelScheduledValues(now);
    toDeck.gain.gain.cancelScheduledValues(now);
    fromDeck.gain.gain.value = outGain * this.manualStartGain;
    toDeck.gain.gain.value = inGain;

    if (blend >= 0.98) {
      this.finalizeTransition(transition, transition.nextTrack);
    }
  }

  // Blend value (0..1) for a fader position.
  //   • Fresh manual start: auto-oriented — pushing away from where the fader
  //     rested ramps the blend toward the far end (unchanged legacy behaviour).
  //   • Continued auto transition: anchored at the blend the automatic fade had
  //     already reached, so the hand-off does not reset the incoming gain to 0.
  manualBlendForPosition(pos) {
    if (this.manualContinued) {
      const delta = pos - this.manualOrigin;
      if (delta >= 0) {
        const span = Math.max(0.001, 1 - this.manualOrigin);
        const t = clamp(delta / span, 0, 1);
        return clamp(this.manualBlendBase + (1 - this.manualBlendBase) * t, 0, 1);
      }
      const backSpan = Math.max(0.001, this.manualOrigin);
      const t = clamp(-delta / backSpan, 0, 1);
      return clamp(this.manualBlendBase * (1 - t), 0, 1);
    }
    const span = Math.max(0.05, this.manualOrigin, 1 - this.manualOrigin);
    return clamp(Math.abs(pos - this.manualOrigin) / span, 0, 1);
  }

  // Convert a running automatic crossfade into a manual one without an audible
  // jump: freeze its current gains, drop its timer/automation, then hand the
  // same decks to a fresh manual-state transition whose blend starts where the
  // automatic fade was. The auto token is invalidated so its timer can never
  // finalize later.
  takeOverTransitionForManual(pos, moved) {
    const auto = this.transition;
    if (!auto || auto.source === "manual") return null;

    const fromDeck = this.decks[auto.fromIndex];
    const toDeck = this.decks[auto.toIndex];
    const now = this.context.currentTime;
    const curve = auto.curve ?? this.crossfadeCurve;
    const startGain = auto.startGain ?? 1;

    // Reconstruct the audible blend from elapsed time rather than reading
    // AudioParam.value, whose behaviour mid value-curve varies by browser. The
    // auto curves are linear in time, so blend == elapsed / duration.
    const elapsed = Math.max(0, now - (auto.startTime ?? now));
    const duration = auto.duration || 0;
    const blend = duration > 0 ? clamp(elapsed / duration, 0, 1) : 0;
    const [outGain, inGain] = crossfadeGains(blend, curve);

    if (this.transitionTimer) {
      window.clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
    }
    this.transition = null; // invalidate the auto token
    this.clearGlide(fromDeck);
    this.clearGlide(toDeck);
    fromDeck.gain.gain.cancelScheduledValues(now);
    toDeck.gain.gain.cancelScheduledValues(now);
    fromDeck.gain.gain.value = outGain * startGain;
    toDeck.gain.gain.value = inGain;
    // Abandon the automatic EQ swap: both decks return to flat before the hand
    // ride, so no low-cut can stick to the incoming track.
    this.resetEq(fromDeck, now);
    this.resetEq(toDeck, now);

    const manual = this.beginTransition("manual");
    manual.nextTrack = auto.nextTrack;
    this.manualNext = auto.nextTrack;
    // Anchor the manual ride at the position the fader rested before this move,
    // so the takeover gesture itself counts (as in a fresh manual start) while
    // the blend still begins from the automatic fade's current value.
    this.manualOrigin = clamp(pos - moved, 0, 1);
    this.manualBlendBase = blend;
    this.manualStartGain = startGain;
    this.manualCurve = curve;
    this.manualContinued = true;
    this.log(`Mix manuale in presa: ${this.currentTrack?.name ?? "?"} -> ${auto.nextTrack?.name ?? "?"}`);
    return manual;
  }

  async beginManualTransition(nextTrack) {
    const transition = this.beginTransition("manual");
    transition.nextTrack = nextTrack;
    this.manualNext = nextTrack;
    this.manualLoading = true;
    const { toRate } = this.matchRatesSymmetric(this.currentTrack, nextTrack);
    const startAt = this.entryFor(nextTrack);
    try {
      await this.playOnDeck(transition.toIndex, nextTrack, startAt, 0, toRate);
      // A skip or another takeover may have replaced this transition meanwhile.
      if (!this.isCurrentTransition(transition)) return;
      this.getNextTrack?.(this.currentTrack, { commitId: nextTrack.id });
      this.manualTransition = true;
      this.log(`Mix manuale: ${this.currentTrack.name} -> ${nextTrack.name}`);
    } catch (error) {
      if (!this.isCurrentTransition(transition)) return;
      this.cancelTransition();
      this.decks[transition.toIndex].audio.src = "";
      this.log(`Mix manuale annullato: ${nextTrack.name} non parte (${error?.message ?? error})`);
    } finally {
      // Only clear our own loading flag: a newer transition may already have
      // installed its own (and its load is still pending).
      if (!this.transition || this.isCurrentTransition(transition)) this.manualLoading = false;
    }
  }

  // EQ knobs drive the active deck's bands live (−26..+6 dB, centre = 0).
  setManualEq(band, db) {
    if (!this.context) return;
    const node = this.decks[this.activeDeckIndex].eq[band];
    if (!node) return;
    node.gain.cancelScheduledValues(this.context.currentTime);
    node.gain.value = clamp(db, -26, 6);
  }

  // Jog: a brief tempo bump on the active deck to nudge beats into phase.
  nudge(amount) {
    if (!this.context || !this.currentTrack) return;
    const deck = this.decks[this.activeDeckIndex];
    deck.audio.playbackRate = deck.rate * (1 + amount);
    window.clearTimeout(this.nudgeTimer);
    this.nudgeTimer = window.setTimeout(() => {
      deck.audio.playbackRate = deck.rate;
    }, 150);
  }

  setDisplayDeckHold(displayDeck, held) {
    if (!this.context || !this.decks.length) return false;
    const deck = this.displayDeck(displayDeck);
    if (!deck || !deck.audio.src) return false;

    if (held) {
      if (this.heldDecks.get(deck)) return true;
      this.heldDecks.set(deck, { wasPlaying: !deck.audio.paused });
      if (!deck.audio.paused) deck.audio.pause();
      return true;
    }

    const hold = this.heldDecks.get(deck);
    if (!hold) return false;
    this.heldDecks.delete(deck);
    if (hold.wasPlaying) {
      playWithTimeout(deck.audio, 3000).catch((error) => this.log(`Hold release non riuscito: ${error?.message ?? error}`));
    }
    return true;
  }

  scratchDisplayDeck(displayDeck, deltaSeconds) {
    const deck = this.displayDeck(displayDeck);
    if (!deck || !deck.audio.src || !Number.isFinite(deltaSeconds)) return false;
    const duration = deck.audio.duration || 0;
    if (!duration) return false;
    deck.audio.currentTime = clamp(deck.audio.currentTime + deltaSeconds, 0, Math.max(0, duration - 0.05));
    if (displayDeck === "A" && this.currentTrack) this.reportProgress();
    return true;
  }

  displayDeck(displayDeck) {
    if (!this.decks.length) return null;
    const active = this.activeDeckIndex;
    if (displayDeck === "A") return this.decks[active];
    return this.decks[active === 0 ? 1 : 0];
  }

  // Per-band clash intensity (0..1) between two tracks: the geometric mean of
  // their normalized energy in each band. Falls back to "low only" without data.
  bandClash(fromTrack, toTrack) {
    const a = fromTrack?.analysis?.bandEnergy;
    const b = toTrack?.analysis?.bandEnergy;
    if (!a || !b) return { low: 1, mid: 0, high: 0 };
    return {
      low: Math.sqrt((a.low ?? 0) * (b.low ?? 0)),
      mid: Math.sqrt((a.mid ?? 0) * (b.mid ?? 0)),
      high: Math.sqrt((a.high ?? 0) * (b.high ?? 0))
    };
  }

  updateMeters() {
    for (const deck of this.decks) {
      deck.analyser.getByteFrequencyData(deck.meterData);
      const avg = deck.meterData.reduce((sum, value) => sum + value, 0) / Math.max(1, deck.meterData.length);
      const level = avg / 255;
      // Approximate dBFS for a numeric readout (-inf..0).
      const db = level > 0 ? 20 * Math.log10(level) : -Infinity;
      this.onMeter?.(deck.name, level, db);
    }
  }

  log(message) {
    this.onLog?.(message);
  }

  // Read-only view of both decks for verification from the browser console.
  // Shows the exact end-state the transition lifecycle promises: the active deck
  // at gain 1, rate 1, flat EQ; the idle deck silent and paused.
  debugSnapshot() {
    return this.decks.map((deck, index) => ({
      deck: deck.name,
      active: index === this.activeDeckIndex,
      paused: deck.audio.paused,
      src: deck.audio.src,
      gain: deck.gain.gain.value,
      rate: deck.rate,
      playbackRate: deck.audio.playbackRate,
      gliding: !!deck.glideTimer,
      eq: {
        low: deck.eq.low.gain.value,
        mid: deck.eq.mid.gain.value,
        high: deck.eq.high.gain.value
      }
    }));
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(value) {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
}

async function playWithTimeout(audio, timeoutMs) {
  const playPromise = audio.play();
  if (!playPromise?.then) return;

  let timeoutId = null;
  try {
    await Promise.race([
      playPromise,
      new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(new Error("audio.play() timeout: il browser non ha avviato il media"));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
  }
}

function crossfadeGains(value, curve) {
  const x = clamp(value, 0, 1);
  if (curve === "smooth") {
    const smooth = smoothstep(x);
    return [1 - smooth, smooth];
  }
  if (curve === "cut") {
    const cut = Math.pow(x, 0.28);
    const out = Math.pow(1 - x, 0.28);
    return [out, cut];
  }
  // Equal-power curve: both decks are around -3 dB at centre, avoiding the
  // audible hole created by linear/constant-sum crossfades on unrelated audio.
  return [
    Math.cos((x * Math.PI) / 2),
    Math.sin((x * Math.PI) / 2)
  ];
}

