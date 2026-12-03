import { describe, expect, it } from 'vitest';
import { Dec } from '../shared/templates/index.js';
import { groupedNumbers, withoutVerdict } from '../shared/engine/plain.js';
import { lotLeftRefusal } from '../shared/engine/stock.js';
import { stepTitle } from '../shared/engine/batch.js';
import { lineName, type MasterDoc } from '../shared/master/schema.js';
import { lineWords, withItemNames } from '../shared/master/refs.js';
import { describeMaster } from '../web/src/designer/describe.js';
import { tablet } from './engine-fixture.js';

// Screen round end (3 Dec 2026): D9 (worked lines without thousands separators), D10 (a lot refusal in the lot's unit,
// not the field's), D11 (a line removed before D8 named by its key), D12 (the same material in two layers listed twice
// alike) and the plain view's "dispensing rooms" for one room.

describe('D9: worked lines group whole numbers as the pages do', () => {
  it('"50.0 mg × 25000 tablets" reads "25,000 tablets"; decimals, codes, lots and dates stay', () => {
    expect(withoutVerdict('50.0 mg × 25000 tablets = 1250.000 g')).toBe('50.0 mg × 25,000 tablets = 1250.000 g');
    expect(groupedNumbers('1234567 units; 123456 nos')).toBe('12,34,567 units; 1,23,456 nos');
    expect(groupedNumbers('12500.000 g; TB260030; RM-30001; lot 240015; batch 260030; 2026-12-03; 1234 tablets'))
      .toBe('12500.000 g; TB260030; RM-30001; lot 240015; batch 260030; 2026-12-03; 1234 tablets');
  });
});

describe('D10: a lot refusal says the quantities in the unit of the field typed', () => {
  const left = (l: string, extra: Partial<{ stock: Dec; used: Dec; others: Dec }> = {}) =>
    ({ left: new Dec(l), stock: new Dec(l), used: new Dec(0), others: new Dec(0), ...extra });
  it('0.25 kg left of a lot, the field in g: "250 g ... enter 250 or less"', () => {
    expect(lotLeftRefusal('P26-0001', left('0.25'), 'kg', { value: '300', unit: 'g' }, { value: '300', unit: 'g' }))
      .toBe('Lot P26-0001 has only 250 g left; enter 250 or less, or take another lot.');
  });
  it('the other products\' use in the field\'s unit too; a return counted back may be typed on top', () => {
    expect(lotLeftRefusal('P26-0002', left('0.25', { stock: new Dec('1'), used: new Dec('0.5'), others: new Dec('0.25') }), 'kg', { value: '400', unit: 'g' }, { value: '300', unit: 'g' }))
      .toBe('Lot P26-0002 has only 250 g left (MMS stock 1,000 g, less 750 g used by the TrueBatch products); enter 350 or less, or take another lot.');
  });
  it('a count stays a count; a field of another kind keeps the lot\'s unit', () => {
    expect(lotLeftRefusal('CTN-1', left('1000'), 'nos', { value: '1200', unit: 'units' }, { value: '1200', unit: 'units' }))
      .toBe('Lot CTN-1 has only 1,000 units left; enter 1,000 or less, or take another lot.');
    expect(lotLeftRefusal('FOIL-1', left('2'), 'kg', { value: '30', unit: 'm' }, { value: '30', unit: 'm' }))
      .toBe('Lot FOIL-1 has only 2 kg left; enter 2 or less, or take another lot.');
  });
});

describe('D11: a line removed before the names were kept is named from master data', () => {
  it('by the item code its key was made from; the key only when no item matches', () => {
    const d = tablet();
    d.formula = d.formula.filter((l) => l.key !== 'pvp');
    d.stages[0]!.steps[0]!.settings = { ...d.stages[0]!.steps[0]!.settings, target: { formula: 'api-bcl' } };
    d.stages[0]!.steps[1]!.settings = { target: { formula: 'api-xyz-2' } };
    expect(lineWords(d, 'api-bcl')).toBe('api-bcl (removed)');
    const named = withItemNames(d, [{ code: 'API-BCL', name: 'Bicalutamide' }, { code: 'API-XYZ', name: 'Xyzol' }]);
    expect(lineWords(named, 'api-bcl')).toBe('Bicalutamide (removed)');
    expect(lineWords(named, 'api-xyz-2')).toBe('Xyzol (removed)');
    expect(lineWords(withItemNames(d, []), 'api-bcl')).toBe('api-bcl (removed)');
    // A name kept already (D8) stays; nothing to add gives the same draft.
    const kept = { ...d, removed: { 'line:api-bcl': 'Bicalutamide BP' } } as MasterDoc;
    expect(lineWords(withItemNames(kept, [{ code: 'API-BCL', name: 'Bicalutamide' }]), 'api-bcl')).toBe('Bicalutamide BP (removed)');
    const t = tablet();
    expect(withItemNames(t, [{ code: 'API-BCL', name: 'Bicalutamide' }])).toBe(t);
  });
});

describe('D12: the same material in two layers says which layer', () => {
  const bilayer = () => {
    const d = tablet();
    const mcc = d.formula.find((l) => l.key === 'mcc')!;
    d.formula = [...d.formula.filter((l) => l.key !== 'mcc'), { ...mcc, key: 'mcc', place: 'intragranular', layer: 1 }, { ...mcc, key: 'mcc-2', place: 'intragranular', layer: 2 }];
    d.stages[1]!.steps[1]!.settings = { target: { formula: 'mcc-2' }, tolerance: '0.5' };
    return d;
  };
  it('lists, messages and step titles name the layer; a line alone keeps its name', () => {
    const d = bilayer();
    expect(lineName(d, d.formula.find((l) => l.key === 'mcc')!)).toBe('Microcrystalline cellulose (layer 1)');
    expect(lineWords(d, 'mcc-2')).toBe('Microcrystalline cellulose (layer 2)');
    expect(stepTitle(d, d.stages[1]!.steps[1]!)).toBe('Weigh a material: Microcrystalline cellulose (layer 2)');
    expect(lineWords(d, 'api')).toBe('Examplol');
  });
  it('the same material inside and outside the granules says its place', () => {
    const d = tablet();
    const mcc = d.formula.find((l) => l.key === 'mcc')!;
    d.formula = [...d.formula, { ...mcc, key: 'mcc-in', place: 'intragranular' }];
    expect(lineWords(d, 'mcc')).toBe('Microcrystalline cellulose (extragranular)');
    expect(lineWords(d, 'mcc-in')).toBe('Microcrystalline cellulose (intragranular)');
  });
});

describe('Plain view: one room is a room', () => {
  it('"the dispensing room RM-301" for one; "rooms" for more', () => {
    const one = { ...tablet(), header: { ...tablet().header, dispensingRooms: ['RM-301'] } };
    const two = { ...tablet(), header: { ...tablet().header, dispensingRooms: ['RM-301', 'RM-302'] } };
    const text = (d: MasterDoc) => describeMaster(d).flatMap((s) => s.lines.map((l) => l.text)).join('\n');
    expect(text(one)).toContain('Weighed in the dispensing room RM-301.');
    expect(text(two)).toContain('Weighed in the dispensing rooms RM-301, RM-302.');
  });
});
