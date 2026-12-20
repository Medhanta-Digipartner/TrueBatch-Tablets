import { describe, expect, it } from 'vitest';
import { findBlock, masterTexts } from '../shared/blocks/index.js';
import { c4Observation } from '../shared/templates/series.js';

// Client review, 20 Dec 2026: "compare with the ones shown", "add the acid shown": the screen and the record show them.
describe('the master\'s written settings of a step', () => {
  it('the recipe and its set points, the sensor and its fault', () => {
    expect(masterTexts(findBlock({ id: 'recipe-select', version: 1 })!, { recipe: 'R-1', recipeVersion: '2', setPointList: 'Stirrer 120 rpm' })).toEqual([['Recipe number', 'R-1'], ['Recipe version', '2'], ['Critical set points of the recipe', 'Stirrer 120 rpm']]);
  });
  it('the sensor, its fault and what the machine must do', () => {
    expect(masterTexts(findBlock({ id: 'sensor-challenge', version: 1 })!, { sensor: 'Metal detector', fault: 'Fe 0.3 mm', reaction: 'reject' }).map(([, t]) => t)).toEqual(['Metal detector', 'Fe 0.3 mm', 'reject']);
  });
  it('not a unit, and not a text that is a field\'s label', () => {
    expect(masterTexts(findBlock({ id: 'lab-tests', version: 1 })!, { what1: 'Loss on drying', unit1: '%' })).toEqual([]);
  });
  it('a recipe read back is written as typed; a wrong one says what was expected', () => {
    const read = (a: string) => { const r = c4Observation({ question: 'Recipe number', answers: [a], expected: ['CMP-40'], options: ['CMP-40', a] }); return r.ok ? r.shown : ''; };
    expect(read('cmp-40 ')).toBe('Recipe number: cmp-40: pass');
    expect(read('CMP-40')).toBe('Recipe number: CMP-40: pass');
    expect(read('CMP-41')).toBe('Recipe number: CMP-41 (expected CMP-40): FAIL');
  });
});
