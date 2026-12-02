// Loop round 4 (1 Dec 2026): the binder solvent line against the step's make-up, salt names with a count prefix, and
// the tablet layer in the PDF formula table.
import { describe, expect, it } from 'vitest';
import { masterChecks } from '../shared/master/checks.js';
import { rolePlace } from '../server/batch-record.js';
import { tablet, unplaced } from './engine-fixture.js';

describe('loop round 4', () => {
  it('TB-13 a binder solvent line that disagrees with the make-up of the binder solution step is a warning with both figures', () => {
    // Povidone 10.0 mg × 100000 = 1.000 kg at 10 % solids: the step adds 9.000 kg of water (90.0 mg per tablet).
    const d = tablet();
    d.stages[0]!.steps[1] = { key: 'stir', block: { id: 'binder-solution', version: 1 }, checker: true, waitForCheck: false, critical: false, flow: { kind: 'none' },
      settings: { binder: { formula: 'pvp' }, targetSolids: '10 %', tolerance: '1.0', mixTimeLimit: { low: '10', high: '20', unit: 'min' } } };
    const tb13 = () => unplaced(masterChecks(d)).filter((p) => p.rule === 'TB-13').map((p) => `${p.level} ${p.path}: ${p.message}`);
    expect(tb13()).toEqual(['warning stages[0].steps[1]: The formula gives Purified water 50.0 mg per tablet = 5.000 kg per batch, but this step makes up the binder solution with 9.000 kg at 10 % solids (44.4 % apart, more than its ± 1.0 %). The floor adds the step\'s 9.000 kg: correct the formula line to 90.0 mg per tablet, or the target solids if the formula is right']);
    d.formula.find((l) => l.key === 'water')!.mgPerTablet = '90.0';
    expect(tb13()).toEqual([]);
  });

  it('calculation check ⚠️ a salt name with a count prefix (dihydrochloride, disodium, hemisulfate) asks the label basis; dihydrate or dioxide does not', () => {
    const asks = (name: string) => { const d = tablet(); d.formula[0]!.name = name; return masterChecks(d).some((p) => p.question?.key === 'label-basis/api'); };
    expect(['Cetirizine dihydrochloride', 'Examplol monohydrochloride', 'Examplol disodium', 'Examplol dipotassium', 'Examplol hemisulfate', 'Examplol hemifumarate', 'Clopidogrel bisulfate', 'Examplol hydrochloride'].filter((n) => !asks(n))).toEqual([]);
    expect(['Examplol dihydrate', 'Examplol monohydrate', 'Examplol dioxide', 'Examplol'].filter(asks)).toEqual([]);
  });

  it('the PDF formula table names the tablet layer of a bilayer master in Role · place; a single-layer master and the coating do not', () => {
    const d = tablet();
    const mcc = d.formula.find((l) => l.key === 'mcc')!;
    const coat = d.formula.find((l) => l.place === 'coating')!;
    expect(rolePlace(d, mcc)).toBe(`Excipient · ${mcc.place}`);
    d.formula.forEach((l) => { if (l.place !== 'coating') l.layer = 1; });
    d.formula.push({ ...mcc, key: 'mcc-2', layer: 2 });
    expect(rolePlace(d, mcc)).toBe(`Excipient · layer 1 · ${mcc.place}`);
    expect(rolePlace(d, d.formula.at(-1)!)).toBe(`Excipient · layer 2 · ${mcc.place}`);
    expect(rolePlace(d, coat)).toBe('Excipient · coating');
  });
});
