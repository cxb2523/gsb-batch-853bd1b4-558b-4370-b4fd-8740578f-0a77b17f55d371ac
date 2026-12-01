// A local check of the respawn state chain (in source/: npm test). It loads the real math.js, creatures.js,
// bots.js, net.js and audio.js into a Node vm, with the modules around them (quality, gpu, stream, main) stubbed,
// and walks the three paths the chain has to cover:
//   1. a normal respawn: death -> the hold (camera and input frozen, sonar and sound silent) -> the same species
//      back in a safe place, everything resumed
//   2. network and bot messages meant for the old individual are dropped while the hold lasts
//   3. deaths inside the window do not start a second respawn
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(path.join(here, '..', 'src', f), 'utf8');

// ---------------------------------------------------------------- stubs of the modules around the loaded ones
// Web Audio, just enough for mkSound (audio.js); `starts` counts every source started (a sound actually made)
let starts = 0;
class FakeParam { constructor(v) { this.value = v || 0; } setValueAtTime() {} linearRampToValueAtTime() {} setTargetAtTime() {} exponentialRampToValueAtTime() {} cancelScheduledValues() {} }
class FakeNode {
  constructor(ac, o = {}) {
    this.gain = new FakeParam(o.gain); this.frequency = new FakeParam(o.frequency); this.pan = new FakeParam(o.pan);
    this.Q = new FakeParam(o.Q); this.playbackRate = new FakeParam(o.playbackRate); this.type = o.type; this.buffer = o.buffer; this.loop = o.loop;
  }
  connect() {} start() { starts++; } stop() {}
}
class FakeBuffer { constructor({ length, numberOfChannels }) { this.ch = Array.from({ length: numberOfChannels }, () => new Float32Array(length)); } getChannelData(i) { return this.ch[i]; } }

const sandbox = {
  // quality.js
  LV: 1, POPK: 1, keep: () => {}, SNDLV: [0, 0.5, 1, 1.6], SND: [2, 1, 2, 2, 3],
  // gpu.js
  device: { createBuffer: () => ({}) }, BU: { VERTEX: 1, COPY_DST: 2 }, Q: { writeBuffer() {} }, DBG: false, dbg: () => {},
  // main.js: the per-frame state array and its slots (CX..TIME), the draw-distance factor
  F: new Float64Array(32),
  CX: 0, CY: 1, CZ: 2, YAW: 3, PIT: 4, FX: 5, FY: 6, FZ: 7, RX: 8, RZ: 9, UX: 10, UY: 11, UZ: 12, VX: 13, VY: 14, VZ: 15, TIME: 16,
  det: 1,
  // stream.js: open water everywhere (no rock), every tile loaded
  cv: () => -127, tileAt: () => ({ cover: [] }),
  // main.js: the home viewpoint (the sonar draws the way back to it)
  POSES: [[10, 1.3, 7, -9, -31, -10]],
  // the browser
  localStorage: {}, window: { devicePixelRatio: 1 }, document: { addEventListener() {} }, navigator: {},
  location: { search: '', protocol: 'file:', host: '' },
  performance, console, setTimeout, setInterval,
  // Web Audio constructors
  GainNode: FakeNode, BiquadFilterNode: FakeNode, OscillatorNode: FakeNode, StereoPannerNode: FakeNode,
  DynamicsCompressorNode: FakeNode, ConvolverNode: FakeNode, AudioBufferSourceNode: FakeNode, AudioBuffer: FakeBuffer,
};

// what the test needs out of the bundle's shared scope
const epilogue = `
globalThis.__t = {
  F, bots, sfx, CRIT, CRAB, RESPAWN_HOLD, seaBase, inRock,
  CX, CY, CZ, YAW, PIT,
  me: () => me,
  meHP: (v) => (v === undefined ? meHP : (meHP = v)),
  meLost: () => meLost,
  meMsg: () => meMsg,
  respawning, onRespawn, meLifeStep, meRespawnStep, meRespawnBegin,
  meChoose, meSync, meHurt, netHear, sonarDraw, botAdd, mkSound,
};`;
vm.createContext(sandbox);
vm.runInContext(['math.js', 'creatures.js', 'bots.js', 'net.js', 'audio.js'].map(src).join('\n') + epilogue, sandbox, { filename: 'bundle.js' });
const t = sandbox.__t;

// a sonar canvas that counts what is drawn on it
function fakeSonar() {
  const counts = {};
  const rec = (n) => () => { counts[n] = (counts[n] || 0) + 1; };
  const ctx = {
    count: (n) => counts[n] || 0,
    setTransform: rec('setTransform'), clearRect: rec('clearRect'), beginPath: rec('beginPath'),
    arc: rec('arc'), fill: rec('fill'), stroke: rec('stroke'), save: rec('save'), restore: rec('restore'),
    clip: rec('clip'), moveTo: rec('moveTo'), lineTo: rec('lineTo'), closePath: rec('closePath'),
    fillText: rec('fillText'), createRadialGradient: () => ({ addColorStop() {} }),
    fillStyle: '', strokeStyle: '', font: '', textAlign: '', lineWidth: 1,
  };
  return { clientWidth: 100, width: 0, height: 0, ctx, getContext: () => ctx };
}

let failed = 0;
const ok = (what, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + what); if (!cond) failed++; };
const finishRespawn = () => { let n = 0; while (t.respawning() && n++ < 1000) t.meRespawnStep(0.1); };

// the camera at 30 m down, a tuna in play
t.F[t.CY] = -30;
t.meChoose(6); t.meSync();
const events = [];
t.onRespawn((p) => events.push(p));
const dies = () => events.filter((e) => e === 'die').length, spawns = () => events.filter((e) => e === 'spawn').length;

// ---------------------------------------------------------------- 1. a normal respawn
ok('a tuna is in play', t.me() && t.me().s === 6);
t.meHP(0);
const died = t.meLifeStep(1 / 30);
ok('death begins the respawn chain', died === true && t.respawning());
ok('the die event went out', dies() === 1 && spawns() === 0);
ok('the old individual left the sea at once', t.me() === null && !t.bots.some((b) => b.me));
const cam = [t.F[t.CX], t.F[t.CY], t.F[t.CZ], t.F[t.YAW], t.F[t.PIT]];
t.meRespawnStep(t.RESPAWN_HOLD * 0.5);
ok('half way through the hold there is no individual yet', t.respawning() && t.me() === null);
ok('the camera was held where the death happened', cam.every((v, i) => t.F[i] === v));
const sn1 = fakeSonar(); t.sonarDraw(sn1, 1);
ok('the sonar is silent during the hold', sn1.ctx.count('clearRect') === 1 && sn1.ctx.count('arc') === 0);
t.meRespawnStep(t.RESPAWN_HOLD * 0.6);
ok('the new individual is there when the hold ends', !t.respawning() && t.me() !== null);
ok('one die, one spawn', dies() === 1 && spawns() === 1);
ok('the new individual is the same species', t.me().s === 6);
ok('its health is the species\' fresh value (untouched numbers)', t.meHP() === 0.6);
const c6 = t.CRIT[6];
ok('it is within its species\' depths', t.me().y <= -c6.top + 1e-9 && t.me().y >= -c6.bot - 1e-9);
ok('it is in open water (the obstacle rules)', !t.inRock(t.me().x, t.me().y, t.me().z));
t.botAdd(6, [t.me().x + 10, t.me().y, t.me().z], 0);
const sn2 = fakeSonar(); t.sonarDraw(sn2, 1);
ok('the sonar shows echoes again after the respawn', sn2.ctx.count('arc') > 0);

// ---------------------------------------------------------------- 2. messages for the old individual are dropped
t.meHP(0); t.meLifeStep(1 / 30);
ok('a second death begins a second chain', t.respawning() && dies() === 2);
const hpHeld = t.meHP(); // (<= 0: the old life's last value)
t.netHear({ t: 'bit', from: 1, s: 8, dmg: 0.5 }); // bitten by a shark, says the server
t.netHear({ t: 'eaten', from: 1 });              // a beaten crab, eaten
t.netHear({ t: 'fed', gain: 0.45 });             // the server says we ate someone
t.meHurt(0.5, 8);                                // a bot's bite that was already on its way
ok('a network bite during the hold is dropped', t.meHP() === hpHeld);
ok('being eaten during the hold is dropped', t.meHP() === hpHeld && t.respawning());
ok('stale food during the hold is dropped', t.meHP() === hpHeld);
ok('a bot bite during the hold is dropped', t.meHP() === hpHeld);
ok('none of it disturbed the chain', t.respawning() && dies() === 2 && spawns() === 1);
// the audio timer: sounds queued by (or for) the old individual are silenced, not played
const ac = { sampleRate: 48000, currentTime: 0, destination: {} };
const tick = t.mkSound(ac);
const audioStep = (dt) => { ac.currentTime += dt; tick(); };
audioStep(0.1);
const audioBase = starts;
t.sfx.push(['bite', 8], ['hurt']);
audioStep(0.1);
ok('queued sounds are silenced during the hold', t.sfx.length === 0 && starts === audioBase);
finishRespawn();
ok('the chain completes after all that', !t.respawning() && t.me() && t.me().s === 6 && spawns() === 2);
t.netHear({ t: 'fed', gain: 0.45 });
ok('food lands again after the respawn', t.meHP() === 1);
t.netHear({ t: 'bit', from: 1, s: 8, dmg: 0.3 });
ok('bites land again after the respawn', t.meHP() < 1 && t.meHP() > 0.6);
t.sfx.push(['bite', 8]);
audioStep(0.1);
ok('sounds play again after the respawn', t.sfx.length === 0 && starts > audioBase);

// ---------------------------------------------------------------- 3. deaths inside the window merge into one respawn
t.meHP(0); t.meLifeStep(1 / 30);
ok('a third death begins the chain', t.respawning() && dies() === 3);
t.meRespawnBegin();                 // a duplicate begin, straight away
t.meHP(0);                          // a stale write of the old health
const stray = t.meLifeStep(1 / 30); // a stray life step (it must not re-trigger)
t.meRespawnStep(0.2);
t.meRespawnBegin();                 // and another duplicate begin, deeper into the hold
ok('no second chain starts inside the window', stray === true && t.respawning() && dies() === 3);
finishRespawn();
ok('exactly one spawn came of it', spawns() === 3 && !t.respawning());
ok('the new life starts whole, not drained by the extra deaths', t.meHP() === 0.6 && t.me() && t.me().s === 6);

// the crab's own fresh-life numbers are untouched: weak, one claw
t.meChoose(0); t.meSync();
ok('a crab is in play', t.me() && t.me().s === 0);
t.meHP(0); t.meLifeStep(1 / 30);
finishRespawn();
ok('a crab comes back weak with one claw, the same species', t.me() && t.me().s === 0 && t.meHP() === 0.3 && (t.meLost() === 1 || t.meLost() === 2));
ok('every death and spawn paired up', dies() === 4 && spawns() === 4);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
