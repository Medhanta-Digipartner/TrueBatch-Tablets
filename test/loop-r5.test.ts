import { describe, expect, it } from 'vitest';
import { evaluate } from '../shared/engine/index.js';
import { headline } from '../shared/engine/plain.js';
import { store } from '../shared/engine/values.js';
import { c1WithinLimits } from '../shared/templates/series.js';
import { findBlock, latestBlock } from '../shared/blocks/index.js';
import { blockProblems } from '../shared/blocks/format.js';
import { small } from './engine-fixture.js';

// Loop round 5 (1 Dec 2026), display items found in TB260023 to TB260026.
describe('loop round 5: figures as written', () => {
  it('the lubricant re-scaled to the granules: its worked line to the target\'s digits ("0.10000 kg × … = 0.09800 kg"), as the target', () => {
    const doc = small([{ steps: [{ key: 'lub', block: { id: 'lubricate', version: 1 }, checker: true,
      settings: { lubricant: { formula: 'x' }, granuleWeight: '0.098 kg', theoretical: '0.100 kg', tolerance: '1.0', mixTimeLimit: { low: '3', unit: 'min' } } }] }]);
    const k = { stage: 0, sub: 1, step: 0, round: 1 };
    // Weighed to 5 decimals: the target is shown to 5 too, and its worked line with it.
    const r = evaluate(doc, [], k, { gross: { value: '1.09800', unit: 'kg' }, tare: { value: '1.00000', unit: 'kg' } });
    expect(r.rescaled).toMatchObject({ ok: true, toWeigh: '0.09800', shown: '0.10000 kg × 0.098 kg ÷ 0.100 kg = 0.09800 kg' });
    // Not yet weighed: the target as shown (4 significant figures at least), its worked line the same.
    expect(evaluate(doc, [], k, {}).rescaled).toMatchObject({ ok: true, toWeigh: '0.09800', shown: '0.10000 kg × 0.098 kg ÷ 0.100 kg = 0.09800 kg' });
  });
});

describe('loop round 5: display and the screen size (from TrueBatch API TA260017 and TA260019)', () => {
  it('D15: a difference from a target is shown to 1 decimal at least ("0.0 %"), whatever decimals the ± band is written with', () => {
    const wash = c1WithinLimits({ value: '10.0 L', around: { centre: '10 L', name: 'wash per load', plusMinusPercent: '10' } });
    expect(wash.ok && wash.shown).toBe('10.0 L is 0.0 % from 10 L (wash per load); limit ± 10 %: within limits');
    expect(headline(store(wash))).toBe('0.0 %');
    // The band written in whole per cent decides at whole per cent (rounding at limits): said when it decides.
    const edge = c1WithinLimits({ value: '11.04 L', around: { centre: '10 L', name: 'wash per load', plusMinusPercent: '10' } });
    expect(edge.ok && edge.shown).toBe('11.04 L is +10.4 % from 10 L (wash per load), +10 % as the limit is written; limit ± 10 %: within limits');
    const charge = c1WithinLimits({ value: '120.0 L', around: { centre: '120.00 L', name: 'target', plusMinusPercent: '1.0' } });
    expect(charge.ok && charge.shown).toBe('120.0 L is 0.0 % from 120.00 L (target); limit ± 1.0 %: within limits');
  });

  it('D11: a reading typed in the step is shown as typed; the rounded figure only where it decides', () => {
    const typed = (value: string) => (store(c1WithinLimits({ value: { value, unit: 'kg/h', reading: true } as never, limit: { low: '10', high: '15', unit: 'kg/h' } })) as { check?: { shown: string } }).check!.shown;
    expect(typed('12.5')).toBe('12.5 kg/h; limit 10 to 15 kg/h: within limits');
    expect(typed('15.4')).toBe('15.4 kg/h (15 kg/h as the limit is written); limit 10 to 15 kg/h: within limits');
    expect(typed('15.5')).toBe('15.5 kg/h; limit 10 to 15 kg/h: OUT OF LIMITS (above the upper limit)');
  });

  it('Sieve or mill version 2: the master sets the screen size and the floor confirms it; a different screen fails the check; version 1 stays for old masters', () => {
    const v2 = findBlock({ id: 'sieve', version: 2 })!;
    expect(blockProblems(v2)).toEqual([]);
    expect(latestBlock('sieve')!.version).toBe(2);
    expect(findBlock({ id: 'sieve', version: 1 })!.fields.map((f) => f.name)).toContain('screen');
    expect(v2.settings.map((s) => s.name)).toEqual(['screen']);
    const doc = small([{ steps: [{ key: 'sieve', block: { id: 'sieve', version: 2 }, checker: true, settings: { screen: '2.0 mm' } }] }]);
    const k = { stage: 0, sub: 1, step: 0, round: 1 };
    const yes = { screenOk: 'yes', intactBefore: 'yes', intactAfter: 'yes' };
    expect(evaluate(doc, [], k, yes).screenCheck).toMatchObject({ ok: true, check: { pass: true } });
    expect(evaluate(doc, [], k, { ...yes, screenOk: 'no' }).screenCheck).toMatchObject({ ok: true, check: { pass: false, shown: 'Screen fitted is the size shown: no: FAIL' } });
  });
});
