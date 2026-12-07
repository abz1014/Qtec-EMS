import { expect, test } from './support/test';
import { settle } from './support/watch';
import { freezeMockupClock } from './support/clock';

test.use({ ui: 'v2', reducedMotion: 'reduce' });

test('prefers-reduced-motion is honoured: no running CSS animations or transitions', async ({
  page,
}) => {
  await freezeMockupClock(page);
  await page.goto('/dashboards/plant-energy/summary');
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

test('pages remain fully usable with motion reduced', async ({ page }) => {
  await freezeMockupClock(page);
  await page.goto('/trends/energy-meter');
  await expect(page.getByRole('heading', { level: 1, name: 'Energy by Meter' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'ALARMS' })
    .click();
  await expect(page).toHaveURL(/\/alarms\/active$/);
});
