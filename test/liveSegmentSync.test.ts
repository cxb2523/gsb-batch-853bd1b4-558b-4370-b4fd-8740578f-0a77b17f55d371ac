import { afterEach, describe, expect, it, vi } from 'vitest';
import { IVLabsPlayer } from '../src/player';
import type {
  LiveRoomState,
  LiveSyncAdapter,
  LiveSyncClientMessage,
  LiveSyncEvent,
  LiveSyncStatusEvent,
} from '../src/types';

class MockLiveSyncAdapter implements LiveSyncAdapter {
  public sent: LiveSyncClientMessage[] = [];
  private onEvent?: (event: LiveSyncEvent) => void;

  connect(
    onEvent: (event: LiveSyncEvent) => void,
    _onStatus?: (event: LiveSyncStatusEvent) => void,
  ): void {
    this.onEvent = onEvent;
  }

  send(message: LiveSyncClientMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  disconnect(): void {}

  emit(event: LiveSyncEvent): void {
    this.onEvent?.(event);
  }
}

type MountedPlayer = {
  player: IVLabsPlayer;
  adapter: MockLiveSyncAdapter;
  video: HTMLVideoElement;
};

function mountPlayer(role: 'host' | 'participant'): MountedPlayer {
  const adapter = new MockLiveSyncAdapter();
  const target = document.createElement('div');
  target.id = `player-${role}-${Math.random().toString(36).slice(2)}`;
  document.body.appendChild(target);

  // Wrap the video element's listener registry before the player is built:
  // registrations are recorded for assertions while real event dispatch still
  // runs every listener in registration order.
  const originalCreateElement = document.createElement.bind(document);
  let video!: HTMLVideoElement;
  vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
    const element = originalCreateElement(tagName);
    if (tagName === 'video') {
      video = element;
      const originalAdd = element.addEventListener.bind(element);
      element.addEventListener = vi.fn((...args: Parameters<typeof originalAdd>) => {
        originalAdd(...args);
      }) as typeof element.addEventListener;
    }
    return element;
  });

  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', {
      value: false,
      writable: true,
      configurable: true,
    });
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', {
      value: true,
      writable: true,
      configurable: true,
    });
  });

  const player = new IVLabsPlayer(target.id, {
    videoUrl: 'https://example.test/lesson.mp4',
    liveSync: { adapter, role, driftToleranceSeconds: 0.75 },
  });
  Object.defineProperty(video, 'paused', {
    value: true,
    writable: true,
    configurable: true,
  });
  adapter.sent.length = 0;
  return { player, adapter, video };
}

type AddListenerCall = [string, EventListenerOrEventListenerObject, AddEventListenerOptions?];

function listenerCalls(video: HTMLVideoElement): AddListenerCall[] {
  return (video.addEventListener as unknown as ReturnType<typeof vi.fn>).mock
    .calls as AddListenerCall[];
}

/** Captures the `loadedmetadata` listeners registered after the given point. */
function metadataListenersSince(video: HTMLVideoElement, count: number): Array<() => void> {
  return listenerCalls(video)
    .slice(count)
    .filter((call) => call[0] === 'loadedmetadata')
    .map((call) => call[1] as () => void);
}

/**
 * The SegmentManager registers its `ended` handler first (during construction,
 * before the player binds its own), so it is the first `ended` registration.
 */
function segmentEndedListener(video: HTMLVideoElement): () => void {
  const endedCalls = listenerCalls(video).filter((call) => call[0] === 'ended');
  return endedCalls[0][1] as () => void;
}

function roomSnapshot(overrides: Partial<LiveRoomState>): LiveRoomState {
  return {
    videoTimestamp: 0,
    serverTimestamp: Date.now(),
    isPlaying: true,
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('live segment synchronization', () => {
  it('participant follows a remote segment and returns to the saved main-video position', () => {
    const { player, adapter, video } = mountPlayer('participant');

    // Host selects a branch at main-video time 42. The snapshot carries both
    // the main-video URL and the main-video timestamp as a restore point.
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-a.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 42,
        videoTimestamp: 0,
        isPlaying: true,
      }),
    });

    expect(video.src).toContain('branch-a.mp4');
    expect(player['segmentManager'].getMainVideoSrc()).toBe('https://example.test/lesson.mp4');
    expect(player['segmentManager'].getMainVideoCurrentTime()).toBe(42);

    // Segment metadata finishes loading: all registered listeners run in
    // order and the segment starts playing.
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.play).toHaveBeenCalled();
    expect(adapter.sent).toHaveLength(0);

    // The segment plays through and ends; the SegmentManager restores the
    // main-video source, then its metadata handler seeks to the restore point.
    segmentEndedListener(video)();
    expect(video.src).toContain('lesson.mp4');

    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBe(42);
    const playCalls = (video.play as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(playCalls).toBeGreaterThanOrEqual(2);
    expect(adapter.sent).toHaveLength(0);

    player.destroy();
  });

  it('host local segment switch broadcasts one segment sync and never loops its own play/seek echo', () => {
    const { player, adapter, video } = mountPlayer('host');
    video.currentTime = 30;

    // The host chooses a branch locally.
    player['segmentManager'].playSegment('https://example.test/branch-a.mp4');

    // Exactly one outbound message: the segment sync, carrying the restore point.
    expect(adapter.sent).toHaveLength(1);
    const segmentSync = adapter.sent[0];
    expect(segmentSync.type).toBe('playback:sync');
    if (segmentSync.type === 'playback:sync') {
      expect(segmentSync.payload.action).toBe('segment');
      expect(segmentSync.payload.segmentUrl).toContain('branch-a.mp4');
      expect(segmentSync.payload.mainVideoUrl).toBe('https://example.test/lesson.mp4');
      expect(segmentSync.payload.mainVideoTimestamp).toBe(30);
    }

    // The element settles on the new source. These events must not produce
    // additional host broadcasts (the original loopback bug).
    video.dispatchEvent(new Event('play'));
    video.dispatchEvent(new Event('seeked'));
    expect(adapter.sent).toHaveLength(1);

    // Segment ends locally: returning to the main video is a single seek sync,
    // and the resume play event stays suppressed.
    segmentEndedListener(video)();
    const syncsAfterEnded = adapter.sent.filter((message) => message.type === 'playback:sync');
    expect(syncsAfterEnded).toHaveLength(2);
    const resumeSync = syncsAfterEnded[1];
    if (resumeSync.type === 'playback:sync') {
      expect(resumeSync.payload.action).toBe('seek');
      expect(resumeSync.payload.videoUrl).toContain('lesson.mp4');
      expect(resumeSync.payload.videoTimestamp).toBe(30);
    }

    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBe(30);
    video.dispatchEvent(new Event('play'));
    video.dispatchEvent(new Event('seeked'));

    const allSyncs = adapter.sent.filter((message) => message.type === 'playback:sync');
    expect(allSyncs).toHaveLength(2);

    player.destroy();
  });

  it('a remote-triggered source switch is not broadcast by the host and its seek is not drift-skipped', () => {
    const { player, adapter, video } = mountPlayer('host');
    video.currentTime = 100;

    // A server snapshot pushes the host onto a segment (e.g. reconciliation).
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-b.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 100,
        videoTimestamp: 2,
        isPlaying: true,
      }),
    });

    // The remote switch itself must never be re-broadcast as a host event.
    expect(adapter.sent).toHaveLength(0);

    // The target time (2) differs from the element time by far more than the
    // 0.75s drift tolerance; a forced source-switch positioning must still be
    // applied once metadata loads instead of being skipped as small drift.
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBeGreaterThanOrEqual(2);
    expect(video.currentTime).toBeLessThan(2.5);
    expect(video.currentTime).not.toBe(100);

    // The resulting play/seeked events stay suppressed as well.
    video.dispatchEvent(new Event('play'));
    video.dispatchEvent(new Event('seeked'));
    expect(adapter.sent).toHaveLength(0);

    player.destroy();
  });

  it('when two snapshots arrive before metadata loads, only the newest snapshot takes effect', () => {
    const { player, adapter, video } = mountPlayer('participant');
    const listenerCountBeforeFirst = listenerCalls(video).length;

    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-old.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 11,
        videoTimestamp: 0,
        isPlaying: true,
      }),
    });
    const firstSnapshotListeners = metadataListenersSince(video, listenerCountBeforeFirst);
    const staleSegmentListener = firstSnapshotListeners[firstSnapshotListeners.length - 1];
    expect(typeof staleSegmentListener).toBe('function');

    // A newer snapshot supersedes the first one while metadata is still pending.
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-new.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 22,
        videoTimestamp: 3,
        isPlaying: true,
      }),
    });

    // The element already shows the newest source and restore point.
    expect(video.src).toContain('branch-new.mp4');
    expect(player['segmentManager'].getMainVideoCurrentTime()).toBe(22);

    // The stale snapshot's metadata arriving late must do nothing.
    video.currentTime = 99;
    staleSegmentListener();
    expect(video.currentTime).toBe(99);
    expect(video.src).toContain('branch-new.mp4');

    // The newest snapshot's metadata applies the authoritative position.
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBe(3);

    expect(adapter.sent).toHaveLength(0);
    player.destroy();
  });

  it('snapshots, media callbacks and suppression timers arriving after destroy() have no side effects', () => {
    vi.useFakeTimers();
    const { player, adapter, video } = mountPlayer('participant');

    // Put the player into a segment with pending metadata and armed
    // broadcast-suppression timers.
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-c.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 7,
        videoTimestamp: 0,
        isPlaying: true,
      }),
    });
    const pendingListeners = metadataListenersSince(video, 0);
    const pendingListener = pendingListeners[pendingListeners.length - 1];

    const srcBefore = video.src;
    video.currentTime = 5;
    const timeBefore = video.currentTime;
    const sentBefore = adapter.sent.length;

    player.destroy();

    // A late remote snapshot is ignored entirely.
    expect(() =>
      adapter.emit({
        type: 'room:state',
        payload: roomSnapshot({
          videoUrl: 'https://example.test/other.mp4',
          videoTimestamp: 50,
          isPlaying: false,
        }),
      }),
    ).not.toThrow();

    // Pending media / ended callbacks must not seek, play or change the element.
    pendingListener();
    segmentEndedListener(video)();
    expect(video.currentTime).toBe(timeBefore);
    expect(video.src).toBe(srcBefore);

    // Suppression timers are cleared; even after time passes, media events do
    // not trigger broadcasts from a destroyed player.
    vi.advanceTimersByTime(5_000);
    video.dispatchEvent(new Event('play'));
    video.dispatchEvent(new Event('pause'));
    expect(adapter.sent).toHaveLength(sentBefore);
  });

  it('a later main-video snapshot restores the host main-video position on the participant', () => {
    const { player, adapter, video } = mountPlayer('participant');

    // Follow the host into the branch, remembering the main-video restore point.
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-a.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 42,
        videoTimestamp: 0,
        isPlaying: true,
      }),
    });
    expect(video.src).toContain('branch-a.mp4');

    // The host's branch finishes and the room returns to the main video at its
    // continued position. The participant must land exactly on that position
    // rather than wherever the segment left off.
    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        videoUrl: 'https://example.test/lesson.mp4',
        videoTimestamp: 55,
        isPlaying: true,
      }),
    });
    expect(video.src).toContain('lesson.mp4');

    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBeGreaterThanOrEqual(55);
    expect(video.currentTime).toBeLessThan(55.5);
    expect(adapter.sent).toHaveLength(0);

    player.destroy();
  });

  it('a late play() rejection after destroy() clears state without broadcasting or throwing', async () => {
    const { player, adapter, video } = mountPlayer('participant');
    const playError = new Error('aborted');
    (video.play as unknown as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.reject(playError),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    adapter.emit({
      type: 'room:state',
      payload: roomSnapshot({
        segmentUrl: 'https://example.test/branch-d.mp4',
        mainVideoUrl: 'https://example.test/lesson.mp4',
        mainVideoTimestamp: 9,
        videoTimestamp: 0,
        isPlaying: true,
      }),
    });

    // Metadata triggers play() calls whose rejections settle asynchronously.
    video.dispatchEvent(new Event('loadedmetadata'));
    player.destroy();
    await Promise.resolve();
    await Promise.resolve();

    // Rejections are handled gracefully and never turn into broadcasts.
    expect(errorSpy).toHaveBeenCalled();
    expect(adapter.sent).toHaveLength(0);

    // destroy() is idempotent and stays a no-op afterwards.
    player.destroy();
    expect(adapter.sent).toHaveLength(0);
  });
});
