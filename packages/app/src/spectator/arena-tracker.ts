// Client-side safe-zone boundary tracking for spectators.
//
// The collapsing boundary is a pure function of (tick, alive count, arena
// geometry), but a spectator -- an eliminated player, or a ?watch= link --
// is not running the authoritative sim: it only sees snapshots, and at the
// reduced spectator rate. Re-deriving the boundary locally from whichever
// fighter words happen to be in the latest snapshot drifts (the shrink
// schedule steps every tick, but snapshots arrive at 10-20Hz), and a
// reordered/late packet can make it jump back outwards. The server now
// stamps the authoritative boundary and alive count into every snapshot
// (see WireArenaSample in packages/net/src/protocol.ts); this class is the
// one place a client consumes that, so the spectated boundary is the same
// number the fighters are playing against.
//
// Two rules make it robust against the messy parts of the stream:
//
//  - Monotonic tightening. The schedule only ever closes (alive count
//    never rises, the shrink clock never runs backwards), so a sample is
//    clamped to never expand the rect on any edge or raise the alive
//    count. An out-of-order snapshot can therefore never make the ring
//    bounce back out, even on a connection that reordered frames.
//  - Rebuild-from-latest on reset. reset() throws away everything; the
//    first sample afterwards is adopted verbatim, however different it is
//    from the previous match/connection. That is what a reconnect or a
//    mid-match spectate join calls before its first frame, so it never
//    keeps a stale boundary from the match (or frame) it left.
//
// Deliberately DOM-free and free of any packages/sim import: it only needs
// numbers, so it runs under `node --test` and can be exercised against a
// locally constructed snapshot sequence.
import type { LiveArenaBounds } from './types.ts';

/** One authoritative boundary sample, as carried in a snapshot frame. */
export interface SnapshotArenaSample {
  /** Server tick this sample belongs to -- the only ordering key. */
  tick: number;
  /** Fighters still in the match at `tick` (never rises). */
  aliveCount: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface SpectatorArenaState {
  readonly tick: number;
  readonly aliveCount: number;
  readonly bounds: LiveArenaBounds;
}

function isFiniteBounds(sample: SnapshotArenaSample): boolean {
  const { minX, maxX, minY, maxY } = sample;
  if (![minX, maxX, minY, maxY].every((v) => Number.isFinite(v))) return false;
  if (!Number.isFinite(sample.tick) || !Number.isFinite(sample.aliveCount)) return false;
  return minX <= maxX && minY <= maxY;
}

export class SpectatorArenaTracker {
  private state: SpectatorArenaState | null = null;

  /** Drop all tracked state. Call on reconnect, on a new match, and when
   *  the spectator stops watching: the next sample is adopted fresh rather
   *  than clamped against a boundary from a match/connection that is over. */
  reset(): void {
    this.state = null;
  }

  /** The current authoritative sample, or null before the first one since
   *  the last reset(). */
  current(): SpectatorArenaState | null {
    return this.state;
  }

  /** Current boundary, or null before the first sample after reset(). */
  bounds(): LiveArenaBounds | null {
    return this.state ? this.state.bounds : null;
  }

  aliveCount(): number | null {
    return this.state ? this.state.aliveCount : null;
  }

  /** Apply one snapshot's arena sample. Returns the effective boundary
   *  after monotonic clamping, or the unchanged current boundary when the
   *  sample is stale, duplicate or malformed (never null once a first
   *  sample has been adopted; null only for an invalid very first sample).
   *
   *    - no state yet        -> adopt verbatim (rebuild-from-latest)
   *    - sample.tick <= known -> ignore (out of order / duplicate)
   *    - newer tick          -> adopt, clamped so no edge expands and the
   *                             alive count never rises
   */
  ingest(sample: SnapshotArenaSample): LiveArenaBounds | null {
    if (!isFiniteBounds(sample)) return this.state ? this.state.bounds : null;

    if (this.state === null) {
      this.state = {
        tick: sample.tick,
        aliveCount: sample.aliveCount,
        bounds: { minX: sample.minX, maxX: sample.maxX, minY: sample.minY, maxY: sample.maxY },
      };
      return this.state.bounds;
    }

    // A snapshot older than (or the same as) the one already applied can
    // only carry an equal-or-wider ring; it is exactly the "late packet"
    // case that used to bounce the boundary back out. Drop it.
    if (sample.tick <= this.state.tick) return this.state.bounds;

    const prev = this.state;
    const bounds: LiveArenaBounds = {
      // Shrinking means min edges rise and max edges fall. Clamp to the
      // union that can only be <= the previous rect, so the ring is
      // monotonically closing no matter what an individual sample says.
      minX: Math.max(prev.bounds.minX, sample.minX),
      maxX: Math.min(prev.bounds.maxX, sample.maxX),
      minY: Math.max(prev.bounds.minY, sample.minY),
      maxY: Math.min(prev.bounds.maxY, sample.maxY),
    };
    this.state = {
      tick: sample.tick,
      aliveCount: Math.min(prev.aliveCount, sample.aliveCount),
      bounds,
    };
    return bounds;
  }
}
