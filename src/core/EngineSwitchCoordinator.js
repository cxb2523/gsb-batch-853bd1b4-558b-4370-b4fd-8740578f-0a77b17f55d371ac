/**
 * The `EngineSwitchCoordinator` serializes engine switches for the Player core.
 * It guarantees that only one switch runs at a time, that a request arriving
 * while a switch is in progress supersedes any still-queued request
 * ("last request wins"), and that a failing switch leaves the current engine
 * untouched. The coordinator itself is UI- and DOM-free; all player state is
 * accessed through the hooks passed to the constructor, which also makes it
 * directly unit-testable.
 * @exports module:src/core/EngineSwitchCoordinator
 * @author   Frank Kudermann - alphanull
 * @version  1.0.0
 * @license  MIT
 */
export default class EngineSwitchCoordinator {

    /**
     * Callbacks connecting the coordinator to the owning player instance.
     * @type {Object}
     */
    #hooks;

    /**
     * Whether a switch is currently being executed.
     * @type {boolean}
     */
    #running = false;

    /**
     * The latest queued switch request. At most one request is ever queued:
     * a newer request replaces (supersedes) a still-queued older one.
     * @type {?Object}
     */
    #queued = null;

    /**
     * Creates a new EngineSwitchCoordinator.
     * @param {Object}   hooks                     Callbacks connecting the coordinator to the player.
     * @param {Function} hooks.getCurrentEngineId  Returns the id of the currently active engine.
     * @param {Function} hooks.setCurrentEngine    Sets the id of the currently active engine.
     * @param {Function} hooks.getEngineEntry      Returns the registered engine entry (`{ id, engine, capabilities }`) for an engine id, or `undefined`.
     * @param {Function} hooks.publish             Publishes a player event, called as `publish(topic, data)`.
     */
    constructor(hooks) {
        this.#hooks = hooks;
    }

    /**
     * Whether an engine switch is currently in progress.
     * @returns {boolean} `true` while a switch is being executed.
     */
    get isSwitching() {
        return this.#running;
    }

    /**
     * Requests an engine switch. If a switch is already in progress, the request is queued and
     * only the most recently queued request is executed after the current one finishes
     * ("last request wins"); superseded requests resolve to `false` and produce no events.
     * @param   {string}           newEngine  The id of the engine to switch to.
     * @param   {Object}           [options]  The options for the engine switch (passed through to the engines and events).
     * @returns {Promise<boolean>}            Resolves to `true` if this request actually performed a switch, `false` if it was superseded or the target engine was already active. Rejects if disabling the old engine failed; in that case the current engine remains unchanged and no `switched` event is published.
     */
    setEngine(newEngine, options = {}) {

        // A switch is already in progress: queue this request. If another request
        // is still queued, it is superseded and settled with `false` so its caller
        // knows it never took effect.
        if (this.#running) {
            if (this.#queued) this.#queued.resolve(false);
            return new Promise((resolve, reject) => {
                this.#queued = { newEngine, options, resolve, reject };
            });
        }

        return this.#drain({ newEngine, options });

    }

    /**
     * Runs the given job and then keeps draining the queue until no more requests are pending.
     * The caller's own job is settled via return value / thrown error, queued jobs via their promises.
     * @private
     * @param   {Object}           firstJob  The job to execute first.
     * @returns {Promise<boolean>}           The result of the caller's own job.
     */
    async #drain(firstJob) {

        this.#running = true;

        let job = firstJob,
            ownResult = false,
            ownError;

        try {
            while (job) {
                try {
                    const switched = await this.#switch(job.newEngine, job.options);
                    if (job.resolve) job.resolve(switched);
                    else ownResult = switched;
                } catch (error) {
                    if (job.reject) job.reject(error);
                    else ownError = error;
                }
                job = this.#queued;
                this.#queued = null;
            }
        } finally {
            this.#running = false;
        }

        if (ownError) throw ownError;
        return ownResult;

    }

    /**
     * Performs a single engine switch: publishes `player/engine/set`, disables the old engine,
     * updates the current engine, enables the new engine and publishes `player/engine/switched`.
     * If disabling the old engine fails, the switch is aborted before any state changes.
     * @private
     * @param   {string}           newEngine  The id of the engine to switch to.
     * @param   {Object}           options    The options for the engine switch.
     * @returns {Promise<boolean>}            `true` if the switch was performed, `false` if it was a no-op.
     * @throws  {Error}                       If the new engine does not exist or disabling the old engine failed.
     */
    async #switch(newEngine, options) {

        const { getCurrentEngineId, setCurrentEngine, getEngineEntry, publish } = this.#hooks,
              oldEngine = getCurrentEngineId();

        // The target may already be active by the time a queued request runs.
        if (oldEngine === newEngine) return false;

        const newEntry = getEngineEntry(newEngine);
        if (!newEntry) throw new Error(`[VisionPlayer] Engine ${newEngine} does not exist.`);

        const oldCapabilities = getEngineEntry(oldEngine)?.capabilities ?? {},
              newCapabilities = newEntry.capabilities ?? {};

        publish('player/engine/set', {
            from: { id: oldEngine, capabilities: oldCapabilities },
            to: { id: newEngine, capabilities: newCapabilities },
            options
        });

        // If disabling the old engine fails, the switch is aborted here:
        // the current engine stays untouched and no "switched" event is published.
        await getEngineEntry(oldEngine)?.engine.disable(options);

        setCurrentEngine(newEngine);

        await newEntry.engine.enable(options);

        publish('player/engine/switched', {
            from: { id: oldEngine, capabilities: oldCapabilities },
            to: { id: newEngine, capabilities: newCapabilities },
            options
        });

        return true;

    }

}
