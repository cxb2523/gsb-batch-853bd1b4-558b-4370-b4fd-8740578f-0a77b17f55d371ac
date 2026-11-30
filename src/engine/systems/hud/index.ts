import {
  LOCALES,
  en,
  getLocale,
  isAppLocale,
  onLocaleChange,
  setLocale,
  translate,
  translateFor,
  type MessageKey,
} from '../../../i18n';
import {
  DEFAULT_LEVEL_ID,
  LEVEL_STORAGE_KEY,
  listLevelIds,
  resolveLevelDef,
} from '../../world/levels';
import { Vector3 } from '../../three/binds';
import type { Camera } from 'three';
import type { QualityPreset, GameContext } from '../../context';
import { readDefined, atKey, playerDims, qualityPresets } from '../../core/prelude';
import {
  hudCardinals,
  hudTapeMaxDeg,
  hudRingCircumference,
  hudMakeEl,
  hudTapeMinDeg,
  hudTapePxPerDeg,
} from './helpers';

import { log } from '../../core/log';
import './ranui';
import { GameEvents } from '../../core/events';
import { hitMarkerProfile, resolveHitMarkerKind, type HitMarkerKind } from '../handfeel';
import { a11y, loadA11y, setA11y } from '../a11y';
import { normalizeRadioMode, type RadioMood, type RadioVoiceMode } from '../radio-dsp';
import { DAILY_STRIPPED, dailyDate, isDailyDate } from '../daily';
import {
  CHALLENGES,
  LOADOUT,
  loadChallengeState,
  saveChallengeState,
  unlockedLoadout,
  type LoadoutId,
} from '../challenges';
import {
  REBINDABLE_ACTIONS,
  bindActionToCode,
  formatKeyCode,
  onKeybindsChange,
  primaryCodeForAction,
  resetKeybinds,
  type InputAction,
} from '../keybinds';

interface ArcMark {
  el: HTMLElement;
  life: number;
  src: Vector3;
  ang: number;
  rot: number;
  max?: number;
}
interface RadioLine {
  text: string;
  secs: number;
  /** English copy for TTS when the active locale has no voice pack. */
  fallbackText?: string;
  /** Situational radio mood for DSP carrier/prosody shaping. */
  mood?: RadioMood;
}
interface FeedLine {
  el: HTMLElement;
  life: number;
  weak: boolean;
  out?: boolean;
}
interface MarkerIn {
  pos: Vector3;
  kind?: string;
  short?: string;
}
interface HudMarker extends MarkerIn {
  cEl: HTMLElement;
  wEl: HTMLElement;
  cDist: HTMLElement | null;
  wDist: HTMLElement | null;
  lastD: number;
  lastC: number;
  lastW: string;
  vis: null;
}
interface HudHost {
  events: {
    on(event: string, handler: (payload?: unknown) => void): void;
    emit(event: string, payload?: unknown): void;
  };
  time: { frame: number };
  /** systems/pickups.ts: where the pickups are and which one the player can take now. */
  pickups?: {
    items: readonly { kind: string; x: number; y: number; z: number; taken: boolean }[];
    focus: { item: { kind: string } | null; needed: boolean };
  };
  input: {
    setPrompt?: (on: boolean) => void;
    touch?: boolean;
    gamepad?: boolean;
    locked?: boolean;
    sensitivity?: number;
    invertY?: boolean;
    aimAssist?: boolean;
  };
  player: {
    ads?: number;
    yaw: number;
    pos: Vector3;
    alive: boolean;
    sprinting?: boolean;
    health: number;
    maxHealth: number;
    setFov?: (fov: number) => void;
  };
  weapon?: {
    state?: string;
    spread?: number;
    magSize?: number;
    ammo?: number;
    reserve?: number;
    name?: string;
    fireMode?: string;
    fireModes?: readonly string[];
    /** A magnified scope is aimed: draw the scope and hide the crosshair. */
    scoped?: boolean;
  };
  camera: Camera & { fov: number };
}
interface HudSettings {
  quality: string;
  sens: number;
  invertY: boolean;
  /** Aim assist (systems/aim-assist.ts); off by default. */
  aimAssist: boolean;
  volume: number;
  /** Radio comms mode: encrypted signal, browser speech, or off. */
  voice: RadioVoiceMode;
  /** # One new # */
  mutations: boolean;
  fov: number;
}
interface MenuActions {
  deploy?: (ev?: Event) => void;
  resume?: (ev?: Event) => void;
  restart?: (ev?: Event) => void;
  retry?: (ev?: Event) => void;
  redeploy?: (ev?: Event) => void;
  settings?: (ev?: Event) => void;
  controls?: (ev?: Event) => void;
}
interface MenuRoot {
  input: HudHost['input'];
  audio?: {
    setVolume?: (volume: number) => void;
    setVoice?: (mode: RadioVoiceMode | boolean) => void;
  };
  player?: { setFov?: (fov: number) => void };
  params: { shot?: string; q?: string; daily?: string };
  quality: { name?: string };
  render?: { setQuality?: (quality: QualityPreset) => void };
  events: { emit(event: string, payload?: unknown): void };
}

/** Current level (set at startup by CreateHud): Place, radio, etc. */
let currentLevelId = DEFAULT_LEVEL_ID;
/** The level has a `key'. id id ' , which is used without a suffix (Berth 4 file is written on a suffix). */
const levelKey = (key: MessageKey): MessageKey => {
  const own = `${key}.${currentLevelId}`;
  return Object.hasOwn(en, own) ? (own as MessageKey) : key;
};
function createHud(raw: GameContext) {
  currentLevelId = resolveLevelDef(raw.params).id;
  const ctx = raw as unknown as HudHost;
  const uiRoot = document.getElementById('ui'),
    hudRoot = hudMakeEl('div', 'hud');
  hudRoot.setAttribute('aria-hidden', 'true');
  const compass = hudMakeEl('div', 'h-compass'),
    compassTape = hudMakeEl('div', 'h-tape');
  let tapeHtml = '';
  for (let deg = hudTapeMinDeg; deg <= hudTapeMaxDeg; deg += 5) {
    const tickX = (deg - hudTapeMinDeg) * hudTapePxPerDeg,
      heading = ((deg % 360) + 360) % 360,
      isMajor = heading % 45 === 0,
      isMid = heading % 15 === 0;
    tapeHtml += `<i class="${isMajor ? 'mj' : isMid ? 'md' : 'mn'}" style="left:${tickX}px"></i>`;
    if (isMajor) {
      tapeHtml += `<b class="${heading % 90 === 0 ? 'card' : 'ic'}" style="left:${tickX}px">${hudCardinals[heading]}</b>`;
    } else {
      if (heading % 15 === 0) {
        tapeHtml += `<b class="num" style="left:${tickX}px">${String(heading).padStart(3, '0')}</b>`;
      }
    }
  }
  compassTape.innerHTML = tapeHtml;
  const tapeWrap = hudMakeEl('div', 'h-tape-wrap');
  tapeWrap.appendChild(compassTape);
  const compassMarks = hudMakeEl('div', 'h-cmarks'),
    headingLabel = hudMakeEl('div', 'h-heading', '000');
  compass.append(tapeWrap, hudMakeEl('i', 'h-needle'), compassMarks, headingLabel);
  const objectivePanel = hudMakeEl(
      'div',
      'h-obj',
      `<div class="h-k" data-i18n-hud="ui.hudObjective">${translate('ui.hudObjective')}</div><div class="h-obj-t"></div><div class="h-relays"><span data-i18n-hud="${levelKey('ui.hudRelays')}">${translate(levelKey('ui.hudRelays'))}</span><i></i><i></i><i></i><b>0/3</b></div><div class="h-timer"></div>`,
    ),
    objectiveText = objectivePanel.querySelector('.h-obj-t'),
    relaysRow = objectivePanel.querySelector('.h-relays'),
    relaysCount = readDefined(relaysRow).querySelector('b');
  const timerEl = readDefined(objectivePanel.querySelector('.h-timer')),
    relaysLabel = readDefined(relaysRow).querySelector('span');
  let timerShown = '';
  let relayPips: Element[] = [...readDefined(relaysRow).querySelectorAll('i')];
  const warnBanner = hudMakeEl('div', 'h-warn'),
    crosshair = hudMakeEl(
      'div',
      'h-cross',
      '<i class="c-t"></i><i class="c-b"></i><i class="c-l"></i><i class="c-r"></i><i class="c-dot"></i>',
    ),
    crosshairArms = crosshair.querySelectorAll('i'),
    hitMarker = hudMakeEl('div', 'h-hit', '<i></i><i></i><i></i><i></i>'),
    damageArcs = hudMakeEl('div', 'h-arcs'),
    arcMarks: ArcMark[] = [];
  for (let arcIndex = 0; arcIndex < 4; arcIndex += 1) {
    const arcEl = hudMakeEl(
      'div',
      'h-arc',
      '<svg viewBox="-100 -100 200 200"><path d="M -38 -84 A 92 92 0 0 1 38 -84" /><path class="tip" d="M -7 -97 L 0 -106 L 7 -97" /></svg>',
    );
    damageArcs.appendChild(arcEl);
    arcMarks.push({ el: arcEl, life: 0, src: new Vector3(), ang: -1, rot: 1e9 });
  }
  const promptEl = hudMakeEl(
      'div',
      'h-prompt',
      `<svg viewBox="-24 -24 48 48"><circle class="bg" r="19"/><circle class="fg" r="19" stroke-dasharray="${hudRingCircumference.toFixed(2)}" stroke-dashoffset="${hudRingCircumference.toFixed(2)}" transform="rotate(-90)"/></svg><span class="h-key">E</span><span class="h-plabel"></span>`,
    ),
    promptRing = promptEl.querySelector('.fg'),
    promptKeyLabel = promptEl.querySelector('.h-key'),
    promptLabel = promptEl.querySelector('.h-plabel'),
    // Hold-zone meter under the crosshair: charge while inside, the way back while outside (game.ts updateHold)
    zoneEl = hudMakeEl(
      'div',
      'h-zone',
      '<span class="h-zlabel"></span><span class="h-zbar"><i></i></span><span class="h-zpct"></span>',
    ),
    zoneLabel = zoneEl.querySelector('.h-zlabel'),
    zoneFill = zoneEl.querySelector<HTMLElement>('.h-zbar i'),
    zonePct = zoneEl.querySelector('.h-zpct'),
    // Pickup prompt (tap the use key) where the hold prompt sits; the two never show together
    pickEl = hudMakeEl(
      'div',
      'h-pick',
      '<span class="h-pkey"></span><span class="h-plabel"></span>',
    ),
    pickKey = pickEl.querySelector('.h-pkey'),
    pickLabel = pickEl.querySelector('.h-plabel'),
    feedEl = hudMakeEl('div', 'h-feed'),
    messageEl = hudMakeEl('div', 'h-msg'),
    // Scope: black surround with a round eyepiece, duplex reticle with mil dots (SVG scales with the viewport)
    scopeEl = hudMakeEl(
      'div',
      'h-scope',
      '<svg viewBox="-100 -100 200 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
        '<defs><radialGradient id="h-scope-edge" r="0.5"><stop offset="0.86" stop-color="#000" stop-opacity="0"/>' +
        '<stop offset="1" stop-color="#000" stop-opacity="0.85"/></radialGradient>' +
        '<mask id="h-scope-hole"><rect x="-1000" y="-1000" width="2000" height="2000" fill="#fff"/>' +
        '<circle r="46" fill="#000"/></mask></defs>' +
        '<rect x="-1000" y="-1000" width="2000" height="2000" fill="#000" mask="url(#h-scope-hole)"/>' +
        '<circle r="46" fill="url(#h-scope-edge)"/>' +
        '<g class="h-scope-ret"><path d="M-46 0H-14M14 0H46M0 -46V-14M0 14V46" stroke-width="1.6"/>' +
        '<path d="M-14 0H-1.2M1.2 0H14M0 -14V-1.2M0 1.2V14" stroke-width="0.35"/>' +
        [-10, -6, -3, 3, 6, 10]
          .map((d) => `<circle cx="${d}" r="0.55"/><circle cy="${d}" r="0.55"/>`)
          .join('') +
        '</g></svg>',
    ),
    healthPanel = hudMakeEl(
      'div',
      'h-health',
      `<div class="h-k" data-i18n-hud="ui.hudVitals">${translate('ui.hudVitals')}</div><div class="h-hp-row"><b class="h-hp-n">100</b><div class="h-hp-bar">${'<i></i>'.repeat(10)}` +
        '</div></div>',
    ),
    healthNumber = healthPanel.querySelector('.h-hp-n'),
    healthSegments = [...healthPanel.querySelectorAll('.h-hp-bar i')],
    ammoPanel = hudMakeEl(
      'div',
      'h-ammo',
      '<div class="h-cue"></div><div class="h-ammo-row"><b class="h-ammo-n">30</b><span class="h-ammo-r">120</span></div><div class="h-pips"></div><div class="h-wname"></div><div class="h-fmode"></div><div class="h-slots"></div>',
    ),
    ammoCount = ammoPanel.querySelector('.h-ammo-n'),
    reserveCount = ammoPanel.querySelector('.h-ammo-r'),
    ammoPipsEl = ammoPanel.querySelector('.h-pips'),
    weaponNameEl = ammoPanel.querySelector('.h-wname'),
    fireModeEl = ammoPanel.querySelector('.h-fmode'),
    weaponSlotsEl = ammoPanel.querySelector('.h-slots'),
    ammoCueEl = ammoPanel.querySelector('.h-cue'),
    worldMarks = hudMakeEl('div', 'h-marks');
  hudRoot.append(
    worldMarks,
    compass,
    objectivePanel,
    warnBanner,
    damageArcs,
    scopeEl,
    crosshair,
    hitMarker,
    promptEl,
    pickEl,
    zoneEl,
    feedEl,
    messageEl,
    healthPanel,
    ammoPanel,
  );
  readDefined(uiRoot).appendChild(hudRoot);
  const comms = hudMakeEl(
    'div',
    'comms',
    `<span class="comms-who" data-i18n-hud="ui.hudControl">${translate('ui.hudControl')}</span><span class="comms-t"></span>`,
  );
  comms.setAttribute('role', 'status');
  comms.setAttribute('aria-live', 'polite');
  const commsText = comms.querySelector('.comms-t');
  readDefined(uiRoot).appendChild(comms);
  let visible = false,
    compassWidth = 420,
    viewWidth = innerWidth,
    viewHeight = innerHeight;
  const lastDrawn: {
    scoped: boolean;
    ammo: number;
    mag: number;
    reserve: number;
    name: string | null;
    fireMode: string | null;
    slotsKey: string | null;
    cue: string | null;
    low: boolean | null;
    hp: number;
    hpSeg: number;
    hurt: boolean | null;
    head: number;
    tapeX: number;
    gap: number;
    crossOn: boolean | null;
    promptOn: boolean | null;
    promptText: string | null;
    promptT: number;
    promptKey: string | null;
    zone: string;
    modeBtn: string | null;
    pick: string;
    marksOn: boolean | null;
    done: number;
    total: number;
  } = {
    scoped: false,
    ammo: -1,
    mag: -1,
    reserve: -1,
    name: null,
    fireMode: null,
    slotsKey: null,
    cue: null,
    low: null,
    hp: -1,
    hpSeg: -1,
    hurt: null,
    head: -1,
    tapeX: 1e9,
    gap: -1,
    crossOn: null,
    promptOn: null,
    promptText: null,
    promptT: -1,
    promptKey: null,
    zone: '',
    modeBtn: null,
    pick: '',
    marksOn: null,
    done: -1,
    total: -1,
  };
  let ammoPips: Element[] = [],
    objective = '',
    objectiveShown = 0,
    objectiveTyped = 0;
  const radioQueue: RadioLine[] = [];
  let currentRadio: RadioLine | null = null,
    radioShown = 0,
    radioTyped = 0,
    radioHold = 0,
    warnTimer = 0,
    messageTimer = 0;
  const feedLines: FeedLine[] = [];
  let markers: HudMarker[] = [];
  const projected = new Vector3();
  /** The use key as the player's device shows it (touch button, gamepad Y, keyboard E). */
  const useKeyLabel = (): string => {
    if (ctx.input.touch) {
      return translate('ui.touchUse');
    }
    if (ctx.input.gamepad && !ctx.input.locked) {
      return 'Y';
    }
    return 'E';
  };
  /** One marker per pickup over the item, shown near and on screen only (updatePickupMarks). */
  const pickMarks: { el: HTMLElement; last: string }[] = [];
  const PICK_MARK_RANGE = 12;
  const updatePickupMarks = (camera: NonNullable<typeof ctx.camera>): void => {
    const items = ctx.pickups?.items ?? [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      let mark = pickMarks[i];
      if (!mark) {
        const el = hudMakeEl('div', `h-pm ${item.kind === 'med' ? 'med' : 'ammo'}`, '<i></i>');
        worldMarks.appendChild(el);
        mark = pickMarks[i] = { el, last: '' };
      }
      const dist = Math.hypot(item.x - ctx.player.pos.x, item.z - ctx.player.pos.z);
      let key = 'off';
      // The one the prompt is about gets the prompt instead (they would overlap)
      if (!item.taken && dist < PICK_MARK_RANGE && item !== ctx.pickups?.focus.item) {
        projected.set(item.x, item.y + 0.55, item.z).project(camera);
        if (projected.z < 1 && Math.abs(projected.x) < 0.95 && Math.abs(projected.y) < 0.95) {
          const x = Math.round((projected.x * 0.5 + 0.5) * viewWidth),
            y = Math.round((-projected.y * 0.5 + 0.5) * viewHeight),
            // Full strength within 4 m, gone at the range edge
            fade =
              Math.round(Math.min(1, (PICK_MARK_RANGE - dist) / (PICK_MARK_RANGE - 4)) * 20) / 20;
          key = `${x},${y},${fade}`;
          if (key !== mark.last) {
            mark.el.style.transform = `translate3d(${x}px,${y}px,0)`;
            mark.el.style.opacity = String(fade);
          }
        }
      }
      if (key !== mark.last) {
        mark.el.classList.toggle('on', key !== 'off');
        mark.last = key;
      }
    }
    // Prompt for the pickup in reach: take it, or why not
    const focus = ctx.pickups?.focus;
    const kind = focus?.item?.kind === 'med' ? 'med' : 'ammo';
    const pickKeyText =
      !focus?.item || lastDrawn.promptOn ? '' : `${kind}|${focus.needed}|${useKeyLabel()}`;
    if (pickKeyText !== lastDrawn.pick) {
      lastDrawn.pick = pickKeyText;
      pickEl.classList.toggle('on', pickKeyText !== '');
      // The touch use button lights only when tapping it would do something
      ctx.input.setPrompt?.(Boolean(focus?.needed && pickKeyText) || Boolean(lastDrawn.promptOn));
      if (pickKeyText && focus) {
        const label = useKeyLabel();
        pickEl.classList.toggle('full', !focus.needed);
        readDefined(pickKey).textContent = label;
        readDefined(pickKey).classList.toggle('wide', label.length > 1);
        readDefined(pickLabel).textContent = translate(
          focus.needed
            ? kind === 'med'
              ? 'ui.pickUp.med'
              : 'ui.pickUp.ammo'
            : kind === 'med'
              ? 'ui.pickFull.med'
              : 'ui.pickFull.ammo',
        );
      }
    }
  };
  let lastKillLine: FeedLine | null = null,
    lastKillFrame = -1;
  const onResize = function onResize(): void {
    viewWidth = innerWidth;
    viewHeight = innerHeight;
    compassWidth = compass.clientWidth || Math.min(420, viewWidth * 0.6);
    lastDrawn.tapeX = 1e9;
    lastDrawn.gap = -1;
    for (const marker of markers) {
      marker.lastC = 1e9;
      marker.lastW = '';
    }
  };
  addEventListener('resize', onResize);
  ctx.events.on(GameEvents.PlayerHitTarget, (payload): void => {
    hud.hitmarker((payload as { destroyed?: boolean } | undefined)?.destroyed ? 'kill' : 'hit');
  });
  ctx.events.on(GameEvents.PlayerHitEnemy, (payload): void => {
    const hit = payload as { killed?: boolean; weak?: boolean; part?: string } | undefined;
    hud.hitmarker(resolveHitMarkerKind(hit));
    if (
      hit &&
      hit.killed &&
      hit.weak &&
      lastKillLine &&
      lastKillFrame === ctx.time.frame &&
      !lastKillLine.weak
    ) {
      lastKillLine.weak = true;
      lastKillLine.el.innerHTML += `<em>${translate('ui.weakPoint')}</em>`;
    }
  });
  ctx.events.on(GameEvents.EnemyKilled, (payload): void => {
    const kill = payload as
      | { type?: string; enemy?: { type?: string; elite?: string | null } }
      | undefined;
    const rawType = (kill && (kill.type || (kill.enemy && kill.enemy.type))) || 'machine',
      nameKey = `ui.enemy.${rawType}`,
      baseType = Object.hasOwn(en, nameKey) ? translate(nameKey as MessageKey) : rawType;
    // "elite" before "elite."
    const enemyType = (
      kill?.enemy?.elite
        ? translate('ui.eliteName', { elite: translate('ui.elite'), name: baseType })
        : baseType
    ).toUpperCase();
    lastKillLine = hud.feed(translate('ui.destroyed', { type: enemyType }));
    lastKillFrame = ctx.time.frame;
  });
  // The touch mode button is relabelled by input on a language change; the next frame puts the fire mode back
  onLocaleChange((): void => {
    lastDrawn.modeBtn = null;
  });
  // Phones play best in landscape: say so once per visit when a mission starts in portrait on touch
  let rotateHinted = false;
  ctx.events.on(GameEvents.GameState, (payload): void => {
    const p = payload as { state?: string; prev?: string } | undefined;
    if (p?.state !== 'playing' || p.prev === 'paused' || rotateHinted || !ctx.input.touch) return;
    if (!matchMedia('(orientation: portrait)').matches) return;
    rotateHinted = true;
    hud.message(translate('ui.rotateHint'), 4);
  });
  ctx.events.on(GameEvents.Pickup, (payload): void => {
    const pickup = payload as { kind?: string; amount?: number } | undefined;
    const key = pickup?.kind === 'med' ? 'ui.pickup.med' : 'ui.pickup.ammo';
    hud.feed(translate(key, { amount: String(pickup?.amount ?? 0) }));
  });
  ctx.events.on(GameEvents.PlayerHit, (payload): void => {
    const hit = payload as { fromPos?: Vector3 } | undefined;
    if (!hit || !hit.fromPos) {
      return;
    }
    let arc = arcMarks[0];
    if (!arc) {
      return;
    }
    for (const candidate of arcMarks) {
      if (candidate.life <= 0) {
        arc = candidate;
        break;
      }
      if (candidate.life < arc.life) {
        arc = candidate;
      }
    }
    arc.src.copy(hit.fromPos);
    arc.life = 1.5;
    arc.max = 1.5;
  });
  const hud = {
    root: hudRoot,
    show(shouldShow: boolean): void {
      if (shouldShow !== visible) {
        visible = shouldShow;
        hudRoot.classList.toggle('on', shouldShow);
        if (shouldShow) {
          onResize();
        }
      }
    },
    setObjective(text: string, silent = false): void {
      text = text || '';
      if (text !== objective) {
        objective = text;
        if (silent && text && objectivePanel.classList.contains('has')) {
          objectiveShown = text.length;
          objectiveTyped = text.length;
          readDefined(objectiveText).textContent = text;
          return;
        }
        objectiveShown = 0;
        objectiveTyped = 0;
        readDefined(objectiveText).textContent = '';
        objectivePanel.classList.toggle('has', Boolean(text));
        objectivePanel.classList.remove('flash');
        void objectivePanel.offsetWidth;
        objectivePanel.classList.add('flash');
      }
    },
    /** LabelKey: Replaces the text key for the line name of progress (final number core); defaults to use the level. Press this button to retranslate when you cut the language. */
    setRelays(done: number, total: number, labelKey?: string): void {
      const key = labelKey ?? levelKey('ui.hudRelays');
      if (relaysLabel && relaysLabel.getAttribute('data-i18n-hud') !== key) {
        relaysLabel.setAttribute('data-i18n-hud', key);
        relaysLabel.textContent = translate(key as Parameters<typeof translate>[0]);
      }
      if (!(done === lastDrawn.done && total === lastDrawn.total)) {
        if (total !== lastDrawn.total) {
          relayPips.forEach((pip): void => {
            pip.remove();
          });
          relayPips = [];
          for (let pipIndex = 0; pipIndex < total; pipIndex += 1) {
            const pipEl = document.createElement('i');
            readDefined(relaysRow).insertBefore(pipEl, relaysCount);
            relayPips.push(pipEl);
          }
        }
        lastDrawn.done = done;
        lastDrawn.total = total;
        relayPips.forEach((pip, pipIndex): boolean => pip.classList.toggle('cut', pipIndex < done));
        readDefined(relaysCount).textContent = `${done}/${total}`;
        readDefined(relaysRow).classList.toggle('all', done >= total && total > 0);
      }
    },
    /** Among other things, I'm not sure if I'm going to be able to do this. Among other things, 15 seconds turned into a warning color. */
    setTimer(seconds: number | null): void {
      const whole = Math.ceil(Math.max(0, seconds ?? 0)),
        text =
          seconds === null
            ? ''
            : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
      if (text !== timerShown) {
        timerShown = text;
        timerEl.textContent = text;
        timerEl.classList.toggle('on', seconds !== null);
        timerEl.classList.toggle('low', seconds !== null && seconds <= 15);
      }
    },
    setMarkers(markerList: MarkerIn[] | null): void {
      for (const marker of markers) {
        marker.cEl.remove();
        marker.wEl.remove();
      }
      markers = (markerList ?? []).map((marker) => {
        const compassMark = hudMakeEl(
            'div',
            `h-cm ${marker.kind || 'relay'}`,
            `<i></i><b>${marker.short || ''}</b><span></span>`,
          ),
          worldMark = hudMakeEl(
            'div',
            `h-wm ${marker.kind || 'relay'}`,
            `<i></i><b>${marker.short || ''}</b><span></span>`,
          );
        return (
          compassMarks.appendChild(compassMark),
          worldMarks.appendChild(worldMark),
          Object.assign({}, marker, {
            cEl: compassMark,
            wEl: worldMark,
            cDist: compassMark.querySelector('span'),
            wDist: worldMark.querySelector('span'),
            lastD: -1,
            lastC: 1e9,
            lastW: '',
            vis: null,
          })
        );
      });
    },
    setPrompt(label: string | null, progress: number = 0): void {
      const isOn = Boolean(label);
      if (isOn !== lastDrawn.promptOn) {
        lastDrawn.promptOn = isOn;
        promptEl.classList.toggle('on', isOn);
        ctx.input.setPrompt?.(isOn || Boolean(lastDrawn.pick && ctx.pickups?.focus.needed));
      }
      if (!isOn) {
        return;
      }
      const keyLabel = useKeyLabel();
      if (keyLabel !== lastDrawn.promptKey) {
        lastDrawn.promptKey = keyLabel;
        readDefined(promptKeyLabel).textContent = keyLabel;
        readDefined(promptKeyLabel).classList.toggle('wide', keyLabel.length > 1);
      }
      const promptText = translate('ui.holdPrompt', { key: keyLabel, action: label ?? '' });
      if (promptText !== lastDrawn.promptText) {
        lastDrawn.promptText = promptText;
        readDefined(promptLabel).textContent = promptText;
      }
      const progressStep = Math.round(progress * 200) / 200;
      if (progressStep !== lastDrawn.promptT) {
        lastDrawn.promptT = progressStep;
        readDefined(promptRing).setAttribute(
          'stroke-dashoffset',
          (hudRingCircumference * (1 - progressStep)).toFixed(2),
        );
        promptEl.classList.toggle('busy', progressStep > 0);
      }
    },
    /**
     * Hold-zone meter: `label` with the charge (0..1); `outside` is the label to show while the player is out of the
     * zone (the charge then drains), null while inside. Null label hides it.
     */
    /** True while the hold-to-interact prompt is up (pickups leave the use key to it). */
    interactPrompt(): boolean {
      return Boolean(lastDrawn.promptOn);
    },
    setZone(label: string | null, share: number = 0, outside: string | null = null): void {
      const pct = Math.floor(Math.min(1, Math.max(0, share)) * 100);
      const key = label === null ? '' : `${label}|${outside ?? ''}|${pct}`;
      if (key === lastDrawn.zone) return;
      lastDrawn.zone = key;
      zoneEl.classList.toggle('on', label !== null);
      // The pickup prompt steps below the meter while it shows (they share the space under the crosshair)
      pickEl.classList.toggle('low', label !== null);
      if (label === null) return;
      // Alarm colour only while charge is being lost; before any progress the way there is plain directions
      zoneEl.classList.toggle('out', outside !== null && pct > 0);
      readDefined(zoneLabel).textContent = outside ?? label;
      readDefined(zoneFill).style.width = `${pct}%`;
      readDefined(zonePct).textContent = `${pct.toLocaleString(getLocale())}%`;
    },
    /** If Idle says "radio" only when it's empty (challenging without interruption or crowding in on the mission line), then he says "no". */
    radio(
      text: string,
      secs: number = 4.5,
      opts: { ifIdle?: boolean; fallbackText?: string; mood?: RadioMood } = {},
    ): boolean {
      if (!text || (opts.ifIdle && (currentRadio || radioQueue.length))) {
        return false;
      }
      radioQueue.push({
        text,
        secs,
        ...(opts.fallbackText !== undefined ? { fallbackText: opts.fallbackText } : {}),
        ...(opts.mood !== undefined ? { mood: opts.mood } : {}),
      });
      return true;
    },
    clearRadio(): void {
      radioQueue.length = 0;
      currentRadio = null;
      comms.classList.remove('on');
    },
    warn(text: string, secs: number = 3): void {
      warnBanner.textContent = text;
      warnTimer = secs;
      warnBanner.classList.remove('on');
      void warnBanner.offsetWidth;
      warnBanner.classList.add('on');
    },
    message(text: string, secs: number = 3): void {
      messageEl.textContent = text || '';
      messageTimer = text ? secs : 0;
      messageEl.classList.toggle('on', Boolean(text));
    },
    feed(html: string) {
      const lineEl = hudMakeEl('div', 'h-fl', html);
      feedEl.appendChild(lineEl);
      const line = { el: lineEl, life: 4.2, weak: false };
      for (feedLines.push(line); feedLines.length > 4;) {
        feedLines.shift()?.el.remove();
      }
      return line;
    },
    hitmarker(requested: string = 'hit'): void {
      const kind: HitMarkerKind =
        requested === 'kill' || requested === 'weak' || requested === 'hit' ? requested : 'hit';
      hitMarker.className = `h-hit ${kind}`;
      const profile = hitMarkerProfile(kind);
      try {
        hitMarker.animate(
          [
            { opacity: 1, transform: `translate(-50%,-50%) scale(${profile.scale})` },
            {
              opacity: 1,
              transform: 'translate(-50%,-50%) scale(1)',
              offset: 0.35,
            },
            { opacity: 0, transform: 'translate(-50%,-50%) scale(0.92)' },
          ],
          {
            duration: profile.durationMs,
            easing: 'ease-out',
          },
        );
      } catch {
        // Element.animate() is missing or throws in some embedders; the flash is cosmetic
      }
    },
    reset(): void {
      radioQueue.length = 0;
      currentRadio = null;
      comms.classList.remove('on');
      for (const line of feedLines) {
        line.el.remove();
      }
      feedLines.length = 0;
      for (const arc of arcMarks) {
        arc.life = 0;
      }
      warnTimer = 0;
      warnBanner.classList.remove('on');
      hud.message('');
      hud.setPrompt(null);
      hud.setObjective('');
      lastDrawn.hp = -1;
    },
    update: updateHudGameplay,
  };
  function updateHudGameplay(dt: number): void {
    updateRadioTyper(dt);
    if (!visible) {
      return;
    }
    const player = ctx.player,
      weapon = ctx.weapon ?? {},
      camera = ctx.camera,
      ads = player.ads || 0;
    if (Boolean(weapon.scoped) !== lastDrawn.scoped) {
      lastDrawn.scoped = Boolean(weapon.scoped);
      scopeEl.classList.toggle('on', lastDrawn.scoped);
    }
    let heading = ((-player.yaw * 180) / Math.PI) % 360;
    if (heading < 0) {
      heading += 360;
    }
    const tapeX =
      Math.round((compassWidth / 2 - (heading - hudTapeMinDeg) * hudTapePxPerDeg) * 2) / 2;
    if (tapeX !== lastDrawn.tapeX) {
      lastDrawn.tapeX = tapeX;
      compassTape.style.transform = `translate3d(${tapeX}px,0,0)`;
    }
    const headingDeg = Math.round(heading) % 360;
    if (headingDeg !== lastDrawn.head) {
      lastDrawn.head = headingDeg;
      headingLabel.textContent = String(headingDeg).padStart(3, '0');
    }
    const marksOn = ads < 0.5;
    if (marksOn !== lastDrawn.marksOn) {
      lastDrawn.marksOn = marksOn;
      worldMarks.classList.toggle('off', !marksOn);
    }
    if (markers.length) {
      camera.updateMatrixWorld();
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
      const markEdge = compassWidth / 2 - 14;
      for (const marker of markers) {
        const dx = marker.pos.x - player.pos.x,
          dz = marker.pos.z - player.pos.z,
          distance = Math.round(Math.hypot(dx, dz));
        if (distance !== marker.lastD) {
          marker.lastD = distance;
          const distanceText = distance + 'm';
          if (marker.cDist) {
            marker.cDist.textContent = distanceText;
          }
          if (marker.wDist) {
            marker.wDist.textContent = distanceText;
          }
        }
        let bearing = (Math.atan2(dx, -dz) * 180) / Math.PI - heading;
        bearing = ((bearing + 540) % 360) - 180;
        const compassX = Math.round(
          Math.max(-markEdge, Math.min(markEdge, bearing * hudTapePxPerDeg)),
        );
        if (compassX !== marker.lastC) {
          marker.lastC = compassX;
          marker.cEl.style.transform = `translate3d(${compassX}px,0,0)`;
          marker.cEl.classList.toggle('edge', Math.abs(compassX) >= markEdge);
        }
        projected
          .set(marker.pos.x, marker.pos.y + (marker.kind === 'extract' ? 1.2 : 1.9), marker.pos.z)
          .project(camera);
        let offscreen = false;
        if (projected.z > 1) {
          offscreen = true;
          projected.x = -projected.x;
          projected.y = -projected.y;
        }
        if (offscreen || Math.abs(projected.x) > 0.9 || Math.abs(projected.y) > 0.82) {
          offscreen = true;
          const edgeScale = Math.max(
            Math.abs(projected.x) / 0.9,
            Math.abs(projected.y) / 0.82,
            0.001,
          );
          projected.x /= edgeScale;
          projected.y /= edgeScale;
          if (projected.z > 1) {
            const rescale = Math.max(Math.abs(projected.x) / 0.9, Math.abs(projected.y) / 0.82);
            if (rescale < 0.999) {
              projected.x /= rescale;
              projected.y /= rescale;
            }
          }
        }
        const screenX = Math.round((projected.x * 0.5 + 0.5) * viewWidth);
        const screenY = Math.round((-projected.y * 0.5 + 0.5) * viewHeight);
        const nearCenter = !offscreen && Math.hypot(projected.x, projected.y * 0.6) < 0.16,
          screenKey =
            screenX +
            ',' +
            screenY +
            (offscreen ? 'o' : '') +
            (distance < 3 ? 'n' : '') +
            (nearCenter ? 'd' : '');
        if (screenKey !== marker.lastW) {
          marker.lastW = screenKey;
          marker.wEl.style.transform = `translate3d(${screenX}px,${screenY}px,0)`;
          marker.wEl.classList.toggle('offscreen', offscreen);
          marker.wEl.classList.toggle('near', distance < 3);
          marker.wEl.classList.toggle('dim', nearCenter);
        }
      }
    }
    if (ctx.pickups) {
      updatePickupMarks(camera);
    }
    const crossOn = ads <= 0.6 && player.alive && weapon.state !== 'reloading_hidden';
    if (crossOn !== lastDrawn.crossOn) {
      lastDrawn.crossOn = crossOn;
      crosshair.classList.toggle('off', !crossOn || Boolean(weapon.scoped));
    }
    if (crossOn) {
      const spread = typeof weapon.spread === 'number' ? weapon.spread : 0.012,
        halfFov = (camera.fov * Math.PI) / 360;
      let gap =
        (Math.tan(spread) / Math.tan(halfFov)) * (viewHeight / 2) + 4 + (player.sprinting ? 10 : 0);
      gap = Math.round(Math.max(4, Math.min(70, gap)) * 2) / 2;
      if (gap !== lastDrawn.gap) {
        lastDrawn.gap = gap;
        readDefined(crosshairArms[0]).style.transform =
          `translate3d(-50%,${-gap}px,0) translateY(-100%)`;
        readDefined(crosshairArms[1]).style.transform = `translate3d(-50%,${gap}px,0)`;
        readDefined(crosshairArms[2]).style.transform =
          `translate3d(${-gap}px,-50%,0) translateX(-100%)`;
        readDefined(crosshairArms[3]).style.transform = `translate3d(${gap}px,-50%,0)`;
      }
    }
    const magSize = Math.max(1, Math.min(60, (weapon.magSize ?? 0) | 0 || 30)),
      ammo = Math.max(0, (weapon.ammo ?? 0) | 0),
      reserve = Math.max(0, (weapon.reserve ?? 0) | 0);
    if (magSize !== lastDrawn.mag) {
      lastDrawn.mag = magSize;
      readDefined(ammoPipsEl).innerHTML = '<i></i>'.repeat(magSize);
      ammoPips = [...readDefined(ammoPipsEl).children];
      lastDrawn.ammo = -1;
    }
    if (ammo !== lastDrawn.ammo) {
      lastDrawn.ammo = ammo;
      readDefined(ammoCount).textContent = String(ammo).padStart(2, '0');
      for (let pipIndex = 0; pipIndex < ammoPips.length; pipIndex += 1) {
        const pip = ammoPips[pipIndex];
        if (pip) {
          pip.className = pipIndex < ammo ? '' : 'off';
        }
      }
    }
    if (reserve !== lastDrawn.reserve) {
      lastDrawn.reserve = reserve;
      readDefined(reserveCount).textContent = String(reserve).padStart(3, '0');
    }
    if (weapon.name !== lastDrawn.name) {
      lastDrawn.name = weapon.name ?? null;
      readDefined(weaponNameEl).textContent = weapon.name || '';
    }
    // Take the words in the current language and cut the language and change it.
    const loadout = (ctx as { loadout?: { launcher?: boolean; grenades?: number; emps?: number } })
      .loadout;
    const modeKey =
      (weapon as { weaponClass?: string }).weaponClass === 'shotgun'
        ? 'ui.firePump'
        : weapon.fireMode === 'semi'
          ? 'ui.fireSemi'
          : 'ui.fireAuto';
    const fireModeText =
      translate(modeKey) +
      (loadout?.launcher ? ` · ${translate('ui.launcher')} ${loadout.grenades ?? 0}` : '') +
      (loadout ? ` · ${translate('ui.emp')} ${loadout.emps ?? 0}` : '');
    // Touch mode button: only for a weapon with two fire modes, labelled with the one in use
    const modeBtn = weapon.fireModes && weapon.fireModes.length > 1 ? (weapon.fireMode ?? '') : '';
    const btn =
      modeBtn !== lastDrawn.modeBtn ? document.querySelector<HTMLElement>('.t-mode') : null;
    // The touch UI is built on the first touch, possibly mid-mission: remember the state only once it is drawn
    if (btn) {
      lastDrawn.modeBtn = modeBtn;
      btn.classList.toggle('none', !modeBtn);
      const label = btn.querySelector('span');
      if (label && modeBtn)
        label.textContent = translate(modeBtn === 'semi' ? 'ui.fireSemi' : 'ui.fireAuto');
    }
    if (fireModeText !== lastDrawn.fireMode) {
      lastDrawn.fireMode = fireModeText;
      readDefined(fireModeEl).textContent = fireModeText;
    }
    const weaponSlots = (
      weapon as {
        slots?: readonly {
          slot: number;
          shortName: string;
          ammo: number;
          reserve: number;
          active: boolean;
        }[];
      }
    ).slots;
    if (weaponSlots && weaponSlots.length > 1 && weaponSlotsEl) {
      let slotsKey = '';
      for (let i = 0; i < weaponSlots.length; i += 1) {
        const s = weaponSlots[i]!;
        slotsKey += `${s.slot}:${s.active ? 1 : 0}:${s.ammo + s.reserve > 0 ? 1 : 0}|`;
      }
      if (slotsKey !== lastDrawn.slotsKey) {
        lastDrawn.slotsKey = slotsKey;
        if (weaponSlotsEl.children.length !== weaponSlots.length) {
          weaponSlotsEl.textContent = '';
          for (let i = 0; i < weaponSlots.length; i += 1) {
            const s = weaponSlots[i]!;
            const el = document.createElement('span');
            const num = document.createElement('b');
            num.textContent = String(s.slot);
            el.append(num, ` ${s.shortName}`);
            // input.ts: on touch a tap on the slot selects it
            el.dataset['slot'] = String(s.slot);
            weaponSlotsEl.appendChild(el);
          }
        }
        for (let i = 0; i < weaponSlots.length; i += 1) {
          const s = weaponSlots[i]!;
          const el = weaponSlotsEl.children[i];
          if (el) {
            el.className = s.active ? 'on' : s.ammo + s.reserve <= 0 ? 'empty' : '';
          }
        }
      }
    }
    const lowAmmo = ammo <= Math.ceil(magSize * 0.27),
      cue = ((): string => {
        if (weapon.state === 'reloading') {
          return translate('ui.reloading');
        }
        if (ammo === 0) {
          if (reserve > 0) {
            if (ctx.input.touch) {
              return translate('ui.reloadHint');
            }
            return translate('ui.reloadKeyHint');
          }
          return translate('ui.empty');
        }
        if (lowAmmo) {
          return translate('ui.lowAmmo');
        }
        return '';
      })();
    if (cue !== lastDrawn.cue) {
      lastDrawn.cue = cue;
      readDefined(ammoCueEl).textContent = cue;
      readDefined(ammoCueEl).className =
        `h-cue${cue ? ' on' : ''}` + (ammo === 0 && weapon.state !== 'reloading' ? ' urgent' : '');
    }
    if (lowAmmo !== lastDrawn.low) {
      lastDrawn.low = lowAmmo;
      ammoPanel.classList.toggle('low', lowAmmo);
    }
    const hp = Math.max(0, Math.ceil(player.health)),
      hurt = player.health < player.maxHealth - 0.5;
    if (hp !== lastDrawn.hp) {
      lastDrawn.hp = hp;
      readDefined(healthNumber).textContent = String(hp);
      const litSegments = Math.ceil((hp / player.maxHealth) * healthSegments.length);
      if (litSegments !== lastDrawn.hpSeg) {
        lastDrawn.hpSeg = litSegments;
        for (let segIndex = 0; segIndex < healthSegments.length; segIndex += 1) {
          readDefined(healthSegments[segIndex]).className = segIndex < litSegments ? '' : 'off';
        }
        healthPanel.classList.toggle('crit', litSegments <= 3);
      }
    }
    if (hurt !== lastDrawn.hurt) {
      lastDrawn.hurt = hurt;
      healthPanel.classList.toggle('on', hurt);
    }
    for (const arc of arcMarks) {
      if (arc.life <= 0) {
        if (arc.ang !== 0) {
          arc.ang = 0;
          arc.el.style.opacity = '0';
        }
        continue;
      }
      arc.life -= dt;
      const angle = Math.atan2(arc.src.x - player.pos.x, -(arc.src.z - player.pos.z)) + player.yaw,
        rotation = Math.round((angle * 180) / Math.PI);
      if (rotation !== arc.rot) {
        arc.rot = rotation;
        arc.el.style.transform = `translate(-50%,-50%) rotate(${rotation}deg)`;
      }
      const opacity = Math.round(Math.min(1, Math.max(0, arc.life / 0.6)) * 20) / 20;
      if (opacity !== arc.ang) {
        arc.ang = opacity;
        arc.el.style.opacity = String(opacity);
      }
    }
    if (objectiveShown < objective.length) {
      objectiveTyped += dt * 46;
      const typed = Math.min(objective.length, Math.floor(objectiveTyped));
      if (typed !== objectiveShown) {
        objectiveShown = typed;
        readDefined(objectiveText).textContent = objective.slice(0, typed);
      }
    }
    if (warnTimer > 0) {
      warnTimer -= dt;
      if (warnTimer <= 0) {
        warnBanner.classList.remove('on');
      }
    }
    if (messageTimer > 0) {
      messageTimer -= dt;
      if (messageTimer <= 0) {
        messageEl.classList.remove('on');
      }
    }
    for (let lineIndex = feedLines.length - 1; lineIndex >= 0; lineIndex -= 1) {
      const line = feedLines[lineIndex];
      if (!line) {
        continue;
      }
      line.life -= dt;
      if (line.life <= 0) {
        line.el.remove();
        feedLines.splice(lineIndex, 1);
      } else {
        if (line.life < 0.6 && !line.out) {
          line.out = true;
          line.el.classList.add('out');
        }
      }
    }
  }
  function updateRadioTyper(dt: number): void {
    if (!currentRadio) {
      if (!radioQueue.length) {
        return;
      }
      currentRadio = radioQueue.shift() ?? null;
      if (!currentRadio) {
        return;
      }
      radioShown = 0;
      radioTyped = 0;
      radioHold = currentRadio.secs;
      readDefined(commsText).textContent = '';
      comms.classList.add('on');
      ctx.events.emit(GameEvents.RadioLine, {
        text: currentRadio.text,
        ...(currentRadio.fallbackText !== undefined
          ? { fallbackText: currentRadio.fallbackText }
          : {}),
        ...(currentRadio.mood !== undefined ? { mood: currentRadio.mood } : {}),
      });
    }
    const text = currentRadio.text;
    if (radioShown < text.length) {
      radioTyped += dt * 58;
      const typed = Math.min(text.length, Math.floor(radioTyped));
      if (typed !== radioShown) {
        radioShown = typed;
        readDefined(commsText).textContent = text.slice(0, typed);
      }
    } else {
      radioHold -= dt;
      if (radioHold <= 0) {
        currentRadio = null;
        if (!radioQueue.length) {
          comms.classList.remove('on');
        }
      }
    }
  }
  return (onResize(), hud);
}
const hudSettingsKey = 'cordon.settings.v1',
  hudDefaultSettings: HudSettings = {
    quality: 'auto',
    sens: 1,
    invertY: false,
    aimAssist: false,
    volume: 0.8,
    voice: 'signal',
    mutations: false,
    fov: playerDims.fov,
  },
  hudQualityLevels = ['low', 'medium', 'high', 'ultra'],
  hudVoiceModes: readonly RadioVoiceMode[] = ['signal', 'voice', 'off'];
const hudLoadSettings = function hudLoadSettings() {
  const settings = { ...hudDefaultSettings };
  try {
    const stored = JSON.parse(localStorage.getItem(hudSettingsKey) || 'null');
    if (stored && typeof stored === 'object') {
      if (stored.quality === 'auto' || hudQualityLevels.includes(stored.quality)) {
        settings.quality = stored.quality;
      }
      if (Number.isFinite(stored.sens)) {
        settings.sens = Math.min(3, Math.max(0.2, stored.sens));
      }
      settings.invertY = Boolean(stored.invertY);
      settings.aimAssist = stored.aimAssist === true;
      if (Number.isFinite(stored.volume)) {
        settings.volume = Math.min(1, Math.max(0, stored.volume));
      }
      if (Number.isFinite(stored.fov)) {
        settings.fov = Math.min(95, Math.max(60, stored.fov));
      }
      if ('voice' in stored) {
        settings.voice = normalizeRadioMode(stored.voice);
      }
      if (typeof stored.mutations === 'boolean') {
        settings.mutations = stored.mutations;
      }
    }
  } catch {
    // localStorage is unavailable or holds malformed JSON; fall back to the defaults built above
  }
  return settings;
};
/** The quality preset the player saved in the menu ('' for auto), so boot bakes materials at its size. */
export const savedQualityName = (): string => {
  const { quality } = hudLoadSettings();
  return quality === 'auto' ? '' : quality;
};
const hudSaveSettings = function hudSaveSettings(settings: HudSettings): void {
  try {
    localStorage.setItem(hudSettingsKey, JSON.stringify(settings));
  } catch {
    // localStorage is unavailable or full; settings just do not persist
  }
};

const qualityLabel = (id: string): string => {
  switch (id) {
    case 'low':
      return translate('ui.qualityLow');
    case 'medium':
      return translate('ui.qualityMedium');
    case 'high':
      return translate('ui.qualityHigh');
    case 'ultra':
      return translate('ui.qualityUltra');
    default:
      return translate('ui.qualityDefault');
  }
};
const actionLabelKey = (action: InputAction): MessageKey => {
  switch (action) {
    case 'forward':
      return 'ui.actionForward';
    case 'back':
      return 'ui.actionBack';
    case 'left':
      return 'ui.actionLeft';
    case 'right':
      return 'ui.actionRight';
    case 'jump':
      return 'ui.jump';
    case 'sprint':
      return 'ui.sprint';
    case 'crouch':
      return 'ui.crouch';
    case 'reload':
      return 'ui.reload';
    case 'interact':
      return 'ui.cutRelay';
    case 'melee':
      return 'ui.melee';
    case 'firemode':
      return 'ui.fireMode';
    case 'launcher':
      return 'ui.launcher';
    case 'emp':
      return 'ui.emp';
    case 'pause':
      return 'ui.pause';
    default:
      return 'ui.controls';
  }
};

const hudRebindHtml = (): string => {
  const rows = REBINDABLE_ACTIONS.map((action): string => {
    const code = primaryCodeForAction(action) ?? '—';
    const label = translate(actionLabelKey(action));
    return `<div class="rebind-row"><dt data-i18n="${actionLabelKey(action)}">${label}</dt><dd><button type="button" class="kbd-bind" data-rebind="${action}" aria-label="${label}"><kbd>${formatKeyCode(code)}</kbd></button></dd></div>`;
  }).join('');
  return `<dl class="keys rebind">${rows}</dl>
<p class="panel-note" data-i18n="ui.rebindHint">${translate('ui.rebindHint')}</p>
<r-button class="btn small" data-act="reset-binds" data-i18n="ui.resetBinds">${translate('ui.resetBinds')}</r-button>`;
};

const hudKeysHtml = (): string => `
<div class="keys-static">
<dl class="keys">
  <div><dt data-i18n="ui.look">${translate('ui.look')}</dt><dd data-i18n="ui.lookMouse">${translate('ui.lookMouse')}</dd></div>
  <div><dt data-i18n="ui.fire">${translate('ui.fire')}</dt><dd data-i18n="ui.fireLmb">${translate('ui.fireLmb')}</dd></div>
  <div><dt data-i18n="ui.aim">${translate('ui.aim')}</dt><dd data-i18n="ui.aimRmb">${translate('ui.aimRmb')}</dd></div>
</dl>
</div>
<h4 data-i18n="ui.rebind">${translate('ui.rebind')}</h4>
${hudRebindHtml()}`,
  hudTouchHelpHtml = (): string => `
<dl class="keys">
  <div><dt data-i18n="ui.move">${translate('ui.move')}</dt><dd data-i18n="ui.touchMoveDd">${translate('ui.touchMoveDd')}</dd></div>
  <div><dt data-i18n="ui.look">${translate('ui.look')}</dt><dd data-i18n="ui.touchLookDd">${translate('ui.touchLookDd')}</dd></div>
  <div><dt data-i18n="ui.fire">${translate('ui.fire')}</dt><dd data-i18n="ui.touchFireDd">${translate('ui.touchFireDd')}</dd></div>
  <div><dt data-i18n="ui.aim">${translate('ui.aim')}</dt><dd data-i18n="ui.touchAimDd">${translate('ui.touchAimDd')}</dd></div>
  <div><dt data-i18n="ui.reload">${translate('ui.reload')}</dt><dd data-i18n="ui.touchReloadDd">${translate('ui.touchReloadDd')}</dd></div>
  <div><dt data-i18n="ui.jump">${translate('ui.jump')}</dt><dd data-i18n="ui.touchJumpDd">${translate('ui.touchJumpDd')}</dd></div>
  <div><dt data-i18n="ui.cutRelay">${translate('ui.cutRelay')}</dt><dd data-i18n="ui.touchCutDd">${translate('ui.touchCutDd')}</dd></div>
  <div><dt data-i18n="ui.sprint">${translate('ui.sprint')}</dt><dd data-i18n="ui.touchSprintDd">${translate('ui.touchSprintDd')}</dd></div>
</dl>`;
function mTitleMain(root: MenuRoot, title: MenuActions) {
  // Story order is LEVEL_DEFS order; the last level has no next
  const dailyParam = isDailyDate(root.params.daily) ? root.params.daily : null;
  const levelIds = listLevelIds();
  // Daily runs replace the level from the date: no Continue there (it would reload the same daily map)
  const nextLevelId = dailyParam ? null : (levelIds[levelIds.indexOf(currentLevelId) + 1] ?? null);
  const nextLevelActions = nextLevelId
    ? `<r-button class="btn primary" type="primary" data-act="next-level" data-level="${nextLevelId}"><span data-i18n="ui.continue">${translate('ui.continue')}</span> — <span data-i18n="ui.map.${nextLevelId}">${translate(`ui.map.${nextLevelId}` as MessageKey)}</span></r-button>
      <p class="m-note m-next-brief" data-i18n="${levelKey('ui.nextBrief')}">${translate(levelKey('ui.nextBrief'))}</p>`
    : '';
  /** The UTC date for one round a day (boot has been verified); normally it is nul. */
  const uiRoot = document.getElementById('ui'),
    menuSettings = hudLoadSettings(),
    menu = document.createElement('div');
  menu.className = 'menu';
  menu.dataset['screen'] = 'none';
  menu.innerHTML = `
  <div class="m-veil"></div>

  <section class="m-screen m-title" data-s="title" data-i18n-aria="ui.wordmark" aria-label="${translate('ui.wordmark')}">
    <div class="m-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
    <header class="m-topbar">
      <div class="m-eyebrow"><span class="m-live-dot" aria-hidden="true"></span><span class="m-tag" data-i18n="${levelKey('ui.levelTag')}">${translate(levelKey('ui.levelTag'))}</span><span class="m-eyebrow-code" data-i18n="ui.tag">${translate('ui.tag')}</span><span class="m-sep" aria-hidden="true">/</span><span class="m-dim" data-i18n="${levelKey('ui.dim')}">${translate(levelKey('ui.dim'))}</span>${dailyParam ? `<span class="m-tag m-daily"><span data-i18n="ui.daily">${translate('ui.daily')}</span> ${dailyParam}</span>` : ''}</div>
      <div class="m-telemetry" aria-hidden="true"><span>WEBGPU</span><span class="m-sep">/</span><span>LIVE FEED</span></div>
    </header>
    <div class="m-title-body">
      <div class="m-title-main">
        <h1 class="m-word" data-i18n="ui.wordmark">${translate('ui.wordmark')}</h1>
        <div class="m-rule" aria-hidden="true"><span></span></div>
        <p class="m-premise" data-i18n="ui.premise">${translate('ui.premise')}</p>
        <nav class="m-actions" aria-label="${translate('ui.wordmark')}">
          <r-button class="btn primary" type="primary" data-act="deploy" data-i18n="ui.deploy">${translate('ui.deploy')}</r-button>
          <r-button class="btn m-nav-item" data-index="01" data-act="daily" data-i18n="${dailyParam ? 'ui.dailyLeave' : 'ui.daily'}">${translate(dailyParam ? 'ui.dailyLeave' : 'ui.daily')}</r-button>
          <r-button class="btn m-nav-item" data-index="02" data-act="challenges" data-i18n="ui.challenges">${translate('ui.challenges')}</r-button>
          <r-button class="btn m-nav-item" data-index="03" data-act="settings" data-i18n="ui.settings">${translate('ui.settings')}</r-button>
          <r-button class="btn m-nav-item m-only-narrow" data-index="04" data-act="controls" data-i18n="ui.controls">${translate('ui.controls')}</r-button>
        </nav>
        <p class="m-note" data-i18n="ui.note">${translate('ui.note')}</p>
        <p class="m-source"><a href="https://github.com/chaxus/cordon" target="_blank" rel="noopener">GitHub · chaxus/cordon</a><span aria-hidden="true">/</span><a href="https://chaxus.com/" target="_blank" rel="noopener author">chaxus.com</a></p>
      </div>
      <aside class="m-legend" data-i18n-aria="ui.legendAria" aria-label="${translate('ui.legendAria')}">
        <div><span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> <span data-i18n="ui.move">${translate('ui.move')}</span></span><span><kbd>Mouse</kbd> <span data-i18n="ui.look">${translate('ui.look')}</span></span><span><kbd>LMB</kbd> <span data-i18n="ui.fire">${translate('ui.fire')}</span></span><span><kbd>RMB</kbd> <span data-i18n="ui.aim">${translate('ui.aim')}</span></span><span><kbd>R</kbd> <span data-i18n="ui.reload">${translate('ui.reload')}</span></span></div>
        <div><span><kbd>E</kbd> <span data-i18n="ui.cutRelay">${translate('ui.cutRelay')}</span></span><span><kbd>Space</kbd> <span data-i18n="ui.jump">${translate('ui.jump')}</span></span><span><kbd>Shift</kbd> <span data-i18n="ui.sprint">${translate('ui.sprint')}</span></span><span><kbd>C</kbd> <span data-i18n="ui.crouch">${translate('ui.crouch')}</span></span><span><kbd>Esc</kbd> <span data-i18n="ui.pause">${translate('ui.pause')}</span></span></div>
        <div class="lg-touch"><em data-i18n="ui.touch">${translate('ui.touch')}</em><span data-i18n="ui.touchMove">${translate('ui.touchMove')}</span><span data-i18n="ui.touchLook">${translate('ui.touchLook')}</span><span data-i18n="ui.touchButtons">${translate('ui.touchButtons')}</span></div>
      </aside>
    </div>
  </section>

  <section class="m-screen m-card" data-s="paused" data-i18n-aria="ui.paused" aria-label="${translate('ui.paused')}">
    <div class="m-k" data-i18n="ui.pausedKicker">${translate('ui.pausedKicker')}</div>
    <h2 class="m-h" data-i18n="ui.paused">${translate('ui.paused')}</h2>
    <p class="m-line" data-f="lookmode"></p>
    <div class="m-actions col">
      <r-button class="btn primary" type="primary" data-act="resume" data-i18n="ui.resume">${translate('ui.resume')}</r-button>
      <r-button class="btn" data-act="settings" data-i18n="ui.settings">${translate('ui.settings')}</r-button>
      <r-button class="btn" data-act="controls" data-i18n="ui.controls">${translate('ui.controls')}</r-button>
      <r-button class="btn" data-act="restart" data-i18n="ui.restart">${translate('ui.restart')}</r-button>
    </div>
    <p class="m-source"><a href="https://github.com/chaxus/cordon" target="_blank" rel="noopener">GitHub · chaxus/cordon</a><span aria-hidden="true">/</span><a href="https://chaxus.com/" target="_blank" rel="noopener author">chaxus.com</a></p>
  </section>

  <section class="m-screen m-card m-dead" data-s="dead" data-i18n-aria="ui.dead" aria-label="${translate('ui.dead')}">
    <div class="m-k" data-i18n="ui.deadKicker">${translate('ui.deadKicker')}</div>
    <h2 class="m-h" data-i18n="ui.dead">${translate('ui.dead')}</h2>
    <p class="m-line m-take" data-f="dead-take"></p>
    <dl class="m-stats"><div><dt data-i18n="ui.timeSurvived">${translate('ui.timeSurvived')}</dt><dd data-f="dead-time">00:00</dd></div><div><dt data-i18n="ui.relaysCut">${translate('ui.relaysCut')}</dt><dd data-f="dead-relays">0/3</dd></div></dl>
    <div class="m-actions col"><r-button class="btn primary" type="primary" data-act="retry" data-i18n="ui.retry">${translate('ui.retry')}</r-button>
      <p class="m-note m-act-hint" data-i18n="ui.retryHint">${translate('ui.retryHint')}</p></div>
  </section>

  <section class="m-screen m-card m-debrief" data-s="complete" data-i18n-aria="ui.debrief" aria-label="${translate('ui.debrief')}">
    <div class="m-k" data-i18n="${levelKey('ui.debriefKicker')}">${translate(levelKey('ui.debriefKicker'))}</div>
    <h2 class="m-h" data-i18n="ui.debrief">${translate('ui.debrief')}</h2>
    <p class="m-line m-take" data-f="takeaway"></p>
    <div class="m-rating"><span data-i18n="ui.rating">${translate('ui.rating')}</span><b data-f="rating">${translate('ui.ratingClean')}</b></div>
    <dl class="m-grades">
      <div><dt data-i18n="ui.time">${translate('ui.time')}</dt><dd data-f="g-time">B</dd></div>
      <div><dt data-i18n="ui.gradeStealth">${translate('ui.gradeStealth')}</dt><dd data-f="g-stealth">B</dd></div>
      <div><dt data-i18n="ui.accuracy">${translate('ui.accuracy')}</dt><dd data-f="g-acc">B</dd></div>
      <div><dt data-i18n="ui.gradeDamage">${translate('ui.gradeDamage')}</dt><dd data-f="g-dmg">B</dd></div>
    </dl>
    <dl class="m-stats">
      <div><dt data-i18n="ui.time">${translate('ui.time')}</dt><dd data-f="time">00:00</dd></div>
      <div><dt data-i18n="ui.accuracy">${translate('ui.accuracy')}</dt><dd data-f="acc">0%</dd></div>
      <div><dt data-i18n="ui.kills">${translate('ui.kills')}</dt><dd data-f="kills">0</dd></div>
      <div><dt data-i18n="ui.retries">${translate('ui.retries')}</dt><dd data-f="retries">0</dd></div>
      <div><dt data-i18n="ui.score">${translate('ui.score')}</dt><dd><em class="m-mult" data-f="score-mult"></em><span data-f="score">0</span></dd></div>
    </dl>
    <p class="m-cards" data-f="score-cards" hidden></p>
    <p class="m-ch" data-f="ch-new" hidden></p>
    <div class="m-best" data-f="best" hidden>
      <div class="m-best-k" data-f="best-k"></div>
      <dl class="m-stats">
        <div><dt data-i18n="ui.bestTime">${translate('ui.bestTime')}</dt><dd><em class="m-new" data-f="best-time-new" data-i18n="ui.newRecord" hidden>${translate('ui.newRecord')}</em><span data-f="best-time">00:00</span></dd></div>
        <div><dt data-i18n="ui.bestScore">${translate('ui.bestScore')}</dt><dd><em class="m-new" data-f="best-score-new" data-i18n="ui.newRecord" hidden>${translate('ui.newRecord')}</em><span data-f="best-score">0</span></dd></div>
        <div><dt data-i18n="ui.bestRating">${translate('ui.bestRating')}</dt><dd><em class="m-new" data-f="best-tier-new" data-i18n="ui.newRecord" hidden>${translate('ui.newRecord')}</em><span data-f="best-rating"></span></dd></div>
      </dl>
    </div>
    <div class="m-actions col">${nextLevelActions}<r-button class="btn${nextLevelId ? '' : ' primary'}"${nextLevelId ? '' : ' type="primary"'} data-act="redeploy" data-i18n="ui.redeploy">${translate('ui.redeploy')}</r-button>
      <p class="m-note m-act-hint" data-i18n="ui.redeployHint">${translate('ui.redeployHint')}</p></div>
  </section>

  <div class="panel" role="dialog" aria-modal="true" data-i18n-aria="ui.panelAria" aria-label="${translate('ui.panelAria')}" tabindex="-1" hidden>
    <header class="panel-h">
      <div class="tabs" role="tablist">
        <button class="tab" role="tab" data-tab="settings" aria-selected="true" data-i18n="ui.settings">${translate('ui.settings')}</button>
        <button class="tab" role="tab" data-tab="controls" aria-selected="false" data-i18n="ui.controls">${translate('ui.controls')}</button>
        <button class="tab" role="tab" data-tab="challenges" aria-selected="false" data-i18n="ui.challenges">${translate('ui.challenges')}</button>
      </div>
      <r-button class="btn small" data-act="close-panel" data-i18n="ui.close">${translate('ui.close')}</r-button>
    </header>
    <div class="panel-b" data-pane="settings">
      <div class="row row-lang"><label id="l-lang" data-i18n="ui.language">${translate('ui.language')}</label>
        <r-select id="s-lang" class="locale-select" data-act="locale" trigger="click" dropdownsurface="solid" dropdownclass="locale-select-dropdown" value="${getLocale()}" defaultvalue="${getLocale()}" aria-labelledby="l-lang">
          ${LOCALES.map(
            (l) => `<r-option value="${l.code}" lang="${l.code}">${l.label}</r-option>`,
          ).join('')}
        </r-select>
      </div>
      <div class="row"><label id="l-map" data-i18n="ui.map">${translate('ui.map')}</label>
        <div class="seg" role="group" aria-labelledby="l-map">
          ${listLevelIds()
            .map(
              (id) =>
                // The map of a daily game is determined by the date.
                `<button type="button" data-act="level-pick" data-level="${id}" data-i18n="ui.map.${id}" aria-pressed="${id === currentLevelId}"${dailyParam ? ' disabled' : ''}>${translate(`ui.map.${id}` as MessageKey)}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="row"><label id="l-q" data-i18n="ui.graphics">${translate('ui.graphics')}</label>
        <div class="seg" role="group" aria-labelledby="l-q">${hudQualityLevels.map((level: string): string => `<button data-q="${level}" data-i18n-q="${level}" aria-pressed="false">${qualityLabel(level)}</button>`).join('')}</div></div>
      <div class="row"><label for="s-sens" data-i18n="ui.sensitivity">${translate('ui.sensitivity')}</label><div class="slider"><input id="s-sens" type="range" min="0.2" max="3" step="0.05"><output data-o="sens"></output></div></div>
      <div class="row"><label id="l-inv" data-i18n="ui.invertY">${translate('ui.invertY')}</label><button class="toggle" data-act="invert" aria-labelledby="l-inv" aria-pressed="false"><i></i><span>${translate('ui.off')}</span></button></div>
      <div class="row"><label id="l-aim" data-i18n="ui.aimAssist">${translate('ui.aimAssist')}</label><button class="toggle" data-act="aim-assist" aria-labelledby="l-aim" aria-pressed="false"><i></i><span>${translate('ui.off')}</span></button></div>
      <div class="row"><label for="s-vol" data-i18n="ui.volume">${translate('ui.volume')}</label><div class="slider"><input id="s-vol" type="range" min="0" max="100" step="1"><output data-o="vol"></output></div></div>
      <div class="row"><label id="l-voice" data-i18n="ui.radioVoice">${translate('ui.radioVoice')}</label>
        <div class="seg" role="group" aria-labelledby="l-voice">${hudVoiceModes
          .map((mode) => {
            const key: MessageKey =
              mode === 'signal' ? 'ui.radioSignal' : mode === 'voice' ? 'ui.radioSpeech' : 'ui.off';
            return `<button data-vmode="${mode}" data-i18n="${key}" aria-pressed="${mode === 'signal'}">${translate(key)}</button>`;
          })
          .join('')}</div></div>
      <div class="row"><label id="l-mut" data-i18n="ui.mutations">${translate('ui.mutations')}</label><button class="toggle" data-act="mutations" aria-labelledby="l-mut" aria-pressed="false"><i></i><span>${translate('ui.off')}</span></button></div>
      <div class="row"><label for="s-fov" data-i18n="ui.fov">${translate('ui.fov')}</label><div class="slider"><input id="s-fov" type="range" min="60" max="95" step="1"><output data-o="fov"></output></div></div>
      <div class="row" data-row="fs"><label id="l-fs" data-i18n="ui.display">${translate('ui.display')}</label><r-button class="btn small" data-act="fullscreen" aria-label="${translate('ui.display')} ${translate('ui.enterFs')}"><span id="fs-t">${translate('ui.enterFs')}</span></r-button></div>
      <h3 data-i18n="ui.a11y">${translate('ui.a11y')}</h3>
      <div class="row"><label id="l-hc" data-i18n="ui.highContrast">${translate('ui.highContrast')}</label><button class="toggle" data-act="a11y-contrast" aria-labelledby="l-hc" aria-pressed="false"><i></i><span>${translate('ui.off')}</span></button></div>
      <div class="row"><label id="l-rm" data-i18n="ui.reduceMotion">${translate('ui.reduceMotion')}</label><button class="toggle" data-act="a11y-motion" aria-labelledby="l-rm" aria-pressed="false"><i></i><span>${translate('ui.off')}</span></button></div>
      <p class="panel-note" data-f="qnote"></p>
      <p class="panel-note"><a href="/licenses.txt" target="_blank" rel="noopener" data-i18n="ui.licences">${translate('ui.licences')}</a></p>
    </div>
    <div class="panel-b" data-pane="controls" hidden>
      <h3 data-i18n="ui.kbMouse">${translate('ui.kbMouse')}</h3>${hudKeysHtml()}
      <p class="panel-note" data-i18n-html="ui.controlsNote">${translate('ui.controlsNote')}</p>
      <h3 data-i18n="ui.touch">${translate('ui.touch')}</h3>${hudTouchHelpHtml()}
      <h3 data-i18n="ui.gamepad">${translate('ui.gamepad')}</h3>
      <p class="panel-note" data-i18n="ui.gamepadNote">${translate('ui.gamepadNote')}</p>
    </div>
    <div class="panel-b" data-pane="challenges" data-f="ch-pane" hidden></div>
  </div>

  <div class="loc-card" aria-hidden="true"><i></i><b data-i18n="${levelKey('ui.locTitle')}">${translate(levelKey('ui.locTitle'))}</b><span data-i18n="ui.locSub">${translate('ui.locSub')}</span><small class="loc-note" data-i18n="${levelKey('ui.locNote')}">${translate(levelKey('ui.locNote'))}</small><em class="loc-mut" data-f="loc-mut" hidden></em></div>
`;
  readDefined(uiRoot).appendChild(menu);
  loadA11y();
  const query = (selector: string) => menu.querySelector(selector) as HTMLElement,
    queryAll = (selector: string) => [...menu.querySelectorAll(selector)] as HTMLElement[],
    panel = query('.panel'),
    locationCardEl = query('.loc-card'),
    field = (name: string) => menu.querySelector<HTMLElement>(`[data-f="${name}"]`),
    sensInput = query('#s-sens') as HTMLInputElement,
    volumeInput = query('#s-vol') as HTMLInputElement,
    fovInput = query('#s-fov') as HTMLInputElement;
  let currentScreen = 'none',
    returnFocus: HTMLElement | null = null,
    listeningAction: string | null = null;
  const syncSettingsFromDom = function syncSettingsFromDom(only: string | null = null): void {
    if (!only || only === 'sens') {
      root.input.sensitivity = menuSettings.sens;
    }
    if (!only || only === 'invertY') {
      root.input.invertY = menuSettings.invertY;
    }
    if (!only || only === 'aimAssist') {
      root.input.aimAssist = menuSettings.aimAssist;
    }
    if (!only || only === 'volume') {
      try {
        if (root.audio && root.audio.setVolume) {
          root.audio.setVolume(menuSettings.volume);
        }
      } catch (error: unknown) {
        log.error(error);
      }
    }
    if (!only || only === 'voice') {
      root.audio?.setVoice?.(menuSettings.voice);
    }
    if ((!only || only === 'fov') && root.player && root.player.setFov) {
      root.player.setFov(menuSettings.fov);
    }
    if (
      only === 'quality' ||
      (!only &&
        menuSettings.quality !== 'auto' &&
        !root.params.shot &&
        !root.params.q &&
        menuSettings.quality !== (root.quality && root.quality.name))
    ) {
      const preset = atKey(qualityPresets, menuSettings.quality);
      if (preset) {
        try {
          if (root.render && root.render.setQuality) {
            root.render.setQuality({ ...preset });
          } else {
            root.quality = { ...preset };
          }
        } catch (error: unknown) {
          log.error('[game] setQuality failed', error);
        }
      }
    }
  };
  const applyQualityLabel = function applyQualityLabel(): void {
    const activeQuality =
      menuSettings.quality === 'auto' ? root.quality && root.quality.name : menuSettings.quality;
    for (const button of queryAll('.seg button[data-q]')) {
      button.setAttribute('aria-pressed', String(button.dataset['q'] === activeQuality));
    }
    sensInput.value = String(menuSettings.sens);
    volumeInput.value = String(Math.round(menuSettings.volume * 100));
    fovInput.value = String(menuSettings.fov);
    query('[data-o="sens"]').textContent = menuSettings.sens.toFixed(2) + '×';
    query('[data-o="vol"]').textContent = Math.round(menuSettings.volume * 100) + '%';
    query('[data-o="fov"]').textContent = Math.round(menuSettings.fov) + '°';
    const syncToggle = (sel: string, on: boolean): void => {
      const btn = menu.querySelector<HTMLElement>(sel);
      if (!btn) {
        return;
      }
      btn.setAttribute('aria-pressed', String(on));
      const span = btn.querySelector('span');
      if (span) {
        span.textContent = on ? translate('ui.on') : translate('ui.off');
      }
    };
    syncToggle('[data-act="invert"]', menuSettings.invertY);
    syncToggle('[data-act="aim-assist"]', menuSettings.aimAssist);
    for (const button of queryAll('.seg button[data-vmode]')) {
      button.setAttribute('aria-pressed', String(button.dataset['vmode'] === menuSettings.voice));
    }
    syncToggle('[data-act="mutations"]', menuSettings.mutations);
    syncToggle('[data-act="a11y-contrast"]', a11y.highContrast);
    syncToggle('[data-act="a11y-motion"]', a11y.reduceMotion);
    readDefined(field('qnote')).textContent = ((): string => {
      if (menuSettings.quality === 'auto') {
        return translate('ui.qnoteAuto', { quality: qualityLabel(activeQuality || 'default') });
      }
      return translate('ui.qnoteManual');
    })();
  };
  sensInput.addEventListener('input', (): void => {
    menuSettings.sens = +sensInput.value;
    syncSettingsFromDom('sens');
    applyQualityLabel();
    hudSaveSettings(menuSettings);
  });
  volumeInput.addEventListener('input', (): void => {
    menuSettings.volume = +volumeInput.value / 100;
    syncSettingsFromDom('volume');
    applyQualityLabel();
    hudSaveSettings(menuSettings);
  });
  fovInput.addEventListener('input', (): void => {
    menuSettings.fov = +fovInput.value;
    syncSettingsFromDom('fov');
    applyQualityLabel();
    hudSaveSettings(menuSettings);
  });
  const fullscreenRow = query('[data-row="fs"]'),
    fullscreenLabel = query('#fs-t'),
    getFullscreenElement = () =>
      document.fullscreenElement ?? document.webkitFullscreenElement ?? null,
    fullscreenTarget = document.getElementById('app') ?? document.documentElement;
  if (
    !(
      fullscreenTarget &&
      document.fullscreenEnabled !== false &&
      document.webkitFullscreenEnabled !== false
    )
  ) {
    fullscreenRow.hidden = true;
  }
  const showFullscreenUnavailable = function showFullscreenUnavailable(): void {
    fullscreenLabel.textContent = translate('ui.fsUnavailable');
  };
  const toggleFullscreen = function toggleFullscreen(): void {
    try {
      if (getFullscreenElement()) {
        if (document.exitFullscreen) {
          void document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          void document.webkitExitFullscreen();
        }
        return;
      }
      const request = fullscreenTarget.requestFullscreen
        ? fullscreenTarget.requestFullscreen()
        : fullscreenTarget.webkitRequestFullscreen
          ? fullscreenTarget.webkitRequestFullscreen()
          : undefined;
      void Promise.resolve(request).catch(showFullscreenUnavailable);
    } catch {
      showFullscreenUnavailable();
    }
  };
  const syncFullscreenLabel = (): void => {
    fullscreenLabel.textContent = ((): string => {
      if (getFullscreenElement()) {
        return translate('ui.exitFs');
      }
      return translate('ui.enterFs');
    })();
    // r-button passes the host's a Nauru-label only to the inside role=button, aria-labelledby Go on.
    fullscreenLabel.parentElement?.setAttribute(
      'aria-label',
      `${translate('ui.display')} ${fullscreenLabel.textContent}`,
    );
  };
  document.addEventListener('fullscreenchange', syncFullscreenLabel);
  document.addEventListener('webkitfullscreenchange', syncFullscreenLabel);
  /** Change the map to restart (physical, level-building at start-up): Write down the selection, take ?level= reload. */
  const pickLevel = (id: string): void => {
    if (!id || !listLevelIds().includes(id)) {
      return;
    }
    try {
      localStorage.setItem(LEVEL_STORAGE_KEY, id);
    } catch {
      // Unable to save and switch, this time on URL parameters
    }
    // Point is the current map: write down the selection only (?level= Clearly different from stored) and not reopen
    if (id === currentLevelId) {
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('level', id);
    location.assign(url.toString());
  };
  const syncLocaleSelect = (): void => {
    const loc = getLocale();
    const select = menu.querySelector<HTMLElement & { value?: string }>(
      'r-select[data-act="locale"]',
    );
    if (select !== null && select.value !== loc) {
      select.value = loc;
      select.setAttribute('value', loc);
    }
  };
  const refreshMenuCopy = (): void => {
    for (const node of menu.querySelectorAll<HTMLElement>('[data-i18n]')) {
      const key = node.getAttribute('data-i18n');
      if (key !== null) {
        node.textContent = translate(key as MessageKey);
      }
    }
    for (const node of menu.querySelectorAll<HTMLElement>('[data-i18n-html]')) {
      const key = node.getAttribute('data-i18n-html');
      if (key !== null) {
        node.innerHTML = translate(key as MessageKey);
      }
    }
    for (const node of menu.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
      const key = node.getAttribute('data-i18n-aria');
      if (key !== null) {
        node.setAttribute('aria-label', translate(key as MessageKey));
      }
    }
    for (const node of menu.querySelectorAll<HTMLElement>('[data-i18n-q]')) {
      const q = node.getAttribute('data-i18n-q');
      if (q !== null) {
        node.textContent = qualityLabel(q);
      }
    }
    refreshControlsPane();
    for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-hud]')) {
      const key = node.getAttribute('data-i18n-hud');
      if (key !== null) {
        node.textContent = translate(key as MessageKey);
      }
    }
    syncFullscreenLabel();
    applyQualityLabel();
    syncLocaleSelect();
    root.events.emit(GameEvents.LocaleChanged, { locale: getLocale() });
  };
  const refreshControlsPane = (): void => {
    const kbPane = menu.querySelector('[data-pane="controls"]');
    if (!kbPane) {
      return;
    }
    const wasHidden = (kbPane as HTMLElement).hidden;
    kbPane.innerHTML = `<h3 data-i18n="ui.kbMouse">${translate('ui.kbMouse')}</h3>${hudKeysHtml()}
      <p class="panel-note" data-i18n-html="ui.controlsNote">${translate('ui.controlsNote')}</p>
      <h3 data-i18n="ui.touch">${translate('ui.touch')}</h3>${hudTouchHelpHtml()}
      <h3 data-i18n="ui.gamepad">${translate('ui.gamepad')}</h3>
      <p class="panel-note" data-i18n="ui.gamepadNote">${translate('ui.gamepadNote')}</p>`;
    (kbPane as HTMLElement).hidden = wasHidden;
    if (listeningAction) {
      const btn = kbPane.querySelector<HTMLElement>(`[data-rebind="${listeningAction}"]`);
      if (btn) {
        btn.classList.add('listening');
        const kbd = btn.querySelector('kbd');
        if (kbd) {
          kbd.textContent = translate('ui.rebindListening');
        }
      }
    }
  };
  onLocaleChange(refreshMenuCopy);
  onLocaleChange(renderChallenges);
  onKeybindsChange(() => {
    refreshControlsPane();
  });
  syncLocaleSelect();
  const openPanel = function openPanel(tab: string): void {
    returnFocus = (() => {
      if (document.activeElement instanceof HTMLElement) {
        return document.activeElement;
      }
      return null;
    })();
    panel.hidden = false;
    selectTab(tab || 'settings');
    try {
      panel.focus({ preventScroll: true });
    } catch {
      // focus() can throw on detached elements; focus is cosmetic here
    }
  };
  const closePanel = function closePanel(): boolean {
    return ((): boolean => {
      if (panel.hidden) {
        return false;
      }
      return (
        (panel.hidden = true),
        ((): void => {
          if (returnFocus && menu.contains(returnFocus)) {
            return returnFocus.focus();
          }
          return focusPrimaryBtn();
        })(),
        true
      );
    })();
  };
  /** Challenge panel: progress, start-up equipment (to be unlocked 19. Each time you open, cut, and change your equipment, redraw. */
  function renderChallenges(): void {
    const pane = field('ch-pane');
    if (!pane) {
      return;
    }
    const state = loadChallengeState(),
      unlocked = unlockedLoadout(state.done.length);
    const gear = LOADOUT.map(({ id, need }) => {
      const open = unlocked.includes(id),
        on = state.equipped.includes(id);
      return `<div class="row"><label id="l-g-${id}">${translate(`ui.gear.${id}` as const)}<small>${
        open ? translate(`ui.gearDesc.${id}` as const) : translate('ui.unlocksAt', { n: need })
      }</small></label><button class="toggle" data-act="gear" data-gear="${id}" aria-labelledby="l-g-${id}" aria-pressed="${on}"${
        open ? '' : ' disabled'
      }><i></i><span>${translate(on ? 'ui.on' : 'ui.off')}</span></button></div>`;
    }).join('');
    const list = CHALLENGES.map(({ id }) => {
      const done = state.done.includes(id);
      return `<li class="${done ? 'done' : ''}"><i aria-hidden="true">${done ? '✓' : ''}</i>${translate(`ui.ch.${id}` as const)}</li>`;
    }).join('');
    pane.innerHTML = `<h3>${translate('ui.loadout')}</h3>${gear}<p class="panel-note">${translate(
      'ui.loadoutNote',
    )}</p><h3>${translate('ui.challengesDone', { n: state.done.length, total: CHALLENGES.length })}</h3><ul class="ch-list">${list}</ul>`;
  }
  function toggleGear(id: LoadoutId): void {
    const state = loadChallengeState();
    if (!unlockedLoadout(state.done.length).includes(id)) {
      return;
    }
    const equipped = state.equipped.includes(id)
      ? state.equipped.filter((g) => g !== id)
      : [...state.equipped, id];
    saveChallengeState({ ...state, equipped });
    renderChallenges();
    // Redraw the button. Focus back on the button. Keyboard operation doesn't lose position.
    menu.querySelector<HTMLElement>(`[data-act="gear"][data-gear="${id}"]`)?.focus();
  }
  function selectTab(tab: string): void {
    if (tab === 'challenges') {
      renderChallenges();
    }
    for (const tabButton of queryAll('.tab')) {
      tabButton.setAttribute('aria-selected', String(tabButton.dataset['tab'] === tab));
    }
    for (const pane of queryAll('.panel-b')) {
      pane.hidden = pane.dataset['pane'] !== tab;
    }
  }
  function focusPrimaryBtn(): void {
    const primary = menu.querySelector<HTMLElement>(
      `.m-screen[data-s="${currentScreen}"] .btn.primary`,
    );
    if (primary) {
      try {
        primary.focus({ preventScroll: true });
      } catch {
        // focus() can throw on detached elements; focus is cosmetic here
      }
    }
  }
  const localeSelect = menu.querySelector<HTMLElement>('r-select[data-act="locale"]');
  // r-select `change` is element-only (does not bubble); bind on the host.
  localeSelect?.addEventListener('change', (event: Event): void => {
    const detail = (event as CustomEvent<{ value?: string }>).detail;
    const code = detail?.value ?? localeSelect.getAttribute('value') ?? '';
    if (isAppLocale(code) && code !== getLocale()) {
      setLocale(code);
      syncLocaleSelect();
    }
  });
  // ranui options carry native `title` tooltips; inject a sheet so selected = bone chip like `.seg`.
  const localeOptionSheet = [
    '.ranui-dropdown-option-selected{background-color:var(--bone)!important;color:var(--ink)!important}',
    '.ranui-dropdown-option-selected .ranui-dropdown-option-item-content{color:var(--ink)!important}',
    '.ranui-dropdown-option-selected:after{background-color:var(--ink)!important}',
    '.ranui-dropdown-option-active:not(.ranui-dropdown-option-selected){background-color:rgba(255,255,255,.08)!important;color:var(--bone)!important}',
    '.ranui-dropdown-option-active:not(.ranui-dropdown-option-selected) .ranui-dropdown-option-item-content{color:var(--bone)!important}',
  ].join('');
  localeSelect?.addEventListener('show', (): void => {
    for (const item of document.querySelectorAll<HTMLElement>(
      'r-dropdown.locale-select-dropdown r-dropdown-item',
    )) {
      item.removeAttribute('title');
      if (item.getAttribute('sheet') !== localeOptionSheet) {
        item.setAttribute('sheet', localeOptionSheet);
      }
    }
  });
  menu.addEventListener('click', (event: MouseEvent): void => {
    const button = (() => {
      if (event.target instanceof Element) {
        return event.target.closest<HTMLElement>('button, r-button');
      }
      return null;
    })();
    if (!button || !menu.contains(button)) {
      return;
    }
    root.events.emit(GameEvents.UiClick, {});
    if (button.dataset['q']) {
      menuSettings.quality = button.dataset['q'] || menuSettings.quality;
      syncSettingsFromDom('quality');
      applyQualityLabel();
      hudSaveSettings(menuSettings);
      return;
    }
    if (button.dataset['vmode']) {
      menuSettings.voice = normalizeRadioMode(button.dataset['vmode']);
      syncSettingsFromDom('voice');
      applyQualityLabel();
      hudSaveSettings(menuSettings);
      return;
    }
    if (button.dataset['tab']) {
      selectTab(button.dataset['tab']);
      return;
    }
    const act = button.dataset['act'];
    if (act === 'challenges') {
      openPanel('challenges');
      return;
    }
    if (act === 'gear') {
      toggleGear(button.dataset['gear'] as LoadoutId);
      return;
    }
    if (act === 'settings') {
      openPanel('settings');
    } else {
      if (act === 'controls') {
        openPanel('controls');
      } else {
        if (act === 'close-panel') {
          closePanel();
        } else {
          if (act === 'invert') {
            menuSettings.invertY = !menuSettings.invertY;
            syncSettingsFromDom('invertY');
            applyQualityLabel();
            hudSaveSettings(menuSettings);
          } else if (act === 'aim-assist') {
            menuSettings.aimAssist = !menuSettings.aimAssist;
            syncSettingsFromDom('aimAssist');
            applyQualityLabel();
            hudSaveSettings(menuSettings);
          } else if (act === 'mutations') {
            // Effective at the next deployment and this is the same.
            menuSettings.mutations = !menuSettings.mutations;
            applyQualityLabel();
            hudSaveSettings(menuSettings);
          } else if (act === 'a11y-contrast') {
            setA11y({ highContrast: !a11y.highContrast });
            applyQualityLabel();
          } else if (act === 'a11y-motion') {
            setA11y({ reduceMotion: !a11y.reduceMotion });
            applyQualityLabel();
          } else if (act === 'reset-binds') {
            listeningAction = null;
            resetKeybinds();
          } else if (button.dataset['rebind']) {
            listeningAction = button.dataset['rebind'] ?? null;
            refreshControlsPane();
          } else {
            if (act === 'fullscreen') {
              toggleFullscreen();
            } else if (act === 'daily') {
              // Every day, every round in and out institute is reloaded: seeds, maps are set at startup.
              const url = new URL(location.href);
              for (const key of ['seed', 'level', ...DAILY_STRIPPED]) {
                url.searchParams.delete(key);
              }
              if (dailyParam) {
                url.searchParams.delete('daily');
              } else {
                url.searchParams.set('daily', dailyDate(new Date()));
              }
              location.assign(url.toString());
            } else if (act === 'level-pick' || act === 'next-level') {
              pickLevel(button.dataset['level'] ?? '');
            } else {
              if (act && typeof atKey(title, act) === 'function') {
                try {
                  readDefined(atKey(title, act))(event);
                } catch (err: unknown) {
                  log.error(`[menu] action "${act}" failed`, err);
                }
              }
            }
          }
        }
      }
    }
  });
  menu.addEventListener('mouseover', (event: MouseEvent): void => {
    const button = (() => {
      if (event.target instanceof Element) {
        return event.target.closest<HTMLElement>('button, r-button');
      }
      return null;
    })();
    if (button && event.relatedTarget instanceof Node && !button.contains(event.relatedTarget)) {
      root.events.emit(GameEvents.UiHover, {});
    }
  });
  window.addEventListener(
    'keydown',
    (ev: KeyboardEvent): void => {
      if (!listeningAction) {
        return;
      }
      if (ev.code === 'Escape') {
        listeningAction = null;
        refreshControlsPane();
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      const action = listeningAction;
      listeningAction = null;
      bindActionToCode(action, ev.code);
      refreshControlsPane();
      ev.preventDefault();
      ev.stopPropagation();
    },
    true,
  );
  // r-button triggers a click while keydown and does not look at automatic repetition: hold on to Space / Enter 55.
  menu.addEventListener(
    'keydown',
    (event: KeyboardEvent): void => {
      if (event.repeat && event.target instanceof Element && event.target.closest('r-button')) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  menu.addEventListener('keydown', (event: KeyboardEvent): void => {
    if (listeningAction) {
      return;
    }
    if (event.code === 'Escape' && !panel.hidden) {
      closePanel();
      event.stopPropagation();
      event.preventDefault();
    }
    if (event.code === 'Tab' && !panel.hidden) {
      const focusable = [...panel.querySelectorAll('button, input, r-button, r-select')].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && el.offsetParent !== null,
      );
      if (!focusable.length) {
        return;
      }
      const first = focusable[0],
        last = focusable[focusable.length - 1];
      if (first && last) {
        ((): false | void => {
          if (event.shiftKey && document.activeElement === first) {
            return (last.focus(), event.preventDefault());
          }
          return (
            !event.shiftKey &&
            document.activeElement === last &&
            (first.focus(), event.preventDefault())
          );
        })();
      }
    }
  });
  const formatTime = (seconds: number): string => (
      (seconds = Math.max(0, Math.floor(seconds))),
      String(Math.floor(seconds / 60)).padStart(2, '0') +
        ':' +
        String(seconds % 60).padStart(2, '0')
    ),
    menuApi = {
      root: menu,
      settings: menuSettings,
      fmtTime: formatTime,
      get screen() {
        return currentScreen;
      },
      get panelOpen() {
        return !panel.hidden;
      },
      closePanel: closePanel,
      show(next: string): void {
        if (next !== currentScreen) {
          currentScreen = next;
          menu.dataset['screen'] = next;
          closePanel();
          menu.classList.toggle('open', next !== 'none');
          (() => {
            if (next !== 'none') {
              return (applyQualityLabel(), setTimeout(focusPrimaryBtn, 30));
            }
            return (
              document.activeElement &&
              menu.contains(document.activeElement) &&
              document.activeElement instanceof HTMLElement &&
              document.activeElement.blur()
            );
          })();
        }
      },
      /** Opening Lessons Cards and Clearing Pages for this game; empty string indicates none. */
      setMutations(names: string): void {
        const el = field('loc-mut');
        if (el) {
          el.hidden = !names;
          el.textContent = names ? `${translate('ui.mutations')} · ${names}` : '';
        }
      },
      locationCard(on: boolean): void {
        locationCardEl.classList.toggle('on', on);
      },
      setLookMode(text: string): void {
        readDefined(field('lookmode')).textContent = text || '';
      },
      setDead({
        time,
        relays,
        total,
        take: deadTake,
      }: {
        time: number;
        relays: number;
        total: number;
        take?: string;
      }): void {
        readDefined(field('dead-time')).textContent = formatTime(time);
        readDefined(field('dead-relays')).textContent = `${relays}/${total}`;
        const deadTakeEl = field('dead-take');
        if (deadTakeEl) {
          deadTakeEl.textContent = deadTake || '';
        }
      },
      setDebrief({
        time,
        accuracy,
        kills,
        retries,
        rating,
        take: debriefTake,
        best,
        grades,
        score,
        challenges,
      }: {
        time: number;
        accuracy: number | null;
        kills: number;
        retries: number;
        rating: string | undefined;
        take?: string;
        /** This map, the best score of the propressure Infrastructure; newTime/newTier means the game is updated. */
        best?: {
          kicker: string;
          time: number;
          rating: string;
          newTime: boolean;
          newTier: boolean;
          score: number;
          newScore: boolean;
        };
        /** Scores, numbers and card names for this game. */
        score?: { score: number; multiplier: number; cards: string };
        /** Newly completed challenges, new unlocked equipment. */
        challenges?: { done: readonly string[]; unlocked: readonly string[] };
        /** Four tranches of letters. */
        grades?: { time: string; stealth: string; accuracy: string; damage: string };
      }): void {
        const chEl = field('ch-new');
        if (chEl) {
          const done = (challenges?.done ?? []).map((id) => translate(`ui.ch.${id}` as MessageKey));
          const gear = (challenges?.unlocked ?? []).map((id) =>
            translate(`ui.gear.${id}` as MessageKey),
          );
          chEl.hidden = !done.length && !gear.length;
          chEl.textContent = [
            done.length ? `${translate('ui.newChallenges')} · ${done.join(' · ')}` : '',
            gear.length ? `${translate('ui.unlockedGear')} · ${gear.join(' · ')}` : '',
          ]
            .filter(Boolean)
            .join('  ／  ');
        }
        if (score) {
          readDefined(field('score')).textContent = String(score.score);
          readDefined(field('score-mult')).textContent =
            score.multiplier > 1 ? `×${score.multiplier.toFixed(2)}` : '';
          const cardsEl = readDefined(field('score-cards'));
          cardsEl.hidden = !score.cards;
          cardsEl.textContent = score.cards;
        }
        if (grades) {
          for (const [f, letter] of [
            ['g-time', grades.time],
            ['g-stealth', grades.stealth],
            ['g-acc', grades.accuracy],
            ['g-dmg', grades.damage],
          ] as const) {
            const el = readDefined(field(f));
            el.textContent = letter;
            el.dataset['g'] = letter;
          }
        }
        const bestEl = field('best');
        if (bestEl) {
          bestEl.hidden = !best;
          if (best) {
            readDefined(field('best-k')).textContent = best.kicker;
            readDefined(field('best-time')).textContent = formatTime(best.time);
            readDefined(field('best-rating')).textContent = best.rating;
            readDefined(field('best-time-new')).hidden = !best.newTime;
            readDefined(field('best-score')).textContent = String(best.score);
            readDefined(field('best-score-new')).hidden = !best.newScore;
            readDefined(field('best-tier-new')).hidden = !best.newTier;
          }
        }
        readDefined(field('time')).textContent = formatTime(time);
        readDefined(field('acc')).textContent =
          accuracy === null ? '—' : Math.round(accuracy * 100) + '%';
        readDefined(field('kills')).textContent = String(kills);
        readDefined(field('retries')).textContent = String(retries);
        readDefined(field('rating')).textContent = rating ?? '';
        const takeEl = field('takeaway');
        if (takeEl) {
          takeEl.textContent = debriefTake || '';
        }
      },
      applySettings: syncSettingsFromDom,
    };
  return (applyQualityLabel(), menuApi);
}
const hudCompassPoints = (): string[] => [
    translate('ui.compassN'),
    translate('ui.compassNE'),
    translate('ui.compassE'),
    translate('ui.compassSE'),
    translate('ui.compassS'),
    translate('ui.compassSW'),
    translate('ui.compassW'),
    translate('ui.compassNW'),
  ],
  hudRadioCopy = (
    key: Parameters<typeof translate>[0],
    params?: Parameters<typeof translate>[1],
  ) => ({
    text: translate(key, params),
    fallbackText: translateFor('en', key, params),
  }),
  hudRadioLines = (): {
    intro: ReturnType<typeof hudRadioCopy>;
    contact: ReturnType<typeof hudRadioCopy>;
    cut: [ReturnType<typeof hudRadioCopy>, ReturnType<typeof hudRadioCopy>];
    all: ReturnType<typeof hudRadioCopy>;
    hold: ReturnType<typeof hudRadioCopy>;
    low: ReturnType<typeof hudRadioCopy>;
    done: ReturnType<typeof hudRadioCopy>;
  } => ({
    intro: hudRadioCopy(levelKey('ui.radioIntro')),
    contact: hudRadioCopy('ui.radioContact'),
    cut: [hudRadioCopy(levelKey('ui.radioCut0')), hudRadioCopy(levelKey('ui.radioCut1'))],
    all: hudRadioCopy(levelKey('ui.radioAll')),
    hold: hudRadioCopy(levelKey('ui.radioHold')),
    low: hudRadioCopy('ui.radioLow'),
    done: hudRadioCopy('ui.radioDone'),
  });
export {
  createHud,
  mTitleMain,
  hudLoadSettings,
  hudSaveSettings,
  hudDefaultSettings,
  hudQualityLevels,
  hudSettingsKey,
  hudKeysHtml,
  hudTouchHelpHtml,
  hudCompassPoints,
  hudRadioCopy,
  hudRadioLines,
  levelKey,
};
