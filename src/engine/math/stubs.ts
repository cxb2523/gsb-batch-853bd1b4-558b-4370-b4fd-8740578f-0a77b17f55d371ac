/**
 * Lightweight scene-graph / material stubs replacing Three runtime types.
 * They exist so quarantined modules and emptySystems can typecheck without Three.
 */

import { Color, Euler, Matrix4, Quaternion, Vector2, Vector3, Vector4 } from './vector';

export type AttributeGPUType = number | 1013 | 1015;
export type EulerOrder = string;
export type MagnificationTextureFilter = number;
export type MinificationTextureFilter = number;
export type TextureDataType = number;
export type PixelFormat = number;
export type Wrapping = number;
export type Side = number;
export type Blending = number;
export type ColorSpace = string;
export type RenderTargetOptions = Record<string, unknown>;

export type WebGLProgramParametersWithUniforms = {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, { value: any }>;
  defines?: Record<string, unknown>;
};

/** Writable buffer backing — kept broad so callers can mutate / pass arrays. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TypedArrayWritable = any;

export class EventDispatcher {
  addEventListener(_type: string, _fn: (...args: any[]) => void): void {}
  removeEventListener(_type: string, _fn: (...args: any[]) => void): void {}
  dispatchEvent(_event: unknown): void {}
}

/** 32-bit layer mask. Bit ops per three r180 Layers (enableAll → -1, set → unsigned, both preserved). */
export class Layers {
  mask = 1 | 0;
  set(layer: number): void {
    this.mask = ((1 << layer) | 0) >>> 0;
  }
  enable(layer: number): void {
    this.mask |= (1 << layer) | 0;
  }
  disable(layer: number): void {
    this.mask &= ~((1 << layer) | 0);
  }
  enableAll(): void {
    this.mask = 0xffffffff | 0;
  }
  disableAll(): void {
    this.mask = 0;
  }
  test(layers: Layers): boolean {
    return (this.mask & layers.mask) !== 0;
  }
  isEnabled(layer: number): boolean {
    return (this.mask & ((1 << layer) | 0)) !== 0;
  }
  toggle(layer: number): void {
    this.mask ^= (1 << layer) | 0;
  }
}

const X_AXIS = new Vector3(1, 0, 0);
const Y_AXIS = new Vector3(0, 1, 0);
const Z_AXIS = new Vector3(0, 0, 1);

/** Scene node. Transform semantics like three r180 Object3D: rotation ↔ quaternion sync; matrix from position / quaternion / scale. */
export class Object3D extends EventDispatcher {
  name = '';
  uuid = Math.random().toString(36).slice(2);
  type = 'Object3D';
  visible = true;
  frustumCulled = true;
  castShadow = false;
  receiveShadow = false;
  matrixAutoUpdate = true;
  matrixWorldAutoUpdate = true;
  matrixWorldNeedsUpdate = false;
  renderOrder = 0;
  position = new Vector3();
  rotation = new Euler();
  quaternion = new Quaternion();
  scale = new Vector3(1, 1, 1);
  up = new Vector3(0, 1, 0);
  children: Object3D[] = [];
  parent: Object3D | null = null;
  userData: Record<string, any> = {};
  layers = new Layers();
  matrix = new Matrix4();
  matrixWorld = new Matrix4();
  matrixWorldInverse = new Matrix4();
  modelViewMatrix = new Matrix4();
  normalMatrix = new Matrix4();
  onBeforeRender?: (...args: any[]) => void;
  onAfterRender?: (...args: any[]) => void;

  constructor() {
    super();
    this.bindRotationSync();
  }

  /** rotation ↔ quaternion sync; syncing prevents callback loops. Rebind after clone. */
  private bindRotationSync(): void {
    let syncing = false;
    this.rotation._onChange(() => {
      if (syncing) {
        return;
      }
      syncing = true;
      this.quaternion.setFromEuler(this.rotation);
      syncing = false;
    });
    this.quaternion._onChange(() => {
      if (syncing) {
        return;
      }
      syncing = true;
      this.rotation.setFromQuaternion(this.quaternion, this.rotation.order);
      syncing = false;
    });
  }

  add(...objs: Object3D[]): this {
    for (const o of objs) {
      if (o === this) {
        continue;
      }
      o.removeFromParent();
      o.parent = this;
      this.children.push(o);
    }
    return this;
  }
  remove(...objs: Object3D[]): this {
    for (const o of objs) {
      const i = this.children.indexOf(o);
      if (i >= 0) {
        this.children.splice(i, 1);
        o.parent = null;
      }
    }
    return this;
  }
  clear(): this {
    for (const c of this.children) {
      c.parent = null;
    }
    this.children.length = 0;
    return this;
  }
  /** Reparent under this while preserving world transform. */
  attach(obj: Object3D): this {
    this.updateWorldMatrix(true, false);
    const m = new Matrix4().copy(this.matrixWorld).invert();
    if (obj.parent) {
      obj.parent.updateWorldMatrix(true, false);
      m.multiply(obj.parent.matrixWorld);
    }
    obj.applyMatrix4(m);
    obj.removeFromParent();
    obj.parent = this;
    this.children.push(obj);
    obj.updateWorldMatrix(false, true);
    return this;
  }
  traverse(fn: (obj: Object3D) => void): void {
    fn(this);
    for (const c of this.children) {
      c.traverse(fn);
    }
  }
  traverseVisible(fn: (obj: Object3D) => void): void {
    if (!this.visible) {
      return;
    }
    fn(this);
    for (const c of this.children) {
      c.traverseVisible(fn);
    }
  }
  traverseAncestors(fn: (obj: Object3D) => void): void {
    let p = this.parent;
    while (p) {
      fn(p);
      p = p.parent;
    }
  }
  updateMatrix(): void {
    this.matrix.compose(this.position, this.quaternion, this.scale);
    this.matrixWorldNeedsUpdate = true;
  }
  updateMatrixWorld(force = false): void {
    if (this.matrixAutoUpdate) {
      this.updateMatrix();
    }
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.matrixWorldAutoUpdate) {
        if (this.parent === null) {
          this.matrixWorld.copy(this.matrix);
        } else {
          this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
        }
      }
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    for (const c of this.children) {
      if (c.matrixWorldAutoUpdate || force) {
        c.updateMatrixWorld(force);
      }
    }
  }
  updateWorldMatrix(updateParents = false, updateChildren = false): void {
    if (updateParents && this.parent) {
      this.parent.updateWorldMatrix(true, false);
    }
    if (this.matrixAutoUpdate) {
      this.updateMatrix();
    }
    if (this.matrixWorldAutoUpdate) {
      if (this.parent === null) {
        this.matrixWorld.copy(this.matrix);
      } else {
        this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      }
    }
    if (updateChildren) {
      for (const c of this.children) {
        c.updateWorldMatrix(false, true);
      }
    }
  }
  /** Object +Z looks at target; cameras/lights use -Z (three). */
  lookAt(x: number | Vector3, y?: number, z?: number): void {
    const target = typeof x === 'object' ? x.clone() : new Vector3(x, y ?? 0, z ?? 0);
    this.updateWorldMatrix(true, false);
    const position = new Vector3().setFromMatrixPosition(this.matrixWorld);
    const m = new Matrix4();
    const self = this as unknown as { isCamera?: boolean; isLight?: boolean };
    if (self.isCamera || self.isLight) {
      m.lookAt(position, target, this.up);
    } else {
      m.lookAt(target, position, this.up);
    }
    this.quaternion.setFromRotationMatrix(m);
    if (this.parent) {
      m.extractRotation(this.parent.matrixWorld);
      const q = new Quaternion().setFromRotationMatrix(m);
      this.quaternion.premultiply(q.invert());
    }
  }
  rotateOnAxis(axis: Vector3, angle: number): this {
    this.quaternion.multiply(new Quaternion().setFromAxisAngle(axis, angle));
    return this;
  }
  rotateOnWorldAxis(axis: Vector3, angle: number): this {
    this.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis, angle));
    return this;
  }
  rotateX(angle: number): this {
    return this.rotateOnAxis(X_AXIS, angle);
  }
  rotateY(angle: number): this {
    return this.rotateOnAxis(Y_AXIS, angle);
  }
  rotateZ(angle: number): this {
    return this.rotateOnAxis(Z_AXIS, angle);
  }
  translateOnAxis(axis: Vector3, distance: number): this {
    this.position.add(axis.clone().applyQuaternion(this.quaternion).multiplyScalar(distance));
    return this;
  }
  translateX(distance: number): this {
    return this.translateOnAxis(X_AXIS, distance);
  }
  translateY(distance: number): this {
    return this.translateOnAxis(Y_AXIS, distance);
  }
  translateZ(distance: number): this {
    return this.translateOnAxis(Z_AXIS, distance);
  }
  applyMatrix4(m: Matrix4): this {
    if (this.matrixAutoUpdate) {
      this.updateMatrix();
    }
    this.matrix.premultiply(m);
    this.matrix.decompose(this.position, this.quaternion, this.scale);
    return this;
  }
  applyQuaternion(q: Quaternion): this {
    this.quaternion.premultiply(q);
    return this;
  }
  setRotationFromEuler(e: Euler): this {
    this.quaternion.setFromEuler(e);
    return this;
  }
  setRotationFromQuaternion(q: Quaternion): this {
    this.quaternion.copy(q);
    return this;
  }
  getWorldPosition(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    return target.setFromMatrixPosition(this.matrixWorld);
  }
  getWorldQuaternion(target: Quaternion): Quaternion {
    this.updateWorldMatrix(true, false);
    this.matrixWorld.decompose(new Vector3(), target, new Vector3());
    return target;
  }
  getWorldScale(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    this.matrixWorld.decompose(new Vector3(), new Quaternion(), target);
    return target;
  }
  /** World +Z axis (cameras override to -Z). */
  getWorldDirection(target: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    const e = this.matrixWorld.elements;
    return target.set(e[8], e[9], e[10]).normalize();
  }
  localToWorld(v: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    return v.applyMatrix4(this.matrixWorld);
  }
  worldToLocal(v: Vector3): Vector3 {
    this.updateWorldMatrix(true, false);
    return v.applyMatrix4(new Matrix4().copy(this.matrixWorld).invert());
  }
  getObjectByName(name: string): Object3D | undefined {
    return this.getObjectByProperty('name', name);
  }
  getObjectByProperty(name: string, value: unknown): Object3D | undefined {
    if ((this as unknown as Record<string, unknown>)[name] === value) {
      return this;
    }
    for (const c of this.children) {
      const found = c.getObjectByProperty(name, value);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  /**
   * Skips subclass ctor (InstancedMesh etc. require args): copy fields, fresh transform objects,
   * shared geometry/material refs like three.
   */
  clone(recursive = true): this {
    const c = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as this;
    c.uuid = Math.random().toString(36).slice(2);
    c.position = this.position.clone();
    c.rotation = new Euler();
    c.quaternion = new Quaternion();
    c.scale = this.scale.clone();
    c.up = this.up.clone();
    c.matrix = this.matrix.clone();
    c.matrixWorld = this.matrixWorld.clone();
    c.matrixWorldInverse = this.matrixWorldInverse.clone();
    c.modelViewMatrix = this.modelViewMatrix.clone();
    c.normalMatrix = this.normalMatrix.clone();
    c.layers = new Layers();
    c.layers.mask = this.layers.mask;
    c.userData = JSON.parse(JSON.stringify(this.userData));
    c.children = [];
    c.parent = null;
    c.bindRotationSync();
    c.rotation.order = this.rotation.order;
    c.quaternion.copy(this.quaternion);
    if (recursive) {
      for (const child of this.children) {
        c.add(child.clone(true));
      }
    }
    return c;
  }
  copy(source: Object3D, recursive = true): this {
    this.name = source.name;
    this.up.copy(source.up);
    this.position.copy(source.position);
    this.rotation.order = source.rotation.order;
    this.quaternion.copy(source.quaternion);
    this.scale.copy(source.scale);
    this.matrix.copy(source.matrix);
    this.matrixWorld.copy(source.matrixWorld);
    this.matrixAutoUpdate = source.matrixAutoUpdate;
    this.matrixWorldAutoUpdate = source.matrixWorldAutoUpdate;
    this.matrixWorldNeedsUpdate = source.matrixWorldNeedsUpdate;
    this.layers.mask = source.layers.mask;
    this.visible = source.visible;
    this.castShadow = source.castShadow;
    this.receiveShadow = source.receiveShadow;
    this.frustumCulled = source.frustumCulled;
    this.renderOrder = source.renderOrder;
    this.userData = JSON.parse(JSON.stringify(source.userData));
    if (recursive) {
      for (const child of source.children) {
        this.add(child.clone(true));
      }
    }
    return this;
  }
  removeFromParent(): this {
    if (this.parent) {
      this.parent.remove(this);
    }
    return this;
  }
}

export class Group extends Object3D {
  readonly isGroup = true;
  override type = 'Group';
}

export class Scene extends Object3D {
  readonly isScene = true;
  override type = 'Scene';
  background: any = null;
  environment: any = null;
  environmentIntensity = 1;
  fog: any = null;
  overrideBackground: any = null;
}

export class BufferAttribute {
  array: TypedArrayWritable;
  itemSize: number;
  count: number;
  normalized = false;
  needsUpdate = false;
  gpuType: any = 1015;
  usage = 35044;
  name = '';
  version = 0;

  constructor(array: ArrayLike<number> | TypedArrayWritable, itemSize: number, normalized = false) {
    this.array = array as TypedArrayWritable;
    this.itemSize = itemSize;
    this.count = Math.floor((array as ArrayLike<number>).length / itemSize);
    this.normalized = normalized;
  }

  getX(index: number): number {
    return (this.array as ArrayLike<number>)[index * this.itemSize] as number;
  }
  getY(index: number): number {
    return (this.array as ArrayLike<number>)[index * this.itemSize + 1] as number;
  }
  getZ(index: number): number {
    return (this.array as ArrayLike<number>)[index * this.itemSize + 2] as number;
  }
  getW(index: number): number {
    return (this.array as ArrayLike<number>)[index * this.itemSize + 3] as number;
  }
  setX(index: number, x: number): this {
    (this.array as number[])[index * this.itemSize] = x;
    return this;
  }
  setY(index: number, y: number): this {
    (this.array as number[])[index * this.itemSize + 1] = y;
    return this;
  }
  setZ(index: number, z: number): this {
    (this.array as number[])[index * this.itemSize + 2] = z;
    return this;
  }
  setW(index: number, w: number): this {
    (this.array as number[])[index * this.itemSize + 3] = w;
    return this;
  }
  setXY(index: number, x: number, y: number): this {
    const i = index * this.itemSize;
    (this.array as number[])[i] = x;
    (this.array as number[])[i + 1] = y;
    return this;
  }
  setXYZ(index: number, x: number, y: number, z: number): this {
    const i = index * this.itemSize;
    (this.array as number[])[i] = x;
    (this.array as number[])[i + 1] = y;
    (this.array as number[])[i + 2] = z;
    return this;
  }
  setXYZW(index: number, x: number, y: number, z: number, w: number): this {
    const i = index * this.itemSize;
    (this.array as number[])[i] = x;
    (this.array as number[])[i + 1] = y;
    (this.array as number[])[i + 2] = z;
    (this.array as number[])[i + 3] = w;
    return this;
  }
  getComponent(index: number, component: number): number {
    return (this.array as ArrayLike<number>)[index * this.itemSize + component] as number;
  }
  setComponent(index: number, component: number, value: number): this {
    (this.array as number[])[index * this.itemSize + component] = value;
    return this;
  }
  setUsage(usage: number): this {
    this.usage = usage;
    return this;
  }
  clone(): BufferAttribute {
    const arr = this.array as ArrayLike<number>;
    let copy: TypedArrayWritable;
    if (ArrayBuffer.isView(arr) && !(arr instanceof DataView)) {
      const Ctor = (arr as Float32Array).constructor as new (length: number) => Float32Array;
      copy = new Ctor(arr.length);
      (copy as Float32Array).set(arr as Float32Array);
    } else {
      copy = Array.from(arr);
    }
    const out = new BufferAttribute(copy, this.itemSize, this.normalized);
    out.usage = this.usage;
    out.gpuType = this.gpuType;
    return out;
  }
  copy(source: BufferAttribute): this {
    this.array = source.array;
    this.itemSize = source.itemSize;
    this.count = source.count;
    this.normalized = source.normalized;
    this.usage = source.usage;
    this.gpuType = source.gpuType;
    return this;
  }
  copyAt(index1: number, attribute: BufferAttribute, index2: number): this {
    for (let i = 0; i < this.itemSize; i += 1) {
      this.setComponent(index1, i, attribute.getComponent(index2, i));
    }
    return this;
  }
  set(value: ArrayLike<number>, offset = 0): this {
    const arr = this.array as { set?: (v: ArrayLike<number>, o?: number) => void };
    if (typeof arr.set === 'function') {
      arr.set(value, offset);
    }
    return this;
  }
  applyMatrix4(m: Matrix4): this {
    const v = new Vector3();
    for (let i = 0; i < this.count; i += 1) {
      v.fromBufferAttribute(this, i).applyMatrix4(m);
      this.setXYZ(i, v.x, v.y, v.z);
    }
    return this;
  }
  applyNormalMatrix(_m: unknown): this {
    return this;
  }
  transformDirection(m: Matrix4): this {
    const v = new Vector3();
    for (let i = 0; i < this.count; i += 1) {
      v.fromBufferAttribute(this, i).transformDirection(m);
      this.setXYZ(i, v.x, v.y, v.z);
    }
    return this;
  }
  clearUpdateRanges(): void {}
  addUpdateRange(_start: number, _count: number): void {}
}

export class InterleavedBuffer {
  array: TypedArrayWritable;
  stride: number;
  count: number;
  needsUpdate = false;
  usage = 35044;
  constructor(array: ArrayLike<number> | TypedArrayWritable, stride: number) {
    this.array = array as TypedArrayWritable;
    this.stride = stride;
    this.count = Math.floor((array as ArrayLike<number>).length / stride);
  }
  setUsage(usage: number): this {
    this.usage = usage;
    return this;
  }
}

export class InterleavedBufferAttribute extends BufferAttribute {
  readonly isInterleavedBufferAttribute = true;
  data: InterleavedBuffer;
  offset: number;
  constructor(
    arrayOrBuffer: ArrayLike<number> | TypedArrayWritable | InterleavedBuffer,
    itemSize: number,
    offset = 0,
    normalized = false,
  ) {
    const buffer =
      arrayOrBuffer instanceof InterleavedBuffer
        ? arrayOrBuffer
        : new InterleavedBuffer(arrayOrBuffer, itemSize);
    super(buffer.array, itemSize, normalized);
    this.data = buffer;
    this.offset = offset;
  }
}

export class Float32BufferAttribute extends BufferAttribute {
  constructor(
    array: ArrayLike<number> | number[] | Float32Array,
    itemSize: number,
    normalized = false,
  ) {
    super(
      array instanceof Float32Array ? array : new Float32Array(array as ArrayLike<number>),
      itemSize,
      normalized,
    );
  }
}

export class Uint16BufferAttribute extends BufferAttribute {
  constructor(array: ArrayLike<number> | number[], itemSize: number, normalized = false) {
    super(
      array instanceof Uint16Array ? array : new Uint16Array(array as ArrayLike<number>),
      itemSize,
      normalized,
    );
  }
}

export class Uint32BufferAttribute extends BufferAttribute {
  constructor(array: ArrayLike<number> | number[], itemSize: number, normalized = false) {
    super(
      array instanceof Uint32Array ? array : new Uint32Array(array as ArrayLike<number>),
      itemSize,
      normalized,
    );
  }
}

export class InstancedBufferAttribute extends BufferAttribute {
  readonly isInstancedBufferAttribute = true;
  meshPerAttribute = 1;
  constructor(
    array: ArrayLike<number> | TypedArrayWritable,
    itemSize: number,
    normalized = false,
    meshPerAttribute = 1,
  ) {
    super(array, itemSize, normalized);
    this.meshPerAttribute = meshPerAttribute;
  }
  /** Like three: copy array contents (base copy shares refs—cannot here or clones mutate the original). */
  override copy(source: BufferAttribute): this {
    super.copy(source);
    const arr = source.array as Float32Array;
    this.array = ArrayBuffer.isView(arr)
      ? new (arr.constructor as new (a: ArrayLike<number>) => Float32Array)(arr)
      : Array.from(arr as ArrayLike<number>);
    if (source instanceof InstancedBufferAttribute) {
      this.meshPerAttribute = source.meshPerAttribute;
    }
    return this;
  }
  override clone(): InstancedBufferAttribute {
    return new InstancedBufferAttribute([], this.itemSize).copy(this);
  }
}

/** Geometry. Transform, normals, bounds, clone semantics per three r180 BufferGeometry. */
export class BufferGeometry {
  attributes: Record<string, BufferAttribute | InterleavedBufferAttribute> = {};
  index: BufferAttribute | null = null;
  morphAttributes: Record<string, BufferAttribute[] | undefined> = {};
  morphTargetsRelative = false;
  groups: Array<{ start: number; count: number; materialIndex?: number }> = [];
  boundingBox: Box3 | null = null;
  boundingSphere: Sphere | null = null;
  uuid = Math.random().toString(36).slice(2);
  name = '';
  type = 'BufferGeometry';
  drawRange = { start: 0, count: Infinity };
  userData: Record<string, any> = {};

  setAttribute(name: string, attr: BufferAttribute | InterleavedBufferAttribute): this {
    this.attributes[name] = attr;
    return this;
  }
  getAttribute(name: string): BufferAttribute | InterleavedBufferAttribute | undefined {
    return this.attributes[name];
  }
  hasAttribute(name: string): boolean {
    return this.attributes[name] !== undefined;
  }
  deleteAttribute(name: string): this {
    delete this.attributes[name];
    return this;
  }
  setIndex(index: BufferAttribute | ArrayLike<number> | number[] | null | any): this {
    if (index === null) {
      this.index = null;
    } else if (Array.isArray(index)) {
      // three arrayNeedsUint32: Uint32 only if any index ≥ 65535
      let wide = false;
      for (const v of index as number[]) {
        if (v >= 65535) {
          wide = true;
          break;
        }
      }
      this.index = new BufferAttribute(wide ? new Uint32Array(index) : new Uint16Array(index), 1);
    } else {
      this.index = index;
    }
    return this;
  }
  getIndex(): BufferAttribute | null {
    return this.index;
  }
  addGroup(start: number, count: number, materialIndex = 0): void {
    this.groups.push({ start, count, materialIndex });
  }
  clearGroups(): void {
    this.groups.length = 0;
  }
  setDrawRange(start: number, count: number): void {
    this.drawRange.start = start;
    this.drawRange.count = count;
  }
  dispose(): void {}

  /** Accumulate face normals to vertices and normalize (indexed shares vertices for smooth normals). */
  computeVertexNormals(): void {
    const pos = this.attributes['position'];
    if (pos === undefined) {
      return;
    }
    let normal = this.attributes['normal'];
    if (normal === undefined) {
      normal = new BufferAttribute(new Float32Array(pos.count * 3), 3);
      this.setAttribute('normal', normal);
    } else {
      for (let i = 0; i < normal.count; i += 1) {
        normal.setXYZ(i, 0, 0, 0);
      }
    }
    const pA = new Vector3(),
      pB = new Vector3(),
      pC = new Vector3();
    const nA = new Vector3(),
      nB = new Vector3(),
      nC = new Vector3();
    const cb = new Vector3(),
      ab = new Vector3();
    const index = this.index;
    const triCount = index ? index.count : pos.count;
    for (let i = 0; i + 2 < triCount; i += 3) {
      const vA = index ? index.getX(i) : i;
      const vB = index ? index.getX(i + 1) : i + 1;
      const vC = index ? index.getX(i + 2) : i + 2;
      pA.fromBufferAttribute(pos, vA);
      pB.fromBufferAttribute(pos, vB);
      pC.fromBufferAttribute(pos, vC);
      cb.subVectors(pC, pB);
      ab.subVectors(pA, pB);
      cb.cross(ab);
      nA.fromBufferAttribute(normal, vA).add(cb);
      nB.fromBufferAttribute(normal, vB).add(cb);
      nC.fromBufferAttribute(normal, vC).add(cb);
      normal.setXYZ(vA, nA.x, nA.y, nA.z);
      normal.setXYZ(vB, nB.x, nB.y, nB.z);
      normal.setXYZ(vC, nC.x, nC.y, nC.z);
    }
    this.normalizeNormals();
    normal.needsUpdate = true;
  }
  normalizeNormals(): void {
    const normal = this.attributes['normal'];
    if (normal === undefined) {
      return;
    }
    const v = new Vector3();
    for (let i = 0; i < normal.count; i += 1) {
      v.fromBufferAttribute(normal, i).normalize();
      normal.setXYZ(i, v.x, v.y, v.z);
    }
  }
  computeBoundingBox(): void {
    if (this.boundingBox === null) {
      this.boundingBox = new Box3();
    }
    const pos = this.attributes['position'];
    if (pos === undefined) {
      this.boundingBox.makeEmpty();
      return;
    }
    this.boundingBox.setFromBufferAttribute(pos as BufferAttribute);
  }
  computeBoundingSphere(): void {
    if (this.boundingSphere === null) {
      this.boundingSphere = new Sphere();
    }
    const pos = this.attributes['position'];
    if (pos === undefined) {
      this.boundingSphere.makeEmpty();
      return;
    }
    const center = new Box3()
      .setFromBufferAttribute(pos as BufferAttribute)
      .getCenter(new Vector3());
    const v = new Vector3();
    let maxSq = 0;
    for (let i = 0; i < pos.count; i += 1) {
      maxSq = Math.max(maxSq, center.distanceToSquared(v.fromBufferAttribute(pos, i)));
    }
    this.boundingSphere.set(center, Math.sqrt(maxSq));
  }
  /** Transform position by m; normals by inverse-transpose of m, normalize; recompute bounds if present. */
  applyMatrix4(matrix: Matrix4): this {
    const pos = this.attributes['position'];
    const v = new Vector3();
    if (pos !== undefined) {
      for (let i = 0; i < pos.count; i += 1) {
        v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
      pos.needsUpdate = true;
    }
    const normal = this.attributes['normal'];
    if (normal !== undefined) {
      const nm = new Matrix4().copy(matrix).setPosition(0, 0, 0).invert().transpose();
      for (let i = 0; i < normal.count; i += 1) {
        v.fromBufferAttribute(normal, i).transformDirection(nm);
        normal.setXYZ(i, v.x, v.y, v.z);
      }
      normal.needsUpdate = true;
    }
    if (this.boundingBox !== null) {
      this.computeBoundingBox();
    }
    if (this.boundingSphere !== null) {
      this.computeBoundingSphere();
    }
    return this;
  }
  applyQuaternion(q: Quaternion): this {
    return this.applyMatrix4(new Matrix4().makeRotationFromQuaternion(q));
  }
  rotateX(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationX(angle));
  }
  rotateY(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationY(angle));
  }
  rotateZ(angle: number): this {
    return this.applyMatrix4(new Matrix4().makeRotationZ(angle));
  }
  translate(x: number, y: number, z: number): this {
    return this.applyMatrix4(new Matrix4().makeTranslation(x, y, z));
  }
  scale(x: number, y: number, z: number): this {
    return this.applyMatrix4(new Matrix4().makeScale(x, y, z));
  }
  /** Aim geometry +Z at vector (three uses a temp Object3D). */
  lookAt(vector: Vector3): this {
    const obj = new Object3D();
    obj.lookAt(vector);
    obj.updateMatrix();
    return this.applyMatrix4(obj.matrix);
  }
  center(): this {
    this.computeBoundingBox();
    const offset = (this.boundingBox as Box3).getCenter(new Vector3()).negate();
    return this.translate(offset.x, offset.y, offset.z);
  }
  setFromPoints(points: ArrayLike<{ x: number; y: number; z?: number }>): this {
    const arr: number[] = [];
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i] as { x: number; y: number; z?: number };
      arr.push(p.x, p.y, p.z ?? 0);
    }
    this.setAttribute('position', new BufferAttribute(new Float32Array(arr), 3));
    return this;
  }
  /** Expand indexed geo to non-indexed; return self if already non-indexed (three). */
  toNonIndexed(): BufferGeometry {
    const index = this.index;
    if (index === null) {
      return this;
    }
    const out = new BufferGeometry();
    for (const [name, attr] of Object.entries(this.attributes)) {
      const size = attr.itemSize;
      const src = attr.array as ArrayLike<number>;
      const Ctor = (src as Float32Array).constructor as new (n: number) => Float32Array;
      const dst = ArrayBuffer.isView(src)
        ? new Ctor(index.count * size)
        : new Float32Array(index.count * size);
      for (let i = 0; i < index.count; i += 1) {
        const from = index.getX(i) * size;
        for (let k = 0; k < size; k += 1) {
          dst[i * size + k] = src[from + k] as number;
        }
      }
      out.setAttribute(name, new BufferAttribute(dst, size, attr.normalized));
    }
    for (const g of this.groups) {
      out.addGroup(g.start, g.count, g.materialIndex);
    }
    return out;
  }
  /** Preserve subclass (three: new this.constructor().copy(this)); subclass copy carries parameters. */
  clone(): this {
    return new (this.constructor as new () => this)().copy(this);
  }
  /** Deep-copy attributes, index, groups, bounds (three convention). */
  copy(source: BufferGeometry): this {
    this.index = null;
    this.attributes = {};
    this.morphAttributes = {};
    this.groups = [];
    this.boundingBox = null;
    this.boundingSphere = null;
    this.name = source.name;
    this.type = source.type;
    if (source.index !== null) {
      this.setIndex(source.index.clone());
    }
    for (const [name, attr] of Object.entries(source.attributes)) {
      this.setAttribute(name, (attr as BufferAttribute).clone());
    }
    for (const [name, list] of Object.entries(source.morphAttributes)) {
      if (list) {
        this.morphAttributes[name] = list.map((a) => a.clone());
      }
    }
    this.morphTargetsRelative = source.morphTargetsRelative;
    for (const g of source.groups) {
      this.addGroup(g.start, g.count, g.materialIndex);
    }
    if (source.boundingBox !== null) {
      this.boundingBox = source.boundingBox.clone();
    }
    if (source.boundingSphere !== null) {
      this.boundingSphere = source.boundingSphere.clone();
    }
    this.drawRange.start = source.drawRange.start;
    this.drawRange.count = source.drawRange.count;
    this.userData = JSON.parse(JSON.stringify(source.userData));
    return this;
  }
}
export class InstancedBufferGeometry extends BufferGeometry {
  readonly isInstancedBufferGeometry = true;
  override type = 'InstancedBufferGeometry';
  instanceCount = Infinity;
}

export class Material {
  name = '';
  uuid = Math.random().toString(36).slice(2);
  type = 'Material';
  readonly isMaterial = true;
  transparent = false;
  opacity = 1;
  alphaTest = 0;
  alphaHash = false;
  depthTest = true;
  depthWrite = true;
  depthFunc = 1;
  colorWrite = true;
  side: Side = 0;
  toneMapped = true;
  fog = true;
  vertexColors = false;
  blending: Blending = 1;
  blendSrc: number = 204;
  blendDst: number = 205;
  blendEquation: number = 100;
  blendSrcAlpha: number | null = null;
  blendDstAlpha: number | null = null;
  blendEquationAlpha: number | null = null;
  premultipliedAlpha = false;
  dithering = false;
  flatShading = false;
  wireframe = false;
  wireframeLinewidth = 1;
  visible = true;
  forceSinglePass = false;
  needsUpdate = false;
  userData: Record<string, any> = {};
  map: Texture | null = null;
  alphaMap: Texture | null = null;
  envMap: Texture | null = null;
  lightMap: Texture | null = null;
  aoMap: Texture | null = null;
  bumpMap: Texture | null = null;
  normalMap: Texture | null = null;
  displacementMap: Texture | null = null;
  roughnessMap: Texture | null = null;
  metalnessMap: Texture | null = null;
  emissiveMap: Texture | null = null;
  specularMap: Texture | null = null;
  defines: Record<string, any> = {};
  uniforms: Record<string, { value: any }> = {};
  onBeforeCompile?: (parameters: WebGLProgramParametersWithUniforms, renderer?: unknown) => void;
  customProgramCacheKey?: () => string;
  onBeforeRender?: (...args: any[]) => void;

  dispose(): void {}
  /** Deep-copy value fields and uniforms (three Material.clone / cloneUniforms); textures etc. still shared. */
  clone(): this {
    return (Object.create(Object.getPrototypeOf(this)) as this).copy(this);
  }
  copy(source: Material): this {
    for (const [k, v] of Object.entries(source)) {
      (this as Record<string, unknown>)[k] = cloneMaterialValue(v);
    }
    this.uniforms = cloneUniforms(source.uniforms);
    this.defines = { ...source.defines };
    this.userData = JSON.parse(JSON.stringify(source.userData));
    if (this !== source) {
      this.uuid = Math.random().toString(36).slice(2);
    }
    return this;
  }
  setValues(values: Record<string, unknown>): void {
    Object.assign(this, values);
  }
}

const cloneMaterialValue = (v: unknown): unknown => {
  if (
    v instanceof Color ||
    v instanceof Vector2 ||
    v instanceof Vector3 ||
    v instanceof Vector4 ||
    v instanceof Matrix4 ||
    v instanceof Quaternion ||
    v instanceof Euler
  ) {
    return v.clone();
  }
  return v;
};

/** three cloneUniforms: clone value types, shallow-copy arrays, share textures/render targets. */
const cloneUniforms = (src: Record<string, { value: any }>): Record<string, { value: any }> => {
  const out: Record<string, { value: any }> = {};
  for (const [k, u] of Object.entries(src ?? {})) {
    const v = u?.value;
    out[k] = { ...u, value: Array.isArray(v) ? v.map(cloneMaterialValue) : cloneMaterialValue(v) };
  }
  return out;
};

export class MeshBasicMaterial extends Material {
  override type = 'MeshBasicMaterial';
  readonly isMeshBasicMaterial = true;
  color = new Color(0xffffff);
  specular = new Color(0x111111);
  shininess = 30;
  reflectivity = 1;
  refractionRatio = 0.98;
  combine = 0;
  wireframeLinecap = 'round';
  wireframeLinejoin = 'round';
  override fog = true;
  constructor(params: Record<string, unknown> = {}) {
    super();
    this.setValues(params);
    if (typeof params['color'] === 'number' || typeof params['color'] === 'string') {
      this.color = new Color(params['color'] as number);
    }
  }
}

export class MeshStandardMaterial extends Material {
  override type = 'MeshStandardMaterial';
  readonly isMeshStandardMaterial = true;
  color = new Color(0xffffff);
  roughness = 1;
  metalness = 0;
  emissive = new Color(0);
  emissiveIntensity = 1;
  normalScale = new Vector2(1, 1);
  envMapIntensity = 1;
  override flatShading = false;
  override wireframe = false;
  constructor(params: Record<string, unknown> = {}) {
    super();
    this.setValues(params);
    if (typeof params['color'] === 'number' || typeof params['color'] === 'string') {
      this.color = new Color(params['color'] as number);
    }
    if (typeof params['emissive'] === 'number') {
      this.emissive = new Color(params['emissive'] as number);
    }
  }
}

export class MeshLambertMaterial extends Material {
  override type = 'MeshLambertMaterial';
  readonly isMeshLambertMaterial = true;
  color = new Color(0xffffff);
  emissive = new Color(0);
  emissiveIntensity = 1;
  constructor(params: Record<string, unknown> = {}) {
    super();
    this.setValues(params);
    if (typeof params['color'] === 'number') {
      this.color = new Color(params['color'] as number);
    }
  }
}

export class MeshPhongMaterial extends Material {
  override type = 'MeshPhongMaterial';
  readonly isMeshPhongMaterial = true;
  color = new Color(0xffffff);
  specular = new Color(0x111111);
  shininess = 30;
  emissive = new Color(0);
  emissiveIntensity = 1;
  normalScale = new Vector2(1, 1);
  constructor(params: Record<string, unknown> = {}) {
    super();
    this.setValues(params);
    if (typeof params['color'] === 'number') {
      this.color = new Color(params['color'] as number);
    }
  }
}

export class MeshPhysicalMaterial extends MeshStandardMaterial {
  override type = 'MeshPhysicalMaterial';
  readonly isMeshPhysicalMaterial = true;
  clearcoat = 0;
  clearcoatRoughness = 0;
  transmission = 0;
  thickness = 0;
  ior = 1.5;
  sheen = 0;
  sheenRoughness = 1;
  sheenColor = new Color(0);
}

export class ShaderMaterial extends Material {
  override type = 'ShaderMaterial';
  readonly isShaderMaterial = true;
  override uniforms: Record<string, { value: any }> = {};
  vertexShader = '';
  fragmentShader = '';
  linewidth = 1;
  override wireframe = false;
  override wireframeLinewidth = 1;
  lights = false;
  clipping = false;
  extensions: Record<string, boolean> = {};
  glslVersion: string | null = null;
  constructor(params: Record<string, unknown> = {}) {
    super();
    this.setValues(params);
  }
}

export class Mesh extends Object3D {
  readonly isMesh = true;
  override type = 'Mesh';
  geometry: BufferGeometry;
  /** Broad so callers can treat single materials as ShaderMaterial-like. */
  material: any;
  morphTargetInfluences?: number[];
  morphTargetDictionary?: Record<string, number>;
  boundingBox: Box3 | null = null;
  boundingSphere: Sphere | null = null;
  constructor(
    geometry: BufferGeometry = new BufferGeometry(),
    material: Material | Material[] = new MeshBasicMaterial(),
  ) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
  updateMorphTargets(): void {}
  raycast(_raycaster: unknown, _intersects: unknown[]): void {}
  override copy(source: Object3D, recursive = true): this {
    super.copy(source, recursive);
    const mesh = source as Mesh;
    this.geometry = mesh.geometry;
    this.material = Array.isArray(mesh.material) ? mesh.material.slice() : mesh.material;
    return this;
  }
}

export class InstancedMesh extends Mesh {
  readonly isInstancedMesh = true;
  override type = 'InstancedMesh';
  count: number;
  instanceMatrix: InstancedBufferAttribute;
  instanceColor: InstancedBufferAttribute | null = null;
  morphTexture: DataTexture | null = null;
  override boundingBox: Box3 | null = null;
  override boundingSphere: Sphere | null = null;
  /** Instance matrices per three r180: 16 floats per instance, column-major, identity initially. */
  constructor(geometry: BufferGeometry, material: Material | Material[], count: number) {
    super(geometry, material);
    this.count = count;
    this.instanceMatrix = new InstancedBufferAttribute(new Float32Array(count * 16), 16);
    const identity = new Matrix4();
    for (let i = 0; i < count; i += 1) {
      this.setMatrixAt(i, identity);
    }
  }
  setMatrixAt(index: number, matrix: Matrix4): void {
    matrix.toArray(this.instanceMatrix.array as Float32Array, index * 16);
  }
  getMatrixAt(index: number, matrix: Matrix4): void {
    matrix.fromArray(this.instanceMatrix.array as ArrayLike<number>, index * 16);
  }
  /** Lazy instanceColor on first use (3 floats per instance, sized to instanceMatrix.count, default 1), like three. */
  setColorAt(index: number, color: Color): void {
    if (this.instanceColor === null) {
      this.instanceColor = new InstancedBufferAttribute(
        new Float32Array(this.instanceMatrix.count * 3).fill(1),
        3,
      );
    }
    const arr = this.instanceColor.array as Float32Array;
    arr[index * 3] = color.r;
    arr[index * 3 + 1] = color.g;
    arr[index * 3 + 2] = color.b;
  }
  getColorAt(index: number, color: Color): void {
    const arr = (this.instanceColor as InstancedBufferAttribute).array as ArrayLike<number>;
    color.setRGB(
      arr[index * 3] as number,
      arr[index * 3 + 1] as number,
      arr[index * 3 + 2] as number,
    );
  }
  /** Local AABB: union of geometry bbox transformed by each instance matrix, first count instances only. */
  computeBoundingBox(): void {
    const geometry = this.geometry;
    if (this.boundingBox === null) {
      this.boundingBox = new Box3();
    }
    if (geometry.boundingBox === null) {
      geometry.computeBoundingBox();
    }
    this.boundingBox.makeEmpty();
    const m = new Matrix4();
    const box = new Box3();
    for (let i = 0; i < this.count; i += 1) {
      this.getMatrixAt(i, m);
      box.copy(geometry.boundingBox as Box3).applyMatrix4(m);
      this.boundingBox.union(box);
    }
  }
  computeBoundingSphere(): void {
    const geometry = this.geometry;
    if (this.boundingSphere === null) {
      this.boundingSphere = new Sphere();
    }
    if (geometry.boundingSphere === null) {
      geometry.computeBoundingSphere();
    }
    this.boundingSphere.makeEmpty();
    const m = new Matrix4();
    const sphere = new Sphere();
    for (let i = 0; i < this.count; i += 1) {
      this.getMatrixAt(i, m);
      sphere.copy(geometry.boundingSphere as Sphere).applyMatrix4(m);
      this.boundingSphere.union(sphere);
    }
  }
  override copy(source: Object3D, recursive = true): this {
    super.copy(source, recursive);
    const mesh = source as InstancedMesh;
    this.instanceMatrix.copy(mesh.instanceMatrix);
    if (mesh.morphTexture !== null) this.morphTexture = mesh.morphTexture.clone();
    if (mesh.instanceColor !== null) this.instanceColor = mesh.instanceColor.clone();
    this.count = mesh.count;
    if (mesh.boundingBox !== null) this.boundingBox = mesh.boundingBox.clone();
    if (mesh.boundingSphere !== null) this.boundingSphere = mesh.boundingSphere.clone();
    return this;
  }
  /** Object3D.clone is shallow; instance buffers must not be shared—duplicate here. */
  override clone(recursive = true): this {
    const c = super.clone(recursive);
    c.instanceMatrix = this.instanceMatrix.clone();
    c.instanceColor = this.instanceColor === null ? null : this.instanceColor.clone();
    c.boundingBox = this.boundingBox === null ? null : this.boundingBox.clone();
    c.boundingSphere = this.boundingSphere === null ? null : this.boundingSphere.clone();
    return c;
  }
  dispose(): void {
    this.dispatchEvent({ type: 'dispose' });
    if (this.morphTexture !== null) {
      this.morphTexture.dispose();
      this.morphTexture = null;
    }
  }
}

/** Skinned mesh. bind / updateMatrixWorld maintain bindMatrixInverse like three r180 ('attached' follows matrixWorld, 'detached' uses bindMatrix inverse). */
export class SkinnedMesh extends Mesh {
  readonly isSkinnedMesh = true;
  override type = 'SkinnedMesh';
  bindMode = 'attached';
  bindMatrix = new Matrix4();
  bindMatrixInverse = new Matrix4();
  skeleton: Skeleton | null = null;
  /** Without bindMatrix: update world matrix, recompute inverses from current bone poses, use own matrixWorld as bindMatrix. */
  bind(skeleton: Skeleton, bindMatrix?: Matrix4): void {
    this.skeleton = skeleton;
    let m = bindMatrix;
    if (m === undefined) {
      this.updateMatrixWorld(true);
      skeleton.calculateInverses();
      m = this.matrixWorld;
    }
    this.bindMatrix.copy(m);
    this.bindMatrixInverse.copy(m).invert();
  }
  pose(): void {
    this.skeleton?.pose();
  }
  /** Normalize skin weights to sum 1; all-zero → (1,0,0,0). */
  normalizeSkinWeights(): void {
    const skinWeight = this.geometry.attributes['skinWeight'] as BufferAttribute;
    for (let i = 0; i < skinWeight.count; i += 1) {
      let x = skinWeight.getX(i);
      let y = skinWeight.getY(i);
      let z = skinWeight.getZ(i);
      let w = skinWeight.getW(i);
      const scale = 1.0 / (Math.abs(x) + Math.abs(y) + Math.abs(z) + Math.abs(w));
      if (scale !== Infinity) {
        x *= scale;
        y *= scale;
        z *= scale;
        w *= scale;
      } else {
        x = 1;
        y = 0;
        z = 0;
        w = 0;
      }
      skinWeight.setXYZW(i, x, y, z, w);
    }
  }
  override updateMatrixWorld(force = false): void {
    super.updateMatrixWorld(force);
    if (this.bindMode === 'attached') {
      this.bindMatrixInverse.copy(this.matrixWorld).invert();
    } else if (this.bindMode === 'detached') {
      this.bindMatrixInverse.copy(this.bindMatrix).invert();
    } else {
      console.warn('THREE.SkinnedMesh: Unrecognized bindMode: ' + this.bindMode);
    }
  }
  override copy(source: Object3D, recursive = true): this {
    super.copy(source, recursive);
    const mesh = source as SkinnedMesh;
    this.bindMode = mesh.bindMode;
    this.bindMatrix.copy(mesh.bindMatrix);
    this.bindMatrixInverse.copy(mesh.bindMatrixInverse);
    this.skeleton = mesh.skeleton;
    if (mesh.boundingBox !== null) this.boundingBox = mesh.boundingBox.clone();
    if (mesh.boundingSphere !== null) this.boundingSphere = mesh.boundingSphere.clone();
    return this;
  }
  /** Object3D.clone is shallow; bind matrices must not be shared. skeleton shared like three. */
  override clone(recursive = true): this {
    const c = super.clone(recursive);
    c.bindMatrix = this.bindMatrix.clone();
    c.bindMatrixInverse = this.bindMatrixInverse.clone();
    return c;
  }
}

export class Line extends Object3D {
  readonly isLine = true;
  override type = 'Line';
  geometry: BufferGeometry;
  material: Material | Material[];
  constructor(
    geometry: BufferGeometry = new BufferGeometry(),
    material: Material | Material[] = new Material(),
  ) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
  computeLineDistances(): this {
    return this;
  }
}

export class Points extends Object3D {
  readonly isPoints = true;
  override type = 'Points';
  geometry: BufferGeometry;
  material: Material | Material[];
  constructor(
    geometry: BufferGeometry = new BufferGeometry(),
    material: Material | Material[] = new Material(),
  ) {
    super();
    this.geometry = geometry;
    this.material = material;
  }
}

export class Sprite extends Object3D {
  readonly isSprite = true;
  override type = 'Sprite';
  geometry: BufferGeometry = new BufferGeometry();
  material: Material;
  center = new Vector2(0.5, 0.5);
  constructor(material: Material = new Material()) {
    super();
    this.material = material;
  }
}

export class Bone extends Object3D {
  readonly isBone = true;
  override type = 'Bone';
}

const _skelOffset = new Matrix4();
const _skelIdentity = new Matrix4();

export class Skeleton {
  uuid = Math.random().toString(36).slice(2);
  bones: Bone[] = [];
  boneInverses: Matrix4[] = [];
  boneMatrices: Float32Array;
  boneTexture: DataTexture | null = null;
  frame = -1;
  /** Like three r180: compute boneInverses from current matrixWorld if missing; mismatch → identity inverses. */
  constructor(bones: Bone[] = [], boneInverses: Matrix4[] = []) {
    this.bones = bones.slice(0);
    this.boneInverses = boneInverses;
    this.boneMatrices = new Float32Array(this.bones.length * 16);
    if (boneInverses.length === 0) {
      this.calculateInverses();
    } else if (this.bones.length !== boneInverses.length) {
      console.warn(
        'THREE.Skeleton: Number of inverse bone matrices does not match amount of bones.',
      );
      this.boneInverses = this.bones.map(() => new Matrix4());
    }
  }
  /** Binding pose from current bone matrixWorld: boneInverses[i] = inverse of bones[i].matrixWorld. Does not update world matrices first. */
  calculateInverses(): void {
    this.boneInverses.length = 0;
    for (const bone of this.bones) {
      const inverse = new Matrix4();
      if (bone) {
        inverse.copy(bone.matrixWorld).invert();
      }
      this.boneInverses.push(inverse);
    }
  }
  /** Return to bind pose: restore matrixWorld from boneInverses, then local TRS per bone. */
  pose(): void {
    for (let i = 0; i < this.bones.length; i += 1) {
      const bone = this.bones[i];
      if (bone) {
        bone.matrixWorld.copy(this.boneInverses[i] as Matrix4).invert();
      }
    }
    for (const bone of this.bones) {
      if (!bone) continue;
      if (bone.parent && (bone.parent as Bone).isBone) {
        bone.matrix.copy(bone.parent.matrixWorld).invert();
        bone.matrix.multiply(bone.matrixWorld);
      } else {
        bone.matrix.copy(bone.matrixWorld);
      }
      bone.matrix.decompose(bone.position, bone.quaternion, bone.scale);
    }
  }
  /** Write boneMatrices[i*16..] = bones[i].matrixWorld × boneInverses[i] (column-major). Uses current matrixWorld—call updateMatrixWorld first. */
  update(): void {
    for (let i = 0; i < this.bones.length; i += 1) {
      const bone = this.bones[i];
      _skelOffset.multiplyMatrices(
        bone ? bone.matrixWorld : _skelIdentity,
        this.boneInverses[i] as Matrix4,
      );
      _skelOffset.toArray(this.boneMatrices, i * 16);
    }
    if (this.boneTexture !== null) {
      this.boneTexture.needsUpdate = true;
    }
  }
  /** Like three: share bones and boneInverses arrays. */
  clone(): Skeleton {
    return new Skeleton(this.bones, this.boneInverses);
  }
  /** Expand boneMatrices into square RGBA float texture (side multiple of 4, 4 texels per bone); boneMatrices becomes texture data. */
  computeBoneTexture(): this {
    let size = Math.sqrt(this.bones.length * 4);
    size = Math.ceil(size / 4) * 4;
    size = Math.max(size, 4);
    const boneMatrices = new Float32Array(size * size * 4);
    boneMatrices.set(this.boneMatrices);
    const boneTexture = new DataTexture(boneMatrices, size, size, 1023, 1015);
    boneTexture.needsUpdate = true;
    this.boneMatrices = boneMatrices;
    this.boneTexture = boneTexture;
    return this;
  }
  getBoneByName(name: string): Bone | undefined {
    return this.bones.find((bone) => bone.name === name);
  }
  dispose(): void {
    if (this.boneTexture !== null) {
      this.boneTexture.dispose();
      this.boneTexture = null;
    }
  }
}
export class PerspectiveCamera extends Object3D {
  readonly isCamera = true;
  readonly isPerspectiveCamera = true;
  override type = 'PerspectiveCamera';
  fov: number;
  aspect: number;
  near: number;
  far: number;
  zoom = 1;
  focus = 10;
  filmGauge = 35;
  filmOffset = 0;
  /** Present so shadow.camera unions can read ortho-style frustum fields. */
  left = 0;
  right = 0;
  top = 0;
  bottom = 0;
  view: {
    enabled: boolean;
    fullWidth: number;
    fullHeight: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  } | null = null;
  projectionMatrix = new Matrix4();
  projectionMatrixInverse = new Matrix4();
  override matrixWorldInverse = new Matrix4();
  constructor(fov = 50, aspect = 1, near = 0.1, far = 2000) {
    super();
    this.fov = fov;
    this.aspect = aspect;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }
  /** Same as three r180 PerspectiveCamera.updateProjectionMatrix (zoom / view / filmOffset). */
  updateProjectionMatrix(): void {
    const near = this.near;
    let top = (near * Math.tan((Math.PI / 180) * 0.5 * this.fov)) / this.zoom;
    let height = 2 * top;
    let width = this.aspect * height;
    let left = -0.5 * width;
    const view = this.view;
    if (view !== null && view.enabled) {
      const fullWidth = view.fullWidth;
      const fullHeight = view.fullHeight;
      left += (view.offsetX * width) / fullWidth;
      top -= (view.offsetY * height) / fullHeight;
      width *= view.width / fullWidth;
      height *= view.height / fullHeight;
    }
    if (this.filmOffset !== 0) {
      left += (near * this.filmOffset) / this.getFilmWidth();
    }
    this.projectionMatrix.makePerspective(left, left + width, top, top - height, near, this.far);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
  }
  /** Camera looks down -Z (three). */
  override getWorldDirection(target: Vector3): Vector3 {
    return super.getWorldDirection(target).negate();
  }
  override updateMatrixWorld(force = false): void {
    super.updateMatrixWorld(force);
    this.matrixWorldInverse.copy(this.matrixWorld).invert();
  }
  override updateWorldMatrix(updateParents = false, updateChildren = false): void {
    super.updateWorldMatrix(updateParents, updateChildren);
    this.matrixWorldInverse.copy(this.matrixWorld).invert();
  }
  setFocalLength(_focalLength: number): void {}
  getFocalLength(): number {
    return 0;
  }
  getEffectiveFOV(): number {
    return this.fov;
  }
  getFilmWidth(): number {
    return this.filmGauge;
  }
  getFilmHeight(): number {
    return this.filmGauge;
  }
  setViewOffset(
    _fullWidth: number,
    _fullHeight: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
  ): void {}
  clearViewOffset(): void {}
  getViewBounds(_distance: number, _minTarget: Vector2, _maxTarget: Vector2): void {}
  override clone(recursive?: boolean): this {
    return super.clone(recursive);
  }
}

export class OrthographicCamera extends Object3D {
  readonly isCamera = true;
  readonly isOrthographicCamera = true;
  override type = 'OrthographicCamera';
  left: number;
  right: number;
  top: number;
  bottom: number;
  near: number;
  far: number;
  zoom = 1;
  view: PerspectiveCamera['view'] = null;
  projectionMatrix = new Matrix4();
  projectionMatrixInverse = new Matrix4();
  override matrixWorldInverse = new Matrix4();
  constructor(left = -1, right = 1, top = 1, bottom = -1, near = 0.1, far = 2000) {
    super();
    this.left = left;
    this.right = right;
    this.top = top;
    this.bottom = bottom;
    this.near = near;
    this.far = far;
    this.updateProjectionMatrix();
  }
  /** Same as three r180 OrthographicCamera.updateProjectionMatrix (no view offset). */
  updateProjectionMatrix(): void {
    const dx = (this.right - this.left) / (2 * this.zoom);
    const dy = (this.top - this.bottom) / (2 * this.zoom);
    const cx = (this.right + this.left) / 2;
    const cy = (this.top + this.bottom) / 2;
    this.projectionMatrix.makeOrthographic(cx - dx, cx + dx, cy + dy, cy - dy, this.near, this.far);
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
  }
  /** Camera looks down -Z (three). */
  override getWorldDirection(target: Vector3): Vector3 {
    return super.getWorldDirection(target).negate();
  }
  override updateMatrixWorld(force = false): void {
    super.updateMatrixWorld(force);
    this.matrixWorldInverse.copy(this.matrixWorld).invert();
  }
  override updateWorldMatrix(updateParents = false, updateChildren = false): void {
    super.updateWorldMatrix(updateParents, updateChildren);
    this.matrixWorldInverse.copy(this.matrixWorld).invert();
  }
  setViewOffset(
    _fullWidth: number,
    _fullHeight: number,
    _x: number,
    _y: number,
    _width: number,
    _height: number,
  ): void {}
  clearViewOffset(): void {}
}

export type Camera = PerspectiveCamera | OrthographicCamera;

export class StereoCamera {
  type = 'StereoCamera';
  aspect = 1;
  eyeSep = 0.064;
  cameraL = new PerspectiveCamera();
  cameraR = new PerspectiveCamera();
  update(_c: PerspectiveCamera): void {}
}

export class LightShadow {
  camera: Camera;
  bias = 0;
  normalBias = 0;
  radius = 1;
  blurSamples = 8;
  mapSize = new Vector2(512, 512);
  map: WebGLRenderTarget | null = null;
  mapPass: WebGLRenderTarget | null = null;
  matrix = new Matrix4();
  autoUpdate = true;
  needsUpdate = false;
  constructor(camera: Camera = new OrthographicCamera()) {
    this.camera = camera;
  }
  getViewportCount(): number {
    return 1;
  }
  getFrameExtents(): Vector2 {
    return new Vector2(1, 1);
  }
  dispose(): void {}
  copy(_source: LightShadow): this {
    return this;
  }
  clone(): LightShadow {
    return new LightShadow();
  }
}

export class Light extends Object3D {
  readonly isLight = true;
  override type = 'Light';
  color = new Color(0xffffff);
  intensity = 1;
  shadow = new LightShadow();
  constructor(color: number | string | Color = 0xffffff, intensity = 1) {
    super();
    if (color instanceof Color) {
      this.color = color;
    } else {
      this.color = new Color(color as number);
    }
    this.intensity = intensity;
  }
  dispose(): void {}
}

export class PointLight extends Light {
  readonly isPointLight = true;
  override type = 'PointLight';
  distance = 0;
  decay = 2;
  override shadow = new LightShadow(new PerspectiveCamera(90, 1, 0.5, 500));
  constructor(color: number | string | Color = 0xffffff, intensity = 1, distance = 0, decay = 2) {
    super(color, intensity);
    this.distance = distance;
    this.decay = decay;
  }
  get power(): number {
    return this.intensity;
  }
  set power(v: number) {
    this.intensity = v;
  }
}

export class Texture extends EventDispatcher {
  readonly isTexture = true;
  id = Math.floor(Math.random() * 1e9);
  uuid = Math.random().toString(36).slice(2);
  name = '';
  image: any = null;
  mipmaps: unknown[] = [];
  mapping = 300;
  wrapS: Wrapping = 1001;
  wrapT: Wrapping = 1001;
  magFilter: MagnificationTextureFilter = 1006;
  minFilter: MinificationTextureFilter = 1008;
  anisotropy = 1;
  format: PixelFormat = 1023;
  internalFormat: string | null = null;
  type: TextureDataType = 1009;
  colorSpace: ColorSpace = '';
  encoding = 3000;
  offset = new Vector2(0, 0);
  repeat = new Vector2(1, 1);
  center = new Vector2(0, 0);
  rotation = 0;
  matrixAutoUpdate = true;
  matrix = new Matrix4();
  generateMipmaps = true;
  premultiplyAlpha = false;
  flipY = true;
  unpackAlignment = 4;
  channel = 0;
  needsUpdate = false;
  version = 0;
  userData: Record<string, any> = {};
  source: Source = new Source(null);
  isRenderTargetTexture = false;

  constructor(
    image: any = null,
    _mapping?: number,
    wrapS?: Wrapping,
    wrapT?: Wrapping,
    magFilter?: MagnificationTextureFilter,
    minFilter?: MinificationTextureFilter,
    format?: PixelFormat,
    type?: TextureDataType,
    anisotropy?: number,
    colorSpace?: ColorSpace,
  ) {
    super();
    this.image = image;
    if (wrapS !== undefined) this.wrapS = wrapS;
    if (wrapT !== undefined) this.wrapT = wrapT;
    if (magFilter !== undefined) this.magFilter = magFilter;
    if (minFilter !== undefined) this.minFilter = minFilter;
    if (format !== undefined) this.format = format;
    if (type !== undefined) this.type = type;
    if (anisotropy !== undefined) this.anisotropy = anisotropy;
    if (colorSpace !== undefined) this.colorSpace = colorSpace;
  }

  updateMatrix(): void {}
  dispose(): void {}
  clone(): this {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
  }
  copy(_source: Texture): this {
    return this;
  }
  transformUv(uv: Vector2): Vector2 {
    return uv;
  }
}

export class CanvasTexture extends Texture {
  readonly isCanvasTexture = true;
  constructor(
    canvas?: any,
    mapping?: number,
    wrapS?: Wrapping,
    wrapT?: Wrapping,
    magFilter?: MagnificationTextureFilter,
    minFilter?: MinificationTextureFilter,
    format?: PixelFormat,
    type?: TextureDataType,
    anisotropy?: number,
  ) {
    super(canvas, mapping, wrapS, wrapT, magFilter, minFilter, format, type, anisotropy);
  }
}

export class DataTexture extends Texture {
  readonly isDataTexture = true;
  constructor(
    data: ArrayLike<number> | ArrayBufferView | null = null,
    width = 1,
    height = 1,
    format?: PixelFormat,
    type?: TextureDataType,
    mapping?: number,
    wrapS?: Wrapping,
    wrapT?: Wrapping,
    magFilter?: MagnificationTextureFilter,
    minFilter?: MinificationTextureFilter,
    anisotropy?: number,
    colorSpace?: ColorSpace,
  ) {
    super(
      { data, width, height },
      mapping,
      wrapS,
      wrapT,
      magFilter,
      minFilter,
      format,
      type,
      anisotropy,
      colorSpace,
    );
    this.generateMipmaps = false;
    this.flipY = false;
  }
}
export class DepthTexture extends Texture {
  readonly isDepthTexture = true;
  compareFunction: number | null = null;
  constructor(
    width = 1,
    height = 1,
    type?: TextureDataType,
    mapping?: number,
    wrapS?: Wrapping,
    wrapT?: Wrapping,
    magFilter?: MagnificationTextureFilter,
    minFilter?: MinificationTextureFilter,
    anisotropy?: number,
    format?: PixelFormat,
  ) {
    super({ width, height }, mapping, wrapS, wrapT, magFilter, minFilter, format, type, anisotropy);
    this.image = { width, height };
    this.magFilter = magFilter ?? 1003;
    this.minFilter = minFilter ?? 1003;
    this.flipY = false;
    this.generateMipmaps = false;
  }
}
export class Source {
  data: any;
  dataVersion = 0;
  uuid = Math.random().toString(36).slice(2);
  constructor(data: any) {
    this.data = data;
  }
}

export class WebGLRenderTarget {
  readonly isWebGLRenderTarget = true;
  width: number;
  height: number;
  depth = 1;
  scissor = { x: 0, y: 0, z: 0, w: 0 } as any;
  scissorTest = false;
  viewport = { x: 0, y: 0, z: 0, w: 0 } as any;
  texture: Texture;
  depthTexture: DepthTexture | null = null;
  depthBuffer = true;
  stencilBuffer = false;
  resolveDepthBuffer = true;
  resolveStencilBuffer = true;
  samples = 0;
  constructor(width = 1, height = 1, options: RenderTargetOptions = {}) {
    this.width = width;
    this.height = height;
    this.texture = new Texture();
    this.texture.isRenderTargetTexture = true;
    if (options && typeof options === 'object') {
      const opts = options as Record<string, any>;
      if (opts['samples'] != null) this.samples = opts['samples'] as number;
      if (opts['depthTexture']) this.depthTexture = opts['depthTexture'] as DepthTexture;
      if (opts['type'] != null) this.texture.type = opts['type'] as TextureDataType;
      if (opts['format'] != null) this.texture.format = opts['format'] as PixelFormat;
      if (opts['magFilter'] != null) this.texture.magFilter = opts['magFilter'] as number;
      if (opts['minFilter'] != null) this.texture.minFilter = opts['minFilter'] as number;
      if (opts['colorSpace'] != null) this.texture.colorSpace = opts['colorSpace'] as string;
    }
  }
  setSize(width: number, height: number, _depth?: number): void {
    this.width = width;
    this.height = height;
  }
  clone(): this {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this);
  }
  copy(_source: WebGLRenderTarget): this {
    return this;
  }
  dispose(): void {}
}

export class Ray {
  origin = new Vector3();
  direction = new Vector3(0, 0, -1);
  constructor(origin?: Vector3, direction?: Vector3) {
    if (origin) this.origin.copy(origin);
    if (direction) this.direction.copy(direction);
  }
  set(origin: Vector3, direction: Vector3): this {
    this.origin.copy(origin);
    this.direction.copy(direction);
    return this;
  }
  copy(ray: Ray): this {
    return this.set(ray.origin, ray.direction);
  }
  clone(): Ray {
    return new Ray().copy(this);
  }
  at(t: number, target: Vector3): Vector3 {
    return target.copy(this.direction).multiplyScalar(t).add(this.origin);
  }
  lookAt(v: Vector3): this {
    this.direction.copy(v).sub(this.origin).normalize();
    return this;
  }
  recast(t: number): this {
    this.origin.copy(this.at(t, new Vector3()));
    return this;
  }
  intersectSphere(_sphere: Sphere, target: Vector3): Vector3 | null {
    return target;
  }
  intersectsSphere(_sphere: Sphere): boolean {
    return false;
  }
  intersectBox(_box: Box3, target: Vector3): Vector3 | null {
    return target;
  }
  intersectsBox(_box: Box3): boolean {
    return false;
  }
  intersectTriangle(
    _a: Vector3,
    _b: Vector3,
    _c: Vector3,
    _backfaceCulling: boolean,
    target: Vector3,
  ): Vector3 | null {
    return target;
  }
  applyMatrix4(_m: Matrix4): this {
    return this;
  }
}

export class Uniform<T = any> {
  value: T;
  constructor(value: T) {
    this.value = value;
  }
  clone(): Uniform<T> {
    return new Uniform(this.value);
  }
}

export class Timer {
  getDelta(): number {
    return 0.016;
  }
  getElapsed(): number {
    return 0;
  }
  update(_time?: number): void {}
  setTimescale(_s: number): this {
    return this;
  }
  reset(): this {
    return this;
  }
  dispose(): void {}
}
export class Box2 {
  min = new Vector2(+Infinity, +Infinity);
  max = new Vector2(-Infinity, -Infinity);
  constructor(min?: Vector2, max?: Vector2) {
    if (min) this.min.copy(min);
    if (max) this.max.copy(max);
  }
  set(min: Vector2, max: Vector2): this {
    this.min.copy(min);
    this.max.copy(max);
    return this;
  }
  setFromPoints(points: ArrayLike<Vector2>): this {
    this.makeEmpty();
    for (let i = 0; i < points.length; i += 1) {
      this.expandByPoint(points[i]!);
    }
    return this;
  }
  setFromCenterAndSize(center: Vector2, size: Vector2): this {
    const half = size.clone().multiplyScalar(0.5);
    this.min.copy(center).sub(half);
    this.max.copy(center).add(half);
    return this;
  }
  clone(): Box2 {
    return new Box2().copy(this);
  }
  copy(box: Box2): this {
    this.min.copy(box.min);
    this.max.copy(box.max);
    return this;
  }
  makeEmpty(): this {
    this.min.set(+Infinity, +Infinity);
    this.max.set(-Infinity, -Infinity);
    return this;
  }
  isEmpty(): boolean {
    return this.max.x < this.min.x || this.max.y < this.min.y;
  }
  getCenter(target: Vector2): Vector2 {
    return this.isEmpty()
      ? target.set(0, 0)
      : target.set((this.min.x + this.max.x) / 2, (this.min.y + this.max.y) / 2);
  }
  getSize(target: Vector2): Vector2 {
    return this.isEmpty()
      ? target.set(0, 0)
      : target.set(this.max.x - this.min.x, this.max.y - this.min.y);
  }
  expandByPoint(point: Vector2): this {
    this.min.min(point);
    this.max.max(point);
    return this;
  }
  expandByVector(vector: Vector2): this {
    this.min.sub(vector);
    this.max.add(vector);
    return this;
  }
  expandByScalar(scalar: number): this {
    this.min.addScalar(-scalar);
    this.max.addScalar(scalar);
    return this;
  }
  containsPoint(point: Vector2): boolean {
    return (
      point.x >= this.min.x &&
      point.x <= this.max.x &&
      point.y >= this.min.y &&
      point.y <= this.max.y
    );
  }
  containsBox(box: Box2): boolean {
    return (
      this.min.x <= box.min.x &&
      box.max.x <= this.max.x &&
      this.min.y <= box.min.y &&
      box.max.y <= this.max.y
    );
  }
  intersectsBox(box: Box2): boolean {
    return !(
      box.max.x < this.min.x ||
      box.min.x > this.max.x ||
      box.max.y < this.min.y ||
      box.min.y > this.max.y
    );
  }
  clampPoint(point: Vector2, target: Vector2): Vector2 {
    return target.copy(point).clamp(this.min, this.max);
  }
  distanceToPoint(point: Vector2): number {
    return this.clampPoint(point, new Vector2()).distanceTo(point);
  }
  intersect(box: Box2): this {
    this.min.max(box.min);
    this.max.min(box.max);
    return this;
  }
  union(box: Box2): this {
    this.min.min(box.min);
    this.max.max(box.max);
    return this;
  }
  translate(offset: Vector2): this {
    this.min.add(offset);
    this.max.add(offset);
    return this;
  }
  equals(box: Box2): boolean {
    return box.min.equals(this.min) && box.max.equals(this.max);
  }
}

export class Box3 {
  min = new Vector3(+Infinity, +Infinity, +Infinity);
  max = new Vector3(-Infinity, -Infinity, -Infinity);
  constructor(min?: Vector3, max?: Vector3) {
    if (min) this.min.copy(min);
    if (max) this.max.copy(max);
  }
  set(min: Vector3, max: Vector3): this {
    this.min.copy(min);
    this.max.copy(max);
    return this;
  }
  setFromArray(array: ArrayLike<number>): this {
    this.makeEmpty();
    const v = new Vector3();
    for (let i = 0; i + 2 < array.length; i += 3) {
      this.expandByPoint(v.set(array[i] as number, array[i + 1] as number, array[i + 2] as number));
    }
    return this;
  }
  setFromBufferAttribute(attribute: BufferAttribute | InterleavedBufferAttribute): this {
    this.makeEmpty();
    const v = new Vector3();
    for (let i = 0; i < attribute.count; i += 1) {
      this.expandByPoint(v.fromBufferAttribute(attribute, i));
    }
    return this;
  }
  setFromPoints(points: ArrayLike<Vector3>): this {
    this.makeEmpty();
    for (let i = 0; i < points.length; i += 1) {
      this.expandByPoint(points[i]!);
    }
    return this;
  }
  setFromCenterAndSize(center: Vector3, size: Vector3): this {
    const half = size.clone().multiplyScalar(0.5);
    this.min.copy(center).sub(half);
    this.max.copy(center).add(half);
    return this;
  }
  setFromObject(object: Object3D, precise = false): this {
    this.makeEmpty();
    return this.expandByObject(object, precise);
  }
  clone(): Box3 {
    return new Box3().copy(this);
  }
  copy(box: Box3): this {
    this.min.copy(box.min);
    this.max.copy(box.max);
    return this;
  }
  makeEmpty(): this {
    this.min.set(+Infinity, +Infinity, +Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
    return this;
  }
  isEmpty(): boolean {
    return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z;
  }
  getCenter(target: Vector3): Vector3 {
    return this.isEmpty()
      ? target.set(0, 0, 0)
      : target.set(
          (this.min.x + this.max.x) / 2,
          (this.min.y + this.max.y) / 2,
          (this.min.z + this.max.z) / 2,
        );
  }
  getSize(target: Vector3): Vector3 {
    return this.isEmpty()
      ? target.set(0, 0, 0)
      : target.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z);
  }
  expandByPoint(point: Vector3): this {
    this.min.min(point);
    this.max.max(point);
    return this;
  }
  expandByVector(vector: Vector3): this {
    this.min.sub(vector);
    this.max.add(vector);
    return this;
  }
  expandByScalar(scalar: number): this {
    this.min.addScalar(-scalar);
    this.max.addScalar(scalar);
    return this;
  }
  /** Expand by geometry bbox × matrixWorld (three non-precise path), recurse children. */
  expandByObject(object: Object3D, _precise?: boolean): this {
    object.updateWorldMatrix(false, false);
    const geometry = (object as { geometry?: BufferGeometry }).geometry;
    if (geometry !== undefined) {
      if (geometry.boundingBox === null) {
        geometry.computeBoundingBox();
      }
      const box = (geometry.boundingBox as Box3).clone().applyMatrix4(object.matrixWorld);
      this.union(box);
    }
    for (const c of object.children) {
      this.expandByObject(c, _precise);
    }
    return this;
  }
  containsPoint(point: Vector3): boolean {
    return (
      point.x >= this.min.x &&
      point.x <= this.max.x &&
      point.y >= this.min.y &&
      point.y <= this.max.y &&
      point.z >= this.min.z &&
      point.z <= this.max.z
    );
  }
  containsBox(box: Box3): boolean {
    return (
      this.min.x <= box.min.x &&
      box.max.x <= this.max.x &&
      this.min.y <= box.min.y &&
      box.max.y <= this.max.y &&
      this.min.z <= box.min.z &&
      box.max.z <= this.max.z
    );
  }
  intersectsBox(box: Box3): boolean {
    return !(
      box.max.x < this.min.x ||
      box.min.x > this.max.x ||
      box.max.y < this.min.y ||
      box.min.y > this.max.y ||
      box.max.z < this.min.z ||
      box.min.z > this.max.z
    );
  }
  intersectsSphere(_sphere: Sphere): boolean {
    return false;
  }
  intersectsPlane(_plane: Plane): boolean {
    return false;
  }
  intersectsTriangle(_triangle: unknown): boolean {
    return false;
  }
  clampPoint(point: Vector3, target: Vector3): Vector3 {
    return target.copy(point).clamp(this.min, this.max);
  }
  distanceToPoint(point: Vector3): number {
    return this.clampPoint(point, new Vector3()).distanceTo(point);
  }
  getBoundingSphere(target: Sphere): Sphere {
    this.getCenter(target.center);
    target.radius = this.getSize(new Vector3()).length() * 0.5;
    return target;
  }
  intersect(box: Box3): this {
    this.min.max(box.min);
    this.max.min(box.max);
    return this;
  }
  union(box: Box3): this {
    this.min.min(box.min);
    this.max.max(box.max);
    return this;
  }
  /** Transform eight corners and refit bounding box. */
  applyMatrix4(m: Matrix4): this {
    if (this.isEmpty()) {
      return this;
    }
    const { min, max } = this;
    const pts = [
      new Vector3(min.x, min.y, min.z),
      new Vector3(min.x, min.y, max.z),
      new Vector3(min.x, max.y, min.z),
      new Vector3(min.x, max.y, max.z),
      new Vector3(max.x, min.y, min.z),
      new Vector3(max.x, min.y, max.z),
      new Vector3(max.x, max.y, min.z),
      new Vector3(max.x, max.y, max.z),
    ].map((p) => p.applyMatrix4(m));
    return this.setFromPoints(pts);
  }
  translate(offset: Vector3): this {
    this.min.add(offset);
    this.max.add(offset);
    return this;
  }
  equals(box: Box3): boolean {
    return box.min.equals(this.min) && box.max.equals(this.max);
  }
}

export class Sphere {
  center = new Vector3();
  radius = -1;
  constructor(center?: Vector3, radius = -1) {
    if (center) this.center.copy(center);
    this.radius = radius;
  }
  set(center: Vector3, radius: number): this {
    this.center.copy(center);
    this.radius = radius;
    return this;
  }
  setFromPoints(points: ArrayLike<Vector3>, optionalCenter?: Vector3): this {
    const center = optionalCenter
      ? this.center.copy(optionalCenter)
      : new Box3().setFromPoints(points).getCenter(this.center);
    let maxSq = 0;
    for (let i = 0; i < points.length; i += 1) {
      maxSq = Math.max(maxSq, center.distanceToSquared(points[i] as Vector3));
    }
    this.radius = Math.sqrt(maxSq);
    return this;
  }
  clone(): Sphere {
    return new Sphere().copy(this);
  }
  copy(sphere: Sphere): this {
    this.center.copy(sphere.center);
    this.radius = sphere.radius;
    return this;
  }
  isEmpty(): boolean {
    return this.radius < 0;
  }
  makeEmpty(): this {
    this.center.set(0, 0, 0);
    this.radius = -1;
    return this;
  }
  containsPoint(point: Vector3): boolean {
    return point.distanceToSquared(this.center) <= this.radius * this.radius;
  }
  distanceToPoint(point: Vector3): number {
    return point.distanceTo(this.center) - this.radius;
  }
  intersectsSphere(sphere: Sphere): boolean {
    const radiusSum = this.radius + sphere.radius;
    return sphere.center.distanceToSquared(this.center) <= radiusSum * radiusSum;
  }
  intersectsBox(_box: Box3): boolean {
    return false;
  }
  intersectsPlane(_plane: Plane): boolean {
    return false;
  }
  clampPoint(point: Vector3, target: Vector3): Vector3 {
    return target.copy(point);
  }
  getBoundingBox(target: Box3): Box3 {
    if (this.isEmpty()) {
      target.makeEmpty();
      return target;
    }
    target.set(this.center, this.center);
    target.expandByScalar(this.radius);
    return target;
  }
  /** Transform center by m; radius × max axis scale of m. */
  applyMatrix4(m: Matrix4): this {
    const e = m.elements;
    const maxScaleSq = Math.max(
      e[0] * e[0] + e[1] * e[1] + e[2] * e[2],
      e[4] * e[4] + e[5] * e[5] + e[6] * e[6],
      e[8] * e[8] + e[9] * e[9] + e[10] * e[10],
    );
    this.center.applyMatrix4(m);
    this.radius *= Math.sqrt(maxScaleSq);
    return this;
  }
  translate(offset: Vector3): this {
    this.center.add(offset);
    return this;
  }
  /** Minimal expansion to contain point (three r180). */
  expandByPoint(point: Vector3): this {
    if (this.isEmpty()) {
      this.center.copy(point);
      this.radius = 0;
      return this;
    }
    const delta = new Vector3().subVectors(point, this.center);
    const lengthSq = delta.lengthSq();
    if (lengthSq > this.radius * this.radius) {
      const length = Math.sqrt(lengthSq);
      const half = (length - this.radius) * 0.5;
      this.center.addScaledVector(delta, half / length);
      this.radius += half;
    }
    return this;
  }
  union(sphere: Sphere): this {
    if (sphere.isEmpty()) {
      return this;
    }
    if (this.isEmpty()) {
      return this.copy(sphere);
    }
    if (this.center.equals(sphere.center)) {
      this.radius = Math.max(this.radius, sphere.radius);
      return this;
    }
    const dir = new Vector3()
      .subVectors(sphere.center, this.center)
      .normalize()
      .multiplyScalar(sphere.radius);
    this.expandByPoint(new Vector3().copy(sphere.center).add(dir));
    this.expandByPoint(new Vector3().copy(sphere.center).sub(dir));
    return this;
  }
  equals(sphere: Sphere): boolean {
    return sphere.center.equals(this.center) && sphere.radius === this.radius;
  }
}

export class Plane {
  normal = new Vector3(1, 0, 0);
  constant = 0;
  constructor(normal?: Vector3, constant = 0) {
    if (normal) this.normal.copy(normal);
    this.constant = constant;
  }
  set(normal: Vector3, constant: number): this {
    this.normal.copy(normal);
    this.constant = constant;
    return this;
  }
  setComponents(x: number, y: number, z: number, w: number): this {
    this.normal.set(x, y, z);
    this.constant = w;
    return this;
  }
  setFromNormalAndCoplanarPoint(normal: Vector3, point: Vector3): this {
    this.normal.copy(normal);
    this.constant = -point.dot(this.normal);
    return this;
  }
  setFromCoplanarPoints(a: Vector3, b: Vector3, c: Vector3): this {
    const normal = new Vector3().subVectors(c, b).cross(new Vector3().subVectors(a, b)).normalize();
    return this.setFromNormalAndCoplanarPoint(normal, a);
  }
  clone(): Plane {
    return new Plane().copy(this);
  }
  copy(plane: Plane): this {
    this.normal.copy(plane.normal);
    this.constant = plane.constant;
    return this;
  }
  normalize(): this {
    const inverseNormalLength = 1 / this.normal.length();
    this.normal.multiplyScalar(inverseNormalLength);
    this.constant *= inverseNormalLength;
    return this;
  }
  negate(): this {
    this.constant *= -1;
    this.normal.negate();
    return this;
  }
  distanceToPoint(point: Vector3): number {
    return this.normal.dot(point) + this.constant;
  }
  distanceToSphere(sphere: Sphere): number {
    return this.distanceToPoint(sphere.center) - sphere.radius;
  }
  projectPoint(point: Vector3, target: Vector3): Vector3 {
    return target.copy(this.normal).multiplyScalar(-this.distanceToPoint(point)).add(point);
  }
  intersectLine(_line: unknown, target: Vector3): Vector3 | null {
    return target;
  }
  intersectsLine(_line: unknown): boolean {
    return false;
  }
  intersectsBox(_box: Box3): boolean {
    return false;
  }
  intersectsSphere(_sphere: Sphere): boolean {
    return false;
  }
  coplanarPoint(target: Vector3): Vector3 {
    return target.copy(this.normal).multiplyScalar(-this.constant);
  }
  /** three Plane.applyMatrix4: coplanar point by m, normal by inverse-transpose of upper 3×3 of m. */
  applyMatrix4(m: Matrix4, _optionalNormalMatrix?: unknown): this {
    const referencePoint = this.coplanarPoint(new Vector3()).applyMatrix4(m);
    const e = m.elements;
    const a = (r: number, c: number): number => e[c * 4 + r] as number;
    const c00 = a(1, 1) * a(2, 2) - a(1, 2) * a(2, 1);
    const c01 = -(a(1, 0) * a(2, 2) - a(1, 2) * a(2, 0));
    const c02 = a(1, 0) * a(2, 1) - a(1, 1) * a(2, 0);
    const c10 = -(a(0, 1) * a(2, 2) - a(0, 2) * a(2, 1));
    const c11 = a(0, 0) * a(2, 2) - a(0, 2) * a(2, 0);
    const c12 = -(a(0, 0) * a(2, 1) - a(0, 1) * a(2, 0));
    const c20 = a(0, 1) * a(1, 2) - a(0, 2) * a(1, 1);
    const c21 = -(a(0, 0) * a(1, 2) - a(0, 2) * a(1, 0));
    const c22 = a(0, 0) * a(1, 1) - a(0, 1) * a(1, 0);
    // Inverse-transpose = cofactor matrix / det; sign of det only affects length, normalized below
    const n = this.normal;
    const x = c00 * n.x + c01 * n.y + c02 * n.z;
    const y = c10 * n.x + c11 * n.y + c12 * n.z;
    const z = c20 * n.x + c21 * n.y + c22 * n.z;
    const det = a(0, 0) * c00 + a(0, 1) * c01 + a(0, 2) * c02;
    this.normal
      .set(x, y, z)
      .multiplyScalar(det < 0 ? -1 : 1)
      .normalize();
    this.constant = -referencePoint.dot(this.normal);
    return this;
  }
  translate(offset: Vector3): this {
    this.constant -= offset.dot(this.normal);
    return this;
  }
  equals(plane: Plane): boolean {
    return plane.normal.equals(this.normal) && plane.constant === this.constant;
  }
}

export class Frustum {
  planes: Plane[] = [new Plane(), new Plane(), new Plane(), new Plane(), new Plane(), new Plane()];
  set(_p0: Plane, _p1: Plane, _p2: Plane, _p3: Plane, _p4: Plane, _p5: Plane): this {
    return this;
  }
  clone(): Frustum {
    return new Frustum().copy(this);
  }
  copy(_frustum: Frustum): this {
    return this;
  }
  setFromProjectionMatrix(_m: Matrix4, _coordinateSystem?: number): this {
    return this;
  }
  intersectsObject(_object: Object3D): boolean {
    return true;
  }
  intersectsSprite(_sprite: Sprite): boolean {
    return true;
  }
  intersectsSphere(_sphere: Sphere): boolean {
    return true;
  }
  intersectsBox(_box: Box3): boolean {
    return true;
  }
  containsPoint(_point: Vector3): boolean {
    return true;
  }
}

export class AudioContext {
  static getContext(): any {
    return null;
  }
  static setContext(_context: unknown): void {}
}

export class AudioListener extends Object3D {
  readonly isAudioListener = true;
  context: any = null;
  gain: any = null;
  filter: any = null;
  timeDelta = 0;
  getInput(): any {
    return null;
  }
  removeFilter(): this {
    return this;
  }
  getFilter(): any {
    return this.filter;
  }
  setFilter(value: unknown): this {
    this.filter = value;
    return this;
  }
  getMasterVolume(): number {
    return 1;
  }
  setMasterVolume(_v: number): this {
    return this;
  }
}

export class Audio extends Object3D {
  listener: AudioListener;
  constructor(listener: AudioListener) {
    super();
    this.listener = listener;
  }
  setBuffer(_buffer: unknown): this {
    return this;
  }
  play(_delay?: number): this {
    return this;
  }
  pause(): this {
    return this;
  }
  stop(): this {
    return this;
  }
  setVolume(_v: number): this {
    return this;
  }
  getVolume(): number {
    return 1;
  }
  setLoop(_v: boolean): this {
    return this;
  }
  getLoop(): boolean {
    return false;
  }
}

export class InterpolateSmooth {}
export class NormalAnimationBlendMode {}
export class AttachedBindMode {}
export class DetachedBindMode {}

export class Fog {
  readonly isFog = true;
  name = '';
  color: Color;
  near: number;
  far: number;
  constructor(color: number | Color, near = 1, far = 1000) {
    this.color = color instanceof Color ? color : new Color(color);
    this.near = near;
    this.far = far;
  }
  clone(): Fog {
    return new Fog(this.color.clone(), this.near, this.far);
  }
}
