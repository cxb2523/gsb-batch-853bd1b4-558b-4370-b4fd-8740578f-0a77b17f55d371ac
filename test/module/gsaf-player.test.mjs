import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// The engine-free gsaf state machine and loader, bundled for node by rollup. Run `npm run build`
// first (`npm test` does both). No wasm, worker or browser is involved: a controllable fake
// decoder and a fake app/entity drive every timing.
import { GsafPlayer, GsafPlayerDestroyedError, loadGsaf } from '../../test-build/gsaf.js';

// Flush the microtask queue, so a settled promise's continuations run before assertions.
const tick = () => new Promise((resolve) => queueMicrotask(resolve));

// Several awaits stack between phases of the load; flush enough microtasks for all of them.
const flush = async (times = 5) => {
    for (let i = 0; i < times; i += 1) await tick();
};

const FRAME_COUNT = 4;
const FPS = 10;

const makeFrame = (index, buffers) => ({ ...buffers, index, count: index + 1 });

// A decoder whose decode() results are delivered by hand, recording every call and teardown.
class FakeDecoder {
    constructor({ failOpen = false, failAt = null, failError = null } = {}) {
        this.failOpen = failOpen;
        this.failAt = failAt;
        this.failError = failError ?? new Error('gsaf: fake decode failure');
        this.calls = [];
        this.destroyCount = 0;
        this.stopped = false;
    }

    async open() {
        if (this.failOpen) throw this.failError;
        return {
            frameCount: FRAME_COUNT,
            maxSplats: 8,
            fps: FPS,
            boundsMin: [-1, -1, -1],
            boundsMax: [1, 1, 1]
        };
    }

    decode(index, buffers) {
        this.calls.push({ index, buffers });
        if (this.stopped) {
            return Promise.reject(new Error('gsaf: the decoder was stopped'));
        }
        if (this.failAt !== null && index === this.failAt) {
            return Promise.reject(this.failError);
        }
        // hand-controlled: tests resolve the returned entry themselves
        const entry = { index, buffers };
        entry.promise = new Promise((resolve, reject) => {
            entry.resolve = () => resolve(makeFrame(index, buffers));
            entry.reject = reject;
        });
        this.pending = entry;
        return entry.promise;
    }

    // a self-resolving decode, for loader tests that only care about the load completing
    autoDecode(index, buffers) {
        this.calls.push({ index, buffers });
        return Promise.resolve(makeFrame(index, buffers));
    }

    destroy() {
        this.destroyCount += 1;
        this.stopped = true;
    }
}

// Minimal EventEmitter-shaped app/entity: the player uses on/off/once.
class FakeEventSource {
    constructor() {
        this.handlers = new Map();
        this.destroyed = false;
    }

    on(event, cb) {
        if (!this.handlers.has(event)) this.handlers.set(event, new Set());
        this.handlers.get(event).add(cb);
    }

    off(event, cb) {
        this.handlers.get(event)?.delete(cb);
    }

    once(event, cb) {
        const wrapped = (...args) => {
            this.off(event, wrapped);
            cb(...args);
        };
        this.on(event, wrapped);
    }

    emit(event, ...args) {
        for (const cb of [...(this.handlers.get(event) ?? [])]) cb(...args);
    }

    destroyEntity() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.emit('destroy');
    }
}

const makeBuffers = () => ({
    center: new Float32Array(16),
    color: new Uint16Array(16),
    scale: new Uint16Array(16),
    rotation: new Uint16Array(16),
    centers: new Float32Array(24)
});

// Builds a player directly, with a recording upload callback and an in-memory container.
const makePlayer = (decoder, { animated = true } = {}) => {
    const app = new FakeEventSource();
    app.renderNextFrame = false;
    const entity = new FakeEventSource();
    const uploads = [];
    const workBufferRequests = [];
    const first = makeFrame(0, makeBuffers());
    const player = new GsafPlayer(
        {
            app,
            entity,
            decoder,
            upload: (frame) => {
                uploads.push(frame.index);
                app.renderNextFrame = true;
                workBufferRequests.push(frame.index);
            }
        },
        entity,
        decoder,
        FRAME_COUNT,
        FPS,
        first,
        animated
    );
    return { app, entity, player, uploads, workBufferRequests, first };
};

describe('GsafPlayer seek semantics', () => {
    it('resolves at once when seeking to the frame already on screen, with no decode', async () => {
        const decoder = new FakeDecoder();
        const { player } = makePlayer(decoder);
        await player.seek(0);
        assert.deepEqual(decoder.calls, []);
    });

    it('seeking to a new frame resolves only after that frame is uploaded, and updates the texture', async () => {
        const decoder = new FakeDecoder();
        const { player, uploads } = makePlayer(decoder);

        let settled = false;
        const landed = player.seek(0.2).then(() => {
            settled = true;
        });
        await tick();
        assert.equal(settled, false, 'waits for the decode');
        assert.equal(decoder.calls.length, 1);
        assert.equal(decoder.calls[0].index, 2);
        assert.deepEqual(uploads, [], 'nothing uploaded before the worker replies');

        decoder.pending.resolve();
        await landed;
        assert.equal(settled, true);
        assert.deepEqual(uploads, [2], 'the requested frame reached the container');
        assert.equal(player.time, 0.2);
    });

    it('a second seek while one decode flies does not silently drop the earlier waiter', async () => {
        const decoder = new FakeDecoder();
        const { player } = makePlayer(decoder);

        const first = player.seek(0.2); // frame 2, becomes the in-flight decode
        await tick();
        const second = player.seek(0.3); // frame 3, queued until frame 2 returns
        let firstSettled = false;
        let secondSettled = false;
        first.then(() => {
            firstSettled = true;
        });
        second.then(() => {
            secondSettled = true;
        });
        await tick();
        assert.equal(firstSettled, false);
        assert.equal(secondSettled, false);

        decoder.pending.resolve(); // frame 2 lands: the first seek's frame
        await first;
        assert.equal(firstSettled, true, 'the earlier waiter resolves when its frame uploads');
        assert.equal(secondSettled, false, 'the later waiter still waits for frame 3');
        assert.equal(decoder.calls.length, 2);
        assert.equal(decoder.calls[1].index, 3);

        decoder.pending.resolve(); // frame 3 lands
        await second;
        assert.equal(secondSettled, true);
    });

    it('a seek whose frame is skipped by a later seek still settles rather than hanging', async () => {
        const decoder = new FakeDecoder();
        const { player } = makePlayer(decoder);

        // frame 2 goes in flight; two seeks then queue for frames the playhead skips past
        const p2 = player.seek(0.2);
        await tick();
        const p1 = player.seek(0.1); // frame 1, behind the in-flight frame 2
        const p3 = player.seek(0.3); // frame 3

        decoder.pending.resolve(); // frame 2 uploads; pump then decodes frame 3
        await tick();
        // frame 1 will never upload, so its waiter is settled explicitly when frame 3 starts
        await p1;
        await p2;
        assert.equal(decoder.pending.index, 3);
        decoder.pending.resolve();
        await p3;
    });

    it('resolves immediately on the non-animated path, never decoding', async () => {
        const decoder = new FakeDecoder();
        const { player } = makePlayer(decoder, { animated: false });
        await player.seek(0.3);
        assert.deepEqual(decoder.calls, []);
    });

    it('seeking back to the frame on screen while another decode flies resolves at once', async () => {
        const decoder = new FakeDecoder();
        const { player } = makePlayer(decoder);

        player.seek(0.2); // frame 2 goes in flight
        await tick();
        assert.equal(decoder.calls.length, 1);

        // frame 0 is still on screen; asking for it must not queue or start another decode
        await player.seek(0);
        assert.equal(decoder.calls.length, 1, 'no extra decode for the frame already shown');
    });

    it('each uploaded frame requests exactly one render', async () => {
        const decoder = new FakeDecoder();
        const { app, player } = makePlayer(decoder);

        app.renderNextFrame = false;
        const landed = player.seek(0.2);
        await tick();
        assert.equal(app.renderNextFrame, false, 'no render request before the frame is uploaded');

        decoder.pending.resolve();
        await landed;
        assert.equal(app.renderNextFrame, true, 'the upload asks for a render');
    });
});

describe('GsafPlayer failure state', () => {
    it('rejects pending and future seeks with the same error once a decode fails', async () => {
        const decodeError = new Error('gsaf: boom');
        const decoder = new FakeDecoder({ failAt: 2, failError: decodeError });
        const { player, uploads } = makePlayer(decoder);

        // the player logs the decode failure; keep the test output clean
        const originalError = console.error;
        console.error = () => undefined;
        try {
            const first = player.seek(0.2);
            await tick();
            await assert.rejects(first, (err) => err === decodeError);

            // every later seek rejects at once with the same instance, and nothing more is queued
            const again = player.seek(0.3);
            await assert.rejects(again, (err) => err === decodeError);
            assert.deepEqual(uploads, [], 'a failed decode uploads no frame');

            // a failed player stops asking the worker for frames, even when asked again
            const callsAfterFailure = decoder.calls.length;
            player.seek(0.1).catch(() => undefined);
            await tick();
            assert.equal(decoder.calls.length, callsAfterFailure, 'no decode is scheduled after failure');
        } finally {
            console.error = originalError;
        }
    });
});

describe('GsafPlayer destruction', () => {
    it('is terminal: seeks reject, a late decode uploads nothing and requests no render', async () => {
        const decoder = new FakeDecoder();
        const { app, entity, player, uploads } = makePlayer(decoder);

        const pending = player.seek(0.2);
        await tick();
        assert.equal(decoder.calls.length, 1);

        entity.destroyEntity();
        assert.equal(player.destroyed, true);

        await assert.rejects(pending, (err) => err instanceof GsafPlayerDestroyedError);
        await assert.rejects(player.seek(0.3), (err) => err instanceof GsafPlayerDestroyedError);

        // the worker's reply lands after destroy: it must not touch a texture or the renderer
        app.renderNextFrame = false;
        decoder.pending.resolve();
        await tick();
        assert.deepEqual(uploads, []);
        assert.equal(app.renderNextFrame, false);

        // idempotent
        entity.destroyEntity();
        assert.equal(player.destroyed, true);
    });

    it('unsubscribes from the app update event on destroy', async () => {
        const decoder = new FakeDecoder();
        const { app, entity, player } = makePlayer(decoder);
        assert.equal(app.handlers.get('update')?.size, 1);
        entity.destroyEntity();
        void player;
        assert.equal(app.handlers.get('update')?.size ?? 0, 0);
    });

    it('a decode error that lands after destroy is swallowed, not promoted to a failure', async () => {
        const decoder = new FakeDecoder();
        const { entity, player } = makePlayer(decoder);

        const inFlight = player.seek(0.2);
        await tick();
        entity.destroyEntity();
        // destroy rejects the in-flight seek; observe it so the rejection is handled
        await assert.rejects(inFlight, (err) => err instanceof GsafPlayerDestroyedError);

        // the worker rejects after the entity is gone; the player must stay in its destroyed
        // terminal state rather than enter the failure state
        decoder.pending.reject(new Error('gsaf: worker stopped'));
        await tick();
        assert.equal(player.destroyed, true);
        await assert.rejects(player.seek(0), (err) => err instanceof GsafPlayerDestroyedError);
    });
});

// ---- loader fakes -------------------------------------------------------

class FakeContainer {
    constructor(maxSplats) {
        this.maxSplats = maxSplats;
        this.destroyCount = 0;
        this.textures = new Map();
        for (const name of ['dataCenter', 'dataColor', 'dataScale', 'dataRotation']) {
            this.textures.set(name, {
                name,
                width: 2,
                height: 2,
                locked: [],
                lock() {
                    this.locked.push('lock');
                    return {
                        set: (values) => {
                            this.locked.push(`set:${values.length}`);
                        }
                    };
                },
                unlock() {
                    this.locked.push('unlock');
                }
            });
        }
        this.aabb = {
            min: null,
            max: null,
            setMinMax(min, max) {
                this.min = min;
                this.max = max;
            }
        };
        this.centerWrites = [];
        this.centers = { set: (values) => this.centerWrites.push(values.length) };
        this.updates = [];
    }

    getTexture(name) {
        return this.textures.get(name);
    }

    update(count) {
        this.updates.push(count);
    }

    destroy() {
        this.destroyCount += 1;
    }
}

class FakeEntity extends FakeEventSource {
    constructor(container) {
        super();
        this.gsplat = { resource: container, workBufferUpdate: 0 };
    }
}

const makeLoaderDeps = (decoder, { animated = true, compile = () => Promise.resolve({}) } = {}) => {
    const app = new FakeEventSource();
    app.renderNextFrame = false;
    const containers = [];
    const entities = [];
    return {
        deps: {
            app,
            compileDecoder: compile,
            createDecoder: () => decoder,
            createContainer: (maxSplats) => {
                const container = new FakeContainer(maxSplats);
                containers.push(container);
                return container;
            },
            createEntity: (container, _header, onDestroy) => {
                const entity = new FakeEntity(container);
                entity.once('destroy', onDestroy);
                entities.push(entity);
                return entity;
            },
            createBounds: (header) => ({ min: header.boundsMin, max: header.boundsMax }),
            isAnimated: () => animated,
            workBufferUpdateOnce: 1
        },
        app,
        containers,
        entities
    };
};

const arrayBufferResponse = (bytes) => ({
    ok: true,
    url: 'file.gsaf',
    headers: { get: () => null },
    arrayBuffer: () => Promise.resolve(bytes)
});

const noProgress = () => undefined;

const loadWith = (deps, signal, response) =>
    loadGsaf({
        response: Promise.resolve(response ?? arrayBufferResponse(new ArrayBuffer(8))),
        decoderUrl: undefined,
        progressCallback: noProgress,
        signal,
        deps
    });

describe('loadGsaf abort cleanup', () => {
    it('releases the worker and container exactly once on a normal entity destroy', async () => {
        const decoder = new FakeDecoder();
        decoder.decode = decoder.autoDecode;
        const controller = new AbortController();
        const { deps, containers, entities } = makeLoaderDeps(decoder);
        const player = await loadWith(deps, controller.signal);

        assert.equal(decoder.destroyCount, 0);
        entities[0].destroyEntity();
        assert.equal(decoder.destroyCount, 1, 'the worker is stopped');
        assert.equal(containers[0].destroyCount, 1, 'the container is destroyed');

        // the player reached its terminal state too
        assert.equal(player.destroyed, true);
        entities[0].destroyEntity();
        assert.equal(decoder.destroyCount, 1, 'no double release');
        assert.equal(containers[0].destroyCount, 1);
    });

    it('aborting during open releases the worker once and never builds a container', async () => {
        const decoder = new FakeDecoder();
        const controller = new AbortController();
        const { deps, containers } = makeLoaderDeps(decoder);

        let resolveOpen;
        decoder.open = () =>
            new Promise((resolve) => {
                resolveOpen = () =>
                    resolve({
                        frameCount: FRAME_COUNT,
                        maxSplats: 8,
                        fps: FPS,
                        boundsMin: [-1, -1, -1],
                        boundsMax: [1, 1, 1]
                    });
            });

        const loading = loadWith(deps, controller.signal);
        await flush(); // run until the open await
        controller.abort();
        resolveOpen();
        await assert.rejects(loading, /destroyed while loading/);

        assert.equal(decoder.destroyCount, 1);
        assert.equal(containers.length, 0);
    });

    it('aborting during the first-frame decode releases both worker and container once', async () => {
        const decoder = new FakeDecoder();
        const controller = new AbortController();
        const { deps, containers } = makeLoaderDeps(decoder);

        let resolveDecode;
        decoder.decode = (index, buffers) =>
            new Promise((resolve) => {
                resolveDecode = () => resolve(makeFrame(index, buffers));
            });

        const loading = loadWith(deps, controller.signal);
        await flush(); // open() resolves and the container is created, then decode awaits
        assert.equal(containers.length, 1, 'the container exists before the first frame returns');
        controller.abort();
        resolveDecode();
        await assert.rejects(loading, /destroyed while loading/);

        assert.equal(decoder.destroyCount, 1);
        assert.equal(containers[0].destroyCount, 1);
    });

    it('aborting during the download throws without ever building a decoder', async () => {
        const decoder = new FakeDecoder();
        const controller = new AbortController();
        const { deps } = makeLoaderDeps(decoder);
        // the download is still in flight when the abort lands, then settles; the post-read
        // abort check must reject before a decoder or container is built
        const slowResponse = {
            ok: true,
            url: 'file.gsaf',
            headers: { get: () => null },
            arrayBuffer: () =>
                new Promise((resolve) => {
                    controller.signal.addEventListener('abort', () => resolve(new ArrayBuffer(8)), { once: true });
                })
        };
        const loading = loadWith(deps, controller.signal, slowResponse);
        await flush(); // park inside the readBytes await
        controller.abort();
        await assert.rejects(loading, /destroyed while loading/);
        assert.equal(decoder.destroyCount, 0, 'the decoder did not exist yet');
    });

    it('aborting while the wasm compiles rejects before a worker or container exists', async () => {
        const decoder = new FakeDecoder();
        const controller = new AbortController();
        let resolveCompile;
        const { deps, containers } = makeLoaderDeps(decoder, {
            compile: () =>
                new Promise((resolve) => {
                    resolveCompile = () => resolve({});
                })
        });

        const loading = loadWith(deps, controller.signal);
        await flush(); // download done, parked on the wasm await
        controller.abort();
        resolveCompile();
        await assert.rejects(loading, /destroyed while loading/);
        // the decoder is constructed only after this await, so neither worker nor container
        // ever existed: there is nothing to release, and nothing to leak
        assert.equal(decoder.destroyCount, 0);
        assert.equal(containers.length, 0);
    });

    it('an open failure releases the decoder and any container and propagates the error', async () => {
        const decodeError = new Error('gsaf: bad file');
        const decoder = new FakeDecoder({ failOpen: true, failError: decodeError });
        const controller = new AbortController();
        const { deps, containers } = makeLoaderDeps(decoder);
        await assert.rejects(loadWith(deps, controller.signal), (err) => err === decodeError);
        assert.equal(decoder.destroyCount, 1);
        assert.equal(containers.length, 0);
    });

    it('on the non-animated path the decoder is stopped at load and again only at destroy', async () => {
        const decoder = new FakeDecoder();
        decoder.decode = decoder.autoDecode;
        const controller = new AbortController();
        const { deps, containers, entities } = makeLoaderDeps(decoder, { animated: false });
        const player = await loadWith(deps, controller.signal);

        assert.equal(decoder.destroyCount, 1, 'single-frame playback needs no worker after frame 0');
        entities[0].destroyEntity();
        assert.equal(decoder.destroyCount, 1, 'destroy is idempotent, not a second stop');
        assert.equal(containers[0].destroyCount, 1);
        assert.equal(player.animated, false);
    });
});
