/**
 * Integration tests for TileRenderer's building lifecycle against the REAL Pixi
 * scene graph (Container/Graphics work headlessly; only the WebGL renderer needs
 * a canvas). The stub-based TileRenderer.test.ts covers terrain sync; this file
 * pins the building-specific rebuild/teardown guarantees end-to-end:
 *
 *  - a building whose footprint/structure changes in place (structure-grow,
 *    split, rebuild) re-syncs its visual and releases yard cells it no longer
 *    occupies;
 *  - removing a building (bulldoze / merge source) unmounts BOTH its faces
 *    wrapper and its sibling shadow Graphics, leaving nothing behind in the
 *    building container;
 *  - a merge into a larger rectangular lot rebuilds the visual for the new
 *    extent rather than reusing the old outline.
 */

import { describe, it, expect } from 'vitest';
import { Container } from 'pixi.js';
import { TileRenderer } from './TileRenderer';
import { World } from '../core/World';
import type { Building } from '../core/Building';

function makeRenderer(): {
  renderer: TileRenderer;
  buildingContainer: Container;
  terrainContainer: Container;
} {
  const buildingContainer = new Container();
  const terrainContainer = new Container();
  const renderer = new TileRenderer(terrainContainer, buildingContainer);
  return { renderer, buildingContainer, terrainContainer };
}

function yardCount(renderer: TileRenderer): number {
  return (renderer as unknown as { yardByKey: Map<string, unknown> }).yardByKey.size;
}

function addResidential(
  world: World,
  b: Omit<Building, 'id'>,
): Building {
  const created = world.getMap().getBuildings().addBuilding(b);
  expect(created).not.toBeNull();
  return created!;
}

describe('TileRenderer — building visual rebuild/teardown (real Pixi)', () => {
  it('mounts faces + shadow for a level>0 building and removes both when bulldozed', () => {
    const world = new World(6, 6, { regenerate: false });
    const { renderer, buildingContainer } = makeRenderer();

    const b = addResidential(world, {
      type: 'residential',
      footprint: [{ x: 1, y: 1 }],
      anchor: { x: 1, y: 1 },
      level: 2,
      density: 0,
      age: 0,
      abandoned: false,
      frontage: 'S',
      structureRect: { x: 1, y: 1, w: 1, h: 1 },
    });

    renderer.render(world);
    // Wrapper (faces) + its sibling shadow Graphics.
    expect(buildingContainer.children.length).toBe(2);
    expect(yardCount(renderer)).toBe(1);

    // Bulldoze: core removal + incremental change notification.
    world.getMap().getBuildings().removeBuilding(b.id);
    renderer.markBuildingsChanged([b.id]);
    renderer.render(world);

    expect(buildingContainer.children.length).toBe(0);
    expect(yardCount(renderer)).toBe(0);
    renderer.destroy();
  });

  it('releases yard cells for an in-place footprint shrink (same building id)', () => {
    const world = new World(6, 6, { regenerate: false });
    const { renderer, buildingContainer } = makeRenderer();

    // 2x1 W-frontage lot: structure pinned to west edge, full lot height.
    const b = addResidential(world, {
      type: 'residential',
      footprint: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
      anchor: { x: 1, y: 1 },
      level: 2,
      density: 1,
      age: 0,
      abandoned: false,
      frontage: 'W',
      structureRect: { x: 1, y: 1, w: 1, h: 1 },
    });

    renderer.render(world);
    expect(yardCount(renderer)).toBe(2);
    const mountedChildren = buildingContainer.children.length;
    expect(mountedChildren).toBe(2);

    // Simulate a split/rebuild: same id, lot shrinks to one cell.
    const buildings = world.getMap().getBuildings();
    const live = buildings.getBuilding(b.id)! as unknown as {
      footprint: Building['footprint'];
      structureRect: Building['structureRect'];
    };
    live.footprint = [{ x: 1, y: 1 }];
    live.structureRect = { x: 1, y: 1, w: 1, h: 1 };

    renderer.markBuildingsChanged([b.id]);
    renderer.render(world);

    expect(yardCount(renderer)).toBe(1);
    // The building still exists, so its faces + shadow remain mounted (no leak,
    // no duplicate).
    expect(buildingContainer.children.length).toBe(2);

    renderer.destroy();
  });

  it('merge into a larger lot rebuilds the merged building from its new extent and unmounts sources', () => {
    const world = new World(8, 8, { regenerate: false });
    const { renderer, buildingContainer } = makeRenderer();
    const buildings = world.getMap().getBuildings();

    // Two adjacent 1x1 lots on a row, W-frontage so a 2x1 merge is canonical.
    const a = addResidential(world, {
      type: 'commercial',
      footprint: [{ x: 1, y: 1 }],
      anchor: { x: 1, y: 1 },
      level: 5,
      density: 1,
      age: 100,
      abandoned: false,
      frontage: 'W',
      structureRect: { x: 1, y: 1, w: 1, h: 1 },
    });
    const c = addResidential(world, {
      type: 'commercial',
      footprint: [{ x: 2, y: 1 }],
      anchor: { x: 2, y: 1 },
      level: 5,
      density: 1,
      age: 100,
      abandoned: false,
      frontage: 'W',
      structureRect: { x: 2, y: 1, w: 1, h: 1 },
    });

    renderer.render(world);
    // Two buildings × (faces + shadow).
    expect(buildingContainer.children.length).toBe(4);

    // Perform the merge the way World.tick does: remove both, add the merged one.
    buildings.removeBuilding(a.id);
    buildings.removeBuilding(c.id);
    const merged = buildings.addBuilding({
      type: 'commercial',
      footprint: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
      anchor: { x: 1, y: 1 },
      level: 5,
      density: 2,
      age: 0,
      abandoned: false,
      frontage: 'W',
      structureRect: { x: 1, y: 1, w: 2, h: 1 },
    })!;
    expect(merged).not.toBeNull();

    renderer.markBuildingsChanged([a.id, c.id, merged.id]);
    renderer.render(world);

    // Exactly one building remains → one wrapper + one shadow.
    expect(buildingContainer.children.length).toBe(2);
    // One yard per merged-lot cell.
    expect(yardCount(renderer)).toBe(2);

    // And removing the merged building clears the last shadow too.
    buildings.removeBuilding(merged.id);
    renderer.markBuildingsChanged([merged.id]);
    renderer.render(world);
    expect(buildingContainer.children.length).toBe(0);
    expect(yardCount(renderer)).toBe(0);

    renderer.destroy();
  });

  it('a level drop to 0 keeps the wrapper but frees the shadow sibling', () => {
    const world = new World(6, 6, { regenerate: false });
    const { renderer, buildingContainer } = makeRenderer();
    const buildings = world.getMap().getBuildings();

    const b = addResidential(world, {
      type: 'residential',
      footprint: [{ x: 1, y: 1 }],
      anchor: { x: 1, y: 1 },
      level: 3,
      density: 1,
      age: 0,
      abandoned: false,
      frontage: 'S',
      structureRect: { x: 1, y: 1, w: 1, h: 1 },
    });

    renderer.render(world);
    expect(buildingContainer.children.length).toBe(2);

    const live = buildings.getBuilding(b.id)!;
    (live as unknown as { level: number }).level = 0;
    renderer.markBuildingsChanged([b.id]);
    renderer.render(world);

    // Faces wrapper remains (level 0 placeholder); shadow is gone.
    expect(buildingContainer.children.length).toBe(1);
    expect(buildingContainer.children.every((child) => !child.destroyed)).toBe(true);

    renderer.destroy();
  });
});
