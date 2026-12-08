import { describe, expect, it } from 'vitest';
import {
  CAUSE_MEASURE_MAX_DAYS,
  CAUSE_MEASURE_MIN_PER_WINDOW,
  CAUSE_METRIC,
  causeMeasureWindows,
  compareCause,
} from '../recommendations/measure.js';
import { FIX_LIBRARY } from '../recommendations/library.js';

/**
 * Did the change work? (M18) The verdict is a two-proportion test, said in one
 * sentence with its counts, and "too few to tell" is a verdict of its own.
 */

describe('compareCause', () => {
  it('has a metric sentence for every cause in the fix library', () => {
    expect(Object.keys(CAUSE_METRIC).sort()).toEqual(Object.keys(FIX_LIBRARY).sort());
  });

  it('calls a clear improvement "better" and says it plainly', () => {
    const r = compareCause('failed-renewals', { base: 100, good: 40 }, { base: 100, good: 60 }, 21);
    expect(r.verdict).toBe('better');
    expect(r.says).toBe(
      'It worked: 40.0% before and 60.0% after of failed renewals were recovered, across 200 people.',
    );
    expect(r.formula).toBe(
      'before: 40 of 100; after: 60 of 100; 21 days each side; two-proportion test at 95%',
    );
  });

  it('calls a clear drop "worse": a change can hurt, and the result says so', () => {
    const r = compareCause('refunds', { base: 200, good: 196 }, { base: 200, good: 180 }, 30);
    expect(r.verdict).toBe('worse');
    expect(r.says).toMatch(/^It made things worse/);
  });

  it('does not call noise a result', () => {
    const r = compareCause('checkout-drops', { base: 50, good: 20 }, { base: 50, good: 23 }, 14);
    expect(r.verdict).toBe('no-difference');
    expect(r.says).toMatch(/^No difference chance cannot explain/);
  });

  it(`says "too few" under ${CAUSE_MEASURE_MIN_PER_WINDOW} on either side, whatever the rates`, () => {
    const r = compareCause(
      'declined-first-payments',
      { base: 19, good: 0 },
      { base: 40, good: 40 },
      14,
    );
    expect(r.verdict).toBe('too-few');
    expect(r.says).toMatch(/^Too few to tell: 19 before and 40 after/);
  });

  it('handles all-good and all-bad windows without dividing by zero', () => {
    expect(
      compareCause('disputes', { base: 30, good: 30 }, { base: 30, good: 30 }, 45).verdict,
    ).toBe('no-difference');
    expect(
      compareCause('disputes', { base: 0, good: 0 }, { base: 0, good: 0 }, 45).before.rate,
    ).toBeNull();
  });
});

describe('causeMeasureWindows', () => {
  it('doubles twice, never past a quarter, never repeats', () => {
    expect(causeMeasureWindows(14)).toEqual([14, 28, 56]);
    expect(causeMeasureWindows(21)).toEqual([21, 42, 84]);
    expect(causeMeasureWindows(30)).toEqual([30, 60, 90]);
    expect(causeMeasureWindows(45)).toEqual([45, 90]);
    for (const template of Object.values(FIX_LIBRARY)) {
      const windows = causeMeasureWindows(template.signalDays);
      expect(windows[0]).toBe(template.signalDays);
      expect(Math.max(...windows)).toBeLessThanOrEqual(CAUSE_MEASURE_MAX_DAYS);
    }
  });
});
