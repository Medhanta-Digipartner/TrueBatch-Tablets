import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { masterChecks } from '../shared/master/checks.js';
import type { MasterDoc } from '../shared/master/schema.js';
import { workedExample } from '../web/src/designer/example.js';
import { answerDoc, packingMaterials, qtyText, typedClaim, unitOptions, workedText } from '../web/src/designer/model.js';
import { tablet } from './engine-fixture.js';
import { packing, pack } from './packing-fixture.js';

// Screen round 2 Dec 2026 (port of the Capsules display items D1-D7).

/** The fixture with a uniformity by weight step after compression, its label claim from the API line. */
function withUbw(claim?: string): { d: MasterDoc; si: number; ti: number } {
  const d = tablet();
  if (claim) d.formula[0]!.labelClaim = claim;
  const si = d.stages.findIndex((s) => s.key === 'compression');
  d.stages[si]!.steps.splice(1, 0, { key: 'ubw', block: { id: 'uniformity-by-weight', version: 1 }, checker: true, waitForCheck: false, critical: false, flow: { kind: 'none' },
    settings: { coating: 'uncoated', labelClaim: { formula: 'api' } } });
  return { d, si, ti: 1 };
}

describe('screen round 2 Dec 2026 (port of Capsules)', () => {
  it('D1: the worked example of uniformity by weight starts from the master\'s tablet weight and gives a result, not an error', () => {
    const { d, si, ti } = withUbw('100 mg');
    const ex = workedExample(d, si, ti);
    expect((ex.values.weights as { value: string }[])[2]).toEqual({ value: '250.0', unit: 'mg' });
    expect(ex.values.assay).toEqual({ value: '99.0', unit: '%' });
    expect(ex.results.acceptance).toMatchObject({ ok: true });
    expect(typedClaim(d, 'mass')).toBe('100 mg');
    expect(typedClaim(tablet(), 'mass')).toBe('0 mg');
  });

  it('D2: the calculation preview: no trailing zeros, thousands separators, no material name at the end of a line', () => {
    expect(['0.52', '0.04', '0.02014', '1.2625'].map((value) => qtyText({ ok: true, value, unit: 'kg', shown: '' })))
      .toEqual(['0.520 kg', '0.040 kg', '0.02014 kg', '1.263 kg']);
    expect(workedText('120.0 mg × 100000 tablets = 12.000 kg; then 11.848 kg Lactose monohydrate', 'Lactose monohydrate'))
      .toBe('120.0 mg × 1,00,000 tablets = 12.000 kg; then 11.848 kg');
  });

  it('D3: a packing master offers packaging items, and its material steps count or weigh as packing materials do', () => {
    const md = [{ code: 'API-1', category: 'starting' }, { code: 'PKG-ALU', category: 'packaging' }, { code: 'MAT-X', category: null }];
    expect(packingMaterials(md, false).map((m) => m.code)).toEqual(['PKG-ALU']);
    expect(packingMaterials(md, true)).toHaveLength(3);
    const issue = findBlock({ id: 'pack-material-issue', version: 1 })!;
    expect(unitOptions(packing(), issue)).toEqual(['units', 'm', 'g']);
    expect(unitOptions(tablet(), findBlock({ id: 'check', version: 1 })!)).toContain('mL');
  });

  it('D5: a cold-form (alu-alu) blister is not asked for forming temperature limits; a thermoformed one is', () => {
    const form = (d: MasterDoc) => masterChecks(d).filter((p) => p.path.endsWith('.settings.formLimit'));
    expect(form(packing())).toHaveLength(1);
    const cold = pack().materials.map((m) => (m.kind === 'forming film' ? { ...m, name: 'Cold-form aluminium laminate (alu-alu)' } : m));
    expect(form(packing({ materials: cold }))).toEqual([]);
  });

  it('D6: the label-claim question names a line without a salt factor once; an answer to the earlier wording still counts', () => {
    const d = tablet();
    const n = 'Examplol hydrobromide (hygroscopic; invented supplier lot)';
    d.formula[0]!.name = n;
    const q = masterChecks(d).find((p) => p.question?.key === 'label-basis/api')!;
    expect(q.message.split(n).length - 1).toBe(1);
    expect(masterChecks(answerDoc(d, q, `as ${n}`, '')).find((p) => p.question?.key === 'label-basis/api')!.question!.answer).toMatchObject({ choice: `as ${n}` });
    const old = `Label claim for this master's market: is the strength of ${n} stated as ${n} or as the base, acid or element? The formula gives 100.0 mg of ${n} per tablet.`;
    const legacy = { ...d, answers: { 'label-basis/api': { about: old, choice: `as ${n}`, reason: '' } } };
    expect(masterChecks(legacy).find((p) => p.question?.key === 'label-basis/api')!.question!.answer).toBeDefined();
  });

  it('D7: compression limits that hold the core weight only at their edge are named (never changed)', () => {
    const si = tablet().stages.findIndex((s) => s.key === 'compression');
    const edge = (d: MasterDoc) => masterChecks(d).filter((p) => p.path === `stages[${si}].steps[0].settings.meanLimit` && !p.question);
    expect(edge(tablet())).toEqual([]);   // 245.0-255.0 mg around 250.0 mg
    const d = tablet();
    d.header.coreWeightMg = '246.0';
    expect(edge(d)).toEqual([expect.objectContaining({ level: 'warning', message: expect.stringContaining('core weight 246.0 mg sits at the edge of 245.0 to 255.0 mg') })]);
    expect(d.stages[si]!.steps[0]!.settings.meanLimit).toEqual({ low: '245.0', high: '255.0', unit: 'mg' });
  });
});
