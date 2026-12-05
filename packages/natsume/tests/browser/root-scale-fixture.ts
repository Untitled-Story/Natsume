import { Rectangle, Texture } from 'pixi.js';
import { createPlaybackHarness } from './playback-harness.js';
import { minimalDocument } from '../helpers.js';
import { particleSource, constant, vector } from '../particle-fixtures.js';
import { EffectPack } from '../../src/pack.js';
import * as I from '../../src/format/generated/noa/ir.js';
import { MeshT } from '../../src/format/generated/noa/mesh/mesh.js';
import { SubmeshT } from '../../src/format/generated/noa/mesh/submesh.js';
import { Vec3T } from '../../src/format/generated/noa/mesh/vec3.js';
import { SceneMesh } from '../../src/rendering/scene-mesh.js';
import { Scene } from '../../src/runtime/scene.js';
import type { InstanceOptions } from '../../src/runtime/runtime.js';

/** One 2-unit particle at (4, 6, 0) that lives half a second, drawn by a billboard renderer. */
function buildPack(mode: I.RenderMode, scaling = I.ScalingMode.Local, castShadows = 0): EffectPack {
  const document = minimalDocument();
  Object.assign(document.nodes[0]!.transform!.position!, { x: 4, y: 6, z: 0 });
  const source = particleSource();
  source.main!.loop = false;
  source.main!.durationSeconds = 1;
  source.main!.lifetime = constant(0.5);
  source.main!.size = vector(2, 2, 2);
  source.main!.scaling = scaling;
  source.modules.push(
    new I.ParticleModuleT(
      I.ParticleModuleData.EmissionModule,
      new I.EmissionModuleT(constant(0), constant(0), [new I.BurstT(0, constant(1))]),
    ),
  );
  const renderer = Object.assign(new I.ParticleRendererT(), {
    systemComponentId: 3,
    materials: [1],
    mode,
    applyActiveColorSpace: false,
  });
  if (castShadows)
    renderer.environment = Object.assign(new I.RenderEnvironmentT(), { castShadows });
  renderer.vertexStreams = [
    new I.VertexStreamT(I.VertexSemantic.Position, 3),
    new I.VertexStreamT(I.VertexSemantic.Color, 4),
    new I.VertexStreamT(I.VertexSemantic.UV0, 2),
  ];
  const material = new I.MaterialT();
  material.id = 1;
  material.model = I.MaterialModel.LegacyParticleAlphaBlend;
  material.renderState = new I.RenderStateT();
  document.materials = [material];
  document.components = [
    new I.ComponentT(3, 1, true, I.ComponentData.ParticleSystem, source),
    new I.ComponentT(4, 1, true, I.ComponentData.ParticleRenderer, renderer),
  ];
  return new EffectPack(document, { files: [] } as never, new Map(), new Map());
}
const round = (r: Rectangle | null) =>
  r && [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1e4) / 1e4);
const options: InstanceOptions = { particleEnvironment: { fog: { mode: 'none' } } };

export async function verifyRootScale() {
  const { app, runtime } = await createPlaybackHarness();
  const pack = buildPack(I.RenderMode.Billboard);
  try {
    const effect = await runtime.instantiate(pack, options);
    const initial = effect.rootScale;
    const rejected: string[] = [];
    for (const value of [0, -1, Number.NaN, Infinity, '2'])
      try {
        effect.setRootScale(value as number);
      } catch (error) {
        rejected.push((error as { code: string }).code);
      }
    effect.play();
    effect.update(1 / 60);
    const before = { time: effect.time, count: effect.particleCount };
    const originBefore = effect.getNode(1)!.containerPosition;
    effect.setRootScale(2);
    const after = { time: effect.time, count: effect.particleCount };
    const originAfter = effect.getNode(1)!.containerPosition;
    const sameValue = round(effect.getContentBounds());
    effect.setRootScale(2);
    const noop = round(effect.getContentBounds()) + '' === sameValue + '';
    const live = round(effect.getContentBounds());
    effect.update(1 / 60);
    const continued = effect.time > after.time && effect.particleCount === after.count;
    const reference = await runtime.instantiate(pack, { ...options, rootScale: 2 });
    reference.play();
    reference.update(1 / 60);
    reference.update(1 / 60);
    const matches =
      round(reference.getContentBounds())! + '' === round(effect.getContentBounds()) + '';
    effect.destroy();
    reference.destroy();
    const destroyed: string[] = [];
    for (const call of [() => effect.rootScale, () => effect.setRootScale(3)])
      try {
        call();
      } catch (error) {
        destroyed.push((error as { code: string }).code);
      }
    return {
      initial,
      rejected,
      before,
      after,
      originBefore,
      originAfter,
      noop,
      live,
      continued,
      matches,
      destroyed,
    };
  } finally {
    runtime.destroy();
    pack.dispose();
    app.destroy(true);
  }
}

export async function verifyContentBounds() {
  const { app, runtime } = await createPlaybackHarness();
  const pack = buildPack(I.RenderMode.Billboard);
  const hidden = buildPack(I.RenderMode.None);
  const shadows = buildPack(I.RenderMode.Billboard, I.ScalingMode.Local, 3);
  const hierarchy = buildPack(I.RenderMode.Billboard, I.ScalingMode.Hierarchy);
  try {
    const effect = await runtime.instantiate(pack, options);
    const result: Record<string, unknown> = { beforePlay: effect.getContentBounds() };
    effect.play();
    effect.update(1 / 60);
    result.playing = round(effect.getContentBounds());
    const out = new Rectangle();
    result.sameObject = effect.getContentBounds(out) === out;
    effect.setDisplayMatrix([3, 0, 0, 0, 0, -3, 0, 0, 0, 0, 0.001, 0, 10, 20, 0, 1]);
    result.displayMatrix = round(effect.getContentBounds());
    effect.getNode(1)!.setRenderOffset({ x: 5, y: -5 });
    result.renderOffset = round(effect.getContentBounds());
    effect.getNode(1)!.setRenderOffset(null);
    effect.setRootScale(2);
    result.rootScale = round(effect.getContentBounds());
    effect.setNodeActive(1, false);
    result.inactive = effect.getContentBounds();
    effect.setNodeActive(1, true);
    effect.play();
    effect.update(1 / 60);
    result.reactivated = effect.getContentBounds() !== null;
    for (let i = 0; i < 60; i++) effect.update(1 / 30);
    result.afterDeath = effect.getContentBounds();
    const bare = await runtime.instantiate(hierarchy, options);
    bare.play();
    bare.update(1 / 60);
    bare.setRootScale(2);
    result.hierarchy = round(bare.getContentBounds());
    bare.destroy();
    for (const [label, source] of [
      ['noneRenderer', hidden],
      ['shadowsOnly', shadows],
    ] as const) {
      const other = await runtime.instantiate(source, options);
      other.play();
      other.update(1 / 60);
      result[label] = { particles: other.particleCount, bounds: other.getContentBounds() };
      other.destroy();
    }
    effect.destroy();
    try {
      effect.getContentBounds();
    } catch (error) {
      result.destroyed = (error as { code: string }).code;
    }
    return result;
  } finally {
    runtime.destroy();
    pack.dispose();
    hidden.dispose();
    shadows.dispose();
    hierarchy.dispose();
    app.destroy(true);
  }
}

/** A package mesh contributes the projected box of its local bounding box. */
export async function verifyMeshBounds() {
  const { app, runtime } = await createPlaybackHarness();
  const pack = new EffectPack(minimalDocument(), { files: [] } as never, new Map(), new Map());
  try {
    const geometry = new MeshT();
    geometry.positions = [new Vec3T(-1, -1, 0), new Vec3T(1, -1, 0), new Vec3T(1, 1, 0)];
    geometry.indices = [0, 1, 2];
    geometry.submeshes = [new SubmeshT(0, 3)];
    const material = new I.MaterialT();
    material.model = 1;
    material.renderState = new I.RenderStateT();
    const scene = new Scene(pack, [1]);
    const mesh = new SceneMesh(
      scene.ordered[0]!,
      new I.MeshRendererT(),
      material,
      geometry,
      0,
      Texture.WHITE,
      pack,
    );
    const box = new Float64Array([Infinity, Infinity, -Infinity, -Infinity]);
    mesh.sync([4, 0, 0, 0, 0, -4, 0, 0, 0, 0, 0.001, 0, 4, 4, 0, 1], 'gamma');
    mesh.accumulateContentBounds(box);
    mesh.destroy();
    return Array.from(box);
  } finally {
    runtime.destroy();
    pack.dispose();
    app.destroy(true);
  }
}
