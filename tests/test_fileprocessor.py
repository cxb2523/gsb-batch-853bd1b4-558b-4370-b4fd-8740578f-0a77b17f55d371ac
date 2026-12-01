# -----------------------------------------------------------------------------
# Acceptance tests for the pre-analysis cache (requirement 1):
#   * prefetch only ever caches the immediate next track
#   * a cache hit on track switch must NOT re-run the analyser
#   * after a new playlist / manual skip invalidates the cache, results of the
#     old background thread must never be written back
# All audio is generated locally; pygame.mixer is faked (no real sound card).
# -----------------------------------------------------------------------------
import threading

from conftest import wait_until


def _wait_analyzed(fp, timeout=20.0):
    assert wait_until(lambda: fp.is_analyzed and not fp.loading, timeout), \
        "track never finished analysing"


def _wait_prefetch_idle(fp, timeout=20.0):
    assert wait_until(lambda: not fp.prefetch_state()["thread_alive"], timeout), \
        "prefetch worker did not finish"


def _wait_cached(fp, path, timeout=20.0):
    """Wait until `path` is the resident cache entry (prefetch fully landed)."""
    assert wait_until(
        lambda: path in fp.prefetch_state()["cached_paths"], timeout), \
        f"{path} never entered the prefetch cache"


def _count_analyses(fp):
    return fp.prefetch_state()["analysis_count"]


def _per_path_counter(fp):
    """Wrap the analyser and return a dict path -> number of real analyses."""
    counts = {}
    original = fp._analyze

    def counting(path):
        counts[path] = counts.get(path, 0) + 1
        return original(path)

    fp._analyze = counting
    return counts


# --------------------------------------------------------------------------- #
def test_prefetch_only_caches_the_next_track(make_processor, playlist_three):
    fp = make_processor()
    assert fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    state = fp.prefetch_state()
    assert state["cached_paths"] == [playlist_three[1]] or \
        state["prefetch_path"] == playlist_three[1]
    # never more than one cached entry
    assert len(state["cached_paths"]) <= 1


def test_cache_hit_on_next_track_runs_analyser_only_once(make_processor, playlist_three):
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)                 # track 1 analysed
    _wait_prefetch_idle(fp)            # track 2 finished prefetching
    analyses_after_prefetch = _count_analyses(fp)
    assert fp.prefetch_state()["cached_paths"] == [playlist_three[1]]

    # natural/auto continuation into the prefetched track
    assert fp.play_index(1)
    _wait_analyzed(fp)

    state = fp.prefetch_state()
    assert state["cache_hits"] == 1       # switch into prefetched track 2
    assert state["cache_misses"] == 1     # only the initial track-1 load missed
    assert _count_analyses(fp) == analyses_after_prefetch  # no duplicate analysis
    assert fp.file_path == playlist_three[1]
    # the successor of track 2 is now the single cached/live prefetch target
    assert state["cached_paths"] == [playlist_three[2]] or \
        state["prefetch_path"] == playlist_three[2]
    assert len(state["cached_paths"]) <= 1


def test_switch_during_inflight_prefetch_then_back_uses_result_once(make_processor,
                                                                    playlist_three):
    """Skip while the prefetch is still running, then return to the prefetched
    track: the in-flight analysis is joined/reused, never duplicated."""
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    # block the prefetch analysis of track 2 until we have switched away
    gate = threading.Event()
    original = fp._analyze
    blocked = {"n": 0}

    def gated_analyze(path):
        if path == playlist_three[1]:
            blocked["n"] += 1
            assert gate.wait(timeout=20.0), "gate never released"
        return original(path)

    fp._analyze = gated_analyze

    # re-arm the prefetch worker with the gated analyser by forcing a restart
    # of the pipeline through a fresh playlist load of track 1
    fp._invalidate_prefetch()
    fp.index = 0
    fp._start_prefetch()
    assert wait_until(lambda: blocked["n"] == 1)

    # prefetch for track 2 is in flight -> manual switch to track 3 invalidates it
    fp._analyze = original  # track 3 analyses normally
    assert fp.play_index(2)
    _wait_analyzed(fp)
    gen_after_skip = fp.prefetch_state()["generation"]

    # release the stale worker; it must not write track 2 into the cache
    gate.set()
    _wait_prefetch_idle(fp)
    state = fp.prefetch_state()
    assert playlist_three[1] not in state["cached_paths"]
    assert state["generation"] == gen_after_skip

    # now go to track 2: it was never cached, so exactly one fresh analysis
    counts = _per_path_counter(fp)
    assert fp.play_index(1)
    _wait_analyzed(fp)
    _wait_prefetch_idle(fp)
    assert fp.prefetch_state()["cache_misses"] >= 1
    assert counts.get(playlist_three[1], 0) == 1   # analysed exactly once
    assert fp.file_path == playlist_three[1]


def test_new_playlist_invalidates_old_prefetch_thread(make_processor, playlist_three,
                                                      audio_factory):
    """A worker from playlist A must not pollute playlist B's cache."""
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    # make the prefetch for track 2 slow and observable
    gate = threading.Event()
    original = fp._analyze
    stale_started = threading.Event()

    def gated_analyze(path):
        if path == playlist_three[1]:
            stale_started.set()
            assert gate.wait(timeout=20.0)
        return original(path)

    fp._analyze = gated_analyze
    fp._invalidate_prefetch()
    fp.index = 0
    fp._start_prefetch()
    assert stale_started.wait(timeout=20.0)

    # replace the playlist while the stale worker is mid-analysis
    other = [audio_factory("other1.wav", 220.0), audio_factory("other2.wav", 660.0)]
    fp._analyze = original
    assert fp.set_playlist(other)
    new_generation = fp.prefetch_state()["generation"]
    _wait_analyzed(fp)

    gate.set()                       # let the stale worker finish
    _wait_prefetch_idle(fp)

    state = fp.prefetch_state()
    assert state["generation"] == new_generation
    assert playlist_three[1] not in state["cached_paths"]
    assert all(p in other for p in state["cached_paths"])
    assert fp.file_path == other[0]


def test_stale_worker_never_writes_back_after_invalidation(make_processor,
                                                           playlist_three,
                                                           audio_factory):
    """The core write-back guarantee: once invalidated, a still-running worker
    must never put its result into the cache, even with no later prefetch that
    could overwrite the pollution (replacement playlist has no successor)."""
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    gate = threading.Event()
    original = fp._analyze
    stale_started = threading.Event()

    def gated_analyze(path):
        if path == playlist_three[1]:
            stale_started.set()
            assert gate.wait(timeout=20.0)
        return original(path)

    fp._analyze = gated_analyze
    fp._invalidate_prefetch()
    fp.index = 0
    fp._start_prefetch()
    assert stale_started.wait(timeout=20.0)

    # single-track playlist: after activation there is no next track, so no
    # prefetch can ever overwrite whatever the stale worker might write
    solo = [audio_factory("solo.wav", 770.0)]
    fp._analyze = original
    assert fp.set_playlist(solo)
    _wait_analyzed(fp)
    assert fp.prefetch_state()["cached_paths"] == []

    gate.set()
    _wait_prefetch_idle(fp)

    # the stale result must not have landed, and no successor prefetch exists
    state = fp.prefetch_state()
    assert playlist_three[1] not in state["cached_paths"]
    assert state["cached_paths"] == []
    assert state["prefetch_path"] is None


def test_manual_skip_invalidates_cache_and_old_worker(make_processor, playlist_three):
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)
    _wait_prefetch_idle(fp)
    assert fp.prefetch_state()["cached_paths"] == [playlist_three[1]]
    old_generation = fp.prefetch_state()["generation"]

    # manual skip straight to track 3 (not the cached successor)
    assert fp.play_index(2)
    _wait_analyzed(fp)
    _wait_prefetch_idle(fp)

    state = fp.prefetch_state()
    assert state["generation"] == old_generation + 1
    assert playlist_three[1] not in state["cached_paths"]
    assert state["cache_misses"] >= 1
    assert fp.file_path == playlist_three[2]


def test_full_playlist_auto_advance_cache_statistics(make_processor, playlist_three):
    """Walk the whole playlist: first track is a miss, every later track a hit
    (the test waits until each successor is genuinely cached before switching)."""
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    for i in (1, 2):
        _wait_cached(fp, playlist_three[i])     # successor fully pre-analysed
        assert fp.play_index(i)
        _wait_analyzed(fp)
    _wait_prefetch_idle(fp)

    state = fp.prefetch_state()
    assert state["cache_hits"] == 2            # both successor switches
    assert state["cache_misses"] == 1          # only the initial track-1 load
    # analyses: track 1 (initial) + prefetch of 2 + prefetch of 3 == 3, one per song
    assert state["analysis_count"] == 3
