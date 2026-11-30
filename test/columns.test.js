import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createColumns } from "../src/columns.js";

// a small town: a ground, houses and posts of different heights, a tilted roof, one moved by its parent
function town() {
  const root = new THREE.Group();
  root.position.set(-7, 0, 3);
  root.scale.setScalar(1.5);
  const meshes = [];
  const add = (geo, x, y, z, parent = root) => {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.visible = false; // like the town's hidden collision meshes
    parent.add(m);
    meshes.push(m);
    return m;
  };
  add(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), 0, 0, 0);
  for (let i = 0; i < 40; i++) add(new THREE.BoxGeometry(1 + (i % 5), 1 + (i % 7), 1 + (i % 3)), ((i * 7.3) % 50) - 25, 1, ((i * 11.9) % 50) - 25);
  add(new THREE.CylinderGeometry(0.3, 0.3, 4), 3.9, 2, 4.1); // a post right on a bucket's corner
  add(new THREE.BoxGeometry(6, 0.3, 4), 10, 5, -8).rotation.set(0.4, 0.3, 0); // a slanted roof
  const sub = new THREE.Group();
  sub.position.set(12, 0, 12);
  sub.rotation.y = 0.7;
  root.add(sub);
  add(new THREE.BoxGeometry(3, 2, 3), 1, 1, 0, sub);
  root.updateMatrixWorld(true);
  return meshes;
}

const ray = new THREE.Raycaster();
const DOWN = new THREE.Vector3(0, -1, 0);
const hitsAt = (list, x, z) => {
  ray.set(new THREE.Vector3(x, 200, z), DOWN);
  return ray.intersectObjects(list, false).map((h) => [h.object.id, +h.distance.toFixed(6)]);
};

test("a ray straight down meets the same things as it would over the whole town", () => {
  const meshes = town();
  const columns = createColumns(meshes);
  let rnd = 7;
  const random = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647) * 120 - 60;
  for (let i = 0; i < 3000; i++) {
    const x = random(),
      z = random();
    assert.deepEqual(hitsAt(columns.at(x, z), x, z), hitsAt(meshes, x, z), `at ${x}, ${z}`);
  }
});

test("it answers on bucket edges and on a mesh's very edge", () => {
  const meshes = town();
  const columns = createColumns(meshes, 4);
  for (const [x, z] of [[0, 0], [4, 4], [-4, 8], [-52, 48], [-52.0005, 48]]) assert.deepEqual(hitsAt(columns.at(x, z), x, z), hitsAt(meshes, x, z));
});

test("it gives only a few meshes to test instead of the whole town", () => {
  const meshes = town();
  const columns = createColumns(meshes);
  const counts = [];
  for (let x = -50; x <= 40; x += 3.7) for (let z = -40; z <= 50; z += 3.7) counts.push(columns.at(x, z).length);
  assert.ok(Math.max(...counts) < meshes.length / 4);
});

test("outside every mesh it gives nothing, and an empty town is fine", () => {
  assert.deepEqual(createColumns(town()).at(500, -500), []);
  assert.deepEqual(createColumns([]).at(0, 0), []);
});
