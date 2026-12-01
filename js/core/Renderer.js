import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { Outline } from './Outline.js';

export class MultiViewCaptureError extends Error {
  constructor(message, { aborted = false, cause } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'MultiViewCaptureError';
    this.aborted = aborted;
  }
}

export default class Renderer {
  constructor(editor) {
    this.editor = editor;
    this.signals = editor.signals;
    this.config = editor.config;
    
    this.canvas = document.getElementById('three-canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: this.config.get('antialias')});
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.autoClear = false;

    this.outline = new Outline(this.renderer);

    this._hdriEnvironment = null;
    this._hdriLoading = false;
    this._pmremGenerator = null;

    this.setupListeners();
  }

  setupListeners() {
    this.signals.emptyScene.add(() => this.outline.clearMaterialCache());

    this.signals.viewportShadingChanged.add((shadingMode) => {
      this.outline.enabled = shadingMode !== 'material' && shadingMode !== 'wireframe';
    });
  }

  applyConfig() {
    this.renderer.shadowMap.enabled = this.config.get('shadows');

    this.renderer.shadowMap.type = {
      0: THREE.BasicShadowMap,
      1: THREE.PCFShadowMap,
      2: THREE.PCFSoftShadowMap
    }[this.config.get('shadowType')];

    this.renderer.toneMapping = {
      0: THREE.NoToneMapping,
      1: THREE.LinearToneMapping,
      2: THREE.ReinhardToneMapping,
      3: THREE.CineonToneMapping,
      4: THREE.ACESFilmicToneMapping,
      5: THREE.AgXToneMapping,
      6: THREE.NeutralToneMapping
    }[this.config.get('tonemapping')];
  }

  get domElement() {
    return this.renderer.domElement;
  }

  get environment() {
    return this._hdriEnvironment;
  }

  setSize(width, height) {
    this.renderer.setSize(width, height);
    this.outline.setSize(width * window.devicePixelRatio, height * window.devicePixelRatio);
  }

  clearAll() {
    this.renderer.clear();
  }

  render(scene, camera) {
    this.renderer.render(scene, camera);
  }

  renderWithOutline(scene, camera) {
    this.outline.render(scene, camera);
  }

  loadHDRI(url) {
    if (!this.config.get('hdri')) return;
    if (this._hdriEnvironment || this._hdriLoading) return;
 
    this._hdriLoading = true;
 
    if (!this._pmremGenerator) {
      this._pmremGenerator = new THREE.PMREMGenerator(this.renderer);
      this._pmremGenerator.compileEquirectangularShader();
    }
 
    const hdriUrl = url || this.config.get('hdriPath') || 'assets/textures/hdri/evening_road_01_puresky_1k.hdr';
 
    new RGBELoader().load(
      hdriUrl,
      (hdrTexture) => {
        const envMap = this._pmremGenerator.fromEquirectangular(hdrTexture).texture;
        hdrTexture.dispose();
 
        this._hdriEnvironment = envMap;
        this._hdriLoading = false;
 
        this.signals.hdriEnvironmentLoaded.dispatch(envMap);
      },
      undefined,
      (err) => {
        console.error('Failed to load HDRI environment:', err);
        this._hdriLoading = false;
      }
    );
  }
 
  disposeHDRI() {
    this._hdriEnvironment?.dispose();
    this._hdriEnvironment = null;
    this._pmremGenerator?.dispose();
    this._pmremGenerator = null;
  }

  dispose() {
    this.outline.dispose();
    this.renderer.dispose();
  }

  captureViewportRender(sceneManager, camera, fileType = 'image/webp', width = 480, height = 270) {
    const currentSize = this.renderer.getSize(new THREE.Vector2());
    const originalPixelRatio = this.renderer.getPixelRatio();

    const restoreCamera = this._fitCameraAspect(camera, width / height);

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.clear();

    this.renderer.render(sceneManager.mainScene, camera);
    this.renderer.render(sceneManager.sceneHelpers, camera);
    this.renderer.render(sceneManager.sceneEditorHelpers, camera);

    const blob = new Promise((resolve) => {
      this.renderer.domElement.toBlob((b) => resolve(b), fileType, 0.8);
    });

    this.renderer.setPixelRatio(originalPixelRatio);
    this.renderer.setSize(currentSize.x, currentSize.y, false);
    restoreCamera();

    return blob;
  }

  _fitCameraAspect(camera, aspect) {
    if (camera.isPerspectiveCamera) {
      const saved = camera.aspect;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      return () => { camera.aspect = saved; camera.updateProjectionMatrix(); };
    }

    if (camera.isOrthographicCamera) {
      const saved = { left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom };
      const halfH = (camera.top - camera.bottom) / 2;
      const cx = (camera.left + camera.right) / 2;
      camera.left = cx - halfH * aspect;
      camera.right = cx + halfH * aspect;
      camera.updateProjectionMatrix();
      return () => { Object.assign(camera, saved); camera.updateProjectionMatrix(); };
    }

    return () => {};
  }

  captureShadedRender(sceneManager, camera, size = 512) {
    sceneManager.updateShadingMode('solid', false);

    const currentSize = new THREE.Vector2();
    this.renderer.getSize(currentSize);
    const originalPixelRatio = this.renderer.getPixelRatio();

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size, size);
    this.renderer.clear();
    this.renderer.render(sceneManager.mainScene, camera);

    const blob = new Promise((resolve) => {
      this.renderer.domElement.toBlob((b) => resolve(b), 'image/png');
    });

    this.renderer.setPixelRatio(originalPixelRatio);
    this.renderer.setSize(currentSize.x, currentSize.y);

    return blob;
  }

  captureNormalRender(sceneManager, camera, size = 512) {
    sceneManager.updateShadingMode('normal', false);

    const currentSize = new THREE.Vector2();
    this.renderer.getSize(currentSize);
    const originalPixelRatio = this.renderer.getPixelRatio();

    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size, size);
    this.renderer.clear();

    const saved = [];
    sceneManager.mainScene.traverse(obj => {
      if (!obj.isMesh) return;
      saved.push({ obj, mat: obj.material });
      obj.material = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
    });

    this.renderer.render(sceneManager.mainScene, camera);

    saved.forEach(({ obj, mat }) => {
      obj.material.dispose();
      obj.material = mat;
    });

    const offscreen = document.createElement('canvas');
    offscreen.width = size;
    offscreen.height = size;
    offscreen.getContext('2d').drawImage(this.renderer.domElement, 0, 0);

    const blob = new Promise(resolve => {
      offscreen.toBlob(b => resolve(b), 'image/png');
    });

    // Restore the renderer
    this.renderer.setPixelRatio(originalPixelRatio);
    this.renderer.setSize(currentSize.x, currentSize.y);

    return blob;
  }

  /**
   * Renders the scene depth into a private WebGLRenderTarget.
   *
   * Returns a disposable handle instead of a bare DepthTexture so the render
   * target (and its depth texture) can never become unreachable GPU memory.
   * Callers must either pass the handle's `depthTexture` on to the multi-view
   * result (which owns disposal after that) or call `handle.dispose()`
   * themselves. Disposal is idempotent.
   */
  captureDepthRender(sceneManager, camera, size = 512) {
    const target = new THREE.WebGLRenderTarget(size, size);
    const depthTexture = new THREE.DepthTexture(size, size, THREE.FloatType);
    target.depthTexture = depthTexture;

    const previousTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(target);
    try {
      this.renderer.clear();
      this.renderer.render(sceneManager.mainScene, camera);
    } finally {
      this.renderer.setRenderTarget(previousTarget);
    }

    let disposed = false;
    return {
      target,
      depthTexture,
      dispose() {
        if (disposed) return;
        disposed = true;
        depthTexture.dispose();
        target.dispose();
      },
    };
  }

  /**
   * Captures four angled views of `selectedObjects` and stitches them into a
   * 2x2 atlas.
   *
   * Guarantees, whether the call succeeds, `captureFn` throws, or `signal`
   * aborts:
   *  - renderer size, pixel ratio and active render target are restored to
   *    the values seen on entry;
   *  - every temporary WebGLRenderTarget / DepthTexture created for depth
   *    capture is disposed (never just dereferenced);
   *  - no half-built atlas is returned — a MultiViewCaptureError is thrown
   *    instead (its `aborted` flag distinguishes cancellation from failure).
   *
   * On success the returned object carries `dispose()`: the depth textures in
   * `views` stay alive (TextureBaker samples them) until the caller invokes
   * it. Disposal is idempotent and safe after a failed call (it is a no-op).
   */
  async captureMultiView(selectedObjects, sceneManager, camera, captureFn, size = 512, signal) {
    // --- Snapshot every piece of renderer state we are about to mutate ---
    const savedSize = this.renderer.getSize(new THREE.Vector2());
    const savedPixelRatio = this.renderer.getPixelRatio();
    const savedRenderTarget = this.renderer.getRenderTarget();

    const restoreRenderer = () => {
      // updateStyle = false: callers own canvas CSS sizing, mirroring
      // captureViewportRender's existing convention.
      this.renderer.setPixelRatio(savedPixelRatio);
      this.renderer.setSize(savedSize.x, savedSize.y, false);
      this.renderer.setRenderTarget(savedRenderTarget);
    };

    // A cloned camera means the caller's camera (position/aspect/projection)
    // can never be polluted, even across back-to-back calls.
    const captureCamera = camera.clone();
    captureCamera.aspect = 1.0;
    captureCamera.updateProjectionMatrix();

    const depthCaptures = [];
    const bitmaps = [];
    let settled = false;
    let abortListener = null;

    const disposeDepthCaptures = () => {
      for (const handle of depthCaptures) handle.dispose();
      depthCaptures.length = 0;
    };

    const closeBitmaps = () => {
      for (const bitmap of bitmaps) bitmap.close?.();
      bitmaps.length = 0;
    };

    const throwIfAborted = () => {
      if (signal?.aborted) {
        throw new MultiViewCaptureError('Multi-view capture was aborted.', { aborted: true });
      }
    };

    try {
      throwIfAborted();

      const combinedBox = new THREE.Box3();
      for (const obj of selectedObjects) combinedBox.expandByObject(obj);
      const target = combinedBox.getCenter(new THREE.Vector3());
      const sphere = combinedBox.getBoundingSphere(new THREE.Sphere());

      const fov = THREE.MathUtils.degToRad(captureCamera.fov);
      const radius = sphere.radius;
      const distance = radius / Math.sin(fov / 2);

      // 4 angled directions
      const views = [
        { yaw: Math.PI * 0.25, height: target.y + (radius / 2) },
        { yaw: Math.PI * 1.75, height: target.y + (radius / 2) },
        { yaw: Math.PI * 1.25, height: target.y },
        { yaw: Math.PI * 0.75, height: target.y },
      ];

      // Reject immediately when the signal fires while a captureFn is
      // awaiting, instead of waiting for it to settle on its own.
      const abortPromise = signal
        ? new Promise((_, reject) => {
            abortListener = () => reject(
              new MultiViewCaptureError('Multi-view capture was aborted.', { aborted: true })
            );
            signal.addEventListener('abort', abortListener, { once: true });
          })
        : null;

      const images = [];
      const viewSnapshots = [];

      for (const view of views) {
        throwIfAborted();

        const x = target.x + Math.cos(view.yaw) * distance;
        const z = target.z + Math.sin(view.yaw) * distance;

        captureCamera.position.set(x, view.height, z);
        captureCamera.up.set(0, 1, 0);
        captureCamera.lookAt(target);
        captureCamera.updateMatrixWorld();

        const vpMatrix = new THREE.Matrix4().multiplyMatrices(
          captureCamera.projectionMatrix,
          captureCamera.matrixWorldInverse,
        );

        const depthHandle = this.captureDepthRender(sceneManager, captureCamera, size);
        depthCaptures.push(depthHandle);
        depthHandle.depthTexture.minFilter = THREE.LinearFilter;
        depthHandle.depthTexture.magFilter = THREE.LinearFilter;

        viewSnapshots.push({
          vpMatrix,
          camWorldPos: captureCamera.position.clone(),
          depthTexture: depthHandle.depthTexture,
        });

        let blob;
        try {
          const captureResult = captureFn.call(this, sceneManager, captureCamera, size);
          blob = abortPromise
            ? await Promise.race([Promise.resolve(captureResult), abortPromise])
            : await captureResult;
        } catch (err) {
          if (err instanceof MultiViewCaptureError && err.aborted) throw err;
          throw new MultiViewCaptureError('Multi-view capture failed while rendering a view.', { cause: err });
        }

        try {
          const bitmap = abortPromise
            ? await Promise.race([createImageBitmap(blob), abortPromise])
            : await createImageBitmap(blob);
          bitmaps.push(bitmap);
          images.push(bitmap);
        } catch (err) {
          if (err instanceof MultiViewCaptureError && err.aborted) throw err;
          throw new MultiViewCaptureError('Multi-view capture failed while decoding a view image.', { cause: err });
        }
      }

      // Stitch images into 2x2 atlas
      const canvas = document.createElement('canvas');
      canvas.width = size * 2;
      canvas.height = size * 2;

      const ctx = canvas.getContext('2d');

      ctx.drawImage(images[0], 0, 0, size, size);
      ctx.drawImage(images[1], size, 0, size, size);
      ctx.drawImage(images[2], size, size, size, size);
      ctx.drawImage(images[3], 0, size, size, size);

      const labelPadding = size / 512 * 20;
      const labelFontSize = size / 512 * 32;

      ctx.fillStyle = 'white';
      ctx.font = `bold ${labelFontSize}px Arial`;
      ctx.fillText('FRONT LEFT', labelPadding, labelPadding + labelFontSize);
      ctx.fillText('FRONT RIGHT', size + labelPadding, labelPadding + labelFontSize);
      ctx.fillText('BACK RIGHT', size + labelPadding, size + labelPadding + labelFontSize);
      ctx.fillText('BACK LEFT', labelPadding, size + labelPadding + labelFontSize);

      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new MultiViewCaptureError('Atlas encoding failed.'))),
          'image/png'
        );
      });

      // The atlas bitmaps have been copied into the canvas; they are no
      // longer needed and would otherwise hold decoded image memory.
      closeBitmaps();
      settled = true;

      return {
        blob,
        views: viewSnapshots,
        // Ownership of the depth render targets transfers to the caller.
        dispose: () => disposeDepthCaptures(),
      };
    } catch (err) {
      if (err instanceof MultiViewCaptureError) throw err;
      throw new MultiViewCaptureError('Multi-view capture failed.', { cause: err });
    } finally {
      if (abortListener) signal.removeEventListener('abort', abortListener);
      closeBitmaps();
      // On failure/abort nothing is returned, so every depth target created
      // during this call must be released here. On success the caller owns
      // them via result.dispose() and this list is already empty.
      if (!settled) disposeDepthCaptures();
      restoreRenderer();
    }
  }
}