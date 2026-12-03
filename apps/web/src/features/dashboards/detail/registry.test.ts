import { describe, expect, it } from 'vitest';
import { REDESIGN_GADGET_TYPES, type GadgetDoc } from '@qtech-ems/contracts';
import { DETAIL_NOT_AVAILABLE, detailSpecFor } from './registry';
import type { DetailCtx } from './types';

const gadget = (type: string) =>
  ({
    id: 'g',
    type,
    title: 'T',
    span: 6,
    sources: [],
    period: 'last_30d',
    compare: 'none',
    options: {},
  }) as unknown as GadgetDoc;

describe('detail registry', () => {
  it.each(REDESIGN_GADGET_TYPES)('%s answers an explicit "not available yet" state', (type) => {
    const spec = detailSpecFor(gadget(type));
    expect(spec.compare).toBe(false);
    expect(spec.trends).toBe(false);
    expect(spec.hook({} as DetailCtx)).toMatchObject({
      state: 'empty',
      reason: DETAIL_NOT_AVAILABLE,
    });
  });
  it('existing types keep their detail hooks', () => {
    expect(detailSpecFor(gadget('carbon')).trends).toBe(true);
  });
});
