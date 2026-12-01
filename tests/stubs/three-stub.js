// Minimal in-process stand-in for the subset of the three.js API exercised by
// js/core/Renderer.js. Real GL allocation is impossible in Node; every GPU
// object instead records dispose() calls so tests can prove cleanup happens.

export class Disposable {
  constructor(label = 'Disposable') {
    // Subclasses pass their concrete label through super() so the registry
    // entry is correctly typed from the moment it is recorded.
    this._label = label;
    this.disposed = false;
    Disposable.instances.push(this);
  }

  dispose() {
    this.disposed = true;
  }
}
Disposable.instances = [];

export class Texture extends Disposable {
  constructor(label = 'Texture') {
    super(label);
    this.minFilter = null;
    this.magFilter = null;
  }
}

export class DepthTexture extends Texture {
  constructor(width, height, type) {
    super('DepthTexture');
    this.width = width;
    this.height = height;
    this.type = type;
  }
}

export class WebGLRenderTarget extends Disposable {
  constructor(width, height) {
    super('WebGLRenderTarget');
    this.width = width;
    this.height = height;
    this.depthTexture = null;
  }
}

export class Vector2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  set(x, y) {
    this.x = x;
    this.y = y;
    return this;
  }

  copy(v) {
    this.x = v.x;
    this.y = v.y;
    return this;
  }
}

export class Vector3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }

  copy(v) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }

  clone() {
    return new Vector3(this.x, this.y, this.z);
  }
}

export class Matrix4 {
  constructor() {
    this.elements = new Array(16).fill(0);
  }

  multiplyMatrices() {
    return this;
  }

  clone() {
    const m = new Matrix4();
    m.elements = this.elements.slice();
    return m;
  }
}

export class Box3 {
  expandByObject() {
    return this;
  }

  getCenter(target) {
    return target.set(0, 0, 0);
  }

  // Fixed non-zero radius so captureMultiView's distance math stays finite.
  getBoundingSphere(target) {
    target.radius = 10;
    target.center.set(0, 0, 0);
    return target;
  }
}

export class Sphere {
  constructor(radius = 0) {
    this.radius = radius;
    this.center = new Vector3();
  }
}

export const MathUtils = {
  degToRad: (deg) => (deg * Math.PI) / 180,
};

class Camera {
  constructor() {
    this.position = new Vector3();
    this.up = new Vector3(0, 1, 0);
    this.projectionMatrix = new Matrix4();
    this.matrixWorldInverse = new Matrix4();
    this.matrixWorld = new Matrix4();
  }

  lookAt() {}

  updateMatrixWorld() {}

  updateProjectionMatrix() {
    this.projectionUpdated = true;
  }
}

export class PerspectiveCamera extends Camera {
  constructor(fov = 50) {
    super();
    this.isPerspectiveCamera = true;
    this.fov = fov;
    this.aspect = 1;
  }

  clone() {
    const c = new PerspectiveCamera(this.fov);
    c.aspect = this.aspect;
    c.position.copy(this.position);
    return c;
  }
}

export class OrthographicCamera extends Camera {
  constructor() {
    super();
    this.isOrthographicCamera = true;
    this.left = -1;
    this.right = 1;
    this.top = 1;
    this.bottom = -1;
  }

  clone() {
    const c = new OrthographicCamera();
    c.left = this.left;
    c.right = this.right;
    c.top = this.top;
    c.bottom = this.bottom;
    return c;
  }
}

export class MeshNormalMaterial extends Disposable {
  constructor() {
    super('MeshNormalMaterial');
  }
}

export class WebGLRenderer {
  constructor() {
    throw new Error('WebGLRenderer must be replaced with the fake renderer in tests');
  }
}

// Constants referenced elsewhere in Renderer.js.
export const FloatType = 1015;
export const LinearFilter = 1006;
export const DoubleSide = 2;
export const FrontSide = 0;
export const BasicShadowMap = 0;
export const PCFShadowMap = 1;
export const PCFSoftShadowMap = 2;
export const NoToneMapping = 0;
export const LinearToneMapping = 1;
export const ReinhardToneMapping = 2;
export const CineonToneMapping = 3;
export const ACESFilmicToneMapping = 4;
export const AgXToneMapping = 5;
export const NeutralToneMapping = 6;
export const RGBAFormat = 1023;
export const UnsignedByteType = 1009;
export const SRGBColorSpace = 'srgb';
