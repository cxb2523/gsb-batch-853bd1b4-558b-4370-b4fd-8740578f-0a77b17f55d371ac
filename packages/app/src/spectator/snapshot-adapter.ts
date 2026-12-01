// MatchAdapter backed by received snapshots instead of a live local Sim.
//
// SimMatchAdapter (sim-adapter.ts) reads a Sim this client owns and steps
// itself -- correct for an offline/local match. An online spectator does
// not own the authority: it only has the stream of decoded snapshots, so
// its adversary/elimination view and its safe-zone boundary must come from
// those snapshots. The boundary in particular comes from the source's
// monotonic, reset-per-connection SpectatorArenaTracker (arena-tracker.ts),
// fed from the authoritative arena sample the server stamps into every
// snapshot frame -- never re-derived from a partial per-fighter view, which
// is what used to let the ring lag or freeze for an eliminated player.
//
// Kept DOM-free and free of NetMatch's browser dependencies (Renderer,
// AudioManager, InputManager) so it can be unit-tested under `node --test`.
import type { FighterSnapshot } from '@bash-fighter/sim';
import type { FighterMatchStatus, LiveArenaBounds, MatchAdapter } from './types.ts';

/** The snapshot-side state this adapter needs; NetMatch supplies it. */
export interface SpectatorSnapshotSource {
  fighterCount: number;
  /** Latest decoded fighters (one entry per slot). */
  fighters(): readonly FighterSnapshot[];
  /** Latest authoritative boundary from the arena tracker, or null before
   *  the first snapshot since the last reset. */
  arenaBounds(): LiveArenaBounds | null;
  /** Live fighter count from the latest snapshot's arena sample, or null
   *  before the first snapshot since the last reset. */
  aliveCount(): number | null;
  /** Match-over flag (server's matchEnd, or the sim's own end). */
  isOver(): boolean;
}

export class SnapshotMatchAdapter implements MatchAdapter {
  readonly fighterCount: number;
  private readonly source: SpectatorSnapshotSource;

  constructor(source: SpectatorSnapshotSource) {
    this.source = source;
    this.fighterCount = source.fighterCount;
  }

  update(): void {}

  status(index: number): FighterMatchStatus {
    const f = this.source.fighters()[index];
    if (!f) return { eliminated: false, eliminationTick: null, placement: null, koCount: 0 };
    return {
      eliminated: f.eliminated,
      eliminationTick: f.eliminated ? f.eliminatedTick : null,
      placement: f.placement > 0 ? f.placement : null,
      koCount: f.koCount,
    };
  }

  survivorIndices(): number[] {
    const fighters = this.source.fighters();
    const out: number[] = [];
    for (let i = 0; i < this.fighterCount; i++) {
      if (!fighters[i]?.eliminated) out.push(i);
    }
    return out;
  }

  aliveCount(): number {
    return this.source.aliveCount() ?? this.survivorIndices().length;
  }

  liveArenaBounds(): LiveArenaBounds | null {
    return this.source.arenaBounds();
  }

  isMatchOver(): boolean {
    return this.source.isOver();
  }
}
