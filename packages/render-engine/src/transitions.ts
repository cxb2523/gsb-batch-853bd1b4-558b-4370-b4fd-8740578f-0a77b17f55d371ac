/**
 * The single transition time rule, shared by picture, captions and audio.
 *
 * A transition belongs to the *incoming* clip (`Clip.transitionIn`). When two
 * clips meet at an exact cut — the outgoing clip's end frame is the incoming
 * clip's start frame — the incoming clip's first D frames and the outgoing
 * clip's D-frame tail past its own end form one **overlap window** during which
 * both are present:
 *
 * - `crossfade` dissolves them linearly into each other.
 * - `dip` routes both through black — the outgoing reaches black at the midpoint,
 *   the incoming leaves black there — so nothing double-exposes.
 *
 * Everything on the timeline (visual opacity, which captions stay on screen,
 * audio gain ramps) derives its timing and curve from the helpers in this
 * module. No other layer may re-derive the window or the curve, or the three
 * would drift apart and lips, words and sound would disagree across the cut.
 *
 * Pure and DOM-free.
 */

import type { Clip, Frame, ProjectDocument } from "@cutaway/types";

/**
 * The fields that define the overlap's timing and curve. {@link TransitionWindow}
 * adds the two clips that bound it; the factor functions only need the curve.
 */
export interface TransitionCurve {
  cutFrame: Frame;
  durationFrames: number;
  kind: "crossfade" | "dip";
}

/**
 * One overlap window across a cut.
 *
 * The window spans `[cutFrame, cutFrame + durationFrames)` in timeline frames.
 * `outgoing` ends at `cutFrame`; `incoming` starts there.
 */
export interface TransitionWindow extends TransitionCurve {
  outgoing: Clip;
  incoming: Clip;
}

/** True when `next` transitions in over an exact cut after `clip`. */
export function isTransitionCut(clip: Clip, next: Clip | undefined): next is Clip {
  if (!next || !next.transitionIn || next.transitionIn.durationFrames <= 0) return false;
  // Only an exact cut crossfades; a gap (or an overlap) between the clips does
  // not, so the outgoing clip never renders past a hole in the timeline.
  return next.startFrame === clip.startFrame + clip.durationFrames;
}

/**
 * Builds the overlap window for the cut between `clip` and `next`, or null when
 * they do not meet under a transition. The same predicate drives picture,
 * captions and audio.
 */
export function transitionWindowBetween(
  clip: Clip,
  next: Clip | undefined,
): TransitionWindow | null {
  if (!isTransitionCut(clip, next)) return null;
  const transition = next.transitionIn!;
  return {
    outgoing: clip,
    incoming: next,
    cutFrame: next.startFrame,
    durationFrames: transition.durationFrames,
    kind: transition.kind,
  };
}

/** Position within the window, 0 at the cut and 1 just past its last frame. */
function windowProgress(frame: Frame, curve: TransitionCurve): number {
  return (frame - curve.cutFrame) / curve.durationFrames;
}

/**
 * The outgoing side's multiplier at `frame`: 1 at the cut, ramping down over
 * the window. Under a `dip` it reaches black at the midpoint and stays there.
 */
export function outgoingTransitionFactor(curve: TransitionCurve, frame: Frame): number {
  const t = windowProgress(frame, curve);
  return curve.kind === "dip" ? Math.max(0, 1 - t * 2) : 1 - t;
}

/**
 * The incoming side's multiplier at `frame`: ramping up over the window. Under
 * a `dip` it stays black until the midpoint, then rises to full.
 */
export function incomingTransitionFactor(curve: TransitionCurve, frame: Frame): number {
  const t = windowProgress(frame, curve);
  return curve.kind === "dip" ? Math.max(0, t * 2 - 1) : t;
}

/** The clips of each track in start-frame order, the order cuts are read in. */
function clipsByTrack(project: ProjectDocument): Clip[][] {
  return project.trackOrder.map((trackId) =>
    Object.values(project.entities.clips)
      .filter((clip) => clip.trackId === trackId)
      .sort((a, b) => a.startFrame - b.startFrame),
  );
}

/**
 * Finds every transition overlap window in the project, one per exact cut that
 * carries a `transitionIn`. Caption and audio resolution walk these so they use
 * the exact same windows the picture resolver does.
 */
export function collectTransitionWindows(project: ProjectDocument): TransitionWindow[] {
  const windows: TransitionWindow[] = [];
  for (const trackClips of clipsByTrack(project)) {
    for (let i = 0; i < trackClips.length - 1; i += 1) {
      const windowFrame = transitionWindowBetween(trackClips[i]!, trackClips[i + 1]);
      if (windowFrame) windows.push(windowFrame);
    }
  }
  return windows;
}

/** The overlap window covering `frame`, if any. */
export function transitionWindowAtFrame(
  project: ProjectDocument,
  frame: Frame,
): TransitionWindow | null {
  for (const windowFrame of collectTransitionWindows(project)) {
    if (
      frame >= windowFrame.cutFrame &&
      frame < windowFrame.cutFrame + windowFrame.durationFrames
    ) {
      return windowFrame;
    }
  }
  return null;
}
