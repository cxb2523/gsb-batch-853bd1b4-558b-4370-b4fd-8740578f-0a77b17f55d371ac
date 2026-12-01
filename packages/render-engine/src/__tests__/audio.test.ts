import { describe, expect, it } from "vitest";
import type {
  AudioContent,
  Clip,
  MediaAsset,
  ProjectDocument,
  Track,
  VideoContent,
} from "@cutaway/types";
import { staticValue } from "@cutaway/types";
import { createClip, createProject, createTrack } from "@cutaway/utils";
import { resolveAudioTimeline, type ResolvedAudioClip } from "../audio";

/** Looks up a resolved clip by id, failing the test with a clear message if absent. */
function indexById(clips: readonly ResolvedAudioClip[]): (id: string) => ResolvedAudioClip {
  const map = new Map(clips.map((clip) => [clip.clipId, clip]));
  return (id) => {
    const clip = map.get(id);
    if (!clip) throw new Error(`no resolved audio clip with id ${id}`);
    return clip;
  };
}

function audioContent(over: Partial<AudioContent> = {}): AudioContent {
  return {
    kind: "audio",
    mediaId: "a1",
    sourceInFrame: 0,
    speed: 1,
    volume: staticValue(1),
    muted: false,
    fadeInFrames: 0,
    fadeOutFrames: 0,
    ...over,
  };
}

function videoContent(over: Partial<VideoContent> = {}): VideoContent {
  return {
    kind: "video",
    mediaId: "v1",
    sourceInFrame: 0,
    speed: 1,
    volume: staticValue(1),
    muted: false,
    ...over,
  };
}

/** A minimal MediaAsset carrying only the audio-relevant metadata the resolver reads. */
function media(id: string, hasAudio: boolean): MediaAsset {
  return {
    id,
    metadata: { hasAudio },
  } as unknown as MediaAsset;
}

function projectWith(
  tracks: Track[],
  clips: Clip[],
  mediaAssets: MediaAsset[] = [],
): ProjectDocument {
  const base = createProject(); // 30 fps default
  return {
    ...base,
    entities: {
      ...base.entities,
      tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
      clips: Object.fromEntries(clips.map((c) => [c.id, c])),
      media: Object.fromEntries(mediaAssets.map((m) => [m.id, m])),
    },
    trackOrder: tracks.map((t) => t.id),
  };
}

const audioTrack = (over: Partial<Track> = {}): Track => ({
  ...createTrack({ id: "at", kind: "audio", index: 0 }),
  ...over,
});

const videoTrack = (over: Partial<Track> = {}): Track => ({
  ...createTrack({ id: "vt", kind: "video", index: 0 }),
  ...over,
});

describe("resolveAudioTimeline", () => {
  it("places a clip in output time and reads from its source in-point", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 30, // 1s at 30fps
      durationFrames: 60, // 2s
      content: audioContent({ sourceInFrame: 15 }), // 0.5s into the source
    });

    const [resolved] = resolveAudioTimeline(projectWith([track], [clip]), 0, 300);

    expect(resolved).toMatchObject({
      mediaId: "a1",
      startSeconds: 1,
      durationSeconds: 2,
      sourceInSeconds: 0.5,
      gain: 1,
    });
  });

  it("multiplies clip volume by track volume for gain", () => {
    const track = audioTrack({ volume: 0.5 });
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent({ volume: staticValue(0.6) }),
    });

    expect(resolveAudioTimeline(projectWith([track], [clip]), 0, 300)[0]!.gain).toBeCloseTo(0.3);
  });

  it("clips the head and advances the source when exporting a sub-range", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 120, // 4s
      content: audioContent({ sourceInFrame: 0, speed: 1 }),
    });

    // Export starts at frame 30 (1s) — the first second of the clip is skipped.
    const resolved = resolveAudioTimeline(projectWith([track], [clip]), 30, 90)[0]!;
    expect(resolved.startSeconds).toBe(0); // starts at the export's beginning
    expect(resolved.sourceInSeconds).toBe(1); // 1s already consumed
    expect(resolved.durationSeconds).toBe(2); // frames 30..90 → 2s
  });

  it("advances the source faster than real time when sped up", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 120,
      content: audioContent({ sourceInFrame: 0, speed: 2 }),
    });

    // Skipping 30 output frames at 2× consumes 60 source frames = 2s.
    expect(resolveAudioTimeline(projectWith([track], [clip]), 30, 90)[0]!.sourceInSeconds).toBe(2);
  });

  it("excludes muted clips, muted tracks, and hidden clips", () => {
    const track = audioTrack();
    const base = { trackId: track.id, startFrame: 0, durationFrames: 30 };
    const clips = [
      createClip({ id: "muted-clip", ...base, content: audioContent({ muted: true }) }),
      { ...createClip({ id: "hidden", ...base, content: audioContent() }), hidden: true },
    ];
    expect(resolveAudioTimeline(projectWith([track], clips), 0, 300)).toHaveLength(0);

    const mutedTrack = audioTrack({ muted: true });
    const onMuted = createClip({
      ...base,
      id: "c",
      trackId: mutedTrack.id,
      content: audioContent(),
    });
    expect(resolveAudioTimeline(projectWith([mutedTrack], [onMuted]), 0, 300)).toHaveLength(0);
  });

  it("silences non-soloed tracks when any audio track is soloed", () => {
    const soloed = audioTrack({ id: "solo", index: 0, solo: true });
    const other = audioTrack({ id: "other", index: 1 });
    const base = { startFrame: 0, durationFrames: 30 };
    const clips = [
      createClip({ id: "on-solo", trackId: soloed.id, ...base, content: audioContent() }),
      createClip({ id: "on-other", trackId: other.id, ...base, content: audioContent() }),
    ];

    const resolved = resolveAudioTimeline(projectWith([soloed, other], clips), 0, 300);
    expect(resolved.map((r) => r.clipId)).toEqual(["on-solo"]);
  });

  it("ignores clips entirely outside the export range", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 200,
      durationFrames: 30,
      content: audioContent(),
    });
    expect(resolveAudioTimeline(projectWith([track], [clip]), 0, 100)).toHaveLength(0);
  });

  it("carries fade durations through in seconds", () => {
    const track = audioTrack();
    const clip = createClip({
      id: "c1",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 60,
      content: audioContent({ fadeInFrames: 15, fadeOutFrames: 30 }),
    });
    const resolved = resolveAudioTimeline(projectWith([track], [clip]), 0, 300)[0]!;
    expect(resolved.fadeInSeconds).toBe(0.5);
    expect(resolved.fadeOutSeconds).toBe(1);
  });
});

describe("resolveAudioTimeline — video clips", () => {
  it("includes a video clip's embedded audio when the media has an audio stream", () => {
    const track = videoTrack();
    const clip = createClip({
      id: "v",
      trackId: track.id,
      startFrame: 30,
      durationFrames: 60,
      content: videoContent({ mediaId: "v1", volume: staticValue(0.8) }),
    });

    const [resolved] = resolveAudioTimeline(
      projectWith([track], [clip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved).toMatchObject({
      mediaId: "v1",
      startSeconds: 1,
      durationSeconds: 2,
      gain: 0.8,
    });
  });

  it("excludes a silent video (media without an audio stream)", () => {
    const track = videoTrack();
    const clip = createClip({
      id: "v",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    expect(
      resolveAudioTimeline(projectWith([track], [clip], [media("v1", false)]), 0, 300),
    ).toHaveLength(0);
  });

  it("excludes a video clip whose own audio is muted, or whose track is muted", () => {
    const track = videoTrack();
    const mutedClip = createClip({
      id: "v1c",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1", muted: true }),
    });
    expect(
      resolveAudioTimeline(projectWith([track], [mutedClip], [media("v1", true)]), 0, 300),
    ).toHaveLength(0);

    const mutedTrack = videoTrack({ muted: true });
    const clip = createClip({
      id: "v2c",
      trackId: mutedTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    expect(
      resolveAudioTimeline(projectWith([mutedTrack], [clip], [media("v1", true)]), 0, 300),
    ).toHaveLength(0);
  });

  it("silences video-clip audio when an audio track is soloed", () => {
    const vTrack = videoTrack({ id: "vt", index: 0 });
    const aTrack = audioTrack({ id: "at", index: 1, solo: true });
    const vClip = createClip({
      id: "v",
      trackId: vTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    const aClip = createClip({
      id: "a",
      trackId: aTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent(),
    });

    const resolved = resolveAudioTimeline(
      projectWith([vTrack, aTrack], [vClip, aClip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved.map((r) => r.clipId)).toEqual(["a"]);
  });

  it("mixes audio-track and video-track audio together when both are audible", () => {
    const vTrack = videoTrack({ id: "vt", index: 0 });
    const aTrack = audioTrack({ id: "at", index: 1 });
    const vClip = createClip({
      id: "v",
      trackId: vTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: videoContent({ mediaId: "v1" }),
    });
    const aClip = createClip({
      id: "a",
      trackId: aTrack.id,
      startFrame: 0,
      durationFrames: 30,
      content: audioContent(),
    });

    const resolved = resolveAudioTimeline(
      projectWith([vTrack, aTrack], [vClip, aClip], [media("v1", true)]),
      0,
      300,
    );
    expect(resolved.map((r) => r.clipId).sort()).toEqual(["a", "v"]);
  });
});

describe("resolveAudioTimeline — transition overlaps", () => {
  const fps = 30;
  const cut = 100;
  const windowFrames = 30;

  /** Two adjacent audio clips meeting at an exact cut with a transition. */
  function transitionProject(
    transition: NonNullable<Clip["transitionIn"]>,
    gapFrames = 0,
  ): { track: Track; clips: Clip[] } {
    const track = audioTrack({ id: "at", index: 0 });
    const outgoing = createClip({
      id: "out",
      trackId: track.id,
      startFrame: 0,
      durationFrames: cut,
      content: audioContent({ mediaId: "a-out" }),
    });
    const incoming = {
      ...createClip({
        id: "in",
        trackId: track.id,
        startFrame: cut + gapFrames,
        durationFrames: 100,
        content: audioContent({ mediaId: "a-in" }),
      }),
      transitionIn: transition,
    };
    return { track, clips: [outgoing, incoming] };
  }

  it("ramps outgoing and incoming gains along the crossfade curve in the window", () => {
    const { track, clips } = transitionProject({
      kind: "crossfade",
      durationFrames: windowFrames,
    });
    const byId = indexById(resolveAudioTimeline(projectWith([track], clips), 0, 300));

    // The outgoing clip keeps sounding through its D-frame tail, fading 1 → 0.
    const out = byId("out");
    const inClip = byId("in");
    expect(out.durationSeconds).toBeCloseTo((cut + windowFrames) / fps);
    expect(out.transitionGain).toEqual([
      { timeSeconds: cut / fps, factor: 1 },
      { timeSeconds: (cut + windowFrames / 2) / fps, factor: 0.5 },
      { timeSeconds: (cut + windowFrames) / fps, factor: 0 },
    ]);

    // The incoming clip fades 0 → 1 over the same window and same instants.
    expect(inClip.transitionGain).toEqual([
      { timeSeconds: cut / fps, factor: 0 },
      { timeSeconds: (cut + windowFrames / 2) / fps, factor: 0.5 },
      { timeSeconds: (cut + windowFrames) / fps, factor: 1 },
    ]);
  });

  it("leaves base gain and everything outside the window untouched", () => {
    const { track, clips } = transitionProject({
      kind: "crossfade",
      durationFrames: windowFrames,
    });
    // A third clip far from the cut has no ramp at all.
    const plain = createClip({
      id: "plain",
      trackId: track.id,
      startFrame: 250,
      durationFrames: 30,
      content: audioContent({ mediaId: "a-plain", volume: staticValue(0.7) }),
    });
    const resolved = resolveAudioTimeline(projectWith([track], [...clips, plain]), 0, 300);
    const byId = indexById(resolved);

    // Base gain is still the flat clip × track level; the ramp only modulates it.
    expect(byId("out").gain).toBe(1);
    expect(byId("in").gain).toBe(1);
    expect(byId("plain").gain).toBeCloseTo(0.7);
    expect(byId("plain").transitionGain).toEqual([]);

    // No ramp point exists before the cut; the head of the outgoing clip stays flat.
    expect(byId("out").transitionGain.every((p) => p.timeSeconds >= cut / fps)).toBe(true);
    // And nothing past the window end.
    expect(
      byId("in").transitionGain.every((p) => p.timeSeconds <= (cut + windowFrames) / fps),
    ).toBe(true);
  });

  it("routes a dip transition's gain through silence at the midpoint", () => {
    const { track, clips } = transitionProject({ kind: "dip", durationFrames: windowFrames });
    const byId = indexById(resolveAudioTimeline(projectWith([track], clips), 0, 300));

    // Outgoing: full → silent by the midpoint, held silent to the end.
    expect(byId("out").transitionGain.map((p) => p.factor)).toEqual([1, 0, 0]);
    // Incoming: silent until the midpoint, then up to full.
    expect(byId("in").transitionGain.map((p) => p.factor)).toEqual([0, 0, 1]);
  });

  it("produces no overlap ramp when a gap separates the clips", () => {
    const { track, clips } = transitionProject(
      { kind: "crossfade", durationFrames: windowFrames },
      20,
    );
    const resolved = resolveAudioTimeline(projectWith([track], clips), 0, 300);

    // No window, so no ramps and no extended tails — the cut is effectively hard.
    expect(resolved).toHaveLength(2);
    for (const clip of resolved) {
      expect(clip.transitionGain).toEqual([]);
    }
    const out = resolved.find((r) => r.clipId === "out")!;
    expect(out.durationSeconds).toBeCloseTo(cut / fps);
  });

  it("rebuilds the ramp against output time when the export starts inside the window", () => {
    const { track, clips } = transitionProject({
      kind: "crossfade",
      durationFrames: windowFrames,
    });
    // Export begins at the window midpoint (frame 115).
    const resolved = resolveAudioTimeline(projectWith([track], clips), 115, 300);
    const byId = indexById(resolved);

    // Only the surviving half of each ramp is present, re-based to output time 0.
    expect(byId("out").transitionGain).toEqual([
      { timeSeconds: 0, factor: 0.5 },
      { timeSeconds: windowFrames / 2 / fps, factor: 0 },
    ]);
    expect(byId("in").transitionGain).toEqual([
      { timeSeconds: 0, factor: 0.5 },
      { timeSeconds: windowFrames / 2 / fps, factor: 1 },
    ]);

    // The outgoing tail's source still reads continuously from frame 115.
    expect(byId("out").sourceInSeconds).toBeCloseTo(115 / fps);
    expect(byId("out").durationSeconds).toBeCloseTo(15 / fps);
  });

  it("applies the same ramps to a video clip's embedded audio", () => {
    const track = videoTrack({ id: "vt", index: 0 });
    const outgoing = createClip({
      id: "v-out",
      trackId: track.id,
      startFrame: 0,
      durationFrames: cut,
      content: videoContent({ mediaId: "v1" }),
    });
    const incoming = {
      ...createClip({
        id: "v-in",
        trackId: track.id,
        startFrame: cut,
        durationFrames: 100,
        content: videoContent({ mediaId: "v2" }),
      }),
      transitionIn: { kind: "crossfade" as const, durationFrames: windowFrames },
    };

    const byId = indexById(
      resolveAudioTimeline(
        projectWith([track], [outgoing, incoming], [media("v1", true), media("v2", true)]),
        0,
        300,
      ),
    );

    expect(byId("v-out").transitionGain.map((p) => p.factor)).toEqual([1, 0.5, 0]);
    expect(byId("v-in").transitionGain.map((p) => p.factor)).toEqual([0, 0.5, 1]);
  });

  it("keeps both ramps when a clip is incoming of one cut and outgoing of the next", () => {
    const track = audioTrack({ id: "at", index: 0 });
    // Three 100-frame clips, each cut carrying a 20-frame crossfade.
    const first = createClip({
      id: "first",
      trackId: track.id,
      startFrame: 0,
      durationFrames: 100,
      content: audioContent({ mediaId: "a-1" }),
    });
    const middle = {
      ...createClip({
        id: "middle",
        trackId: track.id,
        startFrame: 100,
        durationFrames: 100,
        content: audioContent({ mediaId: "a-2" }),
      }),
      transitionIn: { kind: "crossfade" as const, durationFrames: 20 },
    };
    const last = {
      ...createClip({
        id: "last",
        trackId: track.id,
        startFrame: 200,
        durationFrames: 100,
        content: audioContent({ mediaId: "a-3" }),
      }),
      transitionIn: { kind: "crossfade" as const, durationFrames: 20 },
    };

    const byId = indexById(
      resolveAudioTimeline(projectWith([track], [first, middle, last]), 0, 400),
    );

    // The middle clip fades in across the first window and out across the
    // second; neither participation may overwrite the other.
    expect(byId("middle").transitionGain).toEqual([
      { timeSeconds: 100 / fps, factor: 0 },
      { timeSeconds: 110 / fps, factor: 0.5 },
      { timeSeconds: 120 / fps, factor: 1 },
      { timeSeconds: 200 / fps, factor: 1 },
      { timeSeconds: 210 / fps, factor: 0.5 },
      { timeSeconds: 220 / fps, factor: 0 },
    ]);
    // Its placement extends through the outgoing tail but does not start early.
    expect(byId("middle").startSeconds).toBeCloseTo(100 / fps);
    expect(byId("middle").durationSeconds).toBeCloseTo(120 / fps);
  });
});
