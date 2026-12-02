import { expect, test } from '@playwright/test';
import { settle } from './support/watch';

test.use({ reducedMotion: 'reduce' });

test('prefers-reduced-motion is honoured: no running CSS animations or transitions', async ({
  page,
}) => {
  await page.goto('/dashboards');
  await settle(page);
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );

  // The global rule zeroes animation/transition durations (tokens + design.css).
  const running = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => {
        const t = a.effect?.getTiming();
        return {
          name:
            (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? a.id,
          duration: t?.duration,
          iterations: t?.iterations,
        };
      })
      .filter((a) => a.iterations === Infinity || Number(a.duration) > 50),
  );
  expect(running, 'animations still running under reduced motion').toEqual([]);
});

test('theme change is instant under reduced motion', async ({ page }) => {
  await page.goto('/dashboards');
  await page.getByRole('button', { name: 'Switch to dark theme' }).click();
  const durations = await page.evaluate(() => {
    const cs = getComputedStyle(document.body);
    return cs.transitionDuration.split(',').map((d) => parseFloat(d));
  });
  for (const d of durations) expect(d).toBeLessThan(0.05);
});

test('pages remain fully usable with motion reduced', async ({ page }) => {
  await page.goto('/trends/energy');
  await expect(page.getByRole('heading', { level: 1, name: 'Energy' })).toBeVisible();
  await page.getByRole('link', { name: 'Alarms' }).click();
  await expect(page).toHaveURL(/\/alarms\/events$/);
});
