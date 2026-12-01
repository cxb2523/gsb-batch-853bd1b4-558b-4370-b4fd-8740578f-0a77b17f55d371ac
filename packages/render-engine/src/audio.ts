/**
 * Resolving the project's audio into a flat, mixable timeline.
 *
 * The realtime preview plays audio a frame at a time; export needs the whole
 * thing laid out at once to render offline. This module turns every audible clip
 * — audio-track clips *and* video clips that carry an audio stream — into
 * placements: where each starts in the output, where it reads from its source,
 * how long, how loud. It is the single source of truth for audibility, consumed
 * by both the export mixer and the preview's scheduler, so what you hear while
 * editing is exactly what lands in the file. Pure and DOM-free; the actual Web
 * Audio mixing lives in the adapters.
 */

import type { Animatable, Clip, Frame, ProjectDocument, Unit } from "@cutaway/types";
import { evaluate } from "@cutaway/animation-engine";
import {
  collectTransitionWindows,
  incomingTransitionFactor,
  outgoingTransitionFactor,
  type TransitionWindow,
} from "./transitions";

/** The audio-bearing fields shared by audio clips and video clips. */
interface ClipAudio {
  mediaId: string;
  sourceInFrame: number;
  speed: number;
  volume: Animatable<Unit>;
  muted: boolean;
  fadeInFrames: number;
  fadeOutFrames: number;
}

/** The audio source of a clip, or null for clips that carry no audio. */
function clipAudioOf(clip: Clip): ClipAudio | null {
  if (clip.content.kind === "audio") {
    const c = clip.content;
    return {
      mediaId: c.mediaId,
      sourceInFrame: c.sourceInFrame,
      speed: c.speed,
      volume: c.volume,
      muted: c.muted,
      fadeInFrames: c.fadeInFrames,
      fadeOutFrames: c.fadeOutFrames,
    };
  }
  if (clip.content.kind === "video") {
    const c = clip.content;
    // A video clip's embedded audio has no fade controls of its own yet.
    return {
      mediaId: c.mediaId,
      sourceInFrame: c.sourceInFrame,
      speed: c.speed,
      volume: c.volume,
      muted: c.muted,
      fadeInFrames: 0,
      fadeOutFrames: 0,
    };
  }
  return null;
}

/**
 * One point of a transition gain ramp, in output-relative seconds.
 *
 * `factor` multiplies the clip's base gain (clip volume × track volume) at
 * `time`. The mixer draws straight lines between points, which reproduces the
 * picture transition's curve exactly — linear for `crossfade`, a through-black
 * V for `dip`.
 */
export interface TransitionGainPoint {
  timeSeconds: number;
  factor: number;
}

/** One audio clip placed on the output timeline, ready to schedule for mixing. */
export interface ResolvedAudioClip {
  clipId: string;
  mediaId: string;
  /** Start time in the *output* (seconds from the export's first frame, ≥ 0). */
  startSeconds: number;
  /** Offset into the source media to begin reading, in seconds. */
  sourceInSeconds: number;
  /** Output duration in seconds (already clipped to the export range). */
  durationSeconds: number;
  /** Playback rate; 2 = double speed. */
  speed: number;
  /** Linear gain — clip volume × track volume, evaluated at the clip's start. */
  gain: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /**
   * Gain ramp across a transition overlap window, empty outside one. Only the
   * window portion intersecting this clip's output placement is present; gain
   * stays flat at {@link gain} everywhere else.
   */
  transitionGain: TransitionGainPoint[];
}

/**
 * Resolves all audible audio clips overlapping `[startFrame, endFrame)` into
 * output-relative placements. Frames outside the range are clipped, and a clip
 * that starts before the range has its source in-point advanced accordingly, so
 * exporting a sub-range stays sample-accurate.
 */
export function resolveAudioTimeline(
  project: ProjectDocument,
  startFrame: Frame,
  endFrame: Frame,
): ResolvedAudioClip[] {
  const { entities, settings } = project;
  const fps = settings.frameRate;

  const hasSoloedAudio = Object.values(entities.tracks).some(
    (track) => track.kind === "audio" && track.solo,
  );

  const resolved: ResolvedAudioClip[] = [];

  // The same overlap windows the picture resolver uses. A clip can sit on the
  // incoming side of one window (its own transitionIn) and the outgoing side of
  // another (the next clip's tail), so each side is recorded separately.
  const windows = collectTransitionWindows(project);
  const participationsOf = new Map<
    Clip,
    { windowFrame: TransitionWindow; side: "incoming" | "outgoing" }[]
  >();
  const addParticipation = (
    clip: Clip,
    entry: { windowFrame: TransitionWindow; side: "incoming" | "outgoing" },
  ): void => {
    const existing = participationsOf.get(clip);
    if (existing) existing.push(entry);
    else participationsOf.set(clip, [entry]);
  };
  for (const windowFrame of windows) {
    addParticipation(windowFrame.incoming, { windowFrame, side: "incoming" });
    addParticipation(windowFrame.outgoing, { windowFrame, side: "outgoing" });
  }

  for (const clip of Object.values(entities.clips)) {
    const audio = clipAudioOf(clip);
    if (!audio) continue;
    if (clip.hidden || audio.muted) continue;

    const track = entities.tracks[clip.trackId];
    if (!track) continue;

    if (clip.content.kind === "audio") {
      // Audio tracks honour solo/mute among themselves.
      if (hasSoloedAudio ? !track.solo : track.muted) continue;
    } else {
      // A video clip lends its embedded audio only when the media actually has
      // an audio stream, its track is not muted, and no audio track is soloed
      // (a solo means "isolate that audio").
      if (hasSoloedAudio || track.muted) continue;
      if (!entities.media[audio.mediaId]?.metadata.hasAudio) continue;
    }

    const clipStart = clip.startFrame;
    const clipEnd = clip.startFrame + clip.durationFrames;
    const participations = participationsOf.get(clip) ?? [];

    // An outgoing clip keeps sounding through its transition tail, the same
    // frames its picture keeps fading out past its own end. A clip can have at
    // most one outgoing participation (its own end), so the first match is it.
    const outgoing = participations.find((entry) => entry.side === "outgoing");
    const audibleEnd = outgoing ? clipEnd + outgoing.windowFrame.durationFrames : clipEnd;

    // Intersect the clip (tail included) with the export range.
    const from = Math.max(clipStart, startFrame);
    const to = Math.min(audibleEnd, endFrame);
    if (to <= from) continue;

    // Frames of the clip skipped because the export starts mid-clip; the source
    // must advance by that much (scaled by speed, as it consumes source faster).
    const headFrames = from - clipStart;
    const sourceInSeconds = (audio.sourceInFrame + headFrames * audio.speed) / fps;

    resolved.push({
      clipId: clip.id,
      mediaId: audio.mediaId,
      startSeconds: (from - startFrame) / fps,
      sourceInSeconds,
      durationSeconds: (to - from) / fps,
      speed: audio.speed,
      gain: evaluate(audio.volume, from) * track.volume,
      fadeInSeconds: audio.fadeInFrames / fps,
      fadeOutSeconds: audio.fadeOutFrames / fps,
      transitionGain: transitionGainPoints(participations, from, to, startFrame, fps),
    });
  }

  // Deterministic order (by start, then id) so a mix is reproducible.
  resolved.sort((a, b) => a.startSeconds - b.startSeconds || a.clipId.localeCompare(b.clipId));
  return resolved;
}

/**
 * Builds the transition gain ramps for one clip over the parts of the overlap
 * windows that survive export clipping. Returns an empty list when the clip is
 * not part of any transition or every window falls outside the export.
 *
 * The factors come straight from the shared transition curve, so audio ramps in
 * lockstep with the picture: `crossfade` is linear, `dip` passes through silence
 * at the midpoint (the audible analogue of the frame of black). A clip can
 * carry a ramp at its head (incoming side) and another at its tail (outgoing
 * side); their points are merged in output-time order.
 */
function transitionGainPoints(
  participations: { windowFrame: TransitionWindow; side: "incoming" | "outgoing" }[],
  from: Frame,
  to: Frame,
  exportStart: Frame,
  fps: number,
): TransitionGainPoint[] {
  const points: TransitionGainPoint[] = [];

  for (const { windowFrame, side } of participations) {
    const cut = windowFrame.cutFrame;
    const end = cut + windowFrame.durationFrames;
    const factorAt = (frame: Frame): number =>
      side === "incoming"
        ? incomingTransitionFactor(windowFrame, frame)
        : outgoingTransitionFactor(windowFrame, frame);

    // Each side's ramp spans the full window; on the clip's own placement that
    // is its head (incoming) or the tail past its end (outgoing).
    const lo = Math.max(cut, from);
    const hi = Math.min(end, to);
    if (hi <= lo) continue;

    // Cut, midpoint and end define the piecewise-linear curve; keep only the
    // points inside the exported portion, adding clipped boundary points so the
    // ramp's level at the export edge is exact rather than inferred by the mixer.
    const anchors = [cut, cut + windowFrame.durationFrames / 2, end];
    const frames = anchors.filter((anchor) => anchor >= lo && anchor <= hi);
    if (!frames.includes(lo)) frames.unshift(lo);
    if (!frames.includes(hi)) frames.push(hi);
    frames.sort((a, b) => a - b);

    for (const frame of frames) {
      points.push({ timeSeconds: (frame - exportStart) / fps, factor: factorAt(frame) });
    }
  }

  points.sort((a, b) => a.timeSeconds - b.timeSeconds);
  return points;
}
