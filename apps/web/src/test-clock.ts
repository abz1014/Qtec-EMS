// Clock-shift mode for the unit tests (`pnpm test:clock`). With QTECH_FAKE_NOW=<ISO instant> set, `Date` reports
// that instant instead of the real one and keeps ticking. Unset (the normal case) this file does nothing.
//
// It exists to prove that no test depends on the wall clock: a test either pins its own clock or only uses
// time relative to "now", so it must pass whatever the real time is (06:00 PKT, just after midnight, a month
// boundary, a year later). A plain `vi.useFakeTimers()` in a setup file is NOT a fair check: vitest ignores the
// `now` of a second `useFakeTimers()` while one is active, so every test that pins its own clock would be
// silently un-pinned. So this shifts `Date` itself and makes vitest's fake timers start from the shifted
// instant unless the test passes its own `now`.
import { vi } from 'vitest';

const fakeNow = process.env.QTECH_FAKE_NOW;
if (fakeNow) {
  const RealDate = Date;
  const target = RealDate.parse(fakeNow);
  if (Number.isNaN(target)) throw new Error(`QTECH_FAKE_NOW is not a date: ${fakeNow}`);
  const offset = target - RealDate.now();
  const shifted = () => RealDate.now() + offset;

  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(shifted());
      else super(...(args as [number]));
    }
    static override now() {
      return shifted();
    }
  }
  const install = () => {
    globalThis.Date = ShiftedDate as DateConstructor;
  };
  install();

  const fakeTimersOn = vi.useFakeTimers.bind(vi);
  const fakeTimersOff = vi.useRealTimers.bind(vi);
  vi.useFakeTimers = (config) => fakeTimersOn({ now: shifted(), ...config });
  vi.useRealTimers = () => {
    const result = fakeTimersOff();
    install(); // restoring the real timers must not restore the real clock
    return result;
  };
}
