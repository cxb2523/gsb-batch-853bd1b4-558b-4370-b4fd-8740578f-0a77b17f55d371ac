// Test-only entry, bundled to dist/test-gsaf.js by rollup (see rollup.config.mjs). It exposes the
// engine-free playback state machine and loader, so node tests can drive them with fakes and no
// wasm, worker or browser. Not part of the published package.
export { GsafPlayer, GsafPlayerDestroyedError, DEFAULT_FPS } from '../gsaf/gsaf-playback';
export { loadGsaf, uploadToContainer } from '../gsaf/gsaf-loader';
export type {
    GsafContainerLike,
    GsafEntityLike,
    GsafLoaderDeps,
    GsafLoaderDeps as GsafLoaderDependencies,
    GsplatComponentLike,
    LoadGsafOptions
} from '../gsaf/gsaf-loader';
export type { GsafDecoderLike, GsafFrame, GsafFrameBuffers, GsafHeader } from '../gsaf/gsaf-types';
