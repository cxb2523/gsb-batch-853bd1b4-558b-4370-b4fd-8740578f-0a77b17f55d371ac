// ESM resolve hook: redirect bare `three` and the Outline.js import to local
// stubs so the renderer can be exercised under plain Node (no WebGL, no npm
// install). Run with:
//   node --experimental-loader ./tests/loader.js ./tests/run.js
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'three') {
    return { url: pathToFileURL(join(here, 'stubs', 'three-stub.js')).href, shortCircuit: true };
  }
  if (specifier.startsWith('three/examples/jsm/')) {
    return { url: pathToFileURL(join(here, 'stubs', 'rgbe-loader-stub.js')).href, shortCircuit: true };
  }
  if (specifier.endsWith('/js/core/Outline.js')) {
    return { url: pathToFileURL(join(here, 'stubs', 'outline-stub.js')).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
