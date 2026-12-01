// Minimal fake Web Audio + HTMLMediaElement environment so the AutoDjPlayer
// state machine can be exercised under Node without a browser. It implements
// only what src/player.js touches: gain AudioParams (including value curves),
// biquad filters, an analyser, a compressor, media-element sources and the
// global `Audio`/`window` timers. Time is driven by a controllable Clock so a
// multi-second crossfade runs instantly.

export class Clock {
  constructor() {
    this.now = 0; // milliseconds
    this.seq = 0;
    this.timers = new Map();
  }

  setTimeout(fn, ms) {
    const id = ++this.seq;
    this.timers.set(id, { fn, at: this.now + Math.max(0, ms || 0), interval: 0 });
    return id;
  }

  setInterval(fn, ms) {
    const id = ++this.seq;
    const every = Math.max(1, ms || 1);
    this.timers.set(id, { fn, at: this.now + every, interval: every });
    return id;
  }

  clear(id) {
    this.timers.delete(id);
  }

  // Advance wall-clock time, firing due timers in order.
  advance(ms) {
    const end = this.now + ms;
    for (;;) {
      let nextId = null;
      let nextAt = Infinity;
      for (const [id, timer] of this.timers) {
        if (timer.at < nextAt) {
          nextAt = timer.at;
          nextId = id;
        }
      }
      if (nextId === null || nextAt > end) break;
      this.now = nextAt;
      const timer = this.timers.get(nextId);
      if (timer.interval) timer.at = this.now + timer.interval;
      else this.timers.delete(nextId);
      timer.fn();
    }
    this.now = end;
  }
}

class FakeAudioParam {
  constructor(clock, value = 0) {
    this.clock = clock;
    this._value = value;
    this._curve = null; // { values, start, duration }
    this.scheduled = [];
  }

  get nowSec() {
    return this.clock.now / 1000;
  }

  // Effective value: a running value-curve wins, otherwise the last set value.
  get value() {
    const curve = this._curve;
    if (!curve) return this._value;
    const t = this.nowSec - curve.start;
    if (t <= 0) return curve.values[0];
    if (t >= curve.duration) return curve.values[curve.values.length - 1];
    const x = t / curve.duration;
    const idx = x * (curve.values.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.min(curve.values.length - 1, lo + 1);
    const frac = idx - lo;
    return curve.values[lo] * (1 - frac) + curve.values[hi] * frac;
  }

  set value(v) {
    this._value = v;
    this._curve = null;
    this.scheduled = [];
  }

  cancelScheduledValues() {
    this._curve = null;
    this.scheduled = [];
  }

  setValueAtTime(v, at) {
    this._value = v;
    this.scheduled.push(["set", v, at]);
  }

  linearRampToValueAtTime(v, at) {
    this._value = v;
    this.scheduled.push(["ramp", v, at]);
  }

  setValueCurveAtTime(values, start, duration) {
    this._curve = { values: Array.from(values), start, duration };
    this._value = this._curve.values[0];
    this.scheduled.push(["curve", this._curve.values[0], start]);
  }
}

class FakeNode {
  constructor(clock) {
    this.clock = clock;
  }
  connect(target) {
    return target;
  }
  disconnect() {}
}

class FakeGain extends FakeNode {
  constructor(clock) {
    super(clock);
    this.gain = new FakeAudioParam(clock, 1);
  }
}

class FakeBiquad extends FakeNode {
  constructor(clock) {
    super(clock);
    this.type = "peaking";
    this.frequency = new FakeAudioParam(clock, 0);
    this.Q = new FakeAudioParam(clock, 1);
    this.gain = new FakeAudioParam(clock, 0);
  }
}

class FakeAnalyser extends FakeNode {
  constructor(clock) {
    super(clock);
    this.fftSize = 512;
    this.frequencyBinCount = 256;
  }
  getByteFrequencyData(array) {
    array.fill(0);
  }
}

class FakeCompressor extends FakeNode {
  constructor(clock) {
    super(clock);
    for (const key of ["threshold", "knee", "ratio", "attack", "release"]) {
      this[key] = new FakeAudioParam(clock, 0);
    }
  }
}

class FakeSource extends FakeNode {}

export class FakeAudioContext {
  constructor(clock) {
    this.clock = clock;
    this.state = "running";
    this.destination = new FakeNode(clock);
  }
  get currentTime() {
    return this.clock.now / 1000;
  }
  async resume() {}
  createGain() {
    return new FakeGain(this.clock);
  }
  createBiquadFilter() {
    return new FakeBiquad(this.clock);
  }
  createAnalyser() {
    return new FakeAnalyser(this.clock);
  }
  createDynamicsCompressor() {
    return new FakeCompressor(this.clock);
  }
  createMediaElementSource() {
    return new FakeSource(this.clock);
  }
}

export class FakeAudio {
  constructor() {
    this.preload = "";
    this.crossOrigin = "";
    this.preservesPitch = true;
    this.src = "";
    this.currentTime = 0;
    this.duration = 300;
    this.playbackRate = 1;
    this.paused = true;
    this.error = null;
    this._listeners = new Map();
    this.playCalls = 0;
    this.failPlay = false;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  dispatch(type) {
    for (const fn of this._listeners.get(type) ?? []) fn({ type, target: this });
  }
  play() {
    this.playCalls += 1;
    if (this.failPlay) return Promise.reject(new Error("fake play failure"));
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

// Install globals the player reads. Call once per test module.
export function installFakeEnvironment() {
  const clock = new Clock();
  globalThis.window = {
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clear(id),
    setInterval: (fn, ms) => clock.setInterval(fn, ms),
    clearInterval: (id) => clock.clear(id)
  };
  globalThis.AudioContext = class extends FakeAudioContext {
    constructor() {
      super(clock);
    }
  };
  globalThis.Audio = FakeAudio;
  return clock;
}
