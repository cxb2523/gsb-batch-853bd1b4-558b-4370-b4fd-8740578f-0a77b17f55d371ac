import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BVHBuilder } from '../src/core/BVHBuilder';

// Mock WebGPU globals in Node
(globalThis as any).GPUBufferUsage = {
  STORAGE: 128,
  COPY_SRC: 4,
  COPY_DST: 8,
  UNIFORM: 64,
  MAP_READ: 1,
  MAP_WRITE: 2
};
(globalThis as any).GPUMapMode = {
  READ: 1,
  WRITE: 2
};

interface MockBuffer {
  label: string;
  size: number;
  usage: number;
  contents: Uint32Array;
  destroy: ReturnType<typeof vi.fn>;
  destroyed: boolean;
  mapAsync: ReturnType<typeof vi.fn>;
  getMappedRange: ReturnType<typeof vi.fn>;
  unmap: ReturnType<typeof vi.fn>;
}

/**
 * Builds an isolated mock GPUDevice.
 * @param options.seedIndices when true, every sort-index buffer is pre-filled
 *        with a reversed permutation so the readback returns deterministic,
 *        out-of-order "sorted" indices without running a real GPU sort.
 * @param options.submitError when set, queue.submit throws this error
 *        synchronously, matching WebGPU validation behavior on a bad commit.
 * @param options.workDoneError when set, onSubmittedWorkDone rejects,
 *        simulating the GPU work failing asynchronously after submission.
 */
function createMockDevice(
  options: { seedIndices?: boolean; submitError?: Error; workDoneError?: Error } = {}
) {
  const createdBuffers: MockBuffer[] = [];

  const makeBuffer = (descriptor: any): MockBuffer => {
    const count = Math.floor(descriptor.size / 4);
    const contents = new Uint32Array(count);
    // Identity by default; seed the sort index buffers with a reversed
    // permutation to emulate the GPU reordering splats by Morton code.
    for (let i = 0; i < count; i++) {
      contents[i] = options.seedIndices && String(descriptor.label).includes('sort-indices')
        ? count - 1 - i
        : i;
    }

    const buffer: MockBuffer = {
      label: descriptor.label ?? '',
      size: descriptor.size,
      usage: descriptor.usage,
      contents,
      destroyed: false,
      destroy: vi.fn(function (this: MockBuffer) {
        this.destroyed = true;
      }),
      mapAsync: vi.fn(async () => undefined),
      getMappedRange: vi.fn(function (this: MockBuffer) {
        return this.contents.buffer.slice(0);
      }),
      unmap: vi.fn()
    };
    createdBuffers.push(buffer);
    return buffer;
  };

  const mockPass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn()
  };

  const makeEncoder = () => ({
    beginComputePass: vi.fn().mockReturnValue(mockPass),
    copyBufferToBuffer: vi.fn(
      (src: MockBuffer, srcOffset: number, dst: MockBuffer, dstOffset: number, size: number) => {
        const elems = size / 4;
        const start = srcOffset / 4;
        const dstStart = dstOffset / 4;
        dst.contents.set(src.contents.subarray(start, start + elems), dstStart);
      }
    ),
    finish: vi.fn().mockReturnValue({})
  });

  const device = {
    createShaderModule: vi.fn().mockReturnValue({}),
    createComputePipeline: vi.fn().mockReturnValue({
      getBindGroupLayout: vi.fn().mockReturnValue({})
    }),
    createBuffer: vi.fn((descriptor: any) => makeBuffer(descriptor)),
    createBindGroup: vi.fn().mockReturnValue({}),
    createCommandEncoder: vi.fn(() => makeEncoder()),
    queue: {
      writeBuffer: vi.fn(),
      submit: vi.fn(() => {
        // WebGPU throws synchronously on invalid command buffers.
        if (options.submitError) {
          throw options.submitError;
        }
      }),
      onSubmittedWorkDone: vi.fn(() =>
        options.workDoneError
          ? Promise.reject(options.workDoneError)
          : Promise.resolve(undefined)
      )
    }
  };

  return { device: device as unknown as GPUDevice, createdBuffers };
}

const findByLabel = (buffers: MockBuffer[], label: string): MockBuffer => {
  const found = buffers.find((b) => b.label === label);
  if (!found) throw new Error(`mock buffer labeled "${label}" was not created`);
  return found;
};

const scratchLabels = [
  'morton-codes',
  'sort-indices',
  'morton-codes-temp',
  'sort-indices-temp',
  'sort-step-uniforms',
  'readback-staging'
];

describe('BVHBuilder', () => {
  it('should initialize compute pipelines correctly', () => {
    const { device } = createMockDevice();
    const builder = new BVHBuilder(device);
    expect(builder).toBeDefined();
    expect(device.createComputePipeline).toHaveBeenCalledTimes(3);
  });

  it('build returns node buffer plus the sorted index mapping (out-of-order input)', async () => {
    const { device, createdBuffers } = createMockDevice({ seedIndices: true });
    const builder = new BVHBuilder(device);
    const count = 8;

    const result = await builder.buildHierarchy(
      { label: 'centers' } as unknown as GPUBuffer,
      count,
      { label: 'bounds' } as unknown as GPUBuffer
    );

    // Result object carries both outputs and keeps ownership semantics.
    expect(result).toBeDefined();
    expect(result.bvhNodesBuffer).toBe(findByLabel(createdBuffers, 'bvh-nodes'));
    expect(result.sortedIndicesBuffer).toBe(findByLabel(createdBuffers, 'sorted-indices'));
    expect(result.count).toBe(count);

    // Readback reflects the reversed permutation produced on the GPU.
    expect(Array.from(result.sortedIndices)).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);

    // The persisted GPU buffer holds the same mapping.
    expect(Array.from(findByLabel(createdBuffers, 'sorted-indices').contents)).toEqual([
      7, 6, 5, 4, 3, 2, 1, 0
    ]);
  });

  it('query after a build reports original splat indices, not sorted positions', async () => {
    const { device } = createMockDevice({ seedIndices: true });
    const builder = new BVHBuilder(device);

    await builder.build({
      centerBuffer: { label: 'centers' } as unknown as GPUBuffer,
      count: 4,
      boundsBuffer: { label: 'bounds' } as unknown as GPUBuffer
    });
    // Mapping is sorted position k -> original index (3,2,1,0).

    // Positions are laid out in sorted order; the nearest bounding volume is at
    // sorted position 0, which maps back to original splat index 3.
    const sortedPositions = new Float32Array([
      0, 0, 0,   // sorted pos 0 -> original 3
      10, 10, 10,
      20, 20, 20,
      30, 30, 30
    ]);
    const hit = await builder.query(
      { origin: new Float32Array([0, 0, -5]), direction: new Float32Array([0, 0, 1]) },
      sortedPositions
    );

    expect(hit).not.toBeNull();
    expect(hit?.splatIndex).toBe(3);
    expect(hit?.distance).toBeCloseTo(4.5);
  });

  it('query without a build keeps working and uses array positions directly', async () => {
    const { device } = createMockDevice();
    const builder = new BVHBuilder(device);
    const ray = {
      origin: new Float32Array([0, 0, -5]),
      direction: new Float32Array([0, 0, 1])
    };
    const splatPositions = new Float32Array([0, 0, 0, 10, 10, 10]);

    const hit = await builder.query(ray, splatPositions);
    expect(hit).toBeDefined();
    expect(hit?.splatIndex).toBe(0);
    expect(hit?.distance).toBeCloseTo(4.5);
  });

  it('destroys every temporary buffer on success but keeps returned buffers alive', async () => {
    const { device, createdBuffers } = createMockDevice({ seedIndices: true });
    const builder = new BVHBuilder(device);

    const result = await builder.build({
      centerBuffer: { label: 'centers' } as unknown as GPUBuffer,
      count: 16,
      boundsBuffer: { label: 'bounds' } as unknown as GPUBuffer
    });

    for (const label of scratchLabels) {
      const buffer = findByLabel(createdBuffers, label);
      expect(buffer.destroyed, `scratch buffer "${label}" must be destroyed`).toBe(true);
      expect(buffer.destroy).toHaveBeenCalledTimes(1);
    }

    // Buffers referenced by the returned result must survive the cleanup.
    expect((result.bvhNodesBuffer as unknown as MockBuffer).destroyed).toBe(false);
    expect((result.sortedIndicesBuffer as unknown as MockBuffer).destroyed).toBe(false);
  });

  it('throws RangeError for invalid splat counts and creates no buffers', async () => {
    const { device, createdBuffers } = createMockDevice();
    const builder = new BVHBuilder(device);

    for (const bad of [0, -10, 10.5]) {
      await expect(
        builder.buildHierarchy({} as GPUBuffer, bad, {} as GPUBuffer)
      ).rejects.toThrow(RangeError);
    }

    // Validation runs before any allocation, so nothing can be leaked.
    expect(createdBuffers).toHaveLength(0);
  });

  it('destroys all temporary and result buffers when GPU submission fails', async () => {
    const submitError = new Error('GPU device lost');
    const { device, createdBuffers } = createMockDevice({ submitError });
    const builder = new BVHBuilder(device);

    await expect(
      builder.buildHierarchy({} as GPUBuffer, 32, {} as GPUBuffer)
    ).rejects.toThrow('GPU device lost');

    // Every allocated buffer (scratch + never-returned result buffers) is
    // destroyed exactly once; no GPUBuffer outlives the failed build.
    expect(createdBuffers.length).toBeGreaterThan(0);
    for (const buffer of createdBuffers) {
      expect(buffer.destroyed, `buffer "${buffer.label}" leaked after failure`).toBe(true);
      expect(buffer.destroy).toHaveBeenCalledTimes(1);
    }
  });

  it('cleans up every buffer when GPU work fails asynchronously after submit', async () => {
    const workDoneError = new Error('compute pipeline execution error');
    const { device, createdBuffers } = createMockDevice({ workDoneError });
    const builder = new BVHBuilder(device);

    await expect(
      builder.buildHierarchy({} as GPUBuffer, 12, {} as GPUBuffer)
    ).rejects.toThrow('compute pipeline execution error');

    for (const buffer of createdBuffers) {
      expect(buffer.destroyed, `buffer "${buffer.label}" leaked after async failure`).toBe(true);
    }
  });

  it('destroy() releases internal references without touching returned buffers', async () => {
    const { device, createdBuffers } = createMockDevice({ seedIndices: true });
    const builder = new BVHBuilder(device);

    const result = await builder.build({
      centerBuffer: { label: 'centers' } as unknown as GPUBuffer,
      count: 8,
      boundsBuffer: { label: 'bounds' } as unknown as GPUBuffer
    });

    expect(() => builder.destroy()).not.toThrow();

    // Internal raycaster no longer holds the index mapping.
    expect((builder as any).raycaster.sortedToOriginal).toBeNull();
    expect((builder as any).lastSortedIndices).toBeNull();

    // Caller-owned buffers remain valid after builder.destroy().
    expect((result.bvhNodesBuffer as unknown as MockBuffer).destroyed).toBe(false);
    expect((result.sortedIndicesBuffer as unknown as MockBuffer).destroyed).toBe(false);

    // Idempotent.
    expect(() => builder.destroy()).not.toThrow();
    expect(findByLabel(createdBuffers, 'bvh-nodes').destroyed).toBe(false);
  });
});
