// Stand-in for js/core/Outline.js — Renderer only needs the instance surface.
export default class Outline {
  constructor() {
    this.enabled = true;
    this.setSizeCalls = [];
  }

  setSize(width, height) {
    this.setSizeCalls.push({ width, height });
  }

  render() {}

  clearMaterialCache() {}

  dispose() {
    this.disposed = true;
  }
}
