import * as THREE from 'three';
import { test, assert, assertEqual, assertDeepEqual, assertRejects, summary } from './helpers/harness.js';
import { createFakeRenderer, installDomGlobals, importRendererModule } from './helpers/fakes.js';

installDomGlobals();

const { default: Renderer, MultiViewCaptureError } = await importRendererModule();

const SIZE = 64;
const SCENE_MANAGER = { mainScene: {}, sceneHelpers: {}, sceneEditorHelpers: {} };

function newInstance() {
  const fakeRenderer = createFakeRenderer();
  const renderer = Object.create(Renderer.prototype);
  renderer.renderer = fakeRenderer;
  return { renderer, fakeRenderer };
}

function makeCamera() {
  const camera = new THREE.PerspectiveCamera(50);
  camera.aspect = 1.6;
  camera.position.set(5, 5, 5);
  return camera;
}

// A controllable captureFn. `failOn` / `hangOn` index the four view calls.
function makeCaptureFn({ failOn = -1, hangOn = -1 } = {}) {
  const calls = [];
  const fn = async (sceneManager, camera, size) => {
    const index = calls.length;
    calls.push({ camera: camera.clone ? camera.clone() : camera, size, aspect: camera.aspect });
    if (index === failOn) throw new Error(`boom at view ${index}`);
    if (index === hangOn) return new Promise(() => {});
    return { fakeBlob: true, view: index };
  };
  fn.calls = calls;
  return fn;
}

// Counts are test-scoped: the stub's instance registry is global and keeps
// disposed objects for inspection, so each test snapshots the creation index
// and only examines GPU objects created after it.
function gpuSnapshot() {
  return THREE.Disposable.instances.length;
}

function createdSince(index, label) {
  return THREE.Disposable.instances.slice(index).filter((i) => i._label === label);
}

function aliveTargetsSince(index) {
  return createdSince(index, 'WebGLRenderTarget').filter((i) => !i.disposed);
}

function aliveDepthSince(index) {
  return createdSince(index, 'DepthTexture').filter((i) => !i.disposed);
}

// ---------------------------------------------------------------------------
console.log('captureDepthRender');

test('returns a handle whose dispose() frees both the target and its depth texture', () => {
  const { renderer, fakeRenderer } = newInstance();
  const index = gpuSnapshot();

  const handle = renderer.captureDepthRender(SCENE_MANAGER, makeCamera(), SIZE);

  assert(handle.target instanceof THREE.WebGLRenderTarget, 'exposes the render target');
  assert(handle.depthTexture instanceof THREE.DepthTexture, 'exposes the depth texture');
  assertEqual(handle.target.depthTexture, handle.depthTexture, 'target.depthTexture is the exposed texture');
  assertEqual(createdSince(index, 'WebGLRenderTarget').length, 1, 'one target created');
  assertDeepEqual(fakeRenderer.state.renderTarget, 'initial-target', 'active render target restored after render');

  handle.dispose();
  assert(handle.target.disposed, 'target disposed');
  assert(handle.depthTexture.disposed, 'depth texture disposed (not merely dereferenced)');

  handle.dispose(); // idempotent
  assert(handle.target.disposed && handle.depthTexture.disposed, 'double dispose is safe');
});

// ---------------------------------------------------------------------------
console.log('\ncaptureMultiView — success path');

test('stitches four views, returns views + dispose(), and restores renderer state', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const camera = makeCamera();
  const captureFn = makeCaptureFn();
  const index = gpuSnapshot();

  const result = await renderer.captureMultiView([{}], SCENE_MANAGER, camera, captureFn, SIZE);

  assertEqual(captureFn.calls.length, 4, 'captureFn invoked once per view');
  assertEqual(result.views.length, 4, 'four view snapshots returned');
  assert(result.blob && result.blob.fake, 'atlas blob returned');
  assertEqual(typeof result.dispose, 'function', 'result exposes dispose()');

  // Every view used the cloned square-aspect camera, never the caller's.
  assert(captureFn.calls.every((c) => c.aspect === 1.0), 'capture camera aspect forced to 1');
  assertEqual(camera.aspect, 1.6, 'caller camera aspect untouched');
  assertDeepEqual({ x: camera.position.x, y: camera.position.y, z: camera.position.z }, { x: 5, y: 5, z: 5 },
    'caller camera position untouched');

  // Renderer fully restored.
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 }, 'size restored');
  assertEqual(fakeRenderer.state.pixelRatio, 2, 'pixel ratio restored');
  assertDeepEqual(fakeRenderer.state.renderTarget, 'initial-target', 'render target restored');

  // Depth targets stay alive for TextureBaker until the caller disposes.
  assertEqual(aliveTargetsSince(index).length, 4, 'four depth targets alive after success');
  assertEqual(aliveDepthSince(index).length, 4, 'four depth textures alive after success');
  result.dispose();
  assertEqual(aliveTargetsSince(index).length, 0, 'all targets disposed after result.dispose()');
  assertEqual(aliveDepthSince(index).length, 0, 'all depth textures disposed after result.dispose()');
  result.dispose(); // idempotent
  assertEqual(aliveTargetsSince(index).length, 0, 'double dispose stays clean');
});

test('works without an AbortSignal (optional parameter)', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const index = gpuSnapshot();
  const result = await renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), makeCaptureFn(), SIZE);
  assertEqual(result.views.length, 4);
  result.dispose();
  assertEqual(aliveTargetsSince(index).length, 0, 'result disposed');
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 });
});

// ---------------------------------------------------------------------------
console.log('\ncaptureMultiView — captureFn throws');

test('wraps the failure, disposes every GPU target, restores state, returns nothing', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const captureFn = makeCaptureFn({ failOn: 2 });
  const index = gpuSnapshot();

  const err = await assertRejects(
    renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), captureFn, SIZE),
    (e) => e instanceof MultiViewCaptureError,
    'should reject with MultiViewCaptureError'
  );

  assertEqual(err.aborted, false, 'not flagged as abort');
  assert(err.cause && err.cause.message === 'boom at view 2', 'original error preserved as cause');
  assertEqual(captureFn.calls.length, 3, 'stopped after the failing view — no further stitching');
  assertEqual(aliveTargetsSince(index).length, 0, 'all depth targets disposed on failure');
  assertEqual(aliveDepthSince(index).length, 0, 'all depth textures disposed on failure');
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 }, 'size restored after failure');
  assertEqual(fakeRenderer.state.pixelRatio, 2, 'pixel ratio restored after failure');
  assertDeepEqual(fakeRenderer.state.renderTarget, 'initial-target', 'render target restored after failure');
});

// ---------------------------------------------------------------------------
console.log('\ncaptureMultiView — AbortSignal cancellation');

test('pre-aborted signal rejects immediately without creating targets or calling captureFn', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const controller = new AbortController();
  controller.abort();
  const captureFn = makeCaptureFn();
  const index = gpuSnapshot();

  const err = await assertRejects(
    renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), captureFn, SIZE, controller.signal),
    (e) => e instanceof MultiViewCaptureError && e.aborted === true,
    'should reject as aborted'
  );
  assertEqual(err.name, 'MultiViewCaptureError', 'recognizable error type');
  assertEqual(captureFn.calls.length, 0, 'captureFn never called');
  assertEqual(createdSince(index, 'WebGLRenderTarget').length, 0, 'no targets created');
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 }, 'size unchanged');
  assertEqual(fakeRenderer.state.pixelRatio, 2, 'pixel ratio unchanged');
  assertDeepEqual(fakeRenderer.state.renderTarget, 'initial-target', 'render target unchanged');
});

test('abort while a view is hanging interrupts the await and cleans up', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const controller = new AbortController();
  const captureFn = makeCaptureFn({ hangOn: 1 });
  const index = gpuSnapshot();

  const promise = renderer.captureMultiView(
    [{}], SCENE_MANAGER, makeCamera(), captureFn, SIZE, controller.signal
  );

  // View 0 completes, view 1 hangs; abort from the outside.
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();

  const err = await assertRejects(
    promise,
    (e) => e instanceof MultiViewCaptureError && e.aborted === true,
    'should reject as aborted'
  );
  assertEqual(err.aborted, true);
  assert(captureFn.calls.length < 4, 'no further views after abort');
  assertEqual(aliveTargetsSince(index).length, 0, 'depth targets created before abort are disposed');
  assertEqual(aliveDepthSince(index).length, 0, 'depth textures created before abort are disposed');
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 }, 'size restored after abort');
  assertEqual(fakeRenderer.state.pixelRatio, 2, 'pixel ratio restored after abort');
  assertDeepEqual(fakeRenderer.state.renderTarget, 'initial-target', 'render target restored after abort');
});

test('abort between views stops the loop and never returns a partial atlas', async () => {
  const { renderer } = newInstance();
  const controller = new AbortController();
  const index = gpuSnapshot();
  let call = 0;
  const captureFn = async () => {
    call += 1;
    if (call === 2) controller.abort();
    return { fakeBlob: true };
  };

  await assertRejects(
    renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), captureFn, SIZE, controller.signal),
    (e) => e instanceof MultiViewCaptureError && e.aborted === true
  );
  assert(call < 4, 'loop halted before all four views');
  assertEqual(aliveTargetsSince(index).length, 0, 'no GPU targets survive cancellation');
});

// ---------------------------------------------------------------------------
console.log('\ncaptureMultiView — re-entrancy / no cross-call pollution');

test('a failed call followed immediately by a successful call does not pollute state', async () => {
  const { renderer, fakeRenderer } = newInstance();
  const firstIndex = gpuSnapshot();

  await assertRejects(
    renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), makeCaptureFn({ failOn: 1 }), SIZE),
    (e) => e instanceof MultiViewCaptureError
  );
  assertEqual(aliveTargetsSince(firstIndex).length, 0, 'first call left no targets');

  const camera = makeCamera();
  const captureFn = makeCaptureFn();
  const secondIndex = gpuSnapshot();
  const result = await renderer.captureMultiView([{}], SCENE_MANAGER, camera, captureFn, SIZE);

  assertEqual(captureFn.calls.length, 4, 'second call runs all four views');
  assert(captureFn.calls.every((c) => c.aspect === 1.0), 'second call gets a fresh square camera');
  assertEqual(camera.aspect, 1.6, 'caller camera still untouched on the second call');
  assertEqual(aliveTargetsSince(secondIndex).length, 4, 'exactly the second call\'s four targets exist');
  assertDeepEqual(fakeRenderer.state.size, { x: 800, y: 600 });
  assertEqual(fakeRenderer.state.pixelRatio, 2);
  result.dispose();
  assertEqual(aliveTargetsSince(secondIndex).length, 0);
  assertEqual(aliveDepthSince(secondIndex).length, 0);
});

test('an aborted call followed immediately by a successful call is isolated', async () => {
  const { renderer } = newInstance();
  const controller = new AbortController();
  controller.abort();

  const firstIndex = gpuSnapshot();
  await assertRejects(
    renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), makeCaptureFn(), SIZE, controller.signal),
    (e) => e.aborted === true
  );
  assertEqual(aliveTargetsSince(firstIndex).length, 0, 'aborted call left no targets');

  const secondIndex = gpuSnapshot();
  const result = await renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), makeCaptureFn(), SIZE);
  assertEqual(result.views.length, 4, 'subsequent call without signal succeeds fully');
  assertEqual(aliveTargetsSince(secondIndex).length, 4);
  result.dispose();
  assertEqual(aliveTargetsSince(secondIndex).length, 0);
});

test('setSize restore uses updateStyle=false so canvas CSS sizing is left to the app', async () => {
  const { renderer, fakeRenderer } = newInstance();
  await renderer.captureMultiView([{}], SCENE_MANAGER, makeCamera(), makeCaptureFn(), SIZE)
    .then((r) => r.dispose());

  const restoreCalls = fakeRenderer.calls.filter((c) => c[0] === 'setSize');
  const last = restoreCalls[restoreCalls.length - 1];
  assertDeepEqual([last[1], last[2], last[3]], [800, 600, false], 'final setSize restores size without touching CSS');
});

await summary();
