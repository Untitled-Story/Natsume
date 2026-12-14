import { expect, it } from 'vitest';
import { emitterSupport } from '../src/runtime/emitter-support.js';
import { Emitter } from '../src/runtime/emitter.js';
import { prewarmDuration } from '../src/runtime/prewarm.js';
import { Scene } from '../src/runtime/scene.js';
import { loadPack } from '../src/loader/load.js';
import { archive } from './helpers.js';
import { particleSource, constant } from './particle-fixtures.js';
import { ParticleModuleT } from '../src/format/generated/noa/ir/particle-module.js';
import { ParticleModuleData as M } from '../src/format/generated/noa/ir/particle-module-data.js';
import { EmissionModuleT } from '../src/format/generated/noa/ir/emission-module.js';
import { SubEmitterT } from '../src/format/generated/noa/ir/sub-emitter.js';
import { SubEmittersModuleT } from '../src/format/generated/noa/ir/sub-emitters-module.js';

function infiniteLifetimeSource(maxParticles: number) {
  const source = particleSource();
  const main = source.main!;
  main.loop = main.prewarm = true;
  main.maxParticles = maxParticles;
  main.durationSeconds = 25;
  main.lifetime = constant(9999);
  main.simulationSpeed = 4;
  source.modules.push(new ParticleModuleT(M.EmissionModule, new EmissionModuleT(constant(0.2))));
  return source;
}

it('clamps an effectively infinite lifetime prewarm instead of rejecting it', () => {
  const source = infiniteLifetimeSource(1);
  const issues = emitterSupport(source, undefined, false);
  expect(issues.some((i) => i.severity === 'error')).toBe(false);
  const warning = issues.find((i) => i.code === 'PREWARM_CLAMPED')!;
  expect(warning.field).toBe('main.prewarm');
  expect(warning.message).toContain('maxParticles 1');
  expect(warning.message).toContain('9999');
  expect(warning.message).toContain('lower the start lifetime');
  // 36000 steps of 0.02 s, kept a whole number of 25 s loops.
  expect(prewarmDuration(source.main!)).toBe(700);
});

it('starts a clamped prewarm in bounded time', async () => {
  const pack = await loadPack(await archive());
  const started = performance.now();
  const e = new Emitter(
    3,
    new Scene(pack, [1]).nodes.get(1)!,
    infiniteLifetimeSource(1),
    true,
    12345,
    [],
  );
  e.sync();
  expect(performance.now() - started).toBeLessThan(2000);
});

it('bounds prewarm capacity for large pools', () => {
  const source = infiniteLifetimeSource(100_000);
  expect(emitterSupport(source, undefined, false).some((i) => i.severity === 'error')).toBe(false);
  // 10_000_000 / 100_000 = 100 steps = 2 s, below one loop, so the raw window is used.
  expect(prewarmDuration(source.main!)).toBe(2);
});

it('still rejects an oversized prewarm that feeds a sub-emitter graph', () => {
  const source = infiniteLifetimeSource(1);
  source.modules.push(
    new ParticleModuleT(M.SubEmittersModule, new SubEmittersModuleT([new SubEmitterT(4, 0, 0, 1)])),
  );
  const error = emitterSupport(source, undefined, false).find((i) => i.severity === 'error')!;
  expect(error.code).toBe('LIMIT');
  expect(error.message).toContain('lower the start lifetime');
});
