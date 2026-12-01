import { BVHOptions, BVHBuildResult } from './types';
import { mortonShader } from '../shaders/morton.wgsl';
import { radixSortShader } from '../shaders/radixSort.wgsl';
import { bvhBuildShader } from '../shaders/bvhBuild.wgsl';
import { SplatRaycaster, Ray, RaycastHit } from '../raycast/SplatRaycaster';

export class BVHBuilder {
  private device: GPUDevice;
  private mortonPipeline!: GPUComputePipeline;
  private radixSortPipeline!: GPUComputePipeline;
  private bvhPipeline!: GPUComputePipeline;
  private raycaster: SplatRaycaster;
  /** Latest sorted-position -> original-index mapping produced by a build. */
  private lastSortedIndices: Uint32Array | null = null;

  constructor(device: GPUDevice, private options: BVHOptions = {}) {
    this.device = device;
    this.raycaster = new SplatRaycaster(device);
    this.initPipelines();
  }

  private initPipelines(): void {
    this.mortonPipeline = this.device.createComputePipeline({
      label: 'Morton Code Generator Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: mortonShader }),
        entryPoint: 'main'
      }
    });

    this.radixSortPipeline = this.device.createComputePipeline({
      label: 'Bitonic Radix Sort Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: radixSortShader }),
        entryPoint: 'main'
      }
    });

    this.bvhPipeline = this.device.createComputePipeline({
      label: 'Radix Tree BVH Construction Pipeline',
      layout: 'auto',
      compute: {
        module: this.device.createShaderModule({ code: bvhBuildShader }),
        entryPoint: 'main'
      }
    });
  }

  /**
   * Builds the LBVH on the GPU and returns both the node buffer and the
   * sorted-position -> original-splat-index mapping.
   *
   * Return value changed from a bare `GPUBuffer` to a {@link BVHBuildResult}
   * object. Migrate by reading `.bvhNodesBuffer` from the result:
   *
   *   const { bvhNodesBuffer, sortedIndices } = await builder.buildHierarchy(...);
   *
   * Temporary scratch buffers are always destroyed before this settles, even
   * when the GPU submission or readback fails. The two returned buffers
   * (`bvhNodesBuffer`, `sortedIndicesBuffer`) are owned by the caller and are
   * never destroyed by the builder.
   */
  public async buildHierarchy(
    splatCenterBuffer: GPUBuffer,
    numSplats: number,
    boundsBuffer: GPUBuffer
  ): Promise<BVHBuildResult> {
    if (!Number.isInteger(numSplats) || numSplats <= 0) {
      throw new RangeError(`Invalid splat count: ${numSplats}. Expected positive integer.`);
    }

    // Scratch buffers created during the build. Everything in this list is
    // internal and must be destroyed before returning (success or failure).
    const scratchBuffers: GPUBuffer[] = [];
    const destroyAllScratch = (): void => {
      for (const buffer of scratchBuffers) {
        try {
          buffer.destroy();
        } catch {
          // A buffer may already be destroyed; that is not an error here.
        }
      }
      scratchBuffers.length = 0;
    };

    // Buffers intended for the result; only destroyed when the build aborts
    // before they can be handed back to the caller.
    const resultBuffers: GPUBuffer[] = [];
    const destroyAllResults = (): void => {
      for (const buffer of resultBuffers) {
        try {
          buffer.destroy();
        } catch {
          // Ignore double-destroy.
        }
      }
      resultBuffers.length = 0;
    };

    const createScratchBuffer = (descriptor: GPUBufferDescriptor): GPUBuffer => {
      const buffer = this.device.createBuffer(descriptor);
      scratchBuffers.push(buffer);
      return buffer;
    };

    try {
      const mortonBuffer = createScratchBuffer({
        label: 'morton-codes',
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });

      const indicesBuffer = createScratchBuffer({
        label: 'sort-indices',
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });

      const mortonOutBuffer = createScratchBuffer({
        label: 'morton-codes-temp',
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });

      const indicesOutBuffer = createScratchBuffer({
        label: 'sort-indices-temp',
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });

      const numInternalNodes = numSplats - 1;
      // Returned to the caller on success; destroyed on failure so an aborted
      // build never leaks them. Not tracked as scratch.

      // Returned to the caller: not tracked as scratch, never destroyed here.
      const bvhNodesBuffer = this.device.createBuffer({
        label: 'bvh-nodes',
        size: Math.max(numInternalNodes, 1) * 32,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });
      resultBuffers.push(bvhNodesBuffer);

      // Returned to the caller: holds the final sorted index permutation.
      const sortedIndicesBuffer = this.device.createBuffer({
        label: 'sorted-indices',
        size: numSplats * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });
      resultBuffers.push(sortedIndicesBuffer);

      const commandEncoder = this.device.createCommandEncoder();

      const mortonBindGroup = this.device.createBindGroup({
        layout: this.mortonPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: splatCenterBuffer } },
          { binding: 1, resource: { buffer: mortonBuffer } },
          { binding: 2, resource: { buffer: indicesBuffer } },
          { binding: 3, resource: { buffer: boundsBuffer } }
        ]
      });

      const workgroups = Math.ceil(numSplats / 256);
      const mortonPass = commandEncoder.beginComputePass({ label: 'Morton Compute Pass' });
      mortonPass.setPipeline(this.mortonPipeline);
      mortonPass.setBindGroup(0, mortonBindGroup);
      mortonPass.dispatchWorkgroups(workgroups);
      mortonPass.end();

      let nextPow2 = 1;
      while (nextPow2 < numSplats) {
        nextPow2 <<= 1;
      }

      let currentInMorton = mortonBuffer;
      let currentInIndices = indicesBuffer;
      let currentOutMorton = mortonOutBuffer;
      let currentOutIndices = indicesOutBuffer;

      const stepUniformsBuffer = createScratchBuffer({
        label: 'sort-step-uniforms',
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });

      for (let stage = 2; stage <= nextPow2; stage <<= 1) {
        for (let step = stage >> 1; step > 0; step >>= 1) {
          this.device.queue.writeBuffer(stepUniformsBuffer, 0, new Uint32Array([numSplats, stage, step, 1]));

          const sortBindGroup = this.device.createBindGroup({
            layout: this.radixSortPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: currentInMorton } },
              { binding: 1, resource: { buffer: currentInIndices } },
              { binding: 2, resource: { buffer: currentOutMorton } },
              { binding: 3, resource: { buffer: currentOutIndices } },
              { binding: 4, resource: { buffer: stepUniformsBuffer } }
            ]
          });

          const sortPass = commandEncoder.beginComputePass({ label: `Bitonic Sort Pass stage ${stage} step ${step}` });
          sortPass.setPipeline(this.radixSortPipeline);
          sortPass.setBindGroup(0, sortBindGroup);
          sortPass.dispatchWorkgroups(workgroups);
          sortPass.end();

          const tempM = currentInMorton;
          currentInMorton = currentOutMorton;
          currentOutMorton = tempM;

          const tempI = currentInIndices;
          currentInIndices = currentOutIndices;
          currentOutIndices = tempI;
        }
      }

      const finalSortedMortonBuffer = currentInMorton;
      // After the ping-pong sort this holds the final sorted permutation.
      const finalSortedIndicesBuffer = currentInIndices;

      // Persist the mapping into the caller-owned result buffer before submit.
      commandEncoder.copyBufferToBuffer(
        finalSortedIndicesBuffer, 0,
        sortedIndicesBuffer, 0,
        numSplats * 4
      );

      const bvhBindGroup = this.device.createBindGroup({
        layout: this.bvhPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: finalSortedMortonBuffer } },
          { binding: 1, resource: { buffer: bvhNodesBuffer } }
        ]
      });

      const bvhPass = commandEncoder.beginComputePass({ label: 'BVH Compute Pass' });
      bvhPass.setPipeline(this.bvhPipeline);
      bvhPass.setBindGroup(0, bvhBindGroup);
      bvhPass.dispatchWorkgroups(workgroups);
      bvhPass.end();

      this.device.queue.submit([commandEncoder.finish()]);

      if (typeof (this.device.queue as any).onSubmittedWorkDone === 'function') {
        await (this.device.queue as any).onSubmittedWorkDone();
      }

      // Read the mapping back to the CPU so callers (and SplatRaycaster) can
      // translate sorted leaf positions into original splat indices.
      const sortedIndices = await this.readbackU32(sortedIndicesBuffer, numSplats, scratchBuffers);

      // All scratch work is done; destroy every internal buffer. The two
      // returned buffers are intentionally not in scratchBuffers.
      destroyAllScratch();

      const result: BVHBuildResult = {
        bvhNodesBuffer,
        sortedIndicesBuffer,
        sortedIndices,
        count: numSplats
      };

      // Keep the mapping available for builder.query() raycasts.
      this.lastSortedIndices = sortedIndices;
      this.raycaster.setIndexMapping(sortedIndices);

      return result;
    } catch (err) {
      // Failure path: release every temporary buffer and any result buffer
      // that never made it back to the caller, so no GPUBuffer is leaked.
      destroyAllScratch();
      destroyAllResults();
      throw err;
    }
  }

  /**
   * Copies `count` uint32 values out of a GPU buffer into a `Uint32Array`.
   * Any staging buffer created for the readback is registered as scratch and
   * destroyed by the caller's cleanup path.
   */
  private async readbackU32(
    source: GPUBuffer,
    count: number,
    scratchBuffers: GPUBuffer[]
  ): Promise<Uint32Array> {
    const byteLength = count * 4;
    const staging = this.device.createBuffer({
      label: 'readback-staging',
      size: byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
    });
    scratchBuffers.push(staging);

    const copyEncoder = this.device.createCommandEncoder();
    copyEncoder.copyBufferToBuffer(source, 0, staging, 0, byteLength);
    this.device.queue.submit([copyEncoder.finish()]);

    await staging.mapAsync(GPUMapMode.READ);
    const mapped = staging.getMappedRange();
    const copy = new Uint32Array(new ArrayBuffer(byteLength));
    copy.set(new Uint32Array(mapped));
    staging.unmap();
    return copy;
  }

  /**
   * Convenience wrapper around {@link buildHierarchy}.
   *
   * Returns the full {@link BVHBuildResult} (previously this returned only the
   * `GPUBuffer`). Access `result.bvhNodesBuffer` for the old value.
   */
  public async build(splats: { centerBuffer: GPUBuffer, count: number, boundsBuffer: GPUBuffer }): Promise<BVHBuildResult> {
    return this.buildHierarchy(splats.centerBuffer, splats.count, splats.boundsBuffer);
  }

  public async query(ray: Ray, splatPositions?: Float32Array): Promise<RaycastHit | null> {
    return this.raycaster.intersectRay(ray, splatPositions);
  }

  public async frustumCull(
    camera: { projectionMatrix: Float32Array; viewMatrix: Float32Array },
    splatPositions?: Float32Array
  ): Promise<Uint32Array> {
    if (!splatPositions || splatPositions.length === 0) {
      return new Uint32Array(0);
    }
    const numSplats = splatPositions.length / 3;
    const visible: number[] = [];

    // Simple bounding sphere test in view-space
    for (let i = 0; i < numSplats; i++) {
      const x = splatPositions[i * 3];
      const y = splatPositions[i * 3 + 1];
      const z = splatPositions[i * 3 + 2];

      // Transform by viewMatrix (assuming row-major 4x4)
      const vz = camera.viewMatrix[2] * x + camera.viewMatrix[6] * y + camera.viewMatrix[10] * z + camera.viewMatrix[14];

      // Near and far plane test
      if (vz < 0.1 && vz > -1000.0) {
        visible.push(i);
      }
    }

    return new Uint32Array(visible);
  }

  public destroy(): void {
    this.raycaster?.destroy?.();
    // Drop CPU-side references; GPU buffers handed out via build results are
    // owned by the caller and are intentionally not destroyed here.
    this.lastSortedIndices = null;
  }
}
