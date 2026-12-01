# -----------------------------------------------------------------------------
# Acceptance tests for chapter registration during export (requirements 2 & 3):
#   * every track started from 0:00 registers exactly ONE chapter, including the
#     restart performed when an export starts and automatic continuation
#   * duplicate notifications of the same restart create neither a duplicate
#     chapter nor a timeline offset
#   * after stopping, chapter/cache state is clean for the next export
# -----------------------------------------------------------------------------
import os

from conftest import wait_until


def _new_exporter(fake_ffmpeg, tmp_path):
    from exporter import ExportManager
    return ExportManager(out_dir=str(tmp_path), fps=30, ffmpeg_path=fake_ffmpeg.path)


def test_begin_track_is_idempotent_per_token(fake_ffmpeg, tmp_path):
    ex = _new_exporter(fake_ffmpeg, tmp_path)
    assert ex.start(64, 48)
    try:
        ex.begin_track("a.wav", 10.0, "A", token=1)
        # same restart observed several times (duplicate frame/serial triggers)
        for _ in range(5):
            ex.begin_track("a.wav", 10.0, "A", token=1)

        assert len(ex._chapters) == 1
        assert ex._chapters[0]["start"] == 0.0
        assert ex._offset == 0.0

        # a genuinely new track (new serial) adds one chapter at the right offset
        ex.begin_track("b.wav", 7.5, "B", token=2)
        ex.begin_track("b.wav", 7.5, "B", token=2)   # duplicate again
        assert len(ex._chapters) == 2
        assert ex._chapters[1]["start"] == 10.0
        assert ex._offset == 10.0

        ex.begin_track("c.wav", 2.0, "C", token=3)
        assert [c["title"] for c in ex._chapters] == ["A", "B", "C"]
        assert [c["start"] for c in ex._chapters] == [0.0, 10.0, 17.5]
        assert ex._tracks == ["a.wav", "b.wav", "c.wav"]
    finally:
        ex.stop()
        ex.wait()


def test_chapter_starts_follow_audio_concatenation(fake_ffmpeg, tmp_path):
    """Chapter offsets must equal the summed durations of preceding songs,
    which is exactly how _mux concatenates the audio files."""
    ex = _new_exporter(fake_ffmpeg, tmp_path)
    ex.start(32, 32)
    try:
        durations = [1.0, 0.8, 1.2]
        token = 0
        for i, d in enumerate(durations):
            token += 1
            ex.begin_track(f"song{i}.wav", d, f"Song {i}", token=token)
        expected = [0.0, 1.0, 1.8]
        assert [c["start"] for c in ex._chapters] == expected
        ex.write(bytes(32 * 32 * 3), 3)
    finally:
        ex.stop(natural_end=True)
        ex.wait()
    assert ex.last_output is not None


def test_export_stop_resets_state_for_clean_reuse(fake_ffmpeg, tmp_path):
    ex = _new_exporter(fake_ffmpeg, tmp_path)
    ex.start(64, 48)
    ex.begin_track("a.wav", 3.0, "A", token=7)
    ex.stop()
    assert wait_until(lambda: not ex.is_finalizing)
    assert not ex.is_recording

    # second export must start from a blank chapter slate
    assert ex.start(64, 48)
    try:
        assert ex._chapters == []
        assert ex._tracks == []
        assert ex._offset == 0.0
        assert ex._cur is None
        assert ex._cur_token is None
        ex.begin_track("z.wav", 2.0, "Z", token=1)
        assert len(ex._chapters) == 1
        assert ex._chapters[0]["start"] == 0.0
    finally:
        ex.stop()
        ex.wait()


def test_chapter_meta_escapes_special_characters(fake_ffmpeg, tmp_path):
    ex = _new_exporter(fake_ffmpeg, tmp_path)
    ex.start(64, 48)
    try:
        ex.begin_track("a.wav", 2.0, "A;B=C", token=1)
        ex.begin_track("b.wav", 3.0, "B", token=2)
        ex.write(bytes(64 * 48 * 3), 3)
        ex._write_meta()
        with open(ex.meta_path, encoding="utf-8") as f:
            text = f.read()
        assert "title=A\\;B\\=C" in text       # ; and = are escaped per FFMETADATA1
        assert "START=0" in text and "START=2000" in text
    finally:
        ex.stop()
        ex.wait()


def test_natural_end_tops_video_to_full_audio_length(fake_ffmpeg, tmp_path):
    ex = _new_exporter(fake_ffmpeg, tmp_path)
    fps = 30
    ex.start(32, 32)
    try:
        ex.begin_track("a.wav", 1.0, "A", token=1)
        ex.write(bytes(32 * 32 * 3), fps // 2)   # only 0.5 s of frames written
        ex.stop(natural_end=True)
    finally:
        ex.wait()
    # natural end tops the video up to the full 1.0 s == 30 frames
    assert ex.frames == fps
    assert ex.last_output is not None
