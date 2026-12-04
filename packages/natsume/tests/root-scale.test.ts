import { describe, expect, it } from 'vitest';
import { Emitter } from '../src/runtime/emitter.js';
import { Scene } from '../src/runtime/scene.js';
import { Simulation } from '../src/runtime/simulation.js';
import { checkCompatibility, type CompatibilityContext } from '../src/runtime/compatibility.js';
import { loadPack } from '../src/loader/load.js';
import { EffectPack } from '../src/pack.js';
import { archive, minimalDocument, encode } from './helpers.js';
import { constant, particleSource } from './particle-fixtures.js';
import { ParticleModuleT } from '../src/format/generated/noa/ir/particle-module.js';
import { ParticleModuleData as M } from '../src/format/generated/noa/ir/particle-module-data.js';
import { EmissionModuleT } from '../src/format/generated/noa/ir/emission-module.js';
import { BurstT } from '../src/format/generated/noa/ir/burst.js';
import { ShapeModuleT } from '../src/format/generated/noa/ir/shape-module.js';
import { ShapeGeometry } from '../src/format/generated/noa/ir/shape-geometry.js';
import { EdgeShapeT } from '../src/format/generated/noa/ir/edge-shape.js';
import { ScalingMode } from '../src/format/generated/noa/ir/scaling-mode.js';
import { Space } from '../src/format/generated/noa/ir/space.js';

const position = { x: 10, y: 20, z: 3 };

/** One burst particle from an emitter node at `position`, optionally under a scaled parent node. */
async function build(parentScale?: number): Promise<{ pack: EffectPack; roots: number[] }> {
  const doc = minimalDocument(),
    node = doc.nodes[0]!;
  Object.assign(node.transform!.position!, position);
  if (parentScale !== undefined) {
    const parent = minimalDocument().nodes[0]!;
    parent.id = 9;
    parent.transform!.scale!.x =
      parent.transform!.scale!.y =
      parent.transform!.scale!.z =
        parentScale;
    node.parentId = 9;
    doc.nodes.push(parent);
    doc.entries[0]!.roots = [9];
  }
  return { pack: await loadPack(await archive(encode(doc))), roots: doc.entries[0]!.roots };
}
function source(scaling: ScalingMode, space: Space) {
  const s = particleSource();
  s.main!.speed = constant(1);
  s.main!.scaling = scaling;
  s.main!.space = space;
  s.modules.push(
    new ParticleModuleT(
      M.ShapeModule,
      new ShapeModuleT(
        null,
        ShapeGeometry.EdgeShape,
        new EdgeShapeT(constant(2)),
        minimalDocument().nodes[0]!.transform,
      ),
    ),
    new ParticleModuleT(
      M.EmissionModule,
      new EmissionModuleT(null, null, [new BurstT(0, constant(1))]),
    ),
  );
  return s;
}
async function emit(scaling: ScalingMode, space: Space, rootScale?: number, parentScale?: number) {
  const { pack, roots } = await build(parentScale);
  const scene = new Scene(pack, roots, undefined, undefined, undefined, undefined, rootScale);
  const e = new Emitter(3, scene.nodes.get(1)!, source(scaling, space), true, 1, []);
  e.sync();
  e.step(1 / 60);
  return {
    scene,
    position: Array.from(e.positions.slice(0, 3)),
    velocity: Array.from(e.velocities.slice(0, 3)),
    scale: Array.from(e.particleScale),
    emitterOrigin: [e.emitterMatrix[12]!, e.emitterMatrix[13]!, e.emitterMatrix[14]!],
  };
}
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 5));

describe('rootScale', () => {
  it('leaves the hierarchy untouched by default', async () => {
    const plain = await emit(ScalingMode.Hierarchy, Space.World);
    const one = await emit(ScalingMode.Hierarchy, Space.World, 1);
    expect(one.position).toEqual(plain.position);
    expect(one.velocity).toEqual(plain.velocity);
    expect(one.scale).toEqual(plain.scale);
    expect(Array.from(one.scene.nodes.get(1)!.worldMatrix)).toEqual(
      Array.from(plain.scene.nodes.get(1)!.worldMatrix),
    );
  });

  it('multiplies hierarchical positions like a scaled parent', async () => {
    const scaled = await emit(ScalingMode.Local, Space.World, 0.01);
    const node = scaled.scene.nodes.get(1)!;
    expect(node.worldMatrix[12]).toBeCloseTo(position.x * 0.01, 6);
    expect(node.worldMatrix[13]).toBeCloseTo(position.y * 0.01, 6);
    expect(node.worldMatrix[14]).toBeCloseTo(position.z * 0.01, 6);
    expect(node.localPosition).toEqual(position);
    expect(node.worldMatrix[0]).toBeCloseTo(0.01, 6);
  });

  it('keeps particle size and velocity unscaled under Local scaling', async () => {
    const plain = await emit(ScalingMode.Local, Space.World);
    const scaled = await emit(ScalingMode.Local, Space.World, 0.5);
    expect(scaled.scale).toEqual([1, 1, 1]);
    expect(scaled.velocity).toEqual(plain.velocity);
    // Only the emitter origin follows the scale; the shape offset and travel stay in world units.
    close(
      scaled.position,
      plain.position.map((v, i) => v - [position.x, position.y, position.z][i]! * 0.5),
    );
  });

  it('scales particle size under Hierarchy scaling', async () => {
    const scaled = await emit(ScalingMode.Hierarchy, Space.World, 0.5);
    close(scaled.scale, [0.5, 0.5, 0.5]);
  });

  for (const scaling of [ScalingMode.Local, ScalingMode.Hierarchy, ScalingMode.Shape])
    for (const space of [Space.Local, Space.World])
      it(`matches a scaled parent node: scaling ${scaling}, space ${space}`, async () => {
        const root = await emit(scaling, space, 0.25);
        const parent = await emit(scaling, space, undefined, 0.25);
        close(root.position, parent.position);
        close(root.velocity, parent.velocity);
        close(root.scale, parent.scale);
        close(root.emitterOrigin, parent.emitterOrigin);
      });

  it('does not change the speed of world-space velocities', async () => {
    const scaled = await emit(ScalingMode.Shape, Space.World, 0.01);
    expect(Math.hypot(...(scaled.velocity as [number, number, number]))).toBeCloseTo(1, 5);
  });

  it('is rejected by instantiation unless positive and finite', async () => {
    const pack = await loadPack(await archive());
    expect(new Simulation(pack, { rootScale: 2 }).scene.nodes.get(1)!.worldMatrix[0]).toBe(2);
    for (const rootScale of [0, -1, Number.NaN, Infinity, -Infinity])
      expect(() => new Simulation(pack, { rootScale }), String(rootScale)).toThrow(/rootScale/);
  });

  it('is validated by the compatibility check', async () => {
    const pack = await loadPack(await archive());
    const context = {
      maxTextureSize: 4096,
      availableTexturePixels: 64 * 1024 * 1024,
      cachedMaterialIds: new Set(),
      imageBitmapAvailable: true,
      hasScript: () => false,
    } as unknown as CompatibilityContext;
    expect(checkCompatibility(pack, { rootScale: 0.01 }, context).compatible).toBe(true);
    for (const rootScale of [0, -1, Number.NaN, Infinity])
      expect(checkCompatibility(pack, { rootScale }, context).issues).toContainEqual(
        expect.objectContaining({ code: 'HOST', field: 'rootScale' }),
      );
  });
});
