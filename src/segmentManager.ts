import { HTMLVideoElementWithControlsList } from './types';

/**
 * Manages the logic for switching to and from video segments.
 *
 * Every source switch bumps an internal generation token. Async
 * `loadedmetadata` handlers capture the token at scheduling time and bail out
 * when it is no longer current, so a delayed callback from an abandoned
 * snapshot can never overwrite the state of a newer one.
 */
export class SegmentManager {
  private videoElement: HTMLVideoElementWithControlsList;
  private _mainVideoSrc: string | null = null;
  private _mainVideoCurrentTime: number = 0;
  private generation = 0;
  private destroyed = false;
  private endedHandler?: () => void;
  private segmentChangeCallback?: (
    from: string,
    to: string,
    mainVideoTimestamp?: number,
    isPlaying?: boolean,
  ) => void;

  constructor(videoElement: HTMLVideoElementWithControlsList) {
    this.videoElement = videoElement;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.endedHandler = () => {
      if (this.destroyed) return;
      // Capture the generation of the segment that just ended. Any source
      // switch that happened before this event invalidates the resume below.
      const resumeGeneration = this.generation;
      if (!this._mainVideoSrc) return;

      console.log('Segment ended. Resuming main video:', this._mainVideoSrc);

      const resumeSrc = this._mainVideoSrc;
      const resumeTime = this._mainVideoCurrentTime;
      const segmentSrc = this.videoElement.src;

      this._mainVideoSrc = null;
      this._mainVideoCurrentTime = 0;

      this.videoElement.src = resumeSrc;
      this.segmentChangeCallback?.(segmentSrc, resumeSrc, resumeTime, true);
      this.videoElement.load();
      this.whenMetadataReady(resumeGeneration, () => {
        this.videoElement.currentTime = resumeTime;
        this.videoElement.play().catch((err) => {
          console.error('Error resuming main video:', err);
        });
      });
    };
    this.videoElement.addEventListener('ended', this.endedHandler);
  }

  /**
   * Handles the transition to a new video segment.
   * Saves the current main video state and plays the new segment.
   * @param newSegmentUrl The URL of the new video segment to play.
   */
  public playSegment(newSegmentUrl: string): void {
    if (this.destroyed) return;
    if (!this._mainVideoSrc) {
      this._mainVideoSrc = this.videoElement.src;
      this._mainVideoCurrentTime = this.videoElement.currentTime;
    }

    this.activateSegment(newSegmentUrl, this._mainVideoCurrentTime);
  }

  /**
   * Applies a remotely-issued segment snapshot. The snapshot must carry the
   * main-video URL and timestamp so they can be restored when the segment
   * ends. Only the latest snapshot's restore point is retained: each call
   * replaces the previous one.
   */
  public syncSegment(segmentUrl: string, mainVideoUrl: string, mainVideoTimestamp: number): void {
    if (this.destroyed) return;
    this._mainVideoSrc = mainVideoUrl;
    this._mainVideoCurrentTime = mainVideoTimestamp;
    this.activateSegment(segmentUrl, mainVideoTimestamp);
  }

  public syncMainVideo(videoUrl: string): void {
    if (this.destroyed) return;
    const currentSrc = this.videoElement.src;
    this._mainVideoSrc = null;
    this._mainVideoCurrentTime = 0;
    if (this.sourcesMatch(currentSrc, videoUrl)) return;

    // A new main-video source supersedes any pending segment metadata work.
    this.generation += 1;
    this.videoElement.src = videoUrl;
    this.segmentChangeCallback?.(currentSrc, videoUrl);
    this.videoElement.load();
  }

  private activateSegment(newSegmentUrl: string, mainVideoTimestamp: number): void {
    const currentSrc = this.videoElement.src;
    if (this.sourcesMatch(currentSrc, newSegmentUrl)) return;

    const activeGeneration = this.generation + 1;
    this.generation = activeGeneration;
    this.videoElement.src = newSegmentUrl;
    this.segmentChangeCallback?.(currentSrc, newSegmentUrl, mainVideoTimestamp, true);
    this.videoElement.load();
    this.whenMetadataReady(activeGeneration, () => {
      this.videoElement.play().catch((error) => {
        console.error('Error playing segment video:', error);
      });
      console.log('Playing segment video:', newSegmentUrl);
    });
  }

  /**
   * Runs `callback` on the next `loadedmetadata` event, but only if no newer
   * source switch (or destroy) happened in the meantime.
   */
  private whenMetadataReady(expectedGeneration: number, callback: () => void): void {
    this.videoElement.addEventListener(
      'loadedmetadata',
      () => {
        if (this.destroyed || this.generation !== expectedGeneration) return;
        callback();
      },
      { once: true },
    );
  }

  public onSegmentChange(
    callback: (from: string, to: string, mainVideoTimestamp?: number, isPlaying?: boolean) => void,
  ): void {
    this.segmentChangeCallback = callback;
  }

  /** The main-video URL saved as the resume point for the active segment. */
  public getMainVideoSrc(): string | null {
    return this._mainVideoSrc;
  }

  /** The main-video timestamp saved as the resume point for the active segment. */
  public getMainVideoCurrentTime(): number {
    return this._mainVideoCurrentTime;
  }

  private sourcesMatch(currentSource: string, targetSource: string): boolean {
    if (currentSource === targetSource) return true;
    try {
      return (
        new URL(currentSource, document.baseURI).href ===
        new URL(targetSource, document.baseURI).href
      );
    } catch {
      return false;
    }
  }

  /**
   * Destroys the SegmentManager instance.
   * Removes event listeners and invalidates every pending metadata callback.
   */
  public destroy(): void {
    this.destroyed = true;
    // Invalidating the generation guarantees any `{ once: true }` listener
    // that has not fired yet becomes a no-op.
    this.generation += 1;
    if (this.endedHandler) {
      this.videoElement.removeEventListener('ended', this.endedHandler);
      this.endedHandler = undefined;
    }
    this.segmentChangeCallback = undefined;
  }
}
