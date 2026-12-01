import { DEFAULT_FPS, GsafPlayer } from './gsaf-playback';
import type { GsafEventSource, GsafPlayerHost } from './gsaf-playback';
import type { GsafDecoderLike, GsafFrame, GsafFrameBuffers, GsafHeader } from './gsaf-types';

// Reads the response whole, reporting progress. Chunks are gathered rather than written into a
// buffer of the declared length, which is the compressed length when the server encodes it.
const readBytes = async (response: Response, progressCallback: (progress: number) => void) => {
    if (!response.ok) {
        throw new Error(`gsaf: ${response.status} ${response.statusText} fetching ${response.url}`);
    }
    const length = Number(response.headers.get('content-length')) || 0;
    if (!response.body || !length) {
        return response.arrayBuffer();
    }
    const chunks: Uint8Array[] = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        progressCallback(Math.trunc(Math.min(1, received / length) * 100));
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes.buffer;
};

const abortedError = () => new Error('loadGsaf: the viewer was destroyed while loading');

/** The container surface the loader and the frame upload touch. */
interface GsafContainerLike {
    aabb: { setMinMax(min: unknown, max: unknown): void };
    getTexture(name: string): {
        width: number;
        height: number;
        lock(): { set(values: ArrayLike<number>): void };
        unlock(): void;
    };
    centers: { set(values: ArrayLike<number>): void };
    update(count: number): void;
    destroy(): void;
}

/** The gsplat component surface the loader sets once per uploaded frame. */
interface GsplatComponentLike {
    resource: GsafContainerLike;
    workBufferUpdate: number;
}

/** The entity the player exposes: an event source with its gsplat component. */
interface GsafEntityLike extends GsafEventSource {
    gsplat: GsplatComponentLike;
}

/**
 * Engine seams the loader needs. The engine-bound entry supplies them from playcanvas; tests
 * supply fakes, so no wasm or browser is involved.
 */
interface GsafLoaderDeps {
    /** The app's event surface (`update`) and its render-on-demand flag. */
    app: GsafEventSource & { renderNextFrame: boolean };
    /** Fetches and compiles the decoder wasm; runs in parallel with the download. */
    compileDecoder(decoderUrl: string | undefined): Promise<unknown>;
    /** The worker-backed decoder, or a fake. */
    createDecoder(): GsafDecoderLike;
    createContainer(maxSplats: number): GsafContainerLike;
    /** Builds the bounds vectors the container's aabb is set from. */
    createBounds(header: GsafHeader): { min: unknown; max: unknown };
    /**
     * Builds the gsplat entity, wires the container in, and registers `onDestroy` to run when
     * the entity is destroyed. Returns the entity the player exposes.
     */
    createEntity(container: GsafContainerLike, header: GsafHeader, onDestroy: () => void): GsafEntityLike;
    /** WebGPU with more than one frame animates; other devices show the first frame only. */
    isAnimated(header: GsafHeader): boolean;
    /** Value written to `gsplat.workBufferUpdate` after each upload. */
    readonly workBufferUpdateOnce: number;
}

const STREAMS = [
    ['dataCenter', 'center'],
    ['dataColor', 'color'],
    ['dataScale', 'scale'],
    ['dataRotation', 'rotation']
] as const;

/**
 * Writes a decoded frame's streams into the container, then asks for a work-buffer copy and a
 * render. The engine re-copies a resource into its work buffer only when its allocation changes,
 * and a frame keeps the container's, so the copy is requested explicitly.
 */
const uploadToContainer = (
    app: { renderNextFrame: boolean },
    requestWorkBuffer: () => void,
    container: GsafContainerLike,
    frame: GsafFrame
) => {
    for (const [name, key] of STREAMS) {
        const texture = container.getTexture(name);
        texture.lock().set(frame[key]);
        texture.unlock();
    }
    container.centers.set(frame.centers.subarray(0, frame.count * 3));
    container.update(frame.count);
    app.renderNextFrame = true;
    requestWorkBuffer();
};

export interface LoadGsafOptions {
    response: Promise<Response>;
    decoderUrl: string | undefined;
    progressCallback: (progress: number) => void;
    signal: AbortSignal;
    deps: GsafLoaderDeps;
}

/**
 * Loads a gsaf file (an animated, compressed splat sequence) into a {@link GsafPlayer}. Frames
 * are decoded in a worker and written into a container in the engine's default float format,
 * which takes gsaf's render-ready values (linear scales, `w, x, y, z` rotations, activated
 * colors) as they are.
 *
 * An abort may land in any phase — download, wasm compile, `open`, or the first-frame decode —
 * and the decoder worker and the container are each released exactly once regardless.
 *
 * @param options - The response, progress and abort wiring plus the engine seams.
 * @returns The player, paused on the first frame.
 */
const loadGsaf = async (options: LoadGsafOptions): Promise<GsafPlayer> => {
    const { response, decoderUrl, progressCallback, signal, deps } = options;

    // the decoder compiles while the file downloads
    const wasm = deps.compileDecoder(decoderUrl);
    wasm.catch(() => {
        // reported by the await below, once the download is done
    });

    const bytes = await readBytes(await response, progressCallback);
    if (signal.aborted) throw abortedError();
    const compiledWasm = await wasm;
    if (signal.aborted) throw abortedError();

    const decoder = deps.createDecoder();
    let container: GsafContainerLike | null = null;
    let released = false;
    let decoderStopped = false;

    // Everything this load owns is released through one path, so an abort racing the final
    // awaits, a thrown error and the entity's own destroy can each run without double-freeing
    // the worker or the container. The worker is stopped at most once even when a non-animated
    // load stops it before handing ownership to the entity.
    const stopDecoder = () => {
        if (decoderStopped) return;
        decoderStopped = true;
        decoder.destroy();
    };
    const release = () => {
        if (released) return;
        released = true;
        stopDecoder();
        container?.destroy();
        container = null;
    };
    const onAbort = () => release();
    signal.addEventListener('abort', onAbort, { once: true });

    try {
        const header = await decoder.open(bytes, compiledWasm);
        if (signal.aborted) throw abortedError();

        container = deps.createContainer(header.maxSplats);
        const { min, max } = deps.createBounds(header);
        container.aabb.setMinMax(min, max);

        const texture = container.getTexture('dataCenter');
        const capacity = texture.width * texture.height * 4;
        const firstBuffers: GsafFrameBuffers = {
            center: new Float32Array(capacity),
            color: new Uint16Array(capacity),
            scale: new Uint16Array(capacity),
            rotation: new Uint16Array(capacity),
            centers: new Float32Array(header.maxSplats * 3)
        };
        const first = await decoder.decode(0, firstBuffers);
        if (signal.aborted) throw abortedError();

        // the load has completed its abort-sensitive section; ownership passes to the entity
        signal.removeEventListener('abort', onAbort);
        // the first frame upload needs no work-buffer request: the gsplat component is created
        // with this container below and binds it fresh
        uploadToContainer(deps.app, () => undefined, container, first);

        const animated = deps.isAnimated(header);
        if (!animated) {
            // single-frame (or WebGL) playback never decodes again, so stop the worker now;
            // stopDecoder makes sure the later entity destroy cannot stop it a second time
            stopDecoder();
        }

        const entity = deps.createEntity(container, header, () => release());

        const fps = header.fps && header.fps > 0 ? header.fps : DEFAULT_FPS;
        const host: GsafPlayerHost = {
            app: deps.app,
            entity,
            decoder,
            upload: (frame) =>
                uploadToContainer(
                    deps.app,
                    () => {
                        entity.gsplat.workBufferUpdate = deps.workBufferUpdateOnce;
                    },
                    entity.gsplat.resource,
                    frame
                )
        };
        return new GsafPlayer(host, entity, decoder, header.frameCount, fps, first, animated);
    } catch (err) {
        signal.removeEventListener('abort', onAbort);
        release();
        throw signal.aborted ? abortedError() : err instanceof Error ? err : new Error(String(err));
    }
};

export { loadGsaf, uploadToContainer };
export type { GsafContainerLike, GsafEntityLike, GsafLoaderDeps, GsplatComponentLike };
