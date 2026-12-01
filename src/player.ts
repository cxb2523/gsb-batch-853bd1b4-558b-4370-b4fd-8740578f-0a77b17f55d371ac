import { StateMachine } from './stateMachine';
import { CueHandler } from './cueHandler';
import { InteractionManager } from './interactionManager';
import { Analytics } from './analytics';
import { SegmentManager } from './segmentManager';
import { I18n } from './i18n';

import type {
  PlayerConfig,
  CuePoint,
  AnalyticsEvent,
  PlayerState,
  HTMLVideoElementWithControlsList,
  Translations,
  AnalyticsPayload,
  DecisionAdapter,
  LivePlaybackSync,
  LiveRoomState,
  LiveSyncAdapter,
  LiveSyncClientMessage,
  LiveSyncEvent,
  LiveSyncStatusEvent,
} from './types';
import { InMemoryDecisionAdapter } from './InMemoryDecisionAdapter';
import { LocalStorageDecisionAdapter } from './localStorageDecisionAdapter';
import { FALLBACK_CSS } from './style';
import { SubtitlesManager } from './subtitlesManager';
import { TimelineDebugger } from './timelineDebugger';

/**
 * The main class for the Interactive Video Labs Player.
 * This class orchestrates the video playback, cue handling, interaction management,
 * and analytics tracking.
 */
export class IVLabsPlayer {
  private videoElement: HTMLVideoElementWithControlsList;
  private config: PlayerConfig;
  private stateMachine: StateMachine;
  private cueHandler: CueHandler;
  private interactionManager: InteractionManager;
  private analytics: Analytics;
  private segmentManager: SegmentManager;
  private i18n: I18n;
  private decisionAdapter: DecisionAdapter;
  private liveSyncAdapter?: LiveSyncAdapter;
  private liveSyncRole: 'host' | 'participant';
  private liveSyncDriftToleranceSeconds: number;
  private liveSyncConnected = false;
  private destroyed = false;
  private applyingRemoteSegment = false;
  private suppressNextPlayBroadcast = false;
  private suppressNextPauseBroadcast = false;
  private suppressNextSeekBroadcast = false;
  private suppressPlayBroadcastTimer?: ReturnType<typeof setTimeout>;
  private suppressPauseBroadcastTimer?: ReturnType<typeof setTimeout>;
  private suppressSeekBroadcastTimer?: ReturnType<typeof setTimeout>;
  private expectedRemoteSeek?: { time: number; sequence: number };
  private latestLiveState?: LiveRoomState;
  private latestLiveStateSequence = 0;
  private liveSyncEventListeners = new Set<(event: LiveSyncEvent) => void>();
  private liveSyncStatusListeners = new Set<(event: LiveSyncStatusEvent) => void>();
  private subtitlesManager?: SubtitlesManager;
  private timelineDebugger?: TimelineDebugger;
  private pauseForInteraction = false;

  private videoContainer: HTMLElement;
  private subtitlesElement?: HTMLTrackElement;

  constructor(target: string, config: PlayerConfig) {
    const targetElement = document.getElementById(target);
    if (!targetElement) throw new Error(`Target container with ID "${target}" not found.`);

    this.config = config;
    this.liveSyncAdapter = config.liveSync?.adapter;
    this.liveSyncRole = config.liveSync?.role ?? 'participant';
    this.liveSyncDriftToleranceSeconds = config.liveSync?.driftToleranceSeconds ?? 0.75;
    if (
      !Number.isFinite(this.liveSyncDriftToleranceSeconds) ||
      this.liveSyncDriftToleranceSeconds < 0
    ) {
      throw new RangeError('liveSync.driftToleranceSeconds must be a non-negative number.');
    }

    this.videoContainer = document.createElement('div');
    this.videoContainer.className = 'ivl-player-container';

    this.videoElement = document.createElement('video') as HTMLVideoElementWithControlsList;
    this.videoElement.controls = true;
    this.videoElement.controlsList = 'nodownload';

    if (config.subtitlesUrl) {
      this.subtitlesElement = document.createElement('track');
      this.subtitlesElement.src = config.subtitlesUrl;
      this.subtitlesElement.kind = 'subtitles';
      this.subtitlesElement.default = true;
      this.subtitlesManager = new SubtitlesManager(this.subtitlesElement, config.cues);
      this.videoElement.appendChild(this.subtitlesElement);
      this.subtitlesManager.onLoad((cues) => {
        this.start(cues);
      });
    }

    this.videoContainer.appendChild(this.videoElement);
    targetElement.innerHTML = '';
    targetElement.appendChild(this.videoContainer);

    this._injectFallbackCss();

    this.i18n = new I18n();
    if (config.translations) {
      for (const [locale, translations] of Object.entries(config.translations)) {
        this.i18n.load(locale, translations);
      }
    }
    if (config.locale) {
      this.i18n.setLocale(config.locale);
    }

    if (config.decisionAdapter) {
      this.decisionAdapter = config.decisionAdapter;
    } else if (config.decisionAdapterType === 'localStorage') {
      this.decisionAdapter = new LocalStorageDecisionAdapter();
    } else {
      this.decisionAdapter = new InMemoryDecisionAdapter();
    }
    this.analytics = new Analytics();
    this.stateMachine = new StateMachine(config.initialState || 'idle');
    this.configureStateTransitions();
    this.interactionManager = new InteractionManager(
      this.videoContainer,
      this.i18n,
      this.decisionAdapter,
    );
    this.cueHandler = new CueHandler(this.videoElement);
    this.segmentManager = new SegmentManager(this.videoElement);
    if (config.debugger) {
      this.timelineDebugger = new TimelineDebugger(
        this.videoElement,
        this.videoContainer,
        config.cues || [],
        () => this.stateMachine.getState(),
      );
    }
    this.segmentManager.onSegmentChange((from, to, mainVideoTimestamp, isPlaying) => {
      if (this.destroyed) return;
      this.timelineDebugger?.recordSegment(from, to);
      if (this.applyingRemoteSegment) {
        // A remote snapshot triggered this source switch. The play / seeked
        // events the element emits while settling must never be re-broadcast
        // as host events, otherwise the host loops its own echo back out.
        this.suppressPlayBroadcastOnce();
        this.suppressPauseBroadcastOnce();
        this.suppressSeekBroadcastOnce();
        return;
      }
      if (this.liveSyncRole === 'host') {
        if (this.mediaSourcesMatch(to, this.config.videoUrl ?? '')) {
          // Returning to the main video after a segment: the resume play event
          // is already represented by this seek sync (isPlaying), so suppress
          // it to avoid a redundant broadcast.
          this.suppressPlayBroadcastOnce();
          this.suppressSeekBroadcastOnce();
          this.publishPlaybackSync('seek', {
            videoUrl: to,
            videoTimestamp: mainVideoTimestamp ?? this.videoElement.currentTime,
            isPlaying: isPlaying ?? !this.videoElement.paused,
          });
        } else {
          // Local host branch switch: the single segment sync below is the
          // authoritative broadcast. Suppress the element's settling play /
          // seeked events so they cannot produce loopback broadcasts.
          this.suppressPlayBroadcastOnce();
          this.suppressPauseBroadcastOnce();
          this.suppressSeekBroadcastOnce();
          this.publishPlaybackSync('segment', {
            segmentUrl: to,
            mainVideoUrl: this.config.videoUrl,
            mainVideoTimestamp: mainVideoTimestamp ?? this.segmentManager.getMainVideoCurrentTime(),
            isPlaying: isPlaying ?? !this.videoElement.paused,
          });
        }
      }
    });
    if (!config.subtitlesUrl) {
      this.start(config.cues);
    }
  }

  private start(cues?: CuePoint[]) {
    this.cueHandler.registerCues(cues || []);
    this.timelineDebugger?.setCues(cues || []);
    if (!this.config.videoUrl) throw new Error('videoUrl must be provided in the PlayerConfig.');
    this.videoElement.src = this.config.videoUrl;
    this.bindEvents();
    this.cueHandler.start();
    this.connectLiveSync();
  }

  /**
   * Binds event listeners for cue handling, interaction response, and analytics.
   */
  private bindEvents(): void {
    this.cueHandler.onCue((cue: CuePoint) => {
      this.timelineDebugger?.recordCue(cue);
      this.analytics.track('onCueEnter', {
        event: 'onCueEnter',
        cueId: cue.id,
        timestamp: Date.now(),
      });
      this.publishLiveMessage({
        type: 'cue:triggered',
        payload: {
          cueId: cue.id,
          videoTimestamp: this.videoElement.currentTime,
          serverTimestamp: this.getServerTimestamp(),
        },
      });

      if (cue.payload?.interaction) {
        this.pauseForInteraction = true;
        this.videoElement.pause();
        this.transitionState('waitingForInteraction');
        this.interactionManager.handleInteractionCue(cue);
        this.analytics.track('onPromptShown', {
          event: 'onPromptShown',
          cueId: cue.id,
          timestamp: Date.now(),
        });
      } else {
        this.transitionState('playing');
      }
    });
    //eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.interactionManager.onResponse((response: any, cue: CuePoint) => {
      this.timelineDebugger?.recordInteractionResponse(cue.id, response);
      this.analytics.track('onInteractionSelected', {
        event: 'onInteractionSelected',
        cueId: cue.id,
        data: { response },
        timestamp: Date.now(),
      });

      if (response && response.nextSegment) {
        this.analytics.track('onBranchJump', {
          event: 'onBranchJump',
          cueId: cue.id,
          data: { nextSegment: response.nextSegment },
          timestamp: Date.now(),
        });
        this.segmentManager.playSegment(response.nextSegment);
      } else {
        this.pauseForInteraction = false;
        this.videoElement.play().catch((error) => {
          console.error('Video playback failed:', error);
        });
      }
      console.log('Interaction response received:', response);
      this.pauseForInteraction = false;
      this.transitionState('playing');
      this.analytics.track('INTERACTION_COMPLETED', {
        event: 'INTERACTION_COMPLETED',
        cueId: cue.id,
        data: { response },
        timestamp: Date.now(),
      });
    });
    this.interactionManager.onDecisionSubmitted((decision) => {
      this.publishLiveMessage({ type: 'decision:submitted', payload: { decision } });
    });

    this.videoElement.addEventListener('play', () => {
      if (this.destroyed) return;
      this.transitionState('playing');
      this.timelineDebugger?.recordPlaybackEvent('play');
      this.analytics.track('VIDEO_STARTED', {
        event: 'VIDEO_STARTED',
        timestamp: Date.now(),
      });
      if (this.suppressNextPlayBroadcast) {
        this.clearPlayBroadcastSuppression();
      } else if (this.liveSyncRole === 'host') {
        this.publishPlaybackSync('play');
      }
    });

    this.videoElement.addEventListener('pause', () => {
      if (this.destroyed) return;
      if (!this.pauseForInteraction) this.transitionState('idle');
      this.timelineDebugger?.recordPlaybackEvent('pause');
      this.analytics.track('VIDEO_PAUSED', {
        event: 'VIDEO_PAUSED',
        timestamp: Date.now(),
      });
      if (this.suppressNextPauseBroadcast) {
        this.clearPauseBroadcastSuppression();
      } else if (this.liveSyncRole === 'host') {
        this.publishPlaybackSync('pause');
      }
    });

    this.videoElement.addEventListener('seeked', () => {
      if (this.destroyed) return;
      if (this.expectedRemoteSeek !== undefined) {
        const expected = this.expectedRemoteSeek;
        if (expected.sequence === this.latestLiveStateSequence) {
          this.expectedRemoteSeek = undefined;
        }
        // Seeks driven by remote snapshots — including late echoes of
        // superseded snapshots — must never be re-broadcast as host seeks.
        return;
      }
      if (this.suppressNextSeekBroadcast) {
        // Spurious seeked emitted while a source switch is settling.
        this.clearSeekBroadcastSuppression();
        return;
      }
      if (this.liveSyncRole === 'host') this.publishPlaybackSync('seek');
    });

    this.videoElement.addEventListener('ended', () => {
      if (this.destroyed) return;
      this.transitionState('ended');
      this.timelineDebugger?.recordPlaybackEvent('ended');
      this.analytics.track('VIDEO_ENDED', {
        event: 'VIDEO_ENDED',
        timestamp: Date.now(),
      });
    });

    this.videoElement.addEventListener('error', () => {
      if (this.destroyed) return;
      this.transitionState('error');
      this.timelineDebugger?.recordPlaybackEvent('error');
    });
  }

  private configureStateTransitions(): void {
    const transitions: Record<PlayerState, PlayerState[]> = {
      idle: ['playing', 'waitingForInteraction', 'ended', 'error'],
      playing: ['idle', 'waitingForInteraction', 'ended', 'error'],
      waitingForInteraction: ['idle', 'playing', 'ended', 'error'],
      ended: ['idle', 'playing', 'error'],
      error: ['idle', 'playing'],
    };

    for (const [from, destinations] of Object.entries(transitions) as [
      PlayerState,
      PlayerState[],
    ][]) {
      for (const to of destinations) {
        this.stateMachine.addTransition({ from, to });
      }
    }
  }

  private transitionState(state: PlayerState): void {
    const previousState = this.stateMachine.getState();
    if (previousState === state) return;
    if (this.stateMachine.transitionTo(state)) {
      this.timelineDebugger?.recordState(previousState, state);
    }
  }

  private connectLiveSync(): void {
    if (!this.liveSyncAdapter || this.liveSyncConnected) return;
    this.liveSyncConnected = true;

    try {
      void Promise.resolve(
        this.liveSyncAdapter.connect(
          (event) => this.handleLiveSyncEvent(event),
          (event) => this.notifyLiveSyncStatus(event),
        ),
      ).catch((error: unknown) => {
        this.notifyLiveSyncStatus({
          status: 'error',
          error: error instanceof Error ? error : new Error('Live sync connection failed.'),
        });
      });
    } catch (error) {
      this.notifyLiveSyncStatus({
        status: 'error',
        error: error instanceof Error ? error : new Error('Live sync connection failed.'),
      });
    }
  }

  private handleLiveSyncEvent(event: LiveSyncEvent): void {
    if (this.destroyed) return;
    this.liveSyncEventListeners.forEach((listener) => {
      try {
        listener(event);
      } catch (error) {
        console.error('Live sync event listener failed:', error);
      }
    });

    if (event.type === 'room:state') {
      this.ingestLiveState(event.payload);
    } else if (event.type === 'playback:sync' && this.liveSyncRole !== 'host') {
      const state: LiveRoomState = {
        ...event.payload,
        ...(event.payload.action === 'segment' && event.payload.segmentUrl
          ? { segmentUrl: event.payload.segmentUrl }
          : {}),
      };
      this.ingestLiveState(state);
    }
  }

  /**
   * Registers a room snapshot as the newest authority and applies it. Every
   * snapshot gets a monotonically increasing sequence; async callbacks
   * captured under an older sequence become no-ops, so a snapshot whose
   * metadata is still loading can never overwrite a newer one.
   */
  private ingestLiveState(state: LiveRoomState): void {
    if (this.destroyed) return;
    this.latestLiveStateSequence += 1;
    this.latestLiveState = state;
    this.applyLiveState(state, false, this.latestLiveStateSequence);
  }

  private applyLiveState(state: LiveRoomState, force: boolean, sequence?: number): void {
    if (this.destroyed) return;
    const snapshotSequence = sequence ?? this.latestLiveStateSequence;
    const isCurrent = (): boolean =>
      !this.destroyed &&
      this.latestLiveState === state &&
      snapshotSequence === this.latestLiveStateSequence;

    let sourceChanged = false;
    if (state.segmentUrl) {
      // A remote segment snapshot must always carry the main-video URL and
      // timestamp; fall back to the configured main video / existing restore
      // point rather than silently resetting progress to zero.
      const mainVideoUrl =
        state.mainVideoUrl ??
        this.segmentManager.getMainVideoSrc() ??
        this.config.videoUrl ??
        this.videoElement.src;
      const mainVideoTimestamp =
        state.mainVideoTimestamp ?? this.segmentManager.getMainVideoCurrentTime();
      sourceChanged = !this.mediaSourcesMatch(this.videoElement.src, state.segmentUrl);
      this.applyingRemoteSegment = true;
      try {
        this.segmentManager.syncSegment(state.segmentUrl, mainVideoUrl, mainVideoTimestamp);
      } finally {
        this.applyingRemoteSegment = false;
      }
    } else if (state.videoUrl) {
      sourceChanged = !this.mediaSourcesMatch(this.videoElement.src, state.videoUrl);
      this.applyingRemoteSegment = true;
      try {
        this.segmentManager.syncMainVideo(state.videoUrl);
      } finally {
        this.applyingRemoteSegment = false;
      }
    }

    if (sourceChanged) {
      if (!this.videoElement.paused) this.suppressPauseBroadcastOnce();
      if (state.isPlaying) this.suppressPlayBroadcastOnce();
      this.suppressSeekBroadcastOnce();
      this.videoElement.addEventListener(
        'loadedmetadata',
        () => {
          // Only the newest snapshot may position the element. An older
          // snapshot's metadata arriving late is discarded entirely.
          if (!isCurrent()) return;
          if (state.segmentUrl) this.suppressPlayBroadcastOnce();
          this.applyLivePlaybackPosition(state, true, snapshotSequence);
        },
        { once: true },
      );
      return;
    }
    this.applyLivePlaybackPosition(state, force, snapshotSequence);
  }

  private applyLivePlaybackPosition(state: LiveRoomState, force: boolean, sequence: number): void {
    if (this.destroyed || sequence !== this.latestLiveStateSequence) return;
    const now = this.getServerTimestamp();
    const targetTime =
      state.videoTimestamp +
      (state.isPlaying ? Math.max(0, now - state.serverTimestamp) / 1000 : 0);
    const drift = Math.abs(targetTime - this.videoElement.currentTime);

    // Remote positioning always wins on a forced apply; otherwise only
    // correct drift beyond the configured tolerance. The threshold must never
    // skip a seek issued by an authoritative source switch (force === true).
    if (force || drift > this.liveSyncDriftToleranceSeconds) {
      this.expectedRemoteSeek = { time: targetTime, sequence };
      this.videoElement.currentTime = targetTime;
    }

    if (state.isPlaying && this.videoElement.paused) {
      try {
        this.suppressPlayBroadcastOnce();
        void Promise.resolve(this.videoElement.play()).catch((error: unknown) => {
          this.clearPlayBroadcastSuppression();
          console.error('Live sync playback failed:', error);
        });
      } catch (error) {
        this.clearPlayBroadcastSuppression();
        console.error('Live sync playback failed:', error);
      }
    } else if (!state.isPlaying && !this.videoElement.paused) {
      this.suppressPauseBroadcastOnce();
      this.videoElement.pause();
    }
  }

  private suppressPlayBroadcastOnce(): void {
    if (this.destroyed) return;
    this.suppressNextPlayBroadcast = true;
    if (this.suppressPlayBroadcastTimer !== undefined) {
      clearTimeout(this.suppressPlayBroadcastTimer);
    }
    this.suppressPlayBroadcastTimer = setTimeout(() => {
      this.clearPlayBroadcastSuppression();
    }, 1_000);
  }

  private clearPlayBroadcastSuppression(): void {
    this.suppressNextPlayBroadcast = false;
    if (this.suppressPlayBroadcastTimer !== undefined) {
      clearTimeout(this.suppressPlayBroadcastTimer);
      this.suppressPlayBroadcastTimer = undefined;
    }
  }

  private suppressPauseBroadcastOnce(): void {
    if (this.destroyed) return;
    this.suppressNextPauseBroadcast = true;
    if (this.suppressPauseBroadcastTimer !== undefined) {
      clearTimeout(this.suppressPauseBroadcastTimer);
    }
    this.suppressPauseBroadcastTimer = setTimeout(() => {
      this.clearPauseBroadcastSuppression();
    }, 1_000);
  }

  private clearPauseBroadcastSuppression(): void {
    this.suppressNextPauseBroadcast = false;
    if (this.suppressPauseBroadcastTimer !== undefined) {
      clearTimeout(this.suppressPauseBroadcastTimer);
      this.suppressPauseBroadcastTimer = undefined;
    }
  }

  private suppressSeekBroadcastOnce(): void {
    if (this.destroyed) return;
    this.suppressNextSeekBroadcast = true;
    if (this.suppressSeekBroadcastTimer !== undefined) {
      clearTimeout(this.suppressSeekBroadcastTimer);
    }
    this.suppressSeekBroadcastTimer = setTimeout(() => {
      this.clearSeekBroadcastSuppression();
    }, 1_000);
  }

  private clearSeekBroadcastSuppression(): void {
    this.suppressNextSeekBroadcast = false;
    if (this.suppressSeekBroadcastTimer !== undefined) {
      clearTimeout(this.suppressSeekBroadcastTimer);
      this.suppressSeekBroadcastTimer = undefined;
    }
  }

  private mediaSourcesMatch(currentSource: string, targetSource: string): boolean {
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

  private publishPlaybackSync(
    action: LivePlaybackSync['action'],
    extra: Partial<
      Pick<
        LivePlaybackSync,
        | 'segmentUrl'
        | 'videoUrl'
        | 'videoTimestamp'
        | 'mainVideoUrl'
        | 'mainVideoTimestamp'
        | 'isPlaying'
      >
    > = {},
  ): void {
    if (this.destroyed) return;
    this.publishLiveMessage({
      type: 'playback:sync',
      payload: {
        action,
        videoTimestamp: extra.videoTimestamp ?? this.videoElement.currentTime,
        serverTimestamp: this.getServerTimestamp(),
        isPlaying: extra.isPlaying ?? !this.videoElement.paused,
        ...(action === 'segment'
          ? {
              // Segment snapshots always carry the main-video restore point so
              // participants can return to the host's main-video position.
              mainVideoUrl: extra.mainVideoUrl ?? this.config.videoUrl,
              mainVideoTimestamp:
                extra.mainVideoTimestamp ?? this.segmentManager.getMainVideoCurrentTime(),
            }
          : {}),
        ...extra,
      },
    });
  }

  private getServerTimestamp(): number {
    return this.liveSyncAdapter?.getServerTimestamp?.() ?? Date.now();
  }

  private publishLiveMessage(message: LiveSyncClientMessage): void {
    if (this.destroyed || !this.liveSyncAdapter) return;
    try {
      void Promise.resolve(this.liveSyncAdapter.send(message)).catch((error: unknown) => {
        console.error(
          `Failed to publish live sync message "${message.type}":`,
          error instanceof Error ? error : new Error('Live sync message could not be sent.'),
        );
      });
    } catch (error) {
      console.error(
        `Failed to publish live sync message "${message.type}":`,
        error instanceof Error ? error : new Error('Live sync message could not be sent.'),
      );
    }
  }

  private notifyLiveSyncStatus(event: LiveSyncStatusEvent): void {
    this.liveSyncStatusListeners.forEach((listener) => {
      try {
        listener(event);
      } catch (error) {
        console.error('Live sync status listener failed:', error);
      }
    });
  }

  /** Loads cue points into the player. */
  public loadCues(cues: CuePoint[]): void {
    this.cueHandler.loadCues(cues);
    this.timelineDebugger?.setCues(cues);
  }

  /** Loads interaction segments into the player. */
  public loadInteractions(interactions: CuePoint[]): void {
    this.interactionManager.loadInteractions(interactions);
  }

  /** Returns the current player state. */
  public getState(): PlayerState {
    return this.stateMachine.getState();
  }

  /** Plays the video. */
  public play(): void {
    if (this.destroyed) return;
    this.videoElement.play();
  }

  /** Pauses the video. */
  public pause(): void {
    if (this.destroyed) return;
    this.videoElement.pause();
  }

  /** Applies the latest room snapshot immediately, regardless of the drift threshold. */
  public syncToLive(): void {
    if (this.destroyed || !this.latestLiveState) return;
    this.applyLiveState(this.latestLiveState, true);
  }

  /** Subscribes to normalized live room events such as poll tallies and presence updates. */
  public onLiveSyncEvent(listener: (event: LiveSyncEvent) => void): () => void {
    this.liveSyncEventListeners.add(listener);
    return () => this.liveSyncEventListeners.delete(listener);
  }

  /** Subscribes to live transport lifecycle updates. */
  public onLiveSyncStatus(listener: (event: LiveSyncStatusEvent) => void): () => void {
    this.liveSyncStatusListeners.add(listener);
    return () => this.liveSyncStatusListeners.delete(listener);
  }

  /** Publishes an optional application-level live event, such as a reaction or presence update. */
  public sendLiveSyncMessage(message: LiveSyncClientMessage): Promise<void> {
    if (this.destroyed) {
      return Promise.reject(new Error('The player has been destroyed.'));
    }
    if (!this.liveSyncAdapter) {
      return Promise.reject(new Error('Live sync is not configured for this player.'));
    }
    try {
      return Promise.resolve(this.liveSyncAdapter.send(message));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * Registers a custom analytics hook for a specific event.
   * @param event - The event to listen for.
   * @param callback - The function to be called when the event is tracked.
   */
  public on(
    event: AnalyticsEvent,
    callback: (payload: AnalyticsPayload | undefined) => void,
  ): void {
    this.analytics.on(event, (event, payload) => callback(payload));
  }

  /**
   * Sets the current language for localization.
   * @param locale - The new locale.
   */
  public setLocale(locale: string): void {
    this.i18n.setLocale(locale);
  }

  /**
   * Loads a set of translations for a specific locale.
   * @param locale - The locale for the translations.
   * @param translations - The translation data.
   */
  public loadTranslations(locale: string, translations: Translations): void {
    this.i18n.load(locale, translations);
  }

  /**
   * Retrieves the user's decision history.
   * @returns A promise that resolves to an array of Decision objects.
   */
  public getDecisionHistory() {
    return this.decisionAdapter.getDecisionHistory();
  }

  /**
   * Clears the user's decision history.
   * @returns A promise that resolves when the history is cleared.
   */
  public clearDecisionHistory() {
    return this.decisionAdapter.clearDecisionHistory();
  }

  /**
   * Injects fallback CSS into the document head.
   * This ensures basic styling is present even if external stylesheets are not loaded.
   */
  private _injectFallbackCss(): void {
    const style = document.createElement('style');
    style.textContent = FALLBACK_CSS;
    document.head.appendChild(style);
  }

  /** Cleans up the player, removes listeners and resets state. */
  public destroy(): void {
    if (this.destroyed) return;
    console.log('IVLabsPlayer destroy() called.');
    // Flip the flag first and invalidate the snapshot sequence so every
    // in-flight snapshot, media callback, and suppression timer that lands
    // afterwards becomes a no-op and can no longer touch the element.
    this.destroyed = true;
    this.latestLiveStateSequence += 1;
    this.expectedRemoteSeek = undefined;
    this.latestLiveState = undefined;
    this.cueHandler.destroy();
    this.interactionManager.destroy();
    this.timelineDebugger?.destroy();
    this.segmentManager.destroy();
    this.clearPlayBroadcastSuppression();
    this.clearPauseBroadcastSuppression();
    this.clearSeekBroadcastSuppression();
    if (this.liveSyncAdapter) {
      try {
        void Promise.resolve(this.liveSyncAdapter.disconnect()).catch((error: unknown) => {
          console.error('Failed to disconnect live sync:', error);
        });
      } catch (error) {
        console.error('Failed to disconnect live sync:', error);
      }
    }
    this.liveSyncEventListeners.clear();
    this.liveSyncStatusListeners.clear();
    this.analytics.track('onSessionEnd', {
      event: 'onSessionEnd',
      timestamp: Date.now(),
    });
  }
}
