# -----------------------------------------------------------------------------
# End-to-end acceptance tests on the single chain
# (prefetch cache -> playback state -> export chapter registration).
#
# The real HotVisualizer methods are reused (imported as unbound functions and
# bound to a minimal host object), so the tested logic is production code, not a
# copy. pygame.mixer is faked; ffmpeg is faked; all audio is generated locally.
# -----------------------------------------------------------------------------
import types

from conftest import wait_until


MODE_COUNT = 9
PALETTE_COUNT = 5


class _StubUI:
    show_settings = False
    show_device_menu = False


class _StubScreen:
    def __init__(self, size=(64, 48)):
        self._size = size

    def get_size(self):
        return self._size


class ChapterHost:
    """Binds the real HotVisualizer chapter/export methods."""

    def __init__(self, fp, ex):
        import main as visualizer_module
        self.file_processor = fp
        self.export_manager = ex
        self.ui = _StubUI()
        self.screen = _StubScreen()
        self.audio_mode = "file"
        self.auto_chapter = True
        self._seen_index = -1
        self._seen_serial = 0
        self.mode = 0
        self.color_palette_index = 0
        self.mode_names = list(range(MODE_COUNT))
        self.palettes = list(range(PALETTE_COUNT))
        self.notifications = []
        # bind the production implementations
        self._handle_track_chapters = types.MethodType(
            visualizer_module.HotVisualizer._handle_track_chapters, self)
        self.start_export = types.MethodType(
            visualizer_module.HotVisualizer.start_export, self)
        self.stop_export = types.MethodType(
            visualizer_module.HotVisualizer.stop_export, self)

    def notify(self, text, seconds=5):
        self.notifications.append(text)


def _wait_analyzed(fp, timeout=20.0):
    assert wait_until(lambda: fp.is_analyzed and not fp.loading, timeout)


def _pump(host, fp, times=3):
    """Simulate main-loop frames (chapter handling + auto-advance + the video
    frame grab the real main loop performs via grab_export_frame)."""
    ex = host.export_manager
    w, h = host.screen.get_size()
    frame = bytes(w * h * 3)
    for _ in range(times):
        fp.update()
        host._handle_track_chapters()
        if ex.is_recording:
            due = ex.frames_due(fp.get_position())
            if due > 0:
                ex.write(frame, due)
            else:
                ex.frames += 0  # keep at least one frame on record
    if ex.is_recording and ex.frames == 0:
        ex.write(frame, 1)


# --------------------------------------------------------------------------- #
def test_path_skip_while_prefetch_incomplete(make_processor, playlist_three):
    """Path 1: switch songs before pre-analysis finishes -> no duplicate
    analysis on the prefetched track later, and no stale cache pollution."""
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    import threading
    gate = threading.Event()
    original = fp._analyze
    started = threading.Event()

    def gated(path):
        if path == playlist_three[1]:
            started.set()
            assert gate.wait(timeout=20.0)
        return original(path)

    fp._analyze = gated
    fp._invalidate_prefetch()
    fp.index = 0
    fp._start_prefetch()
    assert started.wait(timeout=20.0)

    # skip away while track 2's prefetch is incomplete
    fp._analyze = original
    assert fp.play_index(2)
    _wait_analyzed(fp)
    gate.set()
    assert wait_until(lambda: not fp.prefetch_state()["thread_alive"])

    assert playlist_three[1] not in fp.prefetch_state()["cached_paths"]

    # returning to track 2 analyses it exactly once (cache miss, no re-analysis)
    per_path = {}
    original_analyze = fp._analyze

    def counting_analyze(path):
        per_path[path] = per_path.get(path, 0) + 1
        return original_analyze(path)

    fp._analyze = counting_analyze
    assert fp.play_index(1)
    _wait_analyzed(fp)
    assert wait_until(lambda: not fp.prefetch_state()["thread_alive"])
    assert per_path.get(playlist_three[1], 0) == 1
    assert fp.cache_misses >= 1


def test_path_auto_continuation_during_export(make_processor, playlist_three,
                                              fake_ffmpeg, tmp_path):
    """Path 2: while exporting, tracks continuing automatically at 0:00 each
    register exactly one chapter at the correct concatenation offset."""
    from exporter import ExportManager
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    ex = ExportManager(out_dir=str(tmp_path), fps=30, ffmpeg_path=fake_ffmpeg.path)
    host = ChapterHost(fp, ex)

    host.start_export()
    assert ex.is_recording
    try:
        # export start restarts track 1 at 0:00 -> exactly one chapter
        _wait_analyzed(fp)
        _pump(host, fp, 3)
        serial_1 = fp.track_serial
        assert len(ex._chapters) == 1
        assert ex._chapters[0]["start"] == 0.0
        assert ex._cur_token == serial_1

        # pump again: the same serial must not create another chapter
        _pump(host, fp, 3)
        assert len(ex._chapters) == 1

        # simulate automatic continuation to track 2 (its prefetch is ready)
        assert wait_until(lambda: not fp.prefetch_state()["thread_alive"])
        assert fp.play_index(1)
        _wait_analyzed(fp)
        _pump(host, fp, 3)
        serial_2 = fp.track_serial
        assert serial_2 != serial_1
        assert len(ex._chapters) == 2
        # offset must equal duration of the preceding track
        import librosa
        d0 = librosa.get_duration(path=playlist_three[0])
        assert abs(ex._chapters[1]["start"] - d0) < 0.05
        assert ex._cur_token == serial_2

        # continue into track 3
        assert wait_until(lambda: not fp.prefetch_state()["thread_alive"])
        assert fp.play_index(2)
        _wait_analyzed(fp)
        _pump(host, fp, 3)
        assert len(ex._chapters) == 3
        d1 = librosa.get_duration(path=playlist_three[1])
        assert abs(ex._chapters[2]["start"] - (d0 + d1)) < 0.05
        assert ex._tracks == playlist_three
    finally:
        host.stop_export()
        ex.wait()

    assert ex.last_output is not None


def test_path_restart_when_export_starts(make_processor, playlist_three,
                                         fake_ffmpeg, tmp_path):
    """Path 3: starting an export restarts the current song from 0:00 and that
    restart registers a single chapter, even though the loop observes the new
    serial across several frames."""
    from exporter import ExportManager
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)
    serial_before = fp.track_serial

    ex = ExportManager(out_dir=str(tmp_path), fps=30, ffmpeg_path=fake_ffmpeg.path)
    host = ChapterHost(fp, ex)
    host.start_export()                 # restarts track 1 from 0:00
    assert ex.is_recording
    try:
        assert fp.track_serial == serial_before + 1
        _pump(host, fp, 5)                     # many frames observe the same serial
        assert len(ex._chapters) == 1
        assert ex._chapters[0]["start"] == 0.0
        assert ex._cur_token == fp.track_serial
        assert ex._tracks == [playlist_three[0]]
    finally:
        host.stop_export()
        ex.wait()


def test_cache_and_chapters_clean_for_next_export(make_processor, playlist_three,
                                                  fake_ffmpeg, tmp_path):
    """Requirement 3: after stopping an export, both the prefetch cache and the
    chapter slate can be reused cleanly by a second export."""
    from exporter import ExportManager
    fp = make_processor()
    fp.set_playlist(playlist_three)
    _wait_analyzed(fp)

    ex = ExportManager(out_dir=str(tmp_path), fps=30, ffmpeg_path=fake_ffmpeg.path)
    host = ChapterHost(fp, ex)

    host.start_export()
    _wait_analyzed(fp)
    _pump(host, fp, 2)
    assert len(ex._chapters) == 1
    host.stop_export()
    assert wait_until(lambda: not ex.is_finalizing)

    # prefetch pipeline is still coherent for the active playlist
    state = fp.prefetch_state()
    assert len(state["cached_paths"]) <= 1
    assert all(p in playlist_three for p in state["cached_paths"])

    # second export starts with a blank chapter slate and works again
    assert ex.start(64, 48)
    try:
        assert ex._chapters == [] and ex._tracks == []
        assert ex._offset == 0.0 and ex._cur_token is None
        host._seen_serial = fp.track_serial - 1   # force re-observation of restart
        fp.restart_track()
        _pump(host, fp, 4)
        assert len(ex._chapters) == 1
        assert ex._chapters[0]["start"] == 0.0
    finally:
        host.stop_export()
        ex.wait()
    assert ex.last_output is not None
