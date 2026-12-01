export interface AABB {
  min: Float32Array; // vec3
  max: Float32Array; // vec3
}

export interface BVHNode {
  boundingBox: AABB;
  leftChild: number;
  rightChild: number;
  isLeaf: boolean;
  splatIndex: number;
}

export interface BVHOptions {
  debug?: boolean;
}

/**
 * Result of a BVH build.
 *
 * The GPU sorts splats by Morton code before constructing the radix tree, so
 * every leaf in `bvhNodesBuffer` is addressed by its *sorted* position.
 * `sortedIndicesBuffer` / `sortedIndices` provide the permutation back to the
 * caller's original splat ordering:
 *
 *   originalSplatIndex = sortedIndices[sortedLeafPosition]
 *
 * Ownership:
 * - `bvhNodesBuffer` and `sortedIndicesBuffer` are handed to the caller. The
 *   builder never destroys them, including on `destroy()`. The caller is
 *   responsible for releasing them.
 * - All other scratch buffers used during the build stay internal and are
 *   destroyed before the promise settles (on both success and failure).
 */
export interface BVHBuildResult {
  /** GPUBuffer holding the internal radix-tree nodes (one 32-byte node each). */
  bvhNodesBuffer: GPUBuffer;
  /**
   * GPUBuffer holding one `u32` per splat: the original splat index stored at
   * each sorted position, i.e. `sortedIndicesBuffer[k]` is the original index
   * of the splat that ended up at sorted position `k`.
   */
  sortedIndicesBuffer: GPUBuffer;
  /** CPU-side copy of `sortedIndicesBuffer`, read back for convenience. */
  sortedIndices: Uint32Array;
  /** Number of splats (and number of entries in the index mapping). */
  count: number;
}
