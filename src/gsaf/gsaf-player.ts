import { Entity, GSplatContainer, GSplatFormat, Quat, Vec3, WORKBUFFER_UPDATE_ONCE } from 'playcanvas';
import type { AppBase } from 'playcanvas';

import { loadGsaf } from './gsaf-loader';
import type { GsafEntityLike, GsafLoaderDeps } from './gsaf-loader';
import type { GsafPlayer } from './gsaf-playback';
import type { GsafDecoderLike } from './gsaf-types';
import { compileGsafDecoder, GsafDecoder } from './gsaf-worker';

export { GsafPlayerDestroyedError } from './gsaf-playback';
export type { GsafFrame, GsafFrameBuffers, GsafHeader } from './gsaf-types';
export type { GsafLoaderDeps } from './gsaf-loader';

/** The engine-bound player: its entity is a playcanvas Entity. */
type EngineGsafPlayer = GsafPlayer<Entity>;
export type { EngineGsafPlayer as GsafPlayer };

// engine seams for the engine-free loader
const createDeps = (app: AppBase): GsafLoaderDeps => ({
    app,
    compileDecoder: (decoderUrl) => compileGsafDecoder(decoderUrl),
    createDecoder: () => new GsafDecoder() as unknown as GsafDecoderLike,
    createContainer: (maxSplats) =>
        new GSplatContainer(app.graphicsDevice, maxSplats, GSplatFormat.createDefaultFormat(app.graphicsDevice)),
    createBounds: (header) => ({
        min: new Vec3(header.boundsMin),
        max: new Vec3(header.boundsMax)
    }),
    createEntity: (container, header, onDestroy): GsafEntityLike => {
        // always name the app: the engine's default is the most recently created one, which is
        // another viewer's when two share a page
        const entity = new Entity('gsplat', app);
        if (header.canonicalRotation) {
            // the canonical frame is y up and -z forward, the engine's own
            const [w, x, y, z] = header.canonicalRotation;
            entity.setLocalRotation(new Quat(x, y, z, w));
            if (header.canonicalTranslation) {
                entity.setLocalPosition(new Vec3(header.canonicalTranslation));
            }
        } else {
            entity.setLocalEulerAngles(0, 0, 180);
        }
        entity.addComponent('gsplat', {
            unified: true,
            resource: container as unknown as GSplatContainer
        });
        app.root.addChild(entity);
        entity.once('destroy', onDestroy);
        return entity as unknown as GsafEntityLike;
    },
    isAnimated: (header) => header.frameCount > 1 && app.graphicsDevice.isWebGPU,
    workBufferUpdateOnce: WORKBUFFER_UPDATE_ONCE
});

/**
 * Loads a gsaf file (an animated, compressed splat sequence) into a {@link GsafPlayer}. Frames
 * are decoded in a worker and written into a {@link GSplatContainer} in the engine's default
 * float format, which takes gsaf's render-ready values (linear scales, `w, x, y, z` rotations,
 * activated colors) as they are.
 *
 * @param app - The application.
 * @param response - The file's response.
 * @param decoderUrl - The decoder's wasm, if not the file beside the bundle.
 * @param progressCallback - Receives the download progress, 0 to 100.
 * @param signal - Aborted when the viewer is destroyed. Its handlers run before the app's own
 * destroy, so a load in flight releases its worker and container while the device is alive.
 * @returns The player, paused on the first frame.
 */
const loadGsafForApp = (
    app: AppBase,
    response: Promise<Response>,
    decoderUrl: string | undefined,
    progressCallback: (progress: number) => void,
    signal: AbortSignal
): Promise<EngineGsafPlayer> =>
    loadGsaf({
        response,
        decoderUrl,
        progressCallback,
        signal,
        deps: createDeps(app)
    }) as Promise<EngineGsafPlayer>;

export { loadGsafForApp as loadGsaf };
