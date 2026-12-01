import type Player from 'video.js/dist/types/player';

const DEFAULT_HIGHLIGHT_COLOR = '#FFD54F';
const STORAGE_KEY_PREFIX = 'vjs-highlight-color';
const NO_SOURCE_KEY_PART = 'no-source';

interface HighlightColorState {
  /**
   * Per-player in-memory color store keyed by source key. Always mirrors
   * successful localStorage writes and keeps working when storage throws
   * (e.g. privacy mode), so highlighting degrades to memory-only.
   */
  memoryStore: Map<string, string>;
  /** Guards against wiring listeners / observers more than once per player. */
  initialized: boolean;
  /** The single Word Highlight select owned by this player's settings panel. */
  select: HTMLSelectElement | null;
  /** Observer created for the settings modal, disconnected on dispose. */
  observer: MutationObserver | null;
}

// State is keyed by player instance, so separate players never share colors.
const playerStates = new WeakMap<Player, HighlightColorState>();

function getOrCreateState(player: Player): HighlightColorState {
  let state = playerStates.get(player);
  if (!state) {
    state = {
      memoryStore: new Map<string, string>(),
      initialized: false,
      select: null,
      observer: null,
    };
    playerStates.set(player, state);
  }
  return state;
}

/**
 * Stable 32-bit FNV-1a hash so a (potentially long/signed) source URL maps to
 * a compact, deterministic storage key part. The original (user-provided)
 * source URL is hashed, not the prepared one: prepared URLs carry signatures
 * that change on every load, which would defeat persistence.
 */
function hashSourceSrc(src: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Storage key for the player's currently loaded source. Falls back to a
 * fixed "no-source" part before the first `player.src(...)` call.
 */
function getStorageKey(player: Player): string {
  // The overridden no-arg src() returns the original SourceOptions (or null).
  const currentSource = (player as any).src() as { src?: unknown } | null;
  const sourceSrc =
    currentSource && typeof currentSource === 'object' && typeof currentSource.src === 'string'
      ? (currentSource.src as string)
      : null;

  const sourcePart = sourceSrc ? `src-${hashSourceSrc(sourceSrc)}` : NO_SOURCE_KEY_PART;
  return `${STORAGE_KEY_PREFIX}-${player.id()}-${sourcePart}`;
}

function readStoredColor(state: HighlightColorState, key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(key);
      if (stored !== null) {
        // Keep the memory mirror in sync with anything written elsewhere.
        state.memoryStore.set(key, stored);
        return stored;
      }
    }
  } catch (e) {
    // localStorage access can throw (privacy mode, security restrictions).
  }
  return state.memoryStore.has(key) ? (state.memoryStore.get(key) as string) : null;
}

function writeStoredColor(state: HighlightColorState, key: string, color: string): void {
  // The memory store is always updated, even if persistence is unavailable.
  state.memoryStore.set(key, color);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, color);
    }
  } catch (e) {
    // localStorage might not be available (privacy mode, quota, etc.).
    // The in-memory store keeps the color effective for this session.
  }
}

function setHighlightColor(player: Player, color: string): void {
  const playerEl = player.el();
  if (!playerEl) return;

  (playerEl as HTMLElement).style.setProperty('--subtitle-highlight-color', color);

  const highlightElements = playerEl.querySelectorAll('.vjs-word-highlight');
  highlightElements.forEach((el) => {
    (el as HTMLElement).style.color = color;
  });
}

/**
 * Resolve the color for the player's current source: the saved color when one
 * exists, otherwise the default amber yellow (which is then persisted). The
 * resolved color is applied immediately and reflected in the settings select.
 */
function resolveColorForCurrentSource(player: Player, state: HighlightColorState): string {
  const key = getStorageKey(player);
  let color = readStoredColor(state, key);
  if (!color) {
    color = DEFAULT_HIGHLIGHT_COLOR;
    writeStoredColor(state, key, color);
  }

  setHighlightColor(player, color);
  if (state.select) {
    state.select.value = color;
  }
  return color;
}

export function extendTrackSettings(player: Player): void {
  const state = getOrCreateState(player);

  // Re-initialization must not stack loadstart/dispose listeners. Just
  // re-resolve the color for the current source and ensure the panel wiring
  // (installed below or on ready) stays in place.
  if (state.initialized) {
    resolveColorForCurrentSource(player, state);
    return;
  }
  state.initialized = true;

  // Apply the color of whatever source is current at (re)initialization time.
  // All storage access is guarded, so a failing localStorage never breaks
  // player initialization.
  resolveColorForCurrentSource(player, state);

  // Re-resolve whenever a new source starts loading, so switching sources on
  // the same player restores that source's saved color (or the default).
  player.on('loadstart', () => {
    resolveColorForCurrentSource(player, state);
  });

  player.on('dispose', () => {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    playerStates.delete(player);
  });

  if (!player.readyState || player.readyState() < 1) {
    player.ready(() => {
      setupTrackSettingsExtension(player, state);
    });
  } else {
    setupTrackSettingsExtension(player, state);
  }
}

function setupTrackSettingsExtension(player: Player, state: HighlightColorState): void {
  const textTrackSettings = player.getChild('TextTrackSettings') as any;

  if (!textTrackSettings) {
    player.log.warn('[TrackSettingsExtension] TextTrackSettings component not found');
    return;
  }

  const originalUpdateDisplay = textTrackSettings.updateDisplay;

  textTrackSettings.updateDisplay = function (this: any) {
    if (originalUpdateDisplay) {
      originalUpdateDisplay.call(this);
    }

    syncHighlightColorFieldset(player, state);
  };

  const modal = textTrackSettings.el();
  if (modal) {
    const observer = new MutationObserver(() => {
      if (!modal.classList.contains('vjs-hidden')) {
        setTimeout(() => syncHighlightColorFieldset(player, state), 100);
      }
    });

    observer.observe(modal, {
      attributes: true,
      attributeFilter: ['class'],
    });
    state.observer = observer;
  }

  player.one('texttracksettingsshow', () => {
    setTimeout(() => syncHighlightColorFieldset(player, state), 100);
  });
}

/**
 * Make sure the Word Highlight fieldset exists exactly once and that its
 * select shows the color of the current instance + source every time the
 * panel opens.
 */
function syncHighlightColorFieldset(player: Player, state: HighlightColorState): void {
  const textTrackSettings = player.getChild('TextTrackSettings') as any;
  if (!textTrackSettings) return;

  const modal = textTrackSettings.el();
  if (!modal) return;

  ensureHighlightColorFieldset(modal, player, state);

  // Re-resolve on every open: the current source may have changed since the
  // panel was last shown. When nothing is saved yet this also persists the
  // default color and keeps the select in sync.
  resolveColorForCurrentSource(player, state);
}

function ensureHighlightColorFieldset(
  modal: HTMLElement,
  player: Player,
  state: HighlightColorState
): void {
  // Both the DOM marker and the state guard prevent duplicate fieldsets.
  const existingFieldset = modal.querySelector('.vjs-highlight-color-setting');
  if (existingFieldset && state.select) return;

  const colorsSection = modal.querySelector('.vjs-track-settings-colors');
  if (!colorsSection) {
    player.log.warn('[TrackSettingsExtension] Colors section not found');
    return;
  }

  const highlightFieldset = document.createElement('fieldset');
  highlightFieldset.className = 'vjs-track-setting vjs-highlight-color-setting';

  const legend = document.createElement('legend');
  legend.id = `captions-highlight-legend-${player.id()}`;
  legend.textContent = player.localize('Word Highlight');
  highlightFieldset.appendChild(legend);

  const colorSpan = document.createElement('span');
  colorSpan.className = 'vjs-highlight-color';

  const label = document.createElement('label');
  label.id = `captions-highlight-color-${player.id()}`;
  label.className = 'vjs-label';
  label.setAttribute('for', `vjs_select_highlight_${player.id()}`);
  label.textContent = player.localize('Color');

  const select = document.createElement('select');
  select.id = `vjs_select_highlight_${player.id()}`;
  select.setAttribute(
    'aria-labelledby',
    `captions-highlight-legend-${player.id()} captions-highlight-color-${player.id()}`
  );

  const colors = [
    { value: '#FFD54F', label: 'Amber Yellow (Default)' },
    { value: '#FFF', label: 'White' },
    { value: '#000', label: 'Black' },
    { value: '#F00', label: 'Red' },
    { value: '#0F0', label: 'Green' },
    { value: '#00F', label: 'Blue' },
    { value: '#FF0', label: 'Pure Yellow' },
    { value: '#F0F', label: 'Magenta' },
    { value: '#0FF', label: 'Cyan' },
    { value: '#FF6B6B', label: 'Coral' },
    { value: '#4ECDC4', label: 'Turquoise' },
    { value: '#45B7D1', label: 'Sky Blue' },
    { value: '#FFA07A', label: 'Light Salmon' },
    { value: '#98D8C8', label: 'Mint' },
  ];

  const currentColor = readStoredColor(state, getStorageKey(player)) || DEFAULT_HIGHLIGHT_COLOR;

  colors.forEach((color) => {
    const option = document.createElement('option');
    option.id = `captions-highlight-color-${player.id()}-${color.label.replace(/\s+/g, '')}`;
    option.value = color.value;
    option.textContent = player.localize(color.label);
    option.setAttribute(
      'aria-labelledby',
      `captions-highlight-legend-${player.id()} captions-highlight-color-${player.id()} captions-highlight-color-${player.id()}-${color.label.replace(/\s+/g, '')}`
    );

    if (color.value === currentColor) {
      option.selected = true;
    }

    select.appendChild(option);
  });

  // Bound exactly once per player instance, alongside the single select.
  select.addEventListener('change', (e) => {
    const target = e.target as HTMLSelectElement;
    const color = target.value;
    setHighlightColor(player, color);
    writeStoredColor(state, getStorageKey(player), color);
  });

  state.select = select;

  colorSpan.appendChild(label);
  colorSpan.appendChild(select);
  highlightFieldset.appendChild(colorSpan);

  const windowFieldset = colorsSection.querySelector('.vjs-window');
  if (windowFieldset && windowFieldset.parentNode) {
    windowFieldset.parentNode.insertBefore(highlightFieldset, windowFieldset.nextSibling);
  } else {
    colorsSection.appendChild(highlightFieldset);
  }

  setHighlightColor(player, currentColor);
}
