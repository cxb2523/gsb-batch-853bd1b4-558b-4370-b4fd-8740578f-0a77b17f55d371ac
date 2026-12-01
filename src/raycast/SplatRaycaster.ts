export interface Ray {
  origin: Float32Array;    // vec3 [x, y, z]
  direction: Float32Array; // vec3 [x, y, z]
}

export interface RaycastHit {
  /**
   * Original splat index in the caller's input ordering. When a build-time
   * sorted-position -> original-index mapping is present this is the result of
   * the lookup; otherwise it equals the traversal/array position.
   */
  splatIndex: number;
  distance: number;
  position: Float32Array;
}

export class SplatRaycaster {
  /**
   * Mapping from sorted leaf position to original splat index:
   * `sortedToOriginal[sortedPosition] === originalSplatIndex`.
   * May be absent, in which case traversal positions are reported directly.
   */
  private sortedToOriginal: Uint32Array | null = null;

  constructor(private device?: any, private bvhBuffer?: any) {}

  /**
   * Installs the permutation produced by `BVHBuilder.buildHierarchy`.
   * After this call, every `RaycastHit.splatIndex` returned by
   * {@link intersectRay} is an original splat index rather than a sorted
   * position. Pass `null` to clear the mapping.
   */
  public setIndexMapping(sortedToOriginal: Uint32Array | null): void {
    this.sortedToOriginal = sortedToOriginal;
  }

  /**
   * Returns the original splat index for a leaf addressed by its sorted
   * position. Falls back to the position itself when no mapping is installed
   * (e.g. a raycaster used without a preceding build).
   */
  private toOriginalIndex(sortedPosition: number): number {
    if (this.sortedToOriginal && sortedPosition < this.sortedToOriginal.length) {
      return this.sortedToOriginal[sortedPosition];
    }
    return sortedPosition;
  }

  /**
   * Ray-AABB Slab intersection test.
   */
  public intersectBox(
    ray: Ray,
    boxMin: [number, number, number],
    boxMax: [number, number, number]
  ): number | null {
    let tmin = -Infinity;
    let tmax = Infinity;

    for (let i = 0; i < 3; i++) {
      const dir = ray.direction[i];
      if (Math.abs(dir) < 1e-8) {
        // Ray is parallel to slab; if origin is outside slab bounds, no intersection
        if (ray.origin[i] < boxMin[i] || ray.origin[i] > boxMax[i]) {
          return null;
        }
        continue;
      }

      const invD = 1.0 / dir;
      let t0 = (boxMin[i] - ray.origin[i]) * invD;
      let t1 = (boxMax[i] - ray.origin[i]) * invD;

      if (invD < 0.0) {
        const tmp = t0;
        t0 = t1;
        t1 = tmp;
      }

      tmin = Math.max(tmin, t0);
      tmax = Math.min(tmax, t1);

      if (tmax < tmin) return null;
    }

    return tmin >= 0 ? tmin : (tmax >= 0 ? tmax : null);
  }

  /**
   * Intersects a ray against the splat bounding volumes.
   *
   * `splatPositions` is indexed by traversal position (the sorted order when
   * a mapping was installed via {@link setIndexMapping}). The returned
   * `splatIndex` is always translated back to the caller's original splat
   * ordering through that mapping.
   *
   * An explicit `sortedToOriginal` argument overrides the instance mapping for
   * this call only.
   */
  public async intersectRay(
    ray: Ray,
    splatPositions?: Float32Array,
    sortedToOriginal?: Uint32Array | null
  ): Promise<RaycastHit | null> {
    if (!splatPositions || splatPositions.length === 0) {
      return null;
    }

    const mapping = sortedToOriginal !== undefined ? sortedToOriginal : this.sortedToOriginal;
    const resolveIndex = (sortedPosition: number): number => {
      if (mapping && sortedPosition < mapping.length) {
        return mapping[sortedPosition];
      }
      return sortedPosition;
    };

    let closestDist = Infinity;
    let hitIndex = -1;
    const numSplats = splatPositions.length / 3;

    for (let i = 0; i < numSplats; i++) {
      const px = splatPositions[i * 3];
      const py = splatPositions[i * 3 + 1];
      const pz = splatPositions[i * 3 + 2];
      const radius = 0.5;

      const dist = this.intersectBox(
        ray,
        [px - radius, py - radius, pz - radius],
        [px + radius, py + radius, pz + radius]
      );

      if (dist !== null && dist < closestDist) {
        closestDist = dist;
        // `i` is the sorted traversal position; record the original index.
        hitIndex = resolveIndex(i);
      }
    }

    if (hitIndex === -1) return null;

    const hitPos = new Float32Array([
      ray.origin[0] + ray.direction[0] * closestDist,
      ray.origin[1] + ray.direction[1] * closestDist,
      ray.origin[2] + ray.direction[2] * closestDist
    ]);

    return {
      splatIndex: hitIndex,
      distance: closestDist,
      position: hitPos
    };
  }

  public destroy(): void {
    if (this.bvhBuffer && typeof this.bvhBuffer.destroy === 'function') {
      this.bvhBuffer.destroy();
    }
    // Release all references held from the build so nothing survives destroy().
    this.bvhBuffer = undefined;
    this.device = undefined;
    this.sortedToOriginal = null;
  }
}
