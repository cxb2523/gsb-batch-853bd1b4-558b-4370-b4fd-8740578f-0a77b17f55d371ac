import { describe, expect, it } from 'vitest';
import {
  LayoutSaveQueue,
  mergeLayoutPatches,
  type LayoutSaveStatus,
} from '../../src/core/layout/LayoutSaveQueue';
import type { CmsState, LayoutPositionsPatch } from '../../src/core/cms/types';
import type { TopologySchema } from '../../src/core/telemetry/types';

function createTopology(): TopologySchema {
  return {
    groups: [
      { id: 'zone-a', label: 'ZONE A', color: '#2C3036', bounds: [0, 0, 4, 4] },
      { id: 'zone-b', label: 'ZONE B', color: '#2C3036', bounds: [6, 0, 3, 3] },
    ],
    nodes: [
      { id: 'node-1', label: 'NODE 1', type: 'server', groupId: 'zone-a', position: [1, 1] },
      { id: 'node-2', label: 'NODE 2', type: 'db', groupId: 'zone-a', position: [2, 2] },
      { id: 'node-3', label: 'NODE 3', type: 'cache', groupId: 'zone-b', position: [7, 1] },
    ],
    edges: [{ id: 'edge-1', from: 'node-1', to: 'node-2' }],
  };
}

function createState(): CmsState {
  return {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    topology: createTopology(),
    categories: [],
    projects: [],
  };
}

function applyPatch(state: CmsState, patch: LayoutPositionsPatch): CmsState {
  const nodePositions = new Map((patch.nodes ?? []).map((entry) => [entry.id, entry.position]));
  const groupBounds = new Map((patch.groups ?? []).map((entry) => [entry.id, entry.bounds]));
  return {
    ...state,
    topology: {
      ...state.topology,
      // Copy nested arrays so pre-request snapshots stay frozen, mirroring the
      // component's fully immutable applyLayoutPatchLocally.
      nodes: state.topology.nodes.map((node) => {
        const position = nodePositions.get(node.id);
        return position === undefined
          ? { ...node, position: [...node.position] }
          : { ...node, position: [...position] };
      }),
      groups: state.topology.groups.map((group) => {
        const bounds = groupBounds.get(group.id);
        return bounds === undefined
          ? { ...group, bounds: [...group.bounds] }
          : { ...group, bounds: [...bounds] };
      }),
      edges: state.topology.edges.map((edge) => ({ ...edge })),
    },
  };
}

function cloneState(state: CmsState): CmsState {
  return {
    ...state,
    topology: {
      groups: state.topology.groups.map((group) => ({ ...group, bounds: [...group.bounds] })),
      nodes: state.topology.nodes.map((node) => ({ ...node, position: [...node.position] })),
      edges: state.topology.edges.map((edge) => ({ ...edge })),
    },
  };
}

interface PendingRequest {
  patch: LayoutPositionsPatch;
  resolve: (state: CmsState) => void;
  reject: (error: Error) => void;
}

class FakeServer {
  readonly requests: PendingRequest[] = [];
  readonly receivedPatches: LayoutPositionsPatch[] = [];

  send = (patch: LayoutPositionsPatch): Promise<CmsState> => {
    this.receivedPatches.push(patch);
    return new Promise<CmsState>((resolve, reject) => {
      this.requests.push({ patch, resolve, reject });
    });
  };

  get inFlight(): number {
    return this.requests.length;
  }

  resolveNext(serverState: CmsState): void {
    const request = this.requests.shift();
    if (request === undefined) throw new Error('No in-flight request to resolve');
    request.resolve(serverState);
  }

  rejectNext(message = 'boom'): void {
    const request = this.requests.shift();
    if (request === undefined) throw new Error('No in-flight request to reject');
    request.reject(new Error(message));
  }
}

function createHarness() {
  let state = createState();
  const server = new FakeServer();
  const statuses: LayoutSaveStatus[] = [];
  const syncedEngineStates: CmsState[] = [];

  const queue = new LayoutSaveQueue({
    sendPatch: server.send,
    applyPatch,
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    syncEngine: (next) => {
      syncedEngineStates.push(next);
    },
    onStatusChange: (status) => {
      statuses.push(status);
    },
  });

  return {
    queue,
    server,
    statuses,
    syncedEngineStates,
    getState: () => state,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('mergeLayoutPatches', () => {
  it('coalesces repeated node and group entries keeping the latest value', () => {
    const merged = mergeLayoutPatches([
      {
        nodes: [
          { id: 'node-1', position: [3, 3] },
          { id: 'node-2', position: [4, 4] },
        ],
        groups: [{ id: 'zone-a', bounds: [1, 1, 4, 4] }],
      },
      {
        nodes: [
          { id: 'node-1', position: [5, 5] },
          { id: 'node-3', position: [8, 2] },
        ],
        groups: [{ id: 'zone-a', bounds: [2, 2, 4, 4] }],
      },
    ]);

    expect(merged.nodes).toEqual([
      { id: 'node-1', position: [5, 5] },
      { id: 'node-2', position: [4, 4] },
      { id: 'node-3', position: [8, 2] },
    ]);
    expect(merged.groups).toEqual([{ id: 'zone-a', bounds: [2, 2, 4, 4] }]);
  });

  it('returns an empty patch when nothing was queued', () => {
    expect(mergeLayoutPatches([])).toEqual({});
  });
});

describe('LayoutSaveQueue', () => {
  it('keeps at most one request in flight and merges patches produced while saving', async () => {
    const { queue, server, getState } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    expect(server.inFlight).toBe(1);
    expect(getState().topology.nodes[0].position).toEqual([3, 3]);

    queue.enqueue({ nodes: [{ id: 'node-1', position: [4, 4] }] });
    queue.enqueue({
      nodes: [{ id: 'node-2', position: [9, 9] }],
      groups: [{ id: 'zone-a', bounds: [1, 1, 4, 4] }],
    });

    // Consecutive drags never open a second HTTP request.
    expect(server.inFlight).toBe(1);
    expect(getState().topology.nodes[0].position).toEqual([4, 4]);

    server.resolveNext(cloneState(getState()));
    await flush();

    // The merged pending patch is sent only after the first save succeeds.
    expect(server.inFlight).toBe(1);
    expect(server.receivedPatches[1]).toEqual({
      nodes: [
        { id: 'node-1', position: [4, 4] },
        { id: 'node-2', position: [9, 9] },
      ],
      groups: [{ id: 'zone-a', bounds: [1, 1, 4, 4] }],
    });

    const finalServerState = cloneState(getState());
    finalServerState.version = 2;
    server.resolveNext(finalServerState);
    await flush();

    expect(server.inFlight).toBe(0);
    expect(getState().version).toBe(2);
  });

  it('adopts the server snapshot only when no newer local patch is pending', async () => {
    const { queue, server, getState } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });

    // Stale snapshot: server "echoes" older coordinates for node-1 while the
    // user already queued a newer drag during the in-flight request.
    queue.enqueue({ nodes: [{ id: 'node-1', position: [8, 8] }] });

    const stale = cloneState(createState());
    stale.topology.nodes[0].position = [3, 3];
    server.resolveNext(stale);
    await flush();

    // Local optimistic coordinates survive; the stale response is not adopted.
    expect(getState().topology.nodes[0].position).toEqual([8, 8]);
    expect(server.inFlight).toBe(1);

    server.resolveNext(cloneState(getState()));
    await flush();
    expect(getState().topology.nodes[0].position).toEqual([8, 8]);
  });

  it('rolls local state and engine surfaces back to last persisted coordinates on failure', async () => {
    const { queue, server, getState, syncedEngineStates, statuses } = createHarness();
    const before = cloneState(getState());

    queue.enqueue({
      nodes: [
        { id: 'node-1', position: [5, 5] },
        { id: 'node-2', position: [6, 6] },
      ],
      groups: [{ id: 'zone-a', bounds: [2, 2, 9, 9] }],
    });
    expect(getState().topology.nodes[0].position).toEqual([5, 5]);

    // A second drag while the first save is pending must also be discarded on
    // failure: the UI has to match the last persisted state exactly.
    queue.enqueue({ nodes: [{ id: 'node-1', position: [7, 7] }] });
    server.rejectNext();
    await flush();

    expect(server.inFlight).toBe(0);
    expect(getState()).toEqual(before);
    expect(getState().topology.nodes[0].position).toEqual([1, 1]);
    expect(getState().topology.nodes[1].position).toEqual([2, 2]);
    expect(getState().topology.groups[0].bounds).toEqual([0, 0, 4, 4]);

    // The 3D scene receives exactly one rollback snapshot with pre-save data.
    expect(syncedEngineStates).toHaveLength(1);
    expect(syncedEngineStates[0]).toEqual(before);
    expect(statuses.at(-1)).toBe('error');
  });

  it('discards responses that arrive after invalidate and keeps queued work', async () => {
    const { queue, server, getState, statuses, syncedEngineStates } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    queue.enqueue({ nodes: [{ id: 'node-1', position: [4, 4] }] });

    // Telemetry mode switch: every already-sent response is now orphaned.
    queue.invalidate();
    server.resolveNext(cloneState(createState()));
    await flush();

    // Orphaned success neither overwrites local state nor flips the indicator.
    expect(getState().topology.nodes[0].position).toEqual([4, 4]);
    expect(statuses).not.toContain('saved');

    // The pending patch is re-sent under the new epoch and completes normally.
    expect(server.inFlight).toBe(1);
    expect(server.receivedPatches.at(-1)).toEqual({
      nodes: [{ id: 'node-1', position: [4, 4] }],
    });
    server.resolveNext(cloneState(getState()));
    await flush();
    expect(statuses.at(-1)).toBe('saved');
    expect(syncedEngineStates).toHaveLength(0);
  });

  it('ignores failure responses that arrive after invalidate without rollback', async () => {
    const { queue, server, getState, statuses, syncedEngineStates } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    queue.invalidate();
    server.rejectNext();
    await flush();

    expect(getState().topology.nodes[0].position).toEqual([3, 3]);
    expect(statuses).not.toContain('error');
    expect(syncedEngineStates).toHaveLength(0);
  });

  it('drops every response and pending patch after dispose', async () => {
    const { queue, server, getState, statuses } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    queue.enqueue({ nodes: [{ id: 'node-2', position: [9, 9] }] });
    queue.dispose();

    server.resolveNext(cloneState(createState()));
    await flush();

    expect(getState().topology.nodes[0].position).toEqual([3, 3]);
    expect(getState().topology.nodes[1].position).toEqual([9, 9]);
    expect(server.inFlight).toBe(0);
    expect(statuses).toEqual(['saving']);

    // A post-dispose enqueue is a no-op.
    queue.enqueue({ nodes: [{ id: 'node-1', position: [1, 1] }] });
    expect(server.receivedPatches).toHaveLength(1);
  });

  it('emits saving then saved with the 2-second reset owned by the component', async () => {
    const { queue, server, statuses } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    expect(statuses).toEqual(['saving']);

    server.resolveNext(cloneState(createState()));
    await flush();
    expect(statuses).toEqual(['saving', 'saved']);
  });

  it('ignores empty patches without issuing a request', () => {
    const { queue, server } = createHarness();
    queue.enqueue({});
    expect(server.inFlight).toBe(0);
    expect(server.receivedPatches).toHaveLength(0);
  });

  it('rolls back to the last successful save, not the initial coordinates', async () => {
    const { queue, server, getState, syncedEngineStates } = createHarness();

    // First drag is persisted: it becomes the new rollback baseline.
    queue.enqueue({ nodes: [{ id: 'node-1', position: [5, 5] }] });
    server.resolveNext(cloneState(getState()));
    await flush();
    expect(getState().topology.nodes[0].position).toEqual([5, 5]);

    // Second save fails after more optimistic drags.
    queue.enqueue({ nodes: [{ id: 'node-1', position: [6, 6] }] });
    queue.enqueue({ nodes: [{ id: 'node-1', position: [7, 7] }] });
    server.rejectNext();
    await flush();

    // Everything unpersisted is undone down to the confirmed [5, 5], not [1, 1].
    expect(getState().topology.nodes[0].position).toEqual([5, 5]);
    expect(syncedEngineStates).toHaveLength(1);
    expect(syncedEngineStates[0].topology.nodes[0].position).toEqual([5, 5]);
  });

  it('continues accepting new drags after a rollback', async () => {
    const { queue, server, getState, statuses } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [5, 5] }] });
    server.rejectNext();
    await flush();
    expect(getState().topology.nodes[0].position).toEqual([1, 1]);

    queue.enqueue({ nodes: [{ id: 'node-1', position: [2.5, 2.5] }] });
    expect(server.inFlight).toBe(1);
    server.resolveNext(cloneState(getState()));
    await flush();

    expect(getState().topology.nodes[0].position).toEqual([2.5, 2.5]);
    expect(statuses.at(-1)).toBe('saved');
  });

  it('never calls engine sync on successful saves', async () => {
    const { queue, server, syncedEngineStates } = createHarness();
    queue.enqueue({ nodes: [{ id: 'node-1', position: [5, 5] }] });
    server.resolveNext(cloneState(createState()));
    await flush();
    expect(syncedEngineStates).toHaveLength(0);
  });

  it('coalesces interspersed node and group drags into one pending request', async () => {
    const { queue, server } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    queue.enqueue({ groups: [{ id: 'zone-b', bounds: [6, 1, 3, 3] }] });
    queue.enqueue({ nodes: [{ id: 'node-1', position: [4, 4] }] });

    expect(server.inFlight).toBe(1);
    server.resolveNext(cloneState(createState()));
    await flush();

    expect(server.receivedPatches[1]).toEqual({
      nodes: [{ id: 'node-1', position: [4, 4] }],
      groups: [{ id: 'zone-b', bounds: [6, 1, 3, 3] }],
    });
  });

  it('re-sends pending work after an orphaned response frees the flight slot', async () => {
    const { queue, server, getState, statuses } = createHarness();

    queue.enqueue({ nodes: [{ id: 'node-1', position: [3, 3] }] });
    queue.enqueue({ nodes: [{ id: 'node-1', position: [4, 4] }] });
    queue.invalidate();

    // First request is orphaned by the epoch bump; the pending patch must be
    // re-sent automatically once the flight slot is released.
    server.resolveNext(cloneState(createState()));
    await flush();

    expect(server.inFlight).toBe(1);
    expect(server.receivedPatches.at(-1)).toEqual({
      nodes: [{ id: 'node-1', position: [4, 4] }],
    });
    expect(getState().topology.nodes[0].position).toEqual([4, 4]);

    server.resolveNext(cloneState(getState()));
    await flush();
    expect(statuses.at(-1)).toBe('saved');
  });
});
