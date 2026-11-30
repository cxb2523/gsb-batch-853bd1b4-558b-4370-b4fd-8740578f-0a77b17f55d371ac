import * as THREE from "three";

// Which of the scene's meshes stand over a point of the ground, for the straight-down rays that find
// heights, water and steps (topHeight, groundHeight, isWater…). A ray going straight down at (x, z)
// can only meet a mesh whose box, seen from above, holds that point, so asking only those gives the
// same hits as asking them all: a few meshes instead of the town's ~1250, about 20 times a frame
// while walking (the body's 5 points, each for height and water) and once a frame per other trainer.
// The town never moves, so the boxes are measured once per set of meshes; a new set (another scene)
// gets its own.

const CELL = 4; // the side of a bucket, in world units: the town is about 100 wide
const EDGE = 1e-3; // a hair around each box, so a point on a mesh's very edge still counts

/**
 * @param {THREE.Mesh[]} meshes the meshes the rays are cast at (they don't move afterwards)
 * @param {number} [cell] the bucket size
 * @returns {{ at(x: number, z: number): THREE.Mesh[] }} the meshes over (x, z), in the given order
 */
export function createColumns(meshes, cell = CELL) {
  const buckets = new Map(); // "i,j" -> [{ mesh, box, order }]
  const box = new THREE.Box3();
  meshes.forEach((mesh, order) => {
    mesh.updateWorldMatrix(true, false);
    box.setFromObject(mesh);
    if (box.isEmpty()) return;
    const b = { mesh, order, x0: box.min.x - EDGE, x1: box.max.x + EDGE, z0: box.min.z - EDGE, z1: box.max.z + EDGE };
    for (let i = Math.floor(b.x0 / cell); i <= Math.floor(b.x1 / cell); i++)
      for (let j = Math.floor(b.z0 / cell); j <= Math.floor(b.z1 / cell); j++) {
        const key = `${i},${j}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(b);
      }
  });
  return {
    at(x, z) {
      const list = buckets.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
      if (!list) return [];
      const out = [];
      for (const b of list) if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) out.push(b.mesh);
      return out;
    },
  };
}
