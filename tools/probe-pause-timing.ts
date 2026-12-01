/**
 * Pause must be invisible to race timing: the clock and the fixed-step physics
 * accumulator freeze, and a lap that contains a long pause records exactly the
 * same lap time as the same driving without one.
 *
 * This drives two identical autopilot races back to back, pausing one of them
 * for a large chunk of wall-clock time, and compares the recorded lap times.
 */
import * as THREE from 'three';
import { Track } from '../src/sim/track';
import { Terrain } from '../src/sim/terrain';
import { RaceDirector, LAPS } from '../src/sim/race';
import { RaceAudio } from '../src/audio/raceAudio';
import { Dust } from '../src/render/dust';

let failures = 0;
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++;
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label.padEnd(44)} ${detail}`);
};

const track = new Track().build(2).buildHash().markLaunchRamp();
const terrain = new Terrain();
terrain.buildNatural(track);
track.setHeightsFromTerrain(terrain);
terrain.carve(track);

const makeDirector = (): RaceDirector => {
  const d = new RaceDirector({
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(60, 1.6, 0.5, 90000),
    terrain, track,
    audio: new RaceAudio(),
    dust: new Dust(new THREE.Scene()),
    autopilot: true,
    menu: null,
  });
  // Power-ups are the only source of run-to-run randomness (stun rolls).
  // Disable their USE so the two runs are deterministic and any remaining
  // difference can only come from the pause itself.
  d.items.setAiUsePolicy(() => false);
  return d;
};

const DT = 1 / 60;
const finish = (d: RaceDirector, pauseOnce: boolean): { laps: number[]; clock: number } => {
  d.classifyOnPlayerFinish = false;
  d.startRace();
  let paused = false;
  let guard = 0;
  while (!d.cars.every((c) => c.finished) && guard < 60 * 900) {
    // Held items must never fire, including the player's in autopilot.
    for (const c of d.cars) c.item = null;
    // Pause for a simulated 30 s in the middle of lap 1 of one race.
    if (pauseOnce && !paused && d.state === 'race' && d.player.lap === 0 && d.clock > 30) {
      d.pause();
      for (let i = 0; i < 60 * 30; i++) d.update(DT);
      const frozenClock = d.clock;
      check('clock does not move during the 30 s pause', frozenClock <= 30 + DT, `clock=${frozenClock.toFixed(2)}`);
      d.resume();
      paused = true;
    }
    d.update(DT);
    guard++;
  }
  return { laps: d.player.lapTimes.slice(), clock: d.clock };
};

console.log('\n--- pause vs timing ---');
const ref = finish(makeDirector(), false);
const pausedRun = finish(makeDirector(), true);

check('both runs complete all laps',
  ref.laps.length === LAPS && pausedRun.laps.length === LAPS,
  `ref ${ref.laps.length}, paused ${pausedRun.laps.length}`);

let maxDrift = 0;
for (let i = 0; i < LAPS; i++) {
  const drift = Math.abs(ref.laps[i] - pausedRun.laps[i]);
  maxDrift = Math.max(maxDrift, drift);
}
// Autopilot has no randomness, so the two runs should be effectively identical
// in race time; allow only sub-frame rounding slack.
check('paused lap times match the unpaused reference', maxDrift < 2 * DT,
  `max per-lap drift ${maxDrift.toFixed(4)}s (frame ${DT.toFixed(4)}s)`);
check('final race clock matches despite the pause wall-time',
  Math.abs(ref.clock - pausedRun.clock) < 0.05,
  `ref ${ref.clock.toFixed(2)}s vs paused ${pausedRun.clock.toFixed(2)}s`);

console.log(`  reference laps  [${ref.laps.map((x) => x.toFixed(2)).join(', ')}]`);
console.log(`  paused laps     [${pausedRun.laps.map((x) => x.toFixed(2)).join(', ')}]`);
console.log(`\n${failures === 0 ? 'ALL PAUSE-TIMING CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
