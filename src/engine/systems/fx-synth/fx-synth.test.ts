import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createSilentAudio,
  fxBusDry,
  fxBusMusic,
  fxBusWorld,
  fxEventAliases,
  fxImageCache,
  fxRenderSound,
  fxRenderSoundAsync,
  fxSoundBank,
  fxTime,
} from './bank';
import {
  biquadFilter,
  biquadFilterSweep,
  createRng,
  crossfadeTrim,
  expoCurve,
  hashName,
  mixCircular,
  noiseBuffer,
  peakAbs,
  tanhLimit,
} from './dsp';

function hashChannel(ch: Float32Array): string {
  return createHash('sha256')
    .update(Buffer.from(ch.buffer, ch.byteOffset, ch.byteLength))
    .digest('hex')
    .slice(0, 16);
}

/** RMS frequency (sqrt of derivative/signal energy ratio): a cheap spectral-centroid proxy. */
function rmsFrequency(ch: Float32Array, sampleRate: number): number {
  let energy = 0;
  let diff = 0;
  for (let i = 0; i < ch.length; i += 1) {
    const x = ch[i] ?? 0;
    energy += x * x;
    if (i > 0) diff += (x - (ch[i - 1] ?? 0)) ** 2;
  }
  return (Math.sqrt(diff / energy) * sampleRate) / (2 * Math.PI);
}

/** Seconds until 90% of the clip's energy has played. */
function decayTime90(ch: Float32Array, sampleRate: number): number {
  let energy = 0;
  for (let i = 0; i < ch.length; i += 1) energy += (ch[i] ?? 0) ** 2;
  let acc = 0;
  for (let i = 0; i < ch.length; i += 1) {
    acc += (ch[i] ?? 0) ** 2;
    if (acc >= 0.9 * energy) return i / sampleRate;
  }
  return ch.length / sampleRate;
}

describe('fx-synth DSP & bank', () => {
  it('PRNG, hash, circular mix, crossfade, biquad, and limiter behave deterministically', () => {
    const a = createRng(hashName('rifle_shot'));
    const b = createRng(hashName('rifle_shot'));
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);

    const dst = new Float32Array(10);
    mixCircular(dst, new Float32Array([1, 2, 3]), 0.8, 0.5, 10);
    expect(dst[8]).toBeCloseTo(0.5, 6);
    expect(dst[9]).toBeCloseTo(1.0, 6);
    expect(dst[0]).toBeCloseTo(1.5, 6);

    const trimmed = crossfadeTrim(new Float32Array([1, 1, 1, 1, 0, 0]), 4, true);
    expect(trimmed.length).toBe(4);
    expect(trimmed[0]).toBeGreaterThan(0);

    const filtered = biquadFilter(
      new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]),
      'lp',
      2000,
      0.707,
      44100,
    );
    expect(peakAbs(filtered)).toBeGreaterThan(0);
    expect(peakAbs(filtered)).toBeLessThan(1);

    const limited = tanhLimit(new Float32Array([2, -2, 0]), 1.5);
    expect(Math.abs(limited[0] ?? 0)).toBeLessThanOrEqual(1.15);
    expect(limited[2]).toBe(0);
  });

  it('keeps all routing / alias / preload tables referencing valid bank entries', () => {
    const names = new Set(Object.keys(fxSoundBank));
    expect(names.size).toBe(64);
    for (const target of Object.values(fxEventAliases)) {
      expect(names.has(target)).toBe(true);
    }
    for (const target of Object.values(fxBusDry)) {
      expect(names.has(target)).toBe(true);
    }
    for (const target of Object.values(fxImageCache)) {
      expect(names.has(target)).toBe(true);
    }
    for (const name of fxBusMusic) {
      expect(names.has(name)).toBe(true);
    }
    for (const name of fxBusWorld) {
      expect(names.has(name)).toBe(true);
    }
    for (const name of fxTime) {
      expect(names.has(name)).toBe(true);
    }
  });

  it('matches bit-exact baseline hashes for representative sounds across all domains', () => {
    const expected: Record<string, { sr: number; len: number; loop: boolean; hashes: string[] }> = {
      rifle_shot: { sr: 44100, len: 14112, loop: false, hashes: ['7d7765400de71189'] },
      step_concrete: { sr: 32000, len: 9600, loop: false, hashes: ['22fa0d43186d8212'] },
      explosion: { sr: 44100, len: 132300, loop: false, hashes: ['9670ea3e82ac1851'] },
      music_signal: { sr: 32000, len: 640000, loop: true, hashes: ['eacb9485e682f9ef'] },
      ir_outdoor: {
        sr: 44100,
        len: 61740,
        loop: false,
        hashes: ['abde9f0815e1d610', 'f448357f47582035'],
      },
    };
    for (const [name, exp] of Object.entries(expected)) {
      const clip = fxRenderSound(name, 0);
      expect(clip).not.toBeNull();
      expect(clip!.sampleRate).toBe(exp.sr);
      expect(clip!.loop).toBe(exp.loop);
      expect(clip!.channels[0]?.length).toBe(exp.len);
      expect(clip!.channels.map(hashChannel)).toEqual(exp.hashes);
    }
  });

  it('renders distinct per-weapon shots: shotgun darkest and longest, SMG brightest and shortest', () => {
    const shots = ['rifle_shot', 'smg_shot', 'shotgun_shot', 'pistol_shot'] as const;
    const stats: Record<string, { fc: number; t90: number }> = {};
    for (const name of shots) {
      const spec = fxSoundBank[name]!;
      expect(spec.bus).toBe('near');
      expect(spec.boot).toBe(1);
      expect(spec.n).toBeGreaterThanOrEqual(3);
      let fc = 0;
      let t90 = 0;
      for (let v = 0; v < spec.n; v += 1) {
        const clip = fxRenderSound(name, v)!;
        const ch = clip.channels[0]!;
        expect(clip.sampleRate).toBe(44100);
        expect(clip.loop).toBe(false);
        expect(ch.length).toBeGreaterThan(0.15 * 44100);
        expect(ch.length).toBeLessThan(0.7 * 44100);
        for (let i = 0; i < ch.length; i += 1) {
          expect(Number.isFinite(ch[i])).toBe(true);
        }
        expect(peakAbs(ch)).toBeCloseTo(spec.peak, 5);
        fc += rmsFrequency(ch, clip.sampleRate) / spec.n;
        t90 += decayTime90(ch, clip.sampleRate) / spec.n;
      }
      stats[name] = { fc, t90 };
    }
    const others = ['rifle_shot', 'pistol_shot'];
    for (const name of others) {
      expect(stats['shotgun_shot']!.fc).toBeLessThan(stats[name]!.fc);
      expect(stats['shotgun_shot']!.t90).toBeGreaterThan(stats[name]!.t90);
      expect(stats['smg_shot']!.fc).toBeGreaterThan(stats[name]!.fc);
      expect(stats['smg_shot']!.t90).toBeLessThan(stats[name]!.t90);
    }
    // Pistol tail is shorter than the rifle's.
    expect(stats['pistol_shot']!.t90).toBeLessThan(stats['rifle_shot']!.t90);
    // SMG energy is gone well inside one 960 rpm cycle (62.5 ms).
    expect(stats['smg_shot']!.t90).toBeLessThan(0.03);
  });

  it('renders the AK and AWM shots: AK darker than the 5.56 rifle, AWM darkest and longest of all', () => {
    const shots = [
      'rifle_shot',
      'ak_shot',
      'smg_shot',
      'shotgun_shot',
      'pistol_shot',
      'sniper_shot',
    ];
    const stats: Record<string, { fc: number; t90: number }> = {};
    for (const name of shots) {
      const spec = fxSoundBank[name]!;
      expect(spec.bus).toBe('near');
      expect(spec.boot).toBe(1);
      let fc = 0;
      let t90 = 0;
      for (let v = 0; v < spec.n; v += 1) {
        const clip = fxRenderSound(name, v)!;
        const ch = clip.channels[0]!;
        expect(clip.sampleRate).toBe(44100);
        expect(ch.every((x) => Number.isFinite(x))).toBe(true);
        expect(peakAbs(ch)).toBeCloseTo(spec.peak, 5);
        fc += rmsFrequency(ch, clip.sampleRate) / spec.n;
        t90 += decayTime90(ch, clip.sampleRate) / spec.n;
      }
      stats[name] = { fc, t90 };
    }
    expect(fxSoundBank['ak_shot']!.n).toBe(4);
    expect(fxSoundBank['sniper_shot']!.n).toBe(3);
    expect(stats['ak_shot']!.fc).toBeLessThan(stats['rifle_shot']!.fc);
    for (const name of shots.filter((n) => n !== 'sniper_shot')) {
      expect(stats['sniper_shot']!.fc, name).toBeLessThan(stats[name]!.fc);
      expect(stats['sniper_shot']!.t90, name).toBeGreaterThan(stats[name]!.t90);
    }
  });

  it('renders the bolt-action cycle as four separated clicks over ~0.9 s', () => {
    const spec = fxSoundBank['bolt_cycle']!;
    expect(spec.n).toBe(2);
    expect(spec.bus).toBe('near');
    for (let v = 0; v < spec.n; v += 1) {
      const clip = fxRenderSound('bolt_cycle', v)!;
      const ch = clip.channels[0]!;
      const sr = clip.sampleRate;
      expect(ch.length / sr).toBeCloseTo(0.9, 2);
      expect(ch.every((x) => Number.isFinite(x))).toBe(true);
      expect(peakAbs(ch)).toBeCloseTo(spec.peak, 5);
      const windowPeak = (t: number): number =>
        peakAbs(ch.subarray(Math.round(t * sr), Math.round((t + 0.012) * sr)));
      const quiet = windowPeak(0.07);
      for (const t of [0, 0.34, 0.62, 0.76]) {
        expect(windowPeak(t), String(t)).toBeGreaterThan(quiet * 3);
      }
    }
  });

  it('renders generator sounds incrementally via fxRenderSoundAsync with identical output', () => {
    const syncClip = fxRenderSound('rifle_tail_in', 0)!;
    const job = fxRenderSoundAsync('rifle_tail_in', 0)!;
    let steps = 0;
    let asyncClip = job.step();
    while (!asyncClip) {
      steps += 1;
      asyncClip = job.step();
    }
    expect(steps).toBeGreaterThan(0);
    expect(asyncClip.channels.map(hashChannel)).toEqual(syncClip.channels.map(hashChannel));
  });

  it('normalizes every non-heavy one-shot to its target peak with finite samples and provides silent fallback', () => {
    for (const name of ['ui_click', 'ui_hover', 'radio_squelch', 'rifle_dry', 'jump', 'hurt']) {
      const spec = fxSoundBank[name]!;
      const clip = fxRenderSound(name, 0)!;
      let peak = 0;
      for (const ch of clip.channels) {
        for (let i = 0; i < ch.length; i += 1) {
          expect(Number.isFinite(ch[i])).toBe(true);
        }
        peak = Math.max(peak, peakAbs(ch));
      }
      expect(peak).toBeCloseTo(spec.peak, 5);
    }

    const silent = createSilentAudio();
    expect(silent.silent).toBe(true);
    expect(silent.names.length).toBe(64);
    expect(fxRenderSound('nonexistent_sound')).toBeNull();
    expect(fxRenderSoundAsync('nonexistent_sound')).toBeNull();
  });
});

/** RMS over `[from, to)`; used to compare loop head/tail energy without sign bias. */
function rms(ch: Float32Array, from: number, to: number): number {
  let energy = 0;
  for (let i = from; i < to; i += 1) energy += (ch[i] ?? 0) ** 2;
  return Math.sqrt(energy / Math.max(1, to - from));
}

/** Deterministic periodic signal: harmonics of `baseFreq` complete whole cycles per buffer. */
function harmonicLoop(sampleRate: number, dur: number, baseFreq: number): Float32Array {
  const len = Math.round(sampleRate * dur);
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    let sum = 0;
    for (let h = 1; h <= 5; h += 1) {
      sum += Math.sin((2 * Math.PI * baseFreq * h * i) / sampleRate) / h;
    }
    buf[i] = sum * 0.5;
  }
  return buf;
}

describe('biquadFilterSweep (state isolation & loop warm-up)', () => {
  const SR = 16_000;

  it('does not leak filter state between consecutive, unrelated sweeps', () => {
    const input = noiseBuffer(SR, 0.4, createRng(101));
    const expected = biquadFilterSweep(
      Float32Array.from(input),
      'bp',
      expoCurve(2_600, 420),
      1.8,
      SR,
    );

    // A loud, high-Q, wide-range sweep in between must not perturb the next call.
    const loud = noiseBuffer(SR, 0.4, createRng(202));
    biquadFilterSweep(loud, 'lp', expoCurve(120, 16_000, 2), 6, SR, 4);
    biquadFilterSweep(noiseBuffer(SR, 0.6, createRng(303)), 'hp', expoCurve(6_000, 90), 3, SR, 3);

    const actual = biquadFilterSweep(
      Float32Array.from(input),
      'bp',
      expoCurve(2_600, 420),
      1.8,
      SR,
    );
    expect(Array.from(actual)).toEqual(Array.from(expected));
    // The very first samples already carry the full transient of this call alone.
    expect(actual[0]).toBeCloseTo(expected[0] ?? 0, 12);
  });

  it('is sample-for-sample deterministic across repeated calls', () => {
    const input = noiseBuffer(SR, 0.35, createRng(404));
    const sweep = (): Float32Array =>
      biquadFilterSweep(Float32Array.from(input), 'bp', expoCurve(3_000, 500, 0.8), 2.5, SR, 2);

    const first = sweep();
    // Interleave unrelated sweeps of different shapes between the repeats.
    biquadFilterSweep(noiseBuffer(SR, 0.2, createRng(505)), 'hp', () => 1_200, 0.7, SR);
    const second = sweep();
    biquadFilterSweep(noiseBuffer(SR, 0.2, createRng(606)), 'lp', () => 300, 4, SR, 5);
    const third = sweep();

    expect(Array.from(second)).toEqual(Array.from(first));
    expect(Array.from(third)).toEqual(Array.from(first));
  });

  it('warm-up passes read pristine input (no pass sees an earlier pass output)', () => {
    const input = noiseBuffer(SR, 0.3, createRng(707));
    const single = biquadFilterSweep(Float32Array.from(input), 'lp', () => 220, 0.7, SR, 1);
    const warmed = biquadFilterSweep(Float32Array.from(input), 'lp', () => 220, 0.7, SR, 3);
    // Past the transient region the two must agree exactly: extra passes may only
    // change how the filter starts, never the steady-state samples.
    const from = Math.round(input.length * 0.2);
    for (let i = from; i < input.length; i += 1) {
      expect(warmed[i]).toBeCloseTo(single[i] ?? 0, 5);
    }
    // Two passes on the same pristine snapshot are byte-identical to the shared call.
    const a = biquadFilterSweep(Float32Array.from(input), 'bp', () => 900, 1.2, SR, 2);
    const b = biquadFilterSweep(Float32Array.from(input), 'bp', () => 900, 1.2, SR, 2);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('leaves the loop head and tail at comparable energy after warm-up', () => {
    const dur = 0.5;
    const win = Math.round(SR * 0.05); // 50 ms windows at either side of the loop point
    const base = harmonicLoop(SR, dur, 150);

    // A high-Q sweep with a single pass collapses the head (cold start) but a warm
    // start brings the first window up to the same level as the last one.
    const cold = biquadFilterSweep(Float32Array.from(base), 'bp', () => 150, 20, SR, 1);
    const warm = biquadFilterSweep(Float32Array.from(base), 'bp', () => 150, 20, SR, 2);
    const coldHead = rms(cold, 0, win);
    const coldTail = rms(cold, cold.length - win, cold.length);
    expect(
      Math.max(coldHead, coldTail) / Math.max(1e-9, Math.min(coldHead, coldTail)),
    ).toBeGreaterThan(1.5);

    const head = rms(warm, 0, win);
    const tail = rms(warm, warm.length - win, warm.length);
    expect(head).toBeGreaterThan(0);
    expect(tail).toBeGreaterThan(0);
    // Head and tail energy within 15% of each other → no audible seam.
    expect(Math.abs(head - tail) / Math.max(head, tail)).toBeLessThan(0.15);
  });
});
