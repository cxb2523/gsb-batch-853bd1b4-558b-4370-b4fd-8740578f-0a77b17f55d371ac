/**
 * Local verification for race lifecycle consistency:
 *
 *   1. pause must freeze the race clock AND the physics accumulator, and
 *      resume must continue exactly where the freeze happened (no stretched
 *      lap times),
 *   2. restart / quit-to-menu must tear down every car object of the previous
 *      session (root mesh, shield bubble, name tag) before spawning the new
 *      field - no leftovers, no stacking,
 *   3. every fresh race starts from clean bookkeeping: lap, position, best
 *      lap, held item, boost reservoir.
 *
 * Uses a factory that builds real THREE objects (mesh + shield + name tag)
 * the same way main.ts does, so scene-graph cleanup is actually exercised.
 */
import * as THREE from 'three';
import { Track } from '../src/sim/track';
import { Terrain } from '../src/sim/terrain';
import { RaceDirector, CAR_COUNT, LAPS } from '../src/sim/race';
import { CarSim } from '../src/sim/car';
import { makeShieldMesh } from '../src/sim/items';
import { RaceAudio } from '../src/audio/raceAudio';
import { Dust } from '../src/render/dust';
import type { Livery } from '../src/core/liveries';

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

const scene = new THREE.Scene();
const env = {
  scene,
  camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 90000),
  terrain,
  track,
  audio: new RaceAudio(),
  dust: new Dust(scene),
  autopilot: true,
  menu: null,
};

// Every object the factory ever hands out, so we can prove the old field is
// fully detached from the scene after a teardown.
const allRoots = new Set<THREE.Object3D>();
const allShields = new Set<THREE.Object3D>();
const allTags = new Set<THREE.Sprite>();

const factory = (livery: Livery, isPlayer: boolean, name: string): CarSim => {
  const mesh = new THREE.Group();
  mesh.name = `car-${name}`;
  scene.add(mesh);
  const sim = new CarSim(mesh, { name, color: livery.color, isPlayer });
  const shield = makeShieldMesh();
  mesh.add(shield);
  sim.shieldMesh = shield;
  if (!isPlayer) {
    const tag = new THREE.Sprite(new THREE.SpriteMaterial());
    mesh.add(tag);
    sim.tag = tag;
    allTags.add(tag);
  }
  allRoots.add(mesh);
  allShields.add(shield);
  return sim;
};

const director = new RaceDirector(env, {}, factory);

const carRootsInScene = (): number =>
  scene.children.filter((o) => o.type === 'Group' && o.name.startsWith('car-')).length;
// An object is truly gone from the game only if it cannot be reached by a
// scene-graph traversal (shields and name tags live as children of car meshes,
// so detaching the root must take the whole subtree with it).
const reachable = new Set<THREE.Object3D>();
const markReachable = (): void => {
  reachable.clear();
  scene.traverse((o) => reachable.add(o));
};
const isReachable = (o: THREE.Object3D | null | undefined): boolean => !!o && reachable.has(o);

// ---- 1. pause freezes clock and physics ----------------------------------
console.log('\n--- pause freeze ---');
director.startRace();
// Get past the countdown into live racing.
for (let i = 0; i < 60 * 6 && director.state !== 'race'; i++) director.update(1 / 60);
check('race is live before pausing', director.state === 'race', director.state);

const clockBefore = director.clock;
const snapshot = director.cars.map((c) => ({
  x: c.pos.x,
  z: c.pos.z,
  vx: c.vel.x,
  vz: c.vel.z,
  s: c.s,
}));
director.pause();
check('pause switches state', director.state === 'paused', director.state);

for (let i = 0; i < 60 * 10; i++) director.update(1 / 60); // ten "seconds" paused
const clockAfterPause = director.clock;
const frozen = director.cars.every(
  (c, i) =>
    c.pos.x === snapshot[i].x &&
    c.pos.z === snapshot[i].z &&
    c.vel.x === snapshot[i].vx &&
    c.vel.z === snapshot[i].vz &&
    c.s === snapshot[i].s,
);
check('race clock frozen while paused', clockAfterPause === clockBefore, `${clockBefore} -> ${clockAfterPause}`);
check('physics fully frozen while paused', frozen, frozen ? 'no car moved' : 'a car advanced during pause');

director.resume();
check('resume returns to live race', director.state === 'race', director.state);
for (let i = 0; i < 60 * 2; i++) director.update(1 / 60);
check('clock resumes from the frozen value', Math.abs(director.clock - (clockBefore + 2)) < 1e-9,
  `${director.clock.toFixed(4)} vs ${(clockBefore + 2).toFixed(4)}`);

// Pause inside the countdown must freeze the countdown timer too.
director.startRace();
check('restart enters countdown', director.state === 'countdown', director.state);
const cdBefore = (director as unknown as { countdownT: number }).countdownT;
director.pause();
for (let i = 0; i < 60 * 5; i++) director.update(1 / 60);
const cdAfter = (director as unknown as { countdownT: number }).countdownT;
check('countdown frozen while paused', cdAfter === cdBefore, `${cdBefore} -> ${cdAfter}`);
director.resume();

// ---- 2. restart and quit tear the old field down --------------------------
console.log('\n--- teardown / rebuild ---');
director.startRace();
const raceRoots = new Set(director.cars.map((c) => c.mesh));
const raceShields = new Set(director.cars.map((c) => c.shieldMesh));
const raceTags = new Set(director.cars.filter((c) => c.tag).map((c) => c.tag));
check('race field built full graph', raceRoots.size === CAR_COUNT && raceShields.size === CAR_COUNT && raceTags.size === CAR_COUNT - 1,
  `${raceRoots.size} roots, ${raceShields.size} shields, ${raceTags.size} tags`);
check('exactly one field is attached to the scene', carRootsInScene() === CAR_COUNT, `${carRootsInScene()} car roots in scene`);

director.startRace(); // restart straight from a live (paused-able) race
markReachable();
check('restart leaves no old roots in scene', [...raceRoots].every((o) => !isReachable(o)),
  `${[...raceRoots].filter((o) => isReachable(o)).length} still reachable`);
check('restart leaves no old shields attached', [...raceShields].every((o) => !isReachable(o)), '');
check('restart leaves no old name tags attached', [...raceTags].every((o) => !isReachable(o)), '');
check('restart does not stack fields', carRootsInScene() === CAR_COUNT, `${carRootsInScene()} car roots in scene`);
check('restart builds a fresh field of 8', director.cars.length === CAR_COUNT, `${director.cars.length} cars`);
const nextRoots = new Set(director.cars.map((c) => c.mesh));
check('restart field objects are brand new', [...nextRoots].every((o) => !raceRoots.has(o)), 'no reused mesh');

// Many restart cycles: the reachable scene must never grow field-by-field.
markReachable();
const reachableAfterOneRestart = reachable.size;
for (let k = 0; k < 5; k++) director.startRace();
markReachable();
check('repeated restarts do not accumulate scene objects', reachable.size === reachableAfterOneRestart,
  `${reachableAfterOneRestart} -> ${reachable.size} reachable objects`);
check('repeated restarts keep exactly one field', carRootsInScene() === CAR_COUNT, `${carRootsInScene()} roots`);

// Quit to menu: race field gone, attract pack present, exactly one field.
const currentRoots = new Set(director.cars.map((c) => c.mesh));
director.quitToMenu();
markReachable();
check('quit detaches the race field', [...currentRoots].every((o) => !isReachable(o)), '');
check('attract pack attached after quit', carRootsInScene() === CAR_COUNT, `${carRootsInScene()} car roots in scene`);
check('attract pack is a fresh field', director.cars.length === CAR_COUNT && director.cars.every((c) => !currentRoots.has(c.mesh)), '');

// Start -> quit -> start again must also leave exactly one field.
director.startRace();
const gridRoots = new Set(director.cars.map((c) => c.mesh));
director.quitToMenu();
markReachable();
check('second quit detaches its race field', [...gridRoots].every((o) => !isReachable(o)), '');
check('still exactly one field after quit', carRootsInScene() === CAR_COUNT, `${carRootsInScene()} car roots in scene`);

// The standings must follow the NEW grid after quitting and starting again,
// not keep pointing at the detached previous field. This requires quitting a
// race that was actually underway so the order array holds race cars.
director.startRace();
for (let i = 0; i < 60 * 6 && director.state !== 'race'; i++) director.update(1 / 60);
for (let i = 0; i < 60 * 5; i++) director.update(1 / 60);
const racePlayer = director.player;
check('race underway before quitting', director.state === 'race' && director.order.includes(racePlayer), director.state);
director.quitToMenu();
check('standings rebuilt immediately on quit',
  director.order.length === CAR_COUNT && director.order.every((c) => director.cars.includes(c)),
  `${director.order.filter((c) => !director.cars.includes(c)).length} ghost refs`);
check('position is valid on the attract pack after quit',
  director.playerPosition >= 1 && director.playerPosition <= CAR_COUNT, `P${director.playerPosition}`);
director.startRace();
check('ordering rebuilt after quit -> start', director.order.length === CAR_COUNT && director.order.includes(director.player),
  `order ${director.order.length} cars, player P${director.playerPosition}`);
check('HUD standings valid after quit -> start', director.hudStandings().length === CAR_COUNT,
  `${director.hudStandings().length} rows`);
check('standings reference the new field only', director.order.every((c) => director.cars.includes(c)),
  'no ghost cars from the previous race');

// ---- 2b. transient race objects never survive a teardown -----------------
console.log('\n--- transient object cleanup ---');
{
  director.startRace();
  for (let i = 0; i < 60 * 6 && director.state !== 'race'; i++) director.update(1 / 60);
  const items = director.items as unknown as {
    peels: { mesh: THREE.Object3D }[];
    rockets: { mesh: THREE.Object3D }[];
    useItem: (car: CarSim, cars: CarSim[]) => void;
  };
  // Deterministically fire every world-spawning power-up so peels and rockets
  // exist in the scene before the teardown.
  director.player.item = 'banana';
  items.useItem(director.player, director.cars);
  director.player.item = 'rocket';
  items.useItem(director.player, director.cars);
  const transientBefore = items.peels.length + items.rockets.length;
  const transientMeshes = [...items.peels.map((x) => x.mesh), ...items.rockets.map((x) => x.mesh)];
  check('power-ups spawn scene objects', transientBefore === 2, `${transientBefore} spawned`);
  director.startRace();
  markReachable();
  check('restart clears dropped/fired power-up objects',
    transientMeshes.every((m) => !isReachable(m)),
    `${transientBefore} transient objects before restart`);

  director.player.item = 'banana';
  items.useItem(director.player, director.cars);
  const leftover = items.peels.map((x) => x.mesh);
  director.quitToMenu();
  markReachable();
  check('quit clears power-up objects', leftover.every((m) => !isReachable(m)),
    `${leftover.length} still reachable after quit`);
}

// ---- 2c. dust buffer and its per-car accumulator reset --------------------
console.log('\n--- particle cleanup ---');
{
  director.startRace();
  // Get onto the live race, then drive enough frames that the pack is moving
  // and genuinely throwing dust.
  for (let i = 0; i < 60 * 6 && director.state !== 'race'; i++) director.update(1 / 60);
  for (let i = 0; i < 60 * 20; i++) {
    director.update(1 / 60);
    for (const c of director.cars) env.dust.emitFromCar(c, 1 / 60, terrain);
  }
  const life = (env.dust as unknown as { life: Float32Array }).life;
  const hadLiveDust = life.some((v) => v > 0);
  const hadAccumulators = (env.dust as unknown as { emitAcc: Map<unknown, number> }).emitAcc.size > 0;
  check('dust was actually emitted in the session', hadLiveDust && hadAccumulators,
    `live grains: ${hadLiveDust}, per-car entries: ${hadAccumulators}`);
  env.dust.clear();
  const lifeAfter = (env.dust as unknown as { life: Float32Array }).life;
  const sizeAfter = (env.dust as unknown as { size: Float32Array }).size;
  check('dust reset empties the particle buffer',
    lifeAfter.every((v) => v <= 0) && sizeAfter.every((v) => v === 0),
    'all grains retired');
  const acc = (env.dust as unknown as { emitAcc: Map<unknown, number> }).emitAcc;
  check('dust reset drops per-car accumulators', acc.size === 0, `${acc.size} stale entries`);
}

// ---- 3. clean bookkeeping at every start ----------------------------------
console.log('\n--- clean initial state ---');
// Dirty the previous session first: hold an item, spend boost, run the clock
// and trip every timer, then prove a fresh start wipes all of it.
director.startRace();
for (let i = 0; i < 60 * 6 && director.state !== 'race'; i++) director.update(1 / 60);
for (let i = 0; i < 60 * 20; i++) director.update(1 / 60);
const dirty = director.player;
check('previous session was genuinely dirty',
  director.clock > 5 && (dirty.boost < 0.62 || director.cars.some((c) => c.speed > 1)),
  `clock ${director.clock.toFixed(1)}s, player boost ${dirty.boost.toFixed(2)}`);

director.startRace();
const p = director.player;
check('laps reset to zero', p.lap === 0 && p.lapTimes.length === 0, `lap=${p.lap}, times=${p.lapTimes.length}`);
check('no car is marked finished', director.cars.every((c) => !c.finished), '');
check('best lap cleared', director.bestLap === null, String(director.bestLap));
check('held item cleared', p.item === null && director.cars.every((c) => c.item === null), '');
check('boost reservoir at grid value', Math.abs(p.boost - 0.62) < 1e-9, p.boost.toFixed(3));
check('player position computed from fresh grid', director.playerPosition >= 1 && director.playerPosition <= CAR_COUNT,
  `P${director.playerPosition}`);
check('race clock zeroed', director.clock === 0, String(director.clock));
check('HUD standings show lap 1 for everyone', director.hudStandings().every((r) => r.lap === 1),
  director.hudStandings().map((r) => r.lap).join(','));
check('lap target still three laps', LAPS === 3, String(LAPS));
check('all timers cleared',
  p.shieldT === 0 && p.turboT === 0 && p.stunT === 0 && p.wrongWayT === 0 && p.offRoadT === 0,
  'shield/turbo/stun/wrongway/offroad');
check('item cooldowns and pad state cleared',
  director.cars.every((c) => c.aiUseCd === 0 && c.padCooldown === -1),
  'aiUseCd and padCooldown at defaults');
check('every car reset onto a fresh grid slot',
  director.cars.every((c) => c.s > 0 && c.s < track.length && c.lap === 0),
  'all on first lap, on track');

console.log(`\n${failures === 0 ? 'ALL LIFECYCLE CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
