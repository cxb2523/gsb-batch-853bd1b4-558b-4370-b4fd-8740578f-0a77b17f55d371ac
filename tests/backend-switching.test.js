// tests/backend-switching.test.js
//
// Verifies the Canvas2D <-> WebGL backend switching chain of VexelRenderer
// using fake canvases and a fake WebGL context (no real GPU needed).
//
// Run: node tests/backend-switching.test.js

'use strict';

// ---------------------------------------------------------------------------
// Fake environment (installed before requiring the modules under test)
// ---------------------------------------------------------------------------

const env = {
    glAvailable: true,          // set false to simulate getContext('webgl*') -> null
    createdGLs: [],             // every fake GL context ever created
};

function createFake2DContext() {
    const calls = [];
    const target = { calls };
    return new Proxy(target, {
        get(t, prop) {
            if (prop in t) return t[prop];
            return (...args) => { calls.push(String(prop)); };
        },
        set(t, prop, value) { t[prop] = value; return true; }
    });
}

function createFakeGL() {
    const calls = [];
    const target = {
        calls,
        createBuffer: () => { calls.push('createBuffer'); return { kind: 'buffer' }; },
        deleteBuffer: () => { calls.push('deleteBuffer'); },
        createProgram: () => { calls.push('createProgram'); return { kind: 'program' }; },
        deleteProgram: () => { calls.push('deleteProgram'); },
        createShader: () => { calls.push('createShader'); return { kind: 'shader' }; },
        deleteShader: () => { calls.push('deleteShader'); },
        createTexture: () => { calls.push('createTexture'); return { kind: 'texture' }; },
        deleteTexture: () => { calls.push('deleteTexture'); },
        getShaderParameter: () => true,
        getProgramParameter: () => true,
        getShaderInfoLog: () => '',
        getProgramInfoLog: () => '',
        getUniformLocation: () => ({}),
        getAttribLocation: () => 0,
    };
    const gl = new Proxy(target, {
        get(t, prop) {
            if (prop in t) return t[prop];
            // GL enum constants (gl.TRIANGLES, gl.ARRAY_BUFFER, ...)
            if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) return 1;
            // any other GL method: record the call, no-op
            return (...args) => { calls.push(String(prop)); };
        },
        set(t, prop, value) { t[prop] = value; return true; }
    });
    return gl;
}

function createFakeCanvas() {
    return {
        width: 0,
        height: 0,
        style: { cssText: '' },
        parentNode: null,
        getContext(type) {
            if (type === '2d') return createFake2DContext();
            if (type === 'webgl2' || type === 'webgl') {
                if (!env.glAvailable) return null;
                const gl = createFakeGL();
                env.createdGLs.push(gl);
                return gl;
            }
            return null;
        }
    };
}

function createContainer() {
    return {
        children: [],
        appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
        replaceChild(newChild, oldChild) {
            const i = this.children.indexOf(oldChild);
            if (i === -1) throw new Error('replaceChild: node is not a child');
            this.children[i] = newChild;
            newChild.parentNode = this;
            oldChild.parentNode = null;
            return oldChild;
        },
        removeChild(c) {
            const i = this.children.indexOf(c);
            if (i > -1) this.children.splice(i, 1);
            c.parentNode = null;
            return c;
        }
    };
}

// Globals the modules expect (browser-ish environment).
global.window = {};
global.document = { createElement: () => createFakeCanvas() };

const VexelRenderer = require('../src/core/renderer.js');
const VexelWebGLRenderer = require('../src/renderer/webgl.js');
window.VexelWebGLRenderer = VexelWebGLRenderer;

// ---------------------------------------------------------------------------
// Test scaffolding
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (cond) {
        passed++;
        console.log(`  ok - ${msg}`);
    } else {
        failed++;
        console.error(`  FAIL - ${msg}`);
    }
}

function countCalls(calls, name) {
    return calls.filter(c => c === name).length;
}

function createVexel() {
    const container = createContainer();
    const mainCanvas = createFakeCanvas();
    mainCanvas.width = 800;
    mainCanvas.height = 600;
    const ctx2d = mainCanvas.getContext('2d');
    const overlayCanvas = createFakeCanvas();
    const overlayCtx = overlayCanvas.getContext('2d');
    container.appendChild(mainCanvas);
    container.appendChild(overlayCanvas);

    const shape = {
        type: 'rectangle',
        x: 0, y: 0, width: 10, height: 10,
        scaleX: 1, scaleY: 1,
        fill: 'transparent', stroke: 'none',
        opacity: 1, visible: true,
        draw(ctx) { ctx.save(); ctx.restore(); }
    };

    const vexel = {
        width: 800,
        height: 600,
        pixelRatio: 1,
        viewport: { x: 10, y: 20, zoom: 2, rotation: 0 },
        shapes: [shape],
        selectedShapes: [],
        canvas: mainCanvas,
        ctx: ctx2d,
        overlayCanvas,
        overlayCtx
    };
    return { vexel, container, mainCanvas, ctx2d, overlayCanvas, overlayCtx };
}

// ---------------------------------------------------------------------------
// 1. Normal switch: canvas2d -> webgl -> canvas2d
// ---------------------------------------------------------------------------
console.log('\n[1] normal switch canvas2d -> webgl -> canvas2d');
{
    const { vexel, container, mainCanvas, ctx2d } = createVexel();
    const r = new VexelRenderer(vexel);

    r.setBackend('webgl');
    assert(r.backend === 'webgl', 'backend is webgl after switch');
    const glCanvas = vexel.canvas;
    const gl = vexel.ctx;
    assert(glCanvas !== mainCanvas, 'vexel.canvas swapped to the WebGL canvas');
    assert(gl === env.createdGLs[env.createdGLs.length - 1], 'vexel.ctx is the WebGL context');
    assert(container.children[0] === glCanvas, 'WebGL canvas replaced the original in the container');
    assert(glCanvas.width === 800 && glCanvas.height === 600, 'WebGL canvas keeps the original size');
    assert(vexel.viewport.x === 10 && vexel.viewport.zoom === 2, 'viewport state untouched');
    assert(countCalls(gl.calls, 'createBuffer') === 4, 'WebGL buffers created on init');
    assert(countCalls(gl.calls, 'createProgram') === 1, 'shader program created on init');

    r.render();
    assert(gl.calls.includes('useProgram') && gl.calls.includes('drawArrays'),
        'render() goes through the WebGL branch');
    let stats = r.getStats();
    assert(stats.backend === 'webgl', 'getStats().backend is webgl');
    assert(stats.webgl && stats.webgl.initialized === true, 'getStats().webgl reflects live renderer');

    r.setBackend('canvas2d');
    assert(r.backend === 'canvas2d', 'backend back to canvas2d');
    assert(vexel.canvas === mainCanvas, 'original canvas object restored');
    assert(vexel.ctx === ctx2d, 'original 2d context restored');
    assert(container.children[0] === mainCanvas, 'original canvas back in the container');
    assert(countCalls(gl.calls, 'deleteBuffer') === 4, 'all WebGL buffers released on switch');
    assert(countCalls(gl.calls, 'deleteProgram') === 1, 'shader program released on switch');
    assert(r.webglRenderer === null, 'no webgl renderer retained after switching back');

    r.render();
    assert(ctx2d.calls.includes('clearRect'), 'render() goes through the Canvas2D branch again');
    stats = r.getStats();
    assert(stats.backend === 'canvas2d' && stats.webgl === null, 'getStats() reflects canvas2d state');
}

// ---------------------------------------------------------------------------
// 2. Failure fallback: getContext -> null, and missing VexelWebGLRenderer
// ---------------------------------------------------------------------------
console.log('\n[2] WebGL init failure falls back and can be retried');
{
    const { vexel, mainCanvas, ctx2d } = createVexel();
    const r = new VexelRenderer(vexel);

    env.glAvailable = false; // getContext('webgl2'/'webgl') returns null
    r.setBackend('webgl');
    assert(r.backend === 'canvas2d', 'backend stays canvas2d when getContext fails');
    assert(r.webglRenderer === null, 'no half-initialized renderer left behind');
    assert(vexel.canvas === mainCanvas && vexel.ctx === ctx2d, 'canvas/ctx untouched by failed init');
    r.render();
    assert(ctx2d.calls.includes('clearRect'), 'render() still uses Canvas2D after failed switch');

    const saved = window.VexelWebGLRenderer;
    delete window.VexelWebGLRenderer;
    r.setBackend('webgl');
    assert(r.backend === 'canvas2d' && r.webglRenderer === null,
        'missing VexelWebGLRenderer also falls back cleanly');
    window.VexelWebGLRenderer = saved;

    env.glAvailable = true;
    r.setBackend('webgl');
    assert(r.backend === 'webgl' && r.webglRenderer && r.webglRenderer.initialized,
        'requesting WebGL again retries and succeeds');
    assert(vexel.ctx === env.createdGLs[env.createdGLs.length - 1], 'ctx is the new WebGL context');
    r.setBackend('canvas2d');
    assert(vexel.canvas === mainCanvas && vexel.ctx === ctx2d, 'restored after retried session');
}

// ---------------------------------------------------------------------------
// 3. Repeated switching
// ---------------------------------------------------------------------------
console.log('\n[3] repeated switching back and forth');
{
    const { vexel, mainCanvas, ctx2d } = createVexel();
    const r = new VexelRenderer(vexel);
    const glsBefore = env.createdGLs.length;

    for (let i = 0; i < 3; i++) {
        r.setBackend('webgl');
        assert(r.backend === 'webgl', `cycle ${i}: webgl active`);
        r.render();
        const gl = env.createdGLs[env.createdGLs.length - 1];
        assert(gl.calls.includes('drawArrays'), `cycle ${i}: rendered via WebGL`);

        r.setBackend('canvas2d');
        assert(vexel.canvas === mainCanvas && vexel.ctx === ctx2d, `cycle ${i}: originals restored`);
        assert(countCalls(gl.calls, 'deleteBuffer') === 4 &&
               countCalls(gl.calls, 'deleteProgram') === 1,
               `cycle ${i}: GL resources of that session released`);
        r.render();
        assert(ctx2d.calls.includes('clearRect'), `cycle ${i}: rendered via Canvas2D`);
    }
    assert(env.createdGLs.length === glsBefore + 3, 'each WebGL session got a fresh context');
    assert(r.getStats().backend === 'canvas2d' && r.getStats().webgl === null,
        'final stats reflect canvas2d');
}

// ---------------------------------------------------------------------------
// 4. Destroy releases resources and is idempotent
// ---------------------------------------------------------------------------
console.log('\n[4] destroy releases GL resources, repeated destroy is safe');
{
    const { vexel, mainCanvas, ctx2d } = createVexel();
    const r = new VexelRenderer(vexel);

    r.setBackend('webgl');
    const gl = vexel.ctx;
    r.webglRenderer.createTexture({ fake: 'image' });
    assert(countCalls(gl.calls, 'createTexture') === 1, 'texture created');

    r.destroy();
    assert(countCalls(gl.calls, 'deleteBuffer') === 4, 'destroy released buffers');
    assert(countCalls(gl.calls, 'deleteProgram') === 1, 'destroy released shader program');
    assert(countCalls(gl.calls, 'deleteTexture') === 1, 'destroy released textures');
    assert(vexel.canvas === mainCanvas && vexel.ctx === ctx2d, 'destroy restored the canvas/ctx');
    assert(r.webglRenderer === null, 'renderer reference cleared');

    let threw = false;
    try { r.destroy(); r.destroy(); } catch (e) { threw = true; }
    assert(!threw, 'repeated VexelRenderer.destroy() does not throw');

    // Direct double-destroy of the WebGL renderer itself.
    const wr = new VexelWebGLRenderer(vexel);
    wr.init();
    threw = false;
    try { wr.destroy(); wr.destroy(); } catch (e) { threw = true; }
    assert(!threw && wr.initialized === false && wr.gl === null,
        'repeated VexelWebGLRenderer.destroy() does not throw');
    assert(vexel.canvas === mainCanvas && vexel.ctx === ctx2d, 'canvas restored after direct destroy');
}

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
