import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_DOC } from './library';

describe('mock library seed', () => {
  it('matches the dashboard the real-API import script posts', () => {
    const file = resolve(process.cwd(), '../../tools/demo/shared-demo-dashboard.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).doc).toEqual(DEMO_DOC);
  });
});
