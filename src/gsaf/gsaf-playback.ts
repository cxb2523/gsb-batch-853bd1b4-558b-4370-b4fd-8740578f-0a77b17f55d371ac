import type { GsafDecoderLike, GsafFrame, GsafFrameBuffers } from './gsaf-types';

// the playback rate when the file carries no fps hint
const DEFAULT_FPS = 30;

/** Rejected by every seek once a player has been destroyed; one instance, so rejections match. */
class GsafPlayerDestroyedError extends Error {
    private static shared: GsafPlayerDestroyedError | null = null;

    constructor() {
        super('gsaf: the player was destroyed');
        this.name = 'GsafPlayerDestroyedError';
    }

    static instance() {
        return (GsafPlayerDestroyedError.shared ??= new GsafPlayerDestroyedError());
    }
}

/** The smallest event surface the player needs from the app and its entity. */
interface GsafEventSource {
    on(event: string, callback: (...args: unknown[]) => void): unknown;
    off(event: string, callback: (...args: unknown[]) => void): unknown;
    once(event: string, callback: (...args: unknown[]) => void): unknown;
}

/** Writes a decoded frame into the container and asks for a render; engine code supplies it. */
type GsafUpload = (frame: GsafFrame) => void;

interface GsafPlayerHost {
    app: GsafEventSource;
    entity: GsafEventSource;
    decoder: GsafDecoderLike;
    upload: GsafUpload;
}

// A seek's promise, with the frame it asked for.
type GsafWaiter = {
    frame: number;
    resolve: () => void;
    reject: (err: Error) => void;
};

/**
 * An animated splat sequence's playback state machine. The viewer's timeline drives it:
 * {@link paused} stops its clock, {@link seek} moves it and {@link time} is where it is. Each
 * update decodes the frame due at that time, in a worker, so a slow decode skips frames rather
 * than slowing playback; the decoder continues forward from the frame it holds and replays from
 * the last keyframe to go back.
 *
 * It owns no engine objects: the host's `upload` writes a decoded frame and requests a render.
 * That keeps it testable with fakes and makes {@link destroy} a terminal state in which no frame
 * is ever uploaded and no render requested, however late a worker's reply lands. Destroying
 * {@link entity} destroys the player.
 */
class GsafPlayer<TEntity extends GsafEventSource = GsafEventSource> {
    /** The gsplat entity, showing the frame at {@link time}. */
    readonly entity: TEntity;

    /**
     * Whether the sequence plays: more than one frame, on WebGPU. WebGL shows the first frame
     * only, since its sorter is asynchronous and lands a frame or more behind the data, and gsaf
     * reorders splats from frame to frame (survivors in their previous order, births appended),
     * so an order computed for one frame is wrong for the next.
     */
    readonly animated: boolean;

    /** Length of the sequence in seconds. */
    readonly duration: number;

    /** Stops the clock; paused until the viewer starts it. */
    paused = true;

    private readonly host: GsafPlayerHost;

    private readonly decoder: GsafDecoderLike;

    private readonly fps: number;

    private readonly frameCount: number;

    private _time = 0;

    // the frame on screen, and the buffers it came in, null while a decode has them
    private shown = 0;

    private buffers: GsafFrameBuffers | null;

    // true while a decode promise is unsettled; only one decode flies at a time
    private inFlight = false;

    // seeks waiting for their frame, each naming the frame it asked for
    private waiters: GsafWaiter[] = [];

    // a decode that failed, after which the player shows its last frame and every seek fails
    private failure: Error | null = null;

    private _destroyed = false;

    private readonly onUpdate: (dt: number) => void;

    constructor(
        host: GsafPlayerHost,
        entity: TEntity,
        decoder: GsafDecoderLike,
        frameCount: number,
        fps: number,
        first: GsafFrame,
        animated: boolean
    ) {
        this.host = host;
        this.entity = entity;
        this.decoder = decoder;
        this.frameCount = frameCount;
        this.fps = fps;
        this.duration = frameCount / fps;
        this.buffers = first;
        this.animated = animated;

        this.onUpdate = (dt: number) => {
            if (!this.paused) this._time = (this._time + dt) % this.duration;
            this.pump();
        };
        if (animated) host.app.on('update', this.onUpdate);

        entity.once('destroy', () => this.destroy());
    }

    /** The playhead, in seconds from the start of the sequence. */
    get time() {
        return this._time;
    }

    /** Whether {@link destroy} has run; once true it never goes back. */
    get destroyed() {
        return this._destroyed;
    }

    /**
     * Moves the playhead, wrapping it into the sequence.
     *
     * @param time - The time in seconds.
     * @returns Resolves once the frame at that time has been uploaded (at once when it is
     * already on screen, or when the player is not animated); rejects with the same error once
     * a decode has failed, or with {@link GsafPlayerDestroyedError} after destruction.
     */
    seek(time: number): Promise<void> {
        if (this._destroyed) return Promise.reject(GsafPlayerDestroyedError.instance());
        if (this.failure) return Promise.reject(this.failure);
        if (!this.animated) return Promise.resolve();
        // a time already in range is kept exactly, so it lands on the frame it names
        const wrapped = time % this.duration;
        this._time = wrapped < 0 ? wrapped + this.duration : wrapped;
        // a frame's own start time can land a rounding error short of it
        const target = Math.min(this.frameCount - 1, Math.floor(this._time * this.fps + 1e-6));
        // already on screen: the frame is up, so resolve without queuing or decoding anything,
        // even while a decode for a different seeker is still in flight
        if (target === this.shown) {
            return Promise.resolve();
        }
        const landed = new Promise<void>((resolve, reject) => {
            this.waiters.push({ frame: target, resolve, reject });
        });
        this.pump();
        return landed;
    }

    /**
     * Terminal teardown. After it, a late worker reply uploads nothing and requests no render,
     * and every pending or future seek rejects with the same destroyed error. Idempotent.
     */
    destroy(): void {
        if (this._destroyed) return;
        this._destroyed = true;
        if (this.animated) this.host.app.off('update', this.onUpdate);
        this.rejectAll(GsafPlayerDestroyedError.instance());
    }

    private resolveAll() {
        const { waiters } = this;
        this.waiters = [];
        for (const waiter of waiters) waiter.resolve();
    }

    private rejectAll(err: Error) {
        const { waiters } = this;
        this.waiters = [];
        for (const waiter of waiters) waiter.reject(err);
    }

    // waiters whose frame just reached the screen resolve; the rest stay queued
    private resolveFor(frame: number) {
        const kept: GsafWaiter[] = [];
        for (const waiter of this.waiters) {
            if (waiter.frame === frame) waiter.resolve();
            else kept.push(waiter);
        }
        this.waiters = kept;
    }

    // decode the frame due now, unless it is on screen or a decode is already in flight
    private pump() {
        if (this._destroyed || this.failure || this.inFlight || !this.buffers) return;
        // a frame's own start time can land a rounding error short of it
        const due = Math.min(this.frameCount - 1, Math.floor(this._time * this.fps + 1e-6));
        if (due === this.shown) {
            // no decode is planned, so no waiter still queued can have its frame uploaded:
            // each asked for a frame the playhead has since moved past. Settle them rather than
            // leave promises hanging forever
            this.resolveAll();
            return;
        }
        // A waiter aimed at anything but the frame now being decoded cannot be served: its frame
        // was skipped by a later seek and will never upload. Resolve it now, explicitly, instead
        // of dropping it when the newer seek's frame lands. Waiters aimed at `due` are kept for
        // the upload that is about to start.
        const kept: GsafWaiter[] = [];
        for (const waiter of this.waiters) {
            if (waiter.frame === due) kept.push(waiter);
            else waiter.resolve();
        }
        this.waiters = kept;

        const buffers = this.buffers;
        this.buffers = null;
        this.inFlight = true;
        this.decoder.decode(due, buffers).then(
            (frame) => this.onFrame(frame),
            (err: Error) => this.onDecodeError(err)
        );
    }

    private onFrame(frame: GsafFrame) {
        if (this._destroyed) {
            // terminal: keep the buffers out of the way but upload nothing, request no render
            this.buffers = frame;
            this.inFlight = false;
            return;
        }
        this.host.upload(frame);
        this.shown = frame.index;
        this.buffers = frame;
        this.inFlight = false;
        this.resolveFor(frame.index);
        // the playhead may have moved while the worker was busy
        this.pump();
    }

    private onDecodeError(err: Error) {
        if (this._destroyed) return;
        console.error(err);
        this.inFlight = false;
        this.failure = err;
        this.rejectAll(err);
    }
}

export { DEFAULT_FPS, GsafPlayer, GsafPlayerDestroyedError };
export type { GsafEventSource, GsafPlayerHost, GsafUpload };
