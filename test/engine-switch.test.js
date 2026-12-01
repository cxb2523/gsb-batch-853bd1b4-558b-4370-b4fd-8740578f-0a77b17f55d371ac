import { test } from 'node:test';
import assert from 'node:assert/strict';
import EngineSwitchCoordinator from '../src/core/EngineSwitchCoordinator.js';

/**
 * Creates a minimal player-like harness wired to the EngineSwitchCoordinator
 * exactly the way the Player core wires it (see src/core/Player.js).
 * @param   {Object} [options]               Harness options.
 * @param   {Object} [options.disableDelays] Per-engine artificial delay (ms) for `disable()`, to simulate slow engines.
 * @param   {Set}    [options.failDisable]   Set of engine ids whose `disable()` should throw. Mutable, so tests can clear it.
 * @returns {Object}                         `{ state, switcher, getEngine, setEngine }`.
 */
function createPlayer({ disableDelays = {}, failDisable = new Set() } = {}) {

    const state = {
        currentEngine: 'native',
        engines: new Map(),
        events: [], // published player events, in order
        log: []     // engine lifecycle calls, in order
    };

    const makeEngine = id => ({
        async enable() {
            state.log.push(`enable:${id}`);
        },
        async disable() {
            state.log.push(`disable:${id}`);
            if (disableDelays[id]) await new Promise(resolve => setTimeout(resolve, disableDelays[id]));
            if (failDisable.has(id)) throw new Error(`[test] disable of engine "${id}" failed`);
        }
    });

    for (const id of ['native', 'youtube', 'vimeo', 'dash']) {
        state.engines.set(id, { id, engine: makeEngine(id), capabilities: { video: true } });
    }

    const switcher = new EngineSwitchCoordinator({
        getCurrentEngineId: () => state.currentEngine,
        setCurrentEngine: engineId => { state.currentEngine = engineId; },
        getEngineEntry: engineId => state.engines.get(engineId),
        publish: (topic, data) => state.events.push({ topic, from: data.from.id, to: data.to.id })
    });

    // mirrors Player#getEngine()
    const getEngine = engineId => (engineId ? state.engines.get(engineId) : state.engines.get(state.currentEngine));

    return { state, switcher, getEngine };

}

test('normal switch: disables old engine, enables new one, updates currentEngine and fires set/switched', async () => {

    const { state, switcher, getEngine } = createPlayer();

    const result = await switcher.setEngine('youtube');

    assert.equal(result, true, 'setEngine resolves to true for a performed switch');
    assert.equal(state.currentEngine, 'youtube', 'currentEngine matches the new engine');
    assert.equal(getEngine().id, 'youtube', 'getEngine() returns the new engine');
    assert.deepEqual(state.log, ['disable:native', 'enable:youtube'], 'old engine disabled before new engine enabled');
    assert.deepEqual(state.events, [
        { topic: 'player/engine/set', from: 'native', to: 'youtube' },
        { topic: 'player/engine/switched', from: 'native', to: 'youtube' }
    ], 'set and switched events carry the real old/new engines');

});

test('failed disable: switch aborts, current engine stays, caller is notified, no switched event', async () => {

    const failDisable = new Set(['native']),
          { state, switcher, getEngine } = createPlayer({ failDisable });

    await assert.rejects(
        switcher.setEngine('youtube'),
        /disable of engine "native" failed/,
        'caller is notified of the failure via promise rejection'
    );

    assert.equal(state.currentEngine, 'native', 'currentEngine is unchanged after the failure');
    assert.equal(getEngine().id, 'native', 'getEngine() still returns the old engine');
    assert.deepEqual(state.log, ['disable:native'], 'new engine was never enabled');
    assert.deepEqual(state.events, [
        { topic: 'player/engine/set', from: 'native', to: 'youtube' }
    ], 'no switched event was published for the failed switch');

    // the player recovers: once the old engine can be disabled again, switching works
    failDisable.clear();
    const result = await switcher.setEngine('vimeo');

    assert.equal(result, true);
    assert.equal(state.currentEngine, 'vimeo');
    assert.equal(getEngine().id, 'vimeo');
    assert.deepEqual(state.events.at(-1), { topic: 'player/engine/switched', from: 'native', to: 'vimeo' });

});

test('concurrent requests: last request wins, superseded switches never touch currentEngine', async () => {

    const { state, switcher, getEngine } = createPlayer({ disableDelays: { native: 30 } });

    const p1 = switcher.setEngine('youtube'), // starts immediately, disable:native is slow
          p2 = switcher.setEngine('vimeo'),   // queued while p1 is in flight...
          p3 = switcher.setEngine('dash');    // ...and superseded by this last request

    assert.equal(switcher.isSwitching, true, 'a switch is in progress');

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    assert.equal(r1, true, 'the in-flight switch completes');
    assert.equal(r2, false, 'the superseded request resolves to false');
    assert.equal(r3, true, 'the last request wins');

    assert.equal(state.currentEngine, 'dash', 'currentEngine ends up at the last requested engine');
    assert.equal(getEngine().id, 'dash', 'getEngine() returns the last requested engine');

    assert.ok(!state.log.includes('enable:vimeo'), 'superseded engine was never enabled');
    assert.ok(!state.log.includes('disable:vimeo'), 'superseded engine was never disabled');
    assert.deepEqual(state.log, [
        'disable:native', 'enable:youtube', // in-flight switch completes first
        'disable:youtube', 'enable:dash'    // then the last queued request runs
    ]);

    assert.deepEqual(state.events, [
        { topic: 'player/engine/set', from: 'native', to: 'youtube' },
        { topic: 'player/engine/switched', from: 'native', to: 'youtube' },
        { topic: 'player/engine/set', from: 'youtube', to: 'dash' },
        { topic: 'player/engine/switched', from: 'youtube', to: 'dash' }
    ], 'superseded switch published no events; from/to reflect the real engines');

    assert.equal(switcher.isSwitching, false, 'no switch in progress after draining');

});

test('queued request targeting the already-active engine becomes a no-op', async () => {

    const { state, switcher } = createPlayer({ disableDelays: { native: 30 } });

    const p1 = switcher.setEngine('youtube'),
          p2 = switcher.setEngine('youtube'); // queued; by the time it runs, youtube is already active

    const [r1, r2] = await Promise.all([p1, p2]);

    assert.equal(r1, true);
    assert.equal(r2, false, 'redundant queued request resolves to false');
    assert.equal(state.currentEngine, 'youtube');
    assert.deepEqual(state.events, [
        { topic: 'player/engine/set', from: 'native', to: 'youtube' },
        { topic: 'player/engine/switched', from: 'native', to: 'youtube' }
    ], 'no duplicate events for the no-op request');

});

test('failed in-flight switch does not block queued requests', async () => {

    const failDisable = new Set(['native']),
          { state, switcher } = createPlayer({ disableDelays: { native: 30 }, failDisable });

    const p1 = switcher.setEngine('youtube'), // will fail when disabling native
          p2 = switcher.setEngine('vimeo');   // queued; runs after p1 failed (and also fails)

    await assert.rejects(p1, /disable of engine "native" failed/);
    await assert.rejects(p2, /disable of engine "native" failed/);

    assert.equal(state.currentEngine, 'native', 'currentEngine survived both failures');
    assert.ok(state.events.every(e => e.topic === 'player/engine/set'), 'no switched event was published');

});
