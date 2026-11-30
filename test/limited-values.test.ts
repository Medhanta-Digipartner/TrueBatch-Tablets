// End-to-end run 29 Nov 2026 (found in TrueBatch Injectables, the same engine in every edition): an in-process bulk test
// with pH and assay limits in the master was signed, checked and its QA hold released with no result at all (every
// result field is optional), and the release review still said "Every value was within its limits". A value the
// master gives limits is now recorded before the step is signed; one left empty by an earlier signature is listed.
import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { askedFields, doneProblems, limitedFields, limitedMissing, openSteps, review, type StepEvent } from '../shared/engine/index.js';
import { at, ev, small } from './engine-fixture.js';

const SETTINGS = { what1: 'Assay', unit1: '%', limit1: { low: '95.0', high: '105.0', unit: '%' }, what2: 'Water (KF)', unit2: '%', limit2: { high: '2.0', unit: '%' } };
const BASE = { test1: { value: '99.0', unit: '%' } };
const FILLED = { ...BASE, test2: { value: '1.2', unit: '%' } };
const doc = small([{ steps: [{ block: { id: 'lab-tests', version: 1 }, checker: true, settings: SETTINGS }] }]);
const started = ev('started', '0.1.0.1', { min: 0 });
const value = (values: object, min = 1) => ev('value', '0.1.0.1', { min, payload: { values: values as never } });
const view = (events: StepEvent[]) => openSteps(doc, events, at(30)).steps.find((s) => s.id === '0.1.0.1')!;
const said = (problems: string[]) => problems.filter((p) => p.endsWith('is not recorded: the master sets its limits'));
const v = (events: StepEvent[]) => doneProblems(doc, view(events), at(30));

describe('a value the master gives limits is recorded before the step is signed (a second lab test (water) with its limits set)', () => {
  it('left empty: signing is refused, naming it', () => {
    expect(said(v([started, value(BASE)]))).toEqual(['Water (KF) is not recorded: the master sets its limits']);
    // Only those: test3 has no limits in this step, so it stays optional.
  });

  it('recorded: nothing is missing', () => {
    expect(said(v([started, value(FILLED)]))).toEqual([]);
    expect(limitedMissing(doc, view([started, value(FILLED)]))).toEqual([]);
  });

  it('a step signed with it empty (before this rule) is listed by the release review, never as within its limits', () => {
    const r = review(doc, [started, value(BASE), ev('done', '0.1.0.1', { min: 2 })], [], at(30));
    expect(r.notRecorded).toEqual([{ step: '0.1.0.1', label: 'Water (KF)' }]);
    expect(r.outOfLimits).toEqual([]);
    // Not signed yet: nothing to list (the step itself says what is missing).
    expect(review(doc, [started, value(BASE)], [], at(30)).notRecorded).toEqual([]);
  });
  it('the floor does not call such a value "(if it applies)": it is one of the fields the master gives limits (display 1 Dec 2026)', () => {
    const st = doc.stages[0]!.steps[0]!;
    const block = findBlock(st.block)!;
    const limited = limitedFields(block, askedFields(doc, block, st), st.settings);
    expect(limited.length).toBeGreaterThan(0);
    // The same values the step asks for before it is signed (all empty here).
    expect(limited.map((f) => f.label).sort()).toEqual([...limitedMissing(doc, view([started]))].sort());
  });
});
