import { beforeEach, describe, expect, it, vi } from 'vitest';
import offscreenSource from '../public/offscreen.js?raw';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const mediaStream = () => {
  const track = { stop: vi.fn(), onended: null };
  return { getTracks: () => [track], getAudioTracks: () => [track], track };
};

let receive: (message: any, sender: any, response: Function) => void;
let getUserMedia: ReturnType<typeof vi.fn>, messages: any[];
// Every Web Audio node the engine builds, so a test can reach a specific tab's filter chain.
let createdNodes: any[];

beforeEach(async () => {
  messages = [];
  getUserMedia = vi.fn(async () => mediaStream());
  createdNodes = [];
  const parameter = () => {
    // buildChain seeds initial filter values through .value; runtime mutations go through
    // setTargetAtTime. Route both at one observable target so assertions read "what the filter is
    // asked to be" regardless of which API the engine used.
    const p: any = { cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn((v: number) => { p.value = v; }) };
    let value = 0;
    Object.defineProperty(p, 'value', { get: () => value, set: (v: number) => { value = v; }, configurable: true });
    return p;
  };
  // Distinct node shapes so tests can tell biquads (frequency + Q + gain) from gains (gain only),
  // analysers/splitters/sources (no AudioParams) and the worklet (a message port).
  const node = () => {
    const n: any = { connect: vi.fn(), disconnect: vi.fn() };
    createdNodes.push(n);
    return n;
  };
  const gainNode = () => Object.assign(node(), { gain: parameter() });
  const biquadNode = () => Object.assign(node(), { gain: parameter(), frequency: parameter(), Q: parameter() });
  class Context {
    sampleRate = 48000;
    currentTime = 0;
    state = 'suspended';
    destination = node();
    audioWorklet = { addModule: vi.fn(async () => {}) };
    suspend = vi.fn(async () => {});
    resume = vi.fn(async () => {});
    createGain = gainNode;
    createBiquadFilter = biquadNode;
    createAnalyser = node;
    createChannelSplitter = node;
    createMediaStreamSource = node;
  }
  class Worklet {
    connect = vi.fn();
    port = { postMessage: vi.fn() };
  }
  // Run the shipped classic script, not a copy of its capture implementation. Only browser APIs
  // are replaced: these tests exercise message routing, pending promises, status and track cleanup.
  new Function('window', 'AudioWorkletNode', 'chrome', 'navigator', 'self', 'setInterval', 'setTimeout', 'console', offscreenSource)(
    { AudioContext: Context }, Worklet,
    { runtime: {
      getURL: (path: string) => path,
      onMessage: { addListener: (handler: typeof receive) => { receive = handler; } },
      sendMessage: async (message: any) => { messages.push(structuredClone(message)); }
    } },
    { mediaDevices: { getUserMedia } }, { addEventListener: vi.fn() }, vi.fn(), vi.fn(), { error: vi.fn(), log: vi.fn() }
  );
  await flush();
  messages = [];
});

const send = async (type: string, fields: Record<string, unknown> = {}) => {
  receive({ target: 'offscreen', type, ...fields }, {}, vi.fn());
  await flush();
};
const start = () => send('startCapture', { streamId: 'stream-1', tab: { id: 1, url: 'https://example.com/' } });

const BAND_FREQS = [20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10240, 20480];
const BAND_COUNT = 11;
const curvedBands = (gains: number[]) => gains.map((g, i) => ({ frequency: BAND_FREQS[i], gain: g, q: 0.7071 }));
// Biquads are the only nodes exposing frequency, Q AND gain AudioParams. Analysers have none of
// them; gains expose only gain. This keeps the selector immune to analyzer taps created later.
const isBiquad = (n: any) =>
  typeof n.frequency?.setTargetAtTime === 'function' &&
  typeof n.Q?.setTargetAtTime === 'function' &&
  typeof n.gain?.setTargetAtTime === 'function';
const gainTargets = (filters: any[]) => filters.map((f) => f.gain.value);
const freqTargets = (filters: any[]) => filters.map((f) => f.frequency.value);

// Ask the engine for its reported status and return the tab entry for an id. getStatus resolves
// through the engine's `ready` promise chain, so the sendResponse callback lands after a few
// microtask ticks rather than synchronously.
const statusFor = async (tabId: number) => {
  const response = vi.fn();
  receive({ target: 'offscreen', type: 'getStatus' }, {}, response);
  await flush();
  return response.mock.calls[0][0].tabs.find((t: any) => t.id === tabId);
};

// Limiter 'reset' messages are reserved for full-idle teardown; a bypass toggle must never send one.
const limiterResetMessages = () =>
  createdNodes
    .filter((n) => n.port?.postMessage)
    .flatMap((n) => n.port.postMessage.mock.calls.map((c: any[]) => c[0]))
    .filter((m) => m?.type === 'reset');

describe('offscreen pending capture lifecycle', () => {
  it('does not broadcast an acquisition error after that capture has been stopped', async () => {
    const request = deferred<ReturnType<typeof mediaStream>>();
    getUserMedia.mockReturnValueOnce(request.promise);
    await start();
    await send('stopCapture', { tabId: 1 });
    request.reject(new Error('Capture revoked')); await flush();
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
  });

  it('does not let an older failed request mark a replacement capture as broken', async () => {
    const old = deferred<ReturnType<typeof mediaStream>>();
    const replacement = mediaStream();
    getUserMedia.mockReturnValueOnce(old.promise).mockResolvedValueOnce(replacement);
    await start();
    await start();
    old.reject(new Error('Old stream id expired')); await flush();
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
    const response = vi.fn();
    receive({ target: 'offscreen', type: 'getStatus' }, {}, response); await flush();
    expect(response.mock.calls[0][0].tabs.map((tab: any) => tab.id)).toEqual([1]);
    expect(replacement.track.stop).not.toHaveBeenCalled();
  });

  it('still reports a failure for the current capture attempt', async () => {
    getUserMedia.mockRejectedValueOnce(new Error('Permission denied'));
    await start();
    expect(messages).toContainEqual({ type: 'engineError', where: 'getUserMedia for tab capture failed', error: 'Permission denied' });
  });

  it('stops a canceled stream that finishes acquiring after Stop', async () => {
    const request = deferred<ReturnType<typeof mediaStream>>();
    getUserMedia.mockReturnValueOnce(request.promise);
    await start();
    await send('stopCapture', { tabId: 1 });
    const stream = mediaStream();
    request.resolve(stream); await flush();
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(messages.filter(m => m.type === 'workspaceStatus').every(m => m.tabs.length === 0)).toBe(true);
  });
});

// Per-tab runtime bypass. The engine is the owner of the audible switch: the popup sends a
// setBypass message, the engine glides filter gains (never rewires), keeps the shared limiter in
// the path, reports the flag per tab, and always starts a fresh capture un-bypassed.
describe('offscreen per-tab bypass', () => {
  const shaped = () => curvedBands([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);

  it('glides every filter gain to unity on bypass and restores the curve on exit', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped(), gain: 1 });
    expect(gainTargets(filters)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);

    await send('setBypass', { tabId: 1, on: true });
    expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));
    // A glide, not a hard jump: every gain change goes through setTargetAtTime, never .value=.
    for (const f of filters) expect(f.gain.setTargetAtTime).toHaveBeenCalled();
    expect(await statusFor(1)).toMatchObject({ bypassed: true });

    await send('setBypass', { tabId: 1, on: false });
    expect(gainTargets(filters)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);
    expect(await statusFor(1)).toMatchObject({ bypassed: false });
  });

  it('repeated identical toggles are idempotent — no extra glides, no status flapping', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped() });
    const callsAfterApply = filters.reduce((n, f) => n + f.gain.setTargetAtTime.mock.calls.length, 0);

    await send('setBypass', { tabId: 1, on: true });
    expect(await statusFor(1)).toMatchObject({ bypassed: true });
    // Already on: the second message changes nothing and schedules no new gain glides.
    await send('setBypass', { tabId: 1, on: true });
    const callsAfterFirstOn = filters.reduce((n, f) => n + f.gain.setTargetAtTime.mock.calls.length, 0);
    await send('setBypass', { tabId: 1, on: true });
    expect(filters.reduce((n, f) => n + f.gain.setTargetAtTime.mock.calls.length, 0)).toBe(callsAfterFirstOn);
    expect(callsAfterFirstOn).toBe(callsAfterApply + BAND_COUNT);
    expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));
    expect(await statusFor(1)).toMatchObject({ bypassed: true });
  });

  it('survives repeated on/off cycles without losing the curve or leaving gains at unity', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped() });
    for (let cycle = 0; cycle < 4; cycle++) {
      await send('setBypass', { tabId: 1, on: true });
      expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));
      await send('setBypass', { tabId: 1, on: false });
      expect(gainTargets(filters)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);
    }
    expect(await statusFor(1)).toMatchObject({ bypassed: false });
  });

  it('keeps the curve editable while bypassed and plays the edited curve after exit', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped() });
    await send('setBypass', { tabId: 1, on: true });
    expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));

    // An edit under bypass is stored and tracked (freq/Q move audibly-invisibly at unity), while
    // the gains stay flat for as long as the bypass is on.
    const edited = curvedBands([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, -7]);
    await send('applySettings', { tabId: 1, eqFilters: edited });
    expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));
    expect(freqTargets(filters)).toEqual(BAND_FREQS);
    const status = await statusFor(1);
    expect(status.bypassed).toBe(true);
    expect(status.eqFilters.map((f: any) => f.gain)).toEqual([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, -7]);

    await send('setBypass', { tabId: 1, on: false });
    expect(gainTargets(filters)).toEqual([9, 0, 0, 0, 0, 0, 0, 0, 0, 0, -7]);
  });

  it('isolates two tabs: bypassing one never touches the other tab’s filters or flag', async () => {
    await start();
    const first = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped() });

    const nodeCountBeforeSecond = createdNodes.length;
    await send('startCapture', {
      streamId: 'stream-2',
      tab: { id: 2, url: 'https://other.example/' },
      settings: { eqFilters: curvedBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4]), gain: 1 }
    });
    const second = createdNodes.slice(nodeCountBeforeSecond).filter(isBiquad);
    expect(second).toHaveLength(BAND_COUNT);

    await send('setBypass', { tabId: 1, on: true });
    expect(gainTargets(first)).toEqual(Array(BAND_COUNT).fill(0));
    // The second tab's curve is byte-for-byte untouched.
    expect(gainTargets(second)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4]);
    const [s1, s2] = await Promise.all([statusFor(1), statusFor(2)]);
    expect(s1.bypassed).toBe(true);
    expect(s2.bypassed).toBe(false);

    // Bypassing the second tab leaves the first one flat and bypassed.
    await send('setBypass', { tabId: 2, on: true });
    expect(gainTargets(first)).toEqual(Array(BAND_COUNT).fill(0));
    expect(gainTargets(second)).toEqual(Array(BAND_COUNT).fill(0));
    expect((await statusFor(1)).bypassed).toBe(true);
    expect((await statusFor(2)).bypassed).toBe(true);

    // Un-bypassing just the first restores only its curve.
    await send('setBypass', { tabId: 1, on: false });
    expect(gainTargets(first)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);
    expect(gainTargets(second)).toEqual(Array(BAND_COUNT).fill(0));
  });

  it('never rewires the graph or resets the shared limiter during a bypass toggle', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped() });
    const disconnectsBefore = createdNodes.reduce((n, x) => n + (x.disconnect.mock?.calls.length ?? 0), 0);
    const connectsBefore = createdNodes.reduce((n, x) => n + (x.connect.mock?.calls.length ?? 0), 0);
    const limiterBefore = limiterResetMessages().length;

    await send('setBypass', { tabId: 1, on: true });
    await send('setBypass', { tabId: 1, on: false });

    // No disconnect/reconnect: the chain topology (including the path into the shared limiter) is
    // unchanged, so the limiter keeps protecting the mix and carries no stale per-toggle envelope.
    expect(createdNodes.reduce((n, x) => n + (x.disconnect.mock?.calls.length ?? 0), 0)).toBe(disconnectsBefore);
    expect(createdNodes.reduce((n, x) => n + (x.connect.mock?.calls.length ?? 0), 0)).toBe(connectsBefore);
    expect(limiterResetMessages().length).toBe(limiterBefore);
    // The filter chain is the same node objects throughout — nothing was rebuilt.
    expect(createdNodes.filter(isBiquad).slice(0, BAND_COUNT)).toEqual(filters);
  });

  it('keeps the master gain flowing while bypassed', async () => {
    await start();
    const filters = createdNodes.filter(isBiquad).slice(0, BAND_COUNT);
    await send('applySettings', { tabId: 1, eqFilters: shaped(), gain: 1 });
    // Gain nodes: outputBus (created at setup), then per chain preGain, postGain. With one captured
    // tab the chain's postGain is the last gain node created.
    const gainNodes = createdNodes.filter((n) => !isBiquad(n) && n.gain && !n.port);
    const postGain = gainNodes[gainNodes.length - 1];
    await send('setBypass', { tabId: 1, on: true });
    await send('modifyGain', { tabId: 1, gain: 0.7 });
    expect(postGain.gain.value).toBeCloseTo(0.7);
    expect(gainTargets(filters)).toEqual(Array(BAND_COUNT).fill(0));
    expect((await statusFor(1)).gain).toBeCloseTo(0.7);
  });

  it('a fresh capture always starts un-bypassed, even after a bypassed stop/re-capture', async () => {
    await start();
    await send('applySettings', { tabId: 1, eqFilters: shaped() });
    await send('setBypass', { tabId: 1, on: true });
    expect((await statusFor(1)).bypassed).toBe(true);

    // Stop wipes the entry and its runtime bypass state entirely.
    await send('stopCapture', { tabId: 1 });
    const response = vi.fn();
    receive({ target: 'offscreen', type: 'getStatus' }, {}, response); await flush();
    expect(response.mock.calls[0][0].tabs).toEqual([]);

    // Re-capture resolves settings fresh and is bypassed=false on the saved (shaped) curve.
    await send('startCapture', { streamId: 'stream-3', tab: { id: 1, url: 'https://example.com/' }, settings: { eqFilters: shaped() } });
    const rebuilt = createdNodes.filter(isBiquad).slice(-BAND_COUNT);
    const status = await statusFor(1);
    expect(status.bypassed).toBe(false);
    expect(status.eqFilters.map((f: any) => f.gain)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);
    expect(gainTargets(rebuilt)).toEqual([6, 0, -4, 0, 3, 0, 0, 2, 0, -2, 5]);
  });

  it('ignores a bypass message for a tab it is not capturing', async () => {
    await start();
    await send('setBypass', { tabId: 999, on: true });
    expect((await statusFor(1)).bypassed).toBe(false);
    expect(messages.some(m => m.type === 'engineError')).toBe(false);
  });
});
