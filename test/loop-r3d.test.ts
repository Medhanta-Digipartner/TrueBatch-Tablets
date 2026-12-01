import { describe, expect, it } from 'vitest';
import { rollerCompact } from '../shared/blocks/roller-compact.js';
import { masterChecks } from '../shared/master/checks.js';
import { inCalcOrder } from '../server/batch-record.js';
import { tablet } from './engine-fixture.js';

// Loop round 3 (found by Capsules, 1 Dec 2026): display.
describe('loop round 3 (from Capsules): display', () => {
  it('macrogol (polyethylene glycol) is no processing aid; polyethylene still asks', () => {
    const asks = (name: string) => { const d = tablet(); d.formula[4]!.name = name; return masterChecks(d).some((p) => p.question?.key === 'removed/mcc'); };
    expect(asks('Macrogol 400 (polyethylene glycol 400)')).toBe(false);
    expect(asks('Polyethylene oxide')).toBe(false);
    expect(asks('Polyethylene')).toBe(true);
  });

  it('results in the PDF in the order of the block, whatever order the record keeps them in (roller compaction)', () => {
    const names = rollerCompact.calcs.map((c) => c.name);
    const stored = Object.fromEntries([...names].reverse().map((n) => [n, n]));
    expect(inCalcOrder(rollerCompact, stored).map(([n]) => n)).toEqual(names);
    // A result that is not a calculation keeps its place.
    expect(inCalcOrder(rollerCompact, { finished: 1, target: 2, gapCheck: 3 }).map(([n]) => n)).toEqual(['gapCheck', 'target', 'finished']);
  });
});
