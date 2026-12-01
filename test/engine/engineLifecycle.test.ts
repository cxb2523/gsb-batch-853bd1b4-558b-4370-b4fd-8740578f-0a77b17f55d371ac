/**
 * Engine-voice lifecycle on the OPL2 sound driver (src/engine/sound/driver.ts), the four paths the race
 * relies on:
 *
 *  - stopAll releases every engine voice on the next tick, and the same car's engine can re-attack;
 *  - the race pause parks the engine voices without touching the song or ordinary effects, and resume
 *    restarts them at the pitch the car currently has;
 *  - setSong frees the channels old engine records held so the new song's tracks start;
 *  - engine(car, pitch, false) ends the looping sequence and gives the channel back.
 *
 * These run against a hand-built driver image (syntheticDriver.ts), so unlike the DRIVER1.BIN tests they
 * do not skip when the game folder is absent.
 */
import { describe, it, expect } from 'vitest';
import { SoundDriver } from '../../src/engine/sound/driver';
import { syntheticDriverImage, ChipProbe } from './syntheticDriver';

function boot(): { d: SoundDriver; probe: ChipProbe; image: Uint8Array } {
  const image = syntheticDriverImage();
  const probe = new ChipProbe();
  const d = new SoundDriver(image, probe);
  d.init();
  probe.clear();
  return { d, probe, image };
}

/** The driver keeps its own copy of the image (the constructor slices), so the records are read there. */
function driverBytes(d: SoundDriver): Uint8Array { return (d as unknown as { data: Uint8Array }).data; }

/** Run n driver ticks. */
function ticks(d: SoundDriver, n: number): void { for (let i = 0; i < n; i++) d.tick(); }

/** Every key-on/key-off event the probe saw, flattened across the nine OPL channels. */
const flatKeyEvents = (probe: ChipProbe): boolean[] => [...probe.keyEvents().values()].flat();

/** The OPL channels an engine voice (sound 0x40 and up) ever keyed on, via the driver's slot state. */
function engineChannelSet(d: SoundDriver): Set<number> {
  return new Set(d.engineChannels().values());
}

describe('engine voice lifecycle', () => {
  it('starts an engine voice and bends its pitch without retriggering the note', () => {
    const { d, probe } = boot();
    d.engine(0, 0x30, true);
    d.tick();                                        // ah=5 only queues: the tick gives it a channel
    expect(d.isPlaying(0x40)).toBe(true);
    expect(d.engineVoiceCount).toBe(1);
    expect(flatKeyEvents(probe)).toEqual([true]);    // one key-on, on one channel

    probe.clear();
    for (let i = 0; i < 30; i++) { d.engine(0, 0x30 + (i & 0x0F), true); d.tick(); }
    const whileBending = flatKeyEvents(probe);
    expect(whileBending).not.toContain(true);        // the held note is never struck again
    expect(whileBending).not.toContain(false);       // and never released while it runs
    expect(d.engineVoiceCount).toBe(1);
  });

  it('releases every engine voice on the next tick after stopAll, then lets the same car re-attack', () => {
    const { d, probe } = boot();
    d.engine(0, 0x30, true);
    d.engine(1, 0x40, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(2);
    const engineHeld = probe.heldChannels().size;
    expect(engineHeld).toBe(2);

    d.stopAll();
    d.tick();                                        // ah=6 is deferred to the next tick, as in the driver
    expect(d.engineVoiceCount).toBe(0);
    for (const sound of [0x40, 0x41]) expect(d.isPlaying(sound)).toBe(false);
    expect(probe.heldChannels().size).toBe(0);       // the chip keyed every OPL channel off
    // the records themselves are parked at end-of-sequence: nothing can loop out of a stale record
    const data = driverBytes(d);
    for (let car = 0; car < 4; car++) expect(data[8 + car * 16 + 0x0C]).toBe(0x91);

    probe.clear();
    d.engine(0, 0x55, true);                         // the same car, a new pitch
    d.tick();
    expect(d.isPlaying(0x40)).toBe(true);
    expect(d.engineVoiceCount).toBe(1);
    expect(data[8 + 0x0C]).toBe(0x98);               // engine() restored the loop before requeueing
    expect(flatKeyEvents(probe)).toEqual([true]);    // a fresh key-on: a real re-attack
  });

  it('also drops an engine note queued but not yet started when stopAll lands', () => {
    const { d } = boot();
    for (let n = 0; n < 16; n++) d.play(1);          // fill the slots and channels so the engine waits
    d.engine(2, 0x30, true);
    d.stopAll();
    d.tick();
    expect(d.engineVoiceCount).toBe(0);
    expect(d.isPlaying(0x42)).toBe(false);
    ticks(d, 20);                                    // nothing queued can start it later either
    expect(d.isPlaying(0x42)).toBe(false);
  });

  it('pause parks the engine voices but leaves a playing song and the effects alone', () => {
    const { d, probe } = boot();
    d.setSong(1);
    d.tick();
    expect(d.songPlaying(1)).toBe(true);
    d.engine(0, 0x30, true);
    d.play(1);                                       // an ordinary sound effect, queued like the race does
    d.tick();
    expect(d.engineVoiceCount).toBe(1);
    expect(d.isPlaying(1)).toBe(true);
    const engineChans = engineChannelSet(d);
    expect(engineChans.size).toBe(1);                // the engine owns exactly one OPL channel
    const heldAtPause = probe.heldChannels();
    expect([...engineChans].every(c => heldAtPause.has(c))).toBe(true);
    const nonEngineHeld = [...heldAtPause].filter(c => !engineChans.has(c)).length;
    expect(nonEngineHeld).toBeGreaterThanOrEqual(1); // the song/effect sound alongside it

    d.pauseEngines();                                // immediate: the next audio tick has no engine slot
    expect(d.engineVoiceCount).toBe(0);
    expect(d.isPlaying(0x40)).toBe(false);
    expect(d.songPlaying(1)).toBe(true);             // the song was not stopped
    expect(d.isPlaying(1)).toBe(true);               // and neither was the effect
    // the engine's own channel went off while every non-engine channel stayed held
    const heldAfter = probe.heldChannels();
    expect([...engineChans].some(c => heldAfter.has(c))).toBe(false);
    expect(heldAfter.size).toBe(nonEngineHeld);

    // While the pause screen is up the race issues no engine() calls (its frame loop is parked), so tick
    // the driver the way the audio thread does and check nothing engine-like comes back.
    ticks(d, 20);
    expect(d.engineVoiceCount).toBe(0);
    expect(d.songPlaying(1)).toBe(true);

    d.resumeEngines();
    probe.clear();
    d.engine(0, 0x50, true);                         // the first frame after the pause
    d.tick();
    expect(d.isPlaying(0x40)).toBe(true);            // the note is back, at the pitch the car now has
    expect(d.engineVoiceCount).toBe(1);
    const restarted = [...engineChannelSet(d)];
    expect(restarted).toHaveLength(1);
    // a fresh key-on landed on the restarted engine's channel (the song's events live on other channels)
    expect(probe.keyEvents().get(restarted[0]!)).toEqual([true]);
    ticks(d, 10);
    expect(d.songPlaying(1)).toBe(true);             // the song ran straight through all of it
  });

  it('an engine() call arriving during the pause cannot restart the parked voice', () => {
    const { d, probe } = boot();
    d.engine(0, 0x30, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(1);
    d.pauseEngines();
    probe.clear();
    expect(d.engineVoiceCount).toBe(0);
    for (let i = 0; i < 10; i++) { d.engine(0, 0x40 + i, true); d.tick(); }
    expect(d.engineVoiceCount).toBe(0);              // the guard swallows the queue request
    expect(probe.writes).toHaveLength(0);            // not a single register write came out of it
    d.resumeEngines();
    d.engine(0, 0x50, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(1);
  });

  it('pause is idempotent and resume before any pause is harmless', () => {
    const { d } = boot();
    d.resumeEngines();
    d.engine(0, 0x30, true);
    d.tick();
    d.pauseEngines();
    d.pauseEngines();
    expect(d.engineVoiceCount).toBe(0);
    d.resumeEngines();
    d.engine(0, 0x30, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(1);
  });

  it('setSong frees the channels the engines held and the new song starts cleanly', () => {
    const { d, probe } = boot();
    d.engine(0, 0x30, true);
    d.engine(1, 0x40, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(2);

    d.setSong(2);                                    // the request takes effect on the next tick
    d.tick();
    expect(d.engineVoiceCount).toBe(0);              // old engine records no longer occupy a channel
    expect(d.songPlaying(2)).toBe(true);
    expect(probe.heldChannels().size).toBeGreaterThan(0);  // the new song's track is sounding

    d.engine(2, 0x30, true);                         // a car under the new song still gets a voice
    d.tick();
    expect(d.isPlaying(0x42)).toBe(true);
    ticks(d, 40);
    expect(d.songPlaying(2)).toBe(true);             // the song's loop keeps playing alongside it
    expect(d.engineVoiceCount).toBe(1);
  });

  it('a setSong requested while engines keep being written still starts on the next tick', () => {
    const { d } = boot();
    d.engine(0, 0x30, true);
    d.tick();
    d.setSong(1);
    d.tick();                                        // startSong runs before the queue is processed
    expect(d.songPlaying(1)).toBe(true);
    expect(d.engineVoiceCount).toBe(0);              // the old engine was keyed off for the new track
  });

  it('ends the engine sequence and releases the channel when the car stops', () => {
    const { d, probe } = boot();
    d.engine(0, 0x30, true);
    d.tick();
    expect(d.isPlaying(0x40)).toBe(true);

    d.engine(0, 0, false);                           // fn 7b46: pitch 0 means the record must end
    ticks(d, 20);
    expect(d.isPlaying(0x40)).toBe(false);
    expect(d.engineVoiceCount).toBe(0);
    expect(probe.heldChannels().size).toBe(0);
    ticks(d, 100);                                   // and it must not come back round on the loop
    expect(d.engineVoiceCount).toBe(0);
  });

  it('a stopped engine leaves its channel free for another car', () => {
    const { d } = boot();
    d.engine(0, 0x30, true);
    d.engine(1, 0x30, true);
    d.engine(2, 0x30, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(3);
    d.engine(1, 0, false);
    ticks(d, 20);
    expect(d.isPlaying(0x41)).toBe(false);
    expect(d.engineVoiceCount).toBe(2);
    d.engine(3, 0x30, true);
    d.tick();
    expect(d.isPlaying(0x43)).toBe(true);            // the freed slot/channel is reusable
    expect(d.engineVoiceCount).toBe(3);
  });

  it('never loops a stopped engine, even over a long run with all four cars', () => {
    const { d } = boot();
    for (let car = 0; car < 4; car++) d.engine(car, 0x30, true);
    d.tick();
    expect(d.engineVoiceCount).toBe(4);
    for (let car = 0; car < 4; car++) d.engine(car, 0, false);
    ticks(d, 500);                                   // far longer than any record's loop period
    expect(d.engineVoiceCount).toBe(0);
    for (let car = 0; car < 4; car++) expect(d.isPlaying(0x40 + car)).toBe(false);
    // every record now carries the end-of-sequence command rather than the loop jump
    const data = driverBytes(d);
    for (let car = 0; car < 4; car++) expect(data[8 + car * 16 + 0x0C]).toBe(0x91);
  });
});
