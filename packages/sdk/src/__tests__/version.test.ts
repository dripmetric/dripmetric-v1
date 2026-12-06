import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIBRARY_VERSION } from '../shared/constants.js';

/**
 * The version the SDK reports in every event's context, against the published one.
 *
 * They are two literals because the bundle cannot read its own package.json at run
 * time without shipping it. That makes them easy to bump one at a time — which is
 * how the 3.0.0 release (M14) would have reached founders still announcing itself as
 * 2.0.0, and tracking health would have blamed the wrong library version.
 */
const PACKAGE_JSON = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');

describe('the SDK version', () => {
  it('reported in context matches the published package version', async () => {
    const pkg = JSON.parse(await readFile(PACKAGE_JSON, 'utf8')) as { version: string };
    expect(LIBRARY_VERSION).toBe(pkg.version);
  });

  it('is past the retired v1 line on npm (2.x), so it can be published', () => {
    // npm already holds dripmetric 2.0.0–2.1.1, the old drip-email SDK (LAUNCH.md §1).
    const major = Number(LIBRARY_VERSION.split('.')[0]);
    expect(major).toBeGreaterThanOrEqual(3);
  });
});
