import { expect, test } from '@playwright/test';

const fixture = new URL('./root-scale-fixture.ts', import.meta.url).pathname;

test('changes the root scale of a live instance without restarting it', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(
    async (path) => (await import('/@fs' + path)).verifyRootScale(),
    fixture,
  );
  expect(result.initial).toBe(1);
  expect(result.rejected).toEqual(['HOST', 'HOST', 'HOST', 'HOST', 'HOST']);
  expect(result.before.count).toBe(1);
  expect(result.after).toEqual(result.before);
  expect(result.originBefore).toEqual({ x: 4, y: -6 });
  expect(result.originAfter).toEqual({ x: 8, y: -12 });
  expect(result.noop).toBe(true);
  // A 2-unit particle keeps its size under Local scaling; only its position follows.
  expect(result.live).toEqual([7, -13, 2, 2]);
  expect(result.continued).toBe(true);
  expect(result.matches).toBe(true);
  expect(result.destroyed).toEqual(['DISPOSED', 'DISPOSED']);
});

test('reports the bounds of what the instance draws', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(
    async (path) => (await import('/@fs' + path)).verifyContentBounds(),
    fixture,
  );
  expect(result.beforePlay).toBeNull();
  expect(result.playing).toEqual([3, -7, 2, 2]);
  expect(result.sameObject).toBe(true);
  expect(result.displayMatrix).toEqual([19, -1, 6, 6]);
  expect(result.renderOffset).toEqual([24, -6, 6, 6]);
  expect(result.rootScale).toEqual([31, -19, 6, 6]);
  expect(result.inactive).toBeNull();
  expect(result.reactivated).toBe(true);
  expect(result.afterDeath).toBeNull();
  expect(result.hierarchy).toEqual([6, -14, 4, 4]);
  expect(result.noneRenderer).toEqual({ particles: 1, bounds: null });
  expect(result.shadowsOnly).toEqual({ particles: 1, bounds: null });
  expect(result.destroyed).toBe('DISPOSED');
});

test('projects the local box of a package mesh', async ({ page }) => {
  await page.goto('/');
  const box = await page.evaluate(
    async (path) => (await import('/@fs' + path)).verifyMeshBounds(),
    fixture,
  );
  expect(box).toEqual([0, 0, 8, 8]);
});
