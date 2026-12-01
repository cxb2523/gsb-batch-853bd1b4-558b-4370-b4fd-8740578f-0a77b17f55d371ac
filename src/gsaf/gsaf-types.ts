/**
 * Plain data types shared by the gsaf playback state machine, its worker-backed decoder and the
 * loader. They carry no engine types, so the state machine and the loader can be driven in node
 * tests with fakes.
 */

/** The header facts the player needs, read once when the file opens. */
export type GsafHeader = {
    frameCount: number;
    maxSplats: number;
    fps?: number;
    boundsMin: [number, number, number];
    boundsMax: [number, number, number];
    /** Asset to canonical (y up, -z forward) rotation, `[w, x, y, z]`. */
    canonicalRotation?: [number, number, number, number];
    canonicalTranslation?: [number, number, number];
};

/**
 * One decoded frame in the layout of the engine's default container format, padded to the
 * texture size: centers as RGBA32F, colors, scales and rotations as RGBA16F (half floats), plus
 * the xyz centers the sorter reads. The same buffers travel to the worker and back for every
 * frame, so playback allocates nothing.
 */
export type GsafFrameBuffers = {
    center: Float32Array;
    color: Uint16Array;
    scale: Uint16Array;
    rotation: Uint16Array;
    centers: Float32Array;
};

export type GsafFrame = GsafFrameBuffers & { index: number; count: number };

/** The decoder boundary the player and the loader rely on; the worker and fakes both satisfy it. */
export interface GsafDecoderLike {
    open(bytes: ArrayBuffer, wasm: unknown): Promise<GsafHeader>;
    decode(index: number, buffers: GsafFrameBuffers): Promise<GsafFrame>;
    /** Stops the worker. A request in flight, and any made after, reject. Idempotent. */
    destroy(): void;
}
