# Headless test environment: never touch a real sound card / display.
# These must be set BEFORE pygame is imported anywhere.
import os

os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_JOYSTICK_HIDAPI", "0")

import sys
import time

import numpy as np
import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)


# --------------------------------------------------------------------------- #
# Deterministic, sound-card-free replacement for pygame.mixer.music
# --------------------------------------------------------------------------- #
class FakeMusic:
    """Simulates mixer.music with an explicit, test-controlled clock."""

    def __init__(self):
        self.busy = False
        self.started_at = None          # wall-clock time of the latest play()
        self.loaded = None
        self.paused_at = None

    def load(self, path):
        self.loaded = path
        self.busy = False
        self.started_at = None
        self.paused_at = None

    def play(self, loops=0):
        self.busy = True
        self.started_at = time.monotonic()
        self.paused_at = None

    def stop(self):
        self.busy = False
        self.started_at = None
        self.paused_at = None

    def pause(self):
        if self.busy:
            self.paused_at = self.get_pos()
            self.busy = False

    def unpause(self):
        if self.started_at is not None and self.paused_at is not None:
            self.busy = True

    def get_busy(self):
        return self.busy

    def get_pos(self):
        if self.started_at is None:
            return -1
        if self.paused_at is not None and not self.busy:
            return int(self.paused_at * 1000)
        return int((time.monotonic() - self.started_at) * 1000)


class FakeMixer:
    def __init__(self):
        self.music = FakeMusic()

    def init(self, *a, **k):
        pass

    def quit(self):
        pass


@pytest.fixture
def fake_mixer(monkeypatch):
    import pygame
    fake = FakeMixer()
    monkeypatch.setattr(pygame, "mixer", fake, raising=False)
    return fake


# --------------------------------------------------------------------------- #
# Local, short audio files (generated, never downloaded)
# --------------------------------------------------------------------------- #
def _write_tone(path, freq, seconds, sr=22050):
    import soundfile as sf
    t = np.arange(int(sr * seconds)) / sr
    # tiny fade in/out so the waveform is well behaved for the analyser
    env = np.minimum(1.0, np.minimum(t * 20.0, (seconds - t) * 20.0))
    env = np.clip(env, 0.0, 1.0)
    audio = 0.25 * env * np.sin(2 * np.pi * freq * t)
    sf.write(path, audio.astype(np.float32), sr)
    return path


@pytest.fixture
def audio_factory(tmp_path):
    def make(name, freq=440.0, seconds=0.6):
        path = tmp_path / name
        _write_tone(str(path), freq, seconds)
        return str(path)
    return make


@pytest.fixture
def playlist_three(audio_factory):
    return [
        audio_factory("track1.wav", 330.0),
        audio_factory("track2.wav", 440.0),
        audio_factory("track3.wav", 550.0),
    ]


# --------------------------------------------------------------------------- #
# Waiting helper for background threads (bounded, no sleep-poll overrun)
# --------------------------------------------------------------------------- #
def wait_until(predicate, timeout=15.0, interval=0.02):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


@pytest.fixture
def make_processor(fake_mixer):
    from fileprocessor import FileProcessor
    created = []

    def _make():
        fp = FileProcessor()
        created.append(fp)
        return fp

    yield _make

    # give any still-finishing prefetch workers a bounded chance to retire,
    # then detach; daemon threads never outlive the test process
    for fp in created:
        wait_until(lambda: not fp.prefetch_state()["thread_alive"], timeout=10.0)


# --------------------------------------------------------------------------- #
# Fake ffmpeg: drains stdin, returns success, records its argv.
# A real ffmpeg binary is neither required nor allowed for these tests.
# --------------------------------------------------------------------------- #
class FakeFFmpeg:
    def __init__(self, base):
        self.base = base
        self.script = os.path.join(base, "fake_ffmpeg.py")
        self.launcher = os.path.join(base, "ffmpeg.bat")
        with open(self.script, "w", encoding="utf-8") as f:
            f.write(
                "import sys\n"
                "# drain any piped raw video so the writer never blocks\n"
                "if sys.stdin is not None:\n"
                "    while True:\n"
                "        chunk = sys.stdin.buffer.read(65536)\n"
                "        if not chunk:\n"
                "            break\n"
                "sys.exit(0)\n"
            )
        with open(self.launcher, "w", encoding="utf-8") as f:
            f.write(f'@"{sys.executable}" "{self.script}" %*\n')

    @property
    def path(self):
        return self.launcher


@pytest.fixture
def fake_ffmpeg(tmp_path):
    return FakeFFmpeg(str(tmp_path))
