// Test fakes: fake WebGL renderer + canvas, plus minimal document globals.
import * as THREE from 'three';

export function createFakeRenderer({ initialSize = { x: 800, y: 600 }, pixelRatio = 2 } = {}) {
  const calls = [];
  let currentSize = { ...initialSize };
  let currentPixelRatio = pixelRatio;
  let currentTarget = 'initial-target';

  return {
    calls,
    canvas: { id: 'fake-canvas' },
    autoClear: true,
    shadowMap: { enabled: false, type: null },
    toneMapping: 0,

    getSize(target) {
      calls.push(['getSize']);
      return target.set(currentSize.x, currentSize.y);
    },

    getPixelRatio() {
      calls.push(['getPixelRatio']);
      return currentPixelRatio;
    },

    getRenderTarget() {
      calls.push(['getRenderTarget']);
      return currentTarget;
    },

    setPixelRatio(value) {
      calls.push(['setPixelRatio', value]);
      currentPixelRatio = value;
    },

    setSize(width, height, updateStyle) {
      calls.push(['setSize', width, height, updateStyle]);
      currentSize = { x: width, y: height };
    },

    setRenderTarget(target) {
      calls.push(['setRenderTarget', target]);
      currentTarget = target;
    },

    clear() {
      calls.push(['clear']);
    },

    render() {
      calls.push(['render']);
    },

    // Test inspection helpers (not part of the three.js surface).
    get state() {
      return { size: { ...currentSize }, pixelRatio: currentPixelRatio, renderTarget: currentTarget };
    },

    get targetsCreated() {
      return THREE.Disposable.instances.filter((i) => i._label === 'WebGLRenderTarget');
    },
  };
}

class FakeBitmap {
  constructor(blob) {
    this.blob = blob;
    this.closed = false;
  }

  close() {
    this.closed = true;
  }
}

class FakeCanvasContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.draws = [];
    this.texts = [];
  }

  drawImage(...args) {
    this.draws.push(args);
  }

  fillText(text, x, y) {
    this.texts.push({ text, x, y });
  }
}

class FakeCanvas {
  constructor() {
    this.width = 300;
    this.height = 150;
    this._context = new FakeCanvasContext(this);
  }

  getContext() {
    return this._context;
  }

  toBlob(callback, type) {
    // Async like the real API.
    Promise.resolve().then(() => callback({ type: type || 'image/png', fake: true }));
  }
}

export function installDomGlobals() {
  const createdCanvases = [];
  globalThis.document = {
    getElementById: () => null,
    createElement: (tag) => {
      if (tag !== 'canvas') throw new Error(`unexpected element: ${tag}`);
      const canvas = new FakeCanvas();
      createdCanvases.push(canvas);
      return canvas;
    },
    body: { appendChild() {}, insertAdjacentHTML() {} },
  };

  globalThis.createImageBitmap = async (blob) => new FakeBitmap(blob);

  globalThis.window = { devicePixelRatio: 2 };

  return { createdCanvases };
}

export async function importRendererModule() {
  return import('../../js/core/Renderer.js');
}

export { FakeBitmap };
