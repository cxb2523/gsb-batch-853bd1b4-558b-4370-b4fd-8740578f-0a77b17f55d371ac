/**
 * Per-pad sequencing for asynchronous sample loads.
 *
 * Dropping a file on a pad starts an async read + decode. If the user changes
 * their mind (drops another file, clears the sample, or switches back to a
 * synthesized model) before that decode finishes, the stale result must not
 * overwrite the newer choice. Each pad carries a monotonically increasing
 * generation token: a load claims a token when it begins and may only apply its
 * result while it still holds the latest one.
 *
 * Pure data (no audio or DOM), so the "last choice wins under rapid switching"
 * rule is directly testable in node.
 */
export class SampleLoadQueue {
  private readonly generations = new Map<string, number>()

  /**
   * Begin a load for `padId` and return its token. Every prior in-flight load
   * for the same pad is now stale, even if it has not resolved yet.
   */
  begin(padId: string): number {
    const next = (this.generations.get(padId) ?? 0) + 1
    this.generations.set(padId, next)
    return next
  }

  /** True when no newer load (or clear/synth switch) has superseded this token. */
  isCurrent(padId: string, token: number): boolean {
    return this.generations.get(padId) === token
  }

  /**
   * Invalidate every in-flight load for the pad without starting a new one.
   * Used when a sample is removed or the pad returns to synthesis: a decode
   * that resolves afterwards must not re-attach the old sample.
   */
  cancel(padId: string): void {
    this.generations.set(padId, (this.generations.get(padId) ?? 0) + 1)
  }

  /** Forget a pad entirely (used by tests / teardown). */
  delete(padId: string): void {
    this.generations.delete(padId)
  }
}
