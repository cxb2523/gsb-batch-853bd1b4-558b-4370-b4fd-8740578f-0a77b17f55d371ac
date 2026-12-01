/**
 * A stand-in for DRIVER1.BIN, small enough to read in a sitting: the real file is a 28 KB dump the tests
 * skip when the game folder is absent, so the engine-voice lifecycle (stopAll, the race pause, setSong and
 * the running=false end) is checked against this hand-built image instead. It carries only what
 * SoundDriver reaches for: the pointer words, the frequency and channel tables, the four 16-byte engine
 * records at 0x0008, one sound-bank effect and two one-track songs.
 */
import type { OplSink } from '../../src/engine/sound/driver';
import { OPL2 } from '../../src/engine/sound/opl2';

const SIZE = 0x1600;

const OPS: readonly (readonly [number, number])[] = [
  [0x00, 0x03], [0x01, 0x04], [0x02, 0x05], [0x08, 0x0B], [0x09, 0x0C], [0x0A, 0x0D],
  [0x10, 0x13], [0x11, 0x14], [0x12, 0x15],
];

/** The four engine records the game rewrites, laid out as fn 7b46 expects (see re/notes/90-sound.md). */
export const ENGINE_RECORD = [0x00, 0x92, 0x70, 0x00, 0x9c, 0x00, 0x23, 0x7f, 0x01, 0x95, 0x30, 0x00, 0x98, 0x00, 0x00, 0x00];

export function syntheticDriverImage(): Uint8Array {
  const image = new Uint8Array(SIZE);
  const w16 = (at: number, v: number): void => { image[at] = v & 0xFF; image[at + 1] = (v >> 8) & 0xFF; };

  w16(0x13F0, 0x1400);              // song bank
  w16(0x13F2, 0x1500);              // sound bank
  w16(0x13F4, 0x1540);              // instrument records
  // The sequencer rate is rate32(TEMPO_A*TEMPO_B, perMinute), 16.16 fixed point. A song header's tempo
  // word writes TEMPO_A and zeroes TEMPO_B, so a big rate has to come from a small perMinute: use the
  // largest PIT divisor the driver accepts and a high TEMPO_A, and a sequencer tick lands every driver tick.
  w16(0x1254, 0xFFFF);
  image[0x125E] = 0xFF;
  image[0x125F] = 0x10;
  OPS.forEach(([a, b], i) => w16(0x1038 + i * 2, a | (b << 8)));
  // The silence list fn 080f walks: register/value pairs terminated by 0000. Mirror the real driver's
  // job of keying all nine channels off (0xb0..0xb8 with the key-on bit clear), then stop.
  for (let chan = 0; chan < 9; chan++) w16(0x104A + chan * 2, 0x00B0 + chan);
  image[0x104A + 9 * 2] = 0; image[0x104B + 9 * 2] = 0;
  for (let i = 0; i < 0x300; i++) w16(0x0A38 + i * 2, 0x100 + i);
  for (let i = 0; i < 128; i++) image[0x09D3 + i] = (i >> 3) << 2;
  for (let i = 0; i < 256; i++) image[0x10CC + i] = i < 128 ? 0x3F - (i >> 2) : 0;

  for (let car = 0; car < 4; car++) image.set(ENGINE_RECORD, 8 + car * 16);

  // sound bank at 0x1500: one effect, sound 1 = a note followed by the end-of-sequence command
  image[0x1500] = 1;
  w16(0x1501, 0x10);
  w16(0x1510, 0x20);
  image.set([0x00, 0x40, 0x7F, 0x00, 0x91], 0x1520);

  // song bank at 0x1400: two songs, one track each, each a held note on a loop
  image[0x1400] = 2;
  w16(0x1401, 0x10);
  w16(0x1410, 0x20);                 // song 1 header at 0x1420
  w16(0x1412, 0x30);                 // song 2 header at 0x1430
  for (const h of [0x1420, 0x1430]) {
    // tempo word: the port's startSong writes both bytes (TEMPO_A then TEMPO_B), so put a high factor in
    // the high byte to keep rate32's numerator above one 16.16 tick per driver tick after the song starts
    w16(h, 0x10FF);
    image[h + 2] = 1;
    w16(h + 3, h - 0x1400 + 0x40);   // tracks at 0x1460 and 0x1470
  }
  image.set([0x00, 0x92, 0x70, 0x00, 0x40, 0x7F, 0x00, 0x98], 0x1460);
  image.set([0x00, 0x92, 0x71, 0x00, 0x40, 0x7F, 0x00, 0x98], 0x1470);
  return image;
}

/**
 * The real OPL2 plus a write log: the chip answers which channels are actually keyed on (the driver's
 * register shadow suppresses redundant writes, so the log alone cannot tell a held note from a freed one),
 * and the log answers whether a key-on was sent at all.
 */
export class ChipProbe implements OplSink {
  readonly opl = new OPL2();
  readonly writes: [number, number][] = [];
  write(reg: number, value: number): void {
    this.writes.push([reg, value]);
    this.opl.write(reg, value);
  }
  clear(): void { this.writes.length = 0; }

  /** Per OPL channel, the chronological key-on (true) / key-off (false) writes it received. */
  keyEvents(): Map<number, boolean[]> {
    const out = new Map<number, boolean[]>();
    for (const [r, v] of this.writes) {
      if (r < 0xB0 || r > 0xB8) continue;
      const list = out.get(r - 0xB0) ?? [];
      list.push((v & 0x20) !== 0);
      out.set(r - 0xB0, list);
    }
    return out;
  }

  /** OPL channels the chip itself still considers keyed on (its current state, not the write history). */
  heldChannels(): Set<number> {
    return new Set(this.opl.keyedOnChannels());
  }
}
