/**
 * The Web Audio glue (src/hal/audio/SoundOutput.ts) against a stand-in AudioContext: the queue is filled
 * ahead of the playhead, and what it renders is the driver's own output resampled, not silence.
 */
import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SoundOutput } from '../../src/hal/audio/SoundOutput';

const DATA = process.env['MM_DATA_DIR'] ?? join(process.cwd(), 'MicroMac');
const file = join(DATA, 'DRIVER1.BIN');

class FakeBuffer {
  readonly data: Float32Array;
  constructor(readonly length: number) { this.data = new Float32Array(length); }
  getChannelData(): Float32Array { return this.data; }
}

class FakeContext {
  currentTime = 0;
  sampleRate = 48000;
  readonly scheduled: { at: number; buffer: FakeBuffer }[] = [];
  createGain(): unknown { return { gain: { value: 0 }, connect: () => undefined }; }
  createBuffer(_channels: number, length: number): FakeBuffer { return new FakeBuffer(length); }
  createBufferSource(): unknown {
    const ctx = this;
    let buffer: FakeBuffer | undefined;
    return {
      set buffer(b: FakeBuffer) { buffer = b; },
      get buffer(): FakeBuffer | undefined { return buffer; },
      connect: () => undefined,
      start: (at: number) => ctx.scheduled.push({ at, buffer: buffer! }),
    };
  }
  resume(): Promise<void> { return Promise.resolve(); }
  get destination(): unknown { return {}; }
}

describe.skipIf(!existsSync(file))('sound output', () => {
  it('queues audio ahead of the playhead and plays the song', () => {
    const ctx = new FakeContext();
    vi.stubGlobal('AudioContext', function (this: unknown) { return ctx; });
    const out = new SoundOutput(new Uint8Array(readFileSync(file)));
    out.start();
    expect(out.running).toBe(true);
    out.setSong(1);
    out.pump();
    expect(ctx.scheduled.length).toBeGreaterThan(2);
    const queued = ctx.scheduled.reduce((n, s) => n + s.buffer.length, 0) / ctx.sampleRate;
    expect(queued).toBeGreaterThan(0.1);
    expect(queued).toBeLessThan(0.5);

    const before = ctx.scheduled.length;
    out.pump();
    expect(ctx.scheduled.length).toBe(before);              // nothing more is needed yet
    ctx.currentTime += 0.2;
    out.pump();
    expect(ctx.scheduled.length).toBeGreaterThan(before);

    let peak = 0;
    for (const s of ctx.scheduled) for (const v of s.buffer.data) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeGreaterThan(0.02);                     // the title song is actually playing
    vi.unstubAllGlobals();
  });

  it('drives the engine pause and resume through the audio clock without stopping the song', () => {
    const ctx = new FakeContext();
    vi.stubGlobal('AudioContext', function (this: unknown) { return ctx; });
    const out = new SoundOutput(new Uint8Array(readFileSync(file)));
    out.start();
    out.setSong(1);
    out.engine(0, 0x30, true);
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }   // let the audio thread tick
    expect(out.driver.engineVoiceCount).toBe(1);
    expect(out.songPlaying(1)).toBe(true);

    out.pauseEngines();                                     // applied straight away, not on a queued tick
    expect(out.driver.engineVoiceCount).toBe(0);
    expect(out.songPlaying(1)).toBe(true);                  // the song the pump keeps rendering survives
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }
    expect(out.driver.engineVoiceCount).toBe(0);

    out.resumeEngines();
    out.engine(0, 0x50, true);                              // the first frame after the pause
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }
    expect(out.driver.engineVoiceCount).toBe(1);
    expect(out.songPlaying(1)).toBe(true);
    vi.unstubAllGlobals();
  });

  it('stopAll on the output releases the engine voices on the next audio tick and a re-attack works', () => {
    const ctx = new FakeContext();
    vi.stubGlobal('AudioContext', function (this: unknown) { return ctx; });
    const out = new SoundOutput(new Uint8Array(readFileSync(file)));
    out.start();
    out.engine(0, 0x30, true);
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }
    expect(out.driver.engineVoiceCount).toBe(1);

    out.stopAll();
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }   // the deferred ah=6 runs here
    expect(out.driver.engineVoiceCount).toBe(0);
    expect(out.isPlaying(0x40)).toBe(false);

    out.engine(0, 0x55, true);
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.05; out.pump(); }
    expect(out.isPlaying(0x40)).toBe(true);
    expect(out.driver.engineVoiceCount).toBe(1);
    vi.unstubAllGlobals();
  });
});
