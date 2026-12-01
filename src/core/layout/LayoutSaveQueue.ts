import type { CmsState, LayoutPositionsPatch } from '../cms/types';

export type LayoutSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface LayoutSaveQueueOptions {
  /** Sends one PATCH and resolves with the full CMS state returned by the server. */
  sendPatch: (patch: LayoutPositionsPatch) => Promise<CmsState>;
  /** Applies a drag patch to the locally optimistic state. */
  applyPatch: (state: CmsState, patch: LayoutPositionsPatch) => CmsState;
  /** Returns the current optimistic local state. */
  getState: () => CmsState;
  /** Replaces the local state (optimistic apply, server confirm or rollback). */
  setState: (state: CmsState) => void;
  /** Mirrors state into the 3D scene, edge routes, reticle and group plates. */
  syncEngine?: (state: CmsState) => void;
  /** Drives the saving / saved / error HUD indicator. */
  onStatusChange?: (status: LayoutSaveStatus) => void;
}

/**
 * Coalesces consecutive node/group entries by id, keeping the latest value of
 * each entry. Dragging the same node several times while a save is in flight
 * therefore produces a single merged patch instead of duplicate entries.
 */
export function mergeLayoutPatches(patches: LayoutPositionsPatch[]): LayoutPositionsPatch {
  const nodePositions = new Map<string, [number, number]>();
  const groupBounds = new Map<string, [number, number, number, number]>();

  for (const patch of patches) {
    for (const entry of patch.nodes ?? []) {
      nodePositions.set(entry.id, entry.position);
    }
    for (const entry of patch.groups ?? []) {
      groupBounds.set(entry.id, entry.bounds);
    }
  }

  const merged: LayoutPositionsPatch = {};
  if (nodePositions.size > 0) {
    merged.nodes = Array.from(nodePositions, ([id, position]) => ({ id, position }));
  }
  if (groupBounds.size > 0) {
    merged.groups = Array.from(groupBounds, ([id, bounds]) => ({ id, bounds }));
  }
  return merged;
}

/**
 * Serializes layout persistence for the 3D drag editor.
 *
 * Invariants:
 * - At most one PATCH is in flight at any time. Patches produced while a save
 *   is pending are merged into a single queued patch and sent only after the
 *   previous request settles.
 * - The full CMS state returned by the server is only adopted when there is no
 *   newer local patch waiting to be sent; otherwise the local optimistic state
 *   stays authoritative and the queued patch is persisted next.
 * - A failed save rolls every local surface (cmsState and, when provided, the
 *   Three.js scene) back to the last server-confirmed coordinates, undoing
 *   every unpersisted drag including the one whose request just failed.
 * - Every request is tagged with an epoch. Invalidating the queue (telemetry
 *   mode switch) or disposing it (component unmount) orphans any response that
 *   arrives afterwards: it can neither write state nor touch the indicator.
 */
export class LayoutSaveQueue {
  private readonly options: LayoutSaveQueueOptions;
  private epoch = 0;
  private inFlight = false;
  private pending: LayoutPositionsPatch | null = null;
  private disposed = false;
  /** Last state confirmed by the server; the rollback target on any failure. */
  private lastPersistedState: CmsState;

  constructor(options: LayoutSaveQueueOptions) {
    this.options = options;
    this.lastPersistedState = options.getState();
  }

  /** Records a drag patch: optimistic local apply, then serialized persistence. */
  enqueue(patch: LayoutPositionsPatch): void {
    if (this.disposed) return;
    if ((patch.nodes?.length ?? 0) === 0 && (patch.groups?.length ?? 0) === 0) return;

    this.options.setState(this.options.applyPatch(this.options.getState(), patch));

    if (this.inFlight) {
      this.pending = mergeLayoutPatches(this.pending === null ? [patch] : [this.pending, patch]);
      return;
    }

    this.pending = patch;
    this.dispatchNext();
  }

  /**
   * Bumps the epoch so every already-sent response is discarded. Pending local
   * patches are preserved and re-sent under the new epoch when the scene still
   * exists; an unmounting component calls {@link dispose} to drop everything.
   */
  invalidate(): void {
    if (this.disposed) return;
    this.epoch += 1;

    if (!this.inFlight && this.pending !== null) {
      this.options.onStatusChange?.('saving');
      this.dispatchNext();
    } else if (!this.inFlight) {
      this.options.onStatusChange?.('idle');
    }
  }

  /** Stops the queue permanently and orphans every in-flight response. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.epoch += 1;
    this.inFlight = false;
    this.pending = null;
  }

  /**
   * Starts the next PATCH synchronously so the request is in flight the moment
   * a drag finishes, then settles state on the response microtask.
   */
  private dispatchNext(): void {
    if (this.disposed || this.inFlight || this.pending === null) return;

    const requestEpoch = this.epoch;
    const patch = this.pending;
    this.pending = null;
    this.inFlight = true;

    this.options.onStatusChange?.('saving');

    this.options.sendPatch(patch).then(
      (saved) => this.handleSuccess(requestEpoch, saved),
      () => this.handleFailure(requestEpoch),
    );
  }

  private handleSuccess(requestEpoch: number, saved: CmsState): void {
    if (this.disposed) return;
    this.inFlight = false;

    if (requestEpoch !== this.epoch) {
      // The response belongs to an invalidated epoch (e.g. telemetry mode
      // switched): its payload is discarded, but patches queued meanwhile are
      // still unsaved and must be sent under the current epoch.
      this.dispatchNext();
      return;
    }

    // The server now reflects every patch included in this request.
    this.lastPersistedState = saved;

    if (this.pending !== null) {
      // A newer drag happened while the request was in flight. The server
      // snapshot must never clobber it: keep the optimistic local state and
      // persist the merged pending patch instead.
      this.dispatchNext();
      return;
    }

    // No outstanding local edits: the server snapshot is safe to adopt.
    this.options.setState(saved);
    this.options.onStatusChange?.('saved');
  }

  private handleFailure(requestEpoch: number): void {
    if (this.disposed) return;
    this.inFlight = false;

    if (requestEpoch !== this.epoch) {
      // Orphaned failure: the user already switched context. Never roll back
      // nor touch the indicator; just flush whatever is queued now.
      this.dispatchNext();
      return;
    }

    this.pending = null;

    // Full rollback to the last persisted coordinates: Vue cmsState plus the
    // 3D node meshes, edge routes, selection reticle and group plate/border.
    this.options.setState(this.lastPersistedState);
    this.options.syncEngine?.(this.lastPersistedState);
    this.options.onStatusChange?.('error');
  }
}
