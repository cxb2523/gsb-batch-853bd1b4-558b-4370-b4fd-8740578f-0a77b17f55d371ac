/*
 * Tests for the preload window (loadLimit) behavior in Gapless5FileList:
 *  - the window is centered on the current track and moves with it
 *  - queued and fading tracks are always kept loaded
 *  - shuffle mode computes the window in play order, not source order
 *  - removing/replacing tracks, toggling shuffle and clearing the list
 *    all recompute the window and release unloaded resources
 *  - loadLimit = -1 keeps the legacy "load everything" behavior
 */

const xhrMockClass = () => ({
  open            : jest.fn(),
  send            : jest.fn(),
  setRequestHeader: jest.fn(),
  abort           : jest.fn(),
});
XMLHttpRequest = jest.fn().mockImplementation(xhrMockClass);

const audioMockClass = () => ({
  addEventListener: jest.fn(),
  load: jest.fn(),
  pause: jest.fn(),
  play: jest.fn(() => Promise.resolve(jest.fn())),
  seekable: { length: 0 },
  duration: 100,
});
Audio = jest.fn().mockImplementation(audioMockClass);

const audioContextMockClass = () => ({
  createGain: () => ({
    gain: { value: 1 },
    connect: jest.fn(),
    disconnect: jest.fn(),
  }),
});

window = {
  clearTimeout     : jest.fn(),
  setTimeout       : jest.fn(),
  AudioContext     : jest.fn().mockImplementation(audioContextMockClass),
};

const { Gapless5, LogLevel } = require('./gapless5.js');

// Gapless5State.None (internal constant, not part of the public UMD exports)
const STATE_NONE = 0;

/** test data **/

const TRACKS = [ '0.mp3', '1.mp3', '2.mp3', '3.mp3', '4.mp3' ];
const INIT_OPTIONS = {
  logLevel: LogLevel.None,
  useWebAudio: false,
  // HTML5 audio is enabled so that load() transitions sources out of the
  // None state (the mock never completes loading, so sources stay Loading,
  // which still counts as "loaded" for the window reconciliation)
  useHTML5Audio: true,
};

/** helpers **/

// paths of the tracks currently holding loaded resources
const loadedPaths = (player) => player.playlist.sources
  .filter((source) => source.getState() !== STATE_NONE)
  .map((source) => source.audioPath);

// loadable window expressed as play-order indices
const loadableIndices = (player) => [ ...player.playlist.loadableTracks() ].sort((a, b) => a - b);

// forces a deterministic shuffle order (play order -> source index)
const forceShuffleOrder = (player, order) => {
  player.playlist.shuffleMode = true;
  player.playlist.shuffleRequest = null;
  player.playlist.shuffledIndices = order.slice();
};

/** test suite **/

describe('loadLimit preload window', () => {
  it('centers the window on the current track and moves it on track changes', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 3 });

    // window clamped at the start: tracks 0,1,2 loaded, 3 and 4 released
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 2 ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[2] ]);

    player.gotoTrack(2);
    expect(player.getIndex()).toBe(2);
    // window moves with the current track: track 0 released, track 3 loaded
    expect(loadableIndices(player)).toStrictEqual([ 1, 2, 3 ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[1], TRACKS[2], TRACKS[3] ]);

    player.next();
    expect(player.getIndex()).toBe(3);
    // clamped at the tail: 2,3,4
    expect(loadableIndices(player)).toStrictEqual([ 2, 3, 4 ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[2], TRACKS[3], TRACKS[4] ]);
  });

  it('never loads more tracks than loadLimit and unloads everything outside the window', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });

    expect(player.playlist.loadableTracks().size).toBe(2);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[1] ]);

    player.gotoTrack(4);
    expect(player.playlist.loadableTracks().size).toBe(2);
    // every track but the window around track 4 must have been unloaded
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[3], TRACKS[4] ]);
  });

  it('keeps the queued track loaded even when it is outside the window', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });
    player.gotoTrack(3);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[3], TRACKS[4] ]);

    player.queueTrack(0);
    // queued track joins the window without shrinking it
    expect(loadableIndices(player)).toStrictEqual([ 0, 3, 4 ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[3], TRACKS[4] ]);

    // queuing by path replaces the previous queue entry
    player.queueTrack(TRACKS[1]);
    expect(loadableIndices(player)).toStrictEqual([ 1, 3, 4 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[1], TRACKS[3], TRACKS[4] ].sort());
  });

  it('keeps the fading track loaded even when it is outside the window', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });
    player.gotoTrack(4);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[3], TRACKS[4] ]);

    player.fadingTrack = 1;
    player.playlist.updateLoading();

    expect(loadableIndices(player)).toStrictEqual([ 1, 3, 4 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[1], TRACKS[3], TRACKS[4] ].sort());
  });

  it('recomputes the window in play order while shuffled', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 3 });

    // deterministic shuffle: play order is source order [4,0,3,1,2]
    const order = [ 4, 0, 3, 1, 2 ];
    forceShuffleOrder(player, order);
    player.playlist.trackNumber = 0; // currently playing source index 4 ("4.mp3")
    player.playlist.updateLoading();

    // window covers play-order positions 0..2, i.e. sources 4,0,3
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 2 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[4], TRACKS[0], TRACKS[3] ].sort());

    // move one slot in play order: window centered on play position 1
    player.playlist.trackNumber = 1; // source index 0 ("0.mp3")
    player.playlist.updateLoading();
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 2 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[4], TRACKS[0], TRACKS[3] ].sort());

    // and one more: window slides to play positions 1,2,3
    player.playlist.trackNumber = 2; // source index 3 ("3.mp3")
    player.playlist.updateLoading();
    expect(loadableIndices(player)).toStrictEqual([ 1, 2, 3 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[0], TRACKS[3], TRACKS[1] ].sort());
  });

  it('includes queued and fading tracks by play-order index while shuffled', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });
    const order = [ 4, 0, 3, 1, 2 ];
    forceShuffleOrder(player, order);
    player.playlist.trackNumber = 0;
    player.playlist.updateLoading();
    expect(loadableIndices(player)).toStrictEqual([ 0, 1 ]);

    // queue the track at play-order position 4 (source 2, "2.mp3")
    player.queueTrack(4);
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 4 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[4], TRACKS[0], TRACKS[2] ].sort());

    // fade the track at play-order position 3 (source 1, "1.mp3")
    player.fadingTrack = 3;
    player.playlist.updateLoading();
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 3, 4 ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[4], TRACKS[0], TRACKS[1], TRACKS[2] ].sort());
  });

  it('recomputes the window after committing a shuffle via navigation', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 3 });
    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 2 ]);

    player.shuffle(false); // re-shuffle immediately, play order is now active
    expect(player.isShuffled()).toBe(true);
    // window must still be valid (three tracks around the current position)
    expect(player.playlist.loadableTracks().size).toBe(3);
    expect(loadedPaths(player).length).toBe(3);
  });

  it('unloads the removed track and recomputes the window on removal', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 3 });
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[2] ]);

    // remove a loaded track outside the current position
    player.removeTrack(2);
    expect(player.getTracks()).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[3], TRACKS[4] ]);
    // the removed source is gone and the replacement in the window got loaded
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[3] ]);

    // remove a track far outside the window: nothing new should load,
    // and the removed track must not leave any loaded state behind
    player.gotoTrack(0);
    player.removeTrack(3); // "4.mp3" was unloaded already
    expect(player.getTracks()).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[3] ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0], TRACKS[1], TRACKS[3] ]);
  });

  it('replaces a track without leaving the old track loaded', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 5 });
    const replacedSource = player.playlist.sources[2];
    expect(replacedSource.getState()).not.toBe(STATE_NONE);

    player.replaceTrack(2, 'new.mp3');

    // old source released, replacement present and loaded, others untouched
    expect(replacedSource.getState()).toBe(STATE_NONE);
    expect(player.getTracks()).toStrictEqual(
      [ TRACKS[0], TRACKS[1], 'new.mp3', TRACKS[3], TRACKS[4] ]);
    expect(loadedPaths(player).sort()).toStrictEqual(
      [ TRACKS[0], TRACKS[1], 'new.mp3', TRACKS[3], TRACKS[4] ].sort());
  });

  it('drops a queued reference when the queued track is removed', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });
    player.queueTrack(4);
    expect(player.queuedTrack).toBe(4);
    expect(loadableIndices(player)).toContain(4);

    player.removeTrack(4);
    expect(player.queuedTrack).toBeNull();
    expect(loadableIndices(player)).toStrictEqual([ 0, 1 ]);
  });

  it('releases all resources and leaves no loaded state after clearing the list', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 3 });
    player.queueTrack(4);
    player.fadingTrack = 1;
    expect(loadedPaths(player).length).toBeGreaterThan(0);

    player.removeAllTracks();

    expect(player.getTracks()).toStrictEqual([]);
    expect(player.totalTracks()).toBe(0);
    expect(player.getIndex()).toBe(-1);
    expect(player.queuedTrack).toBeNull();
    expect(player.fadingTrack).toBeNull();
    expect(player.playlist.loadableTracks()).toStrictEqual(new Set());
    expect(loadedPaths(player)).toStrictEqual([]);
    // reconciling on an empty list must not dereference a missing current track
    expect(() => player.playlist.updateLoading()).not.toThrow();
  });

  it('can remove tracks one by one until empty without crashing or leaking', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: 2 });
    while (player.totalTracks() > 0) {
      player.removeTrack(player.getIndex());
      // window stays consistent at every intermediate step
      expect(loadedPaths(player).length).toBeLessThanOrEqual(2);
    }
    expect(player.getTracks()).toStrictEqual([]);
    expect(player.getIndex()).toBe(-1);
    expect(loadedPaths(player)).toStrictEqual([]);
  });

  it('loads every track and keeps them loaded when loadLimit is -1', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, tracks: TRACKS, loadLimit: -1 });

    expect(loadableIndices(player)).toStrictEqual([ 0, 1, 2, 3, 4 ]);
    expect(loadedPaths(player)).toStrictEqual(TRACKS);

    // navigating never unloads anything
    player.gotoTrack(3);
    expect(loadedPaths(player)).toStrictEqual(TRACKS);
    expect(player.playlist.loadableTracks().size).toBe(TRACKS.length);
  });

  it('handles an empty playlist without a current track', () => {
    const player = new Gapless5({ ...INIT_OPTIONS, loadLimit: 3 });
    expect(player.totalTracks()).toBe(0);
    expect(player.playlist.loadableTracks()).toStrictEqual(new Set());
    expect(() => player.playlist.updateLoading()).not.toThrow();

    // adding the first track populates the window again
    player.addTrack(TRACKS[0]);
    expect(loadableIndices(player)).toStrictEqual([ 0 ]);
    expect(loadedPaths(player)).toStrictEqual([ TRACKS[0] ]);
  });
});
