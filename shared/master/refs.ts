/**
 * Fix S5 (2 Dec 2026): the places where one part of a master names another by its key, the words people read for
 * them (the name, never the key), and the removal of a line, packing material, stage or step together with the
 * references that only make sense while it is there. One place for all of it, so no screen leaves a stale key behind.
 *
 * References by key in a master (Tablets and Tablets Packing):
 *  - formula line → formula line: `adjust.compensates[]` (a filler), `adjust.content.second.line` (a second API in the
 *    same material), `header.ratios[].first` / `.second` (a ratio that sets the exposure);
 *  - step → formula line or packing material: a setting `{ formula: key }` (the material weighed, charged, issued or
 *    reconciled; a batch quantity; a label claim);
 *  - step → an earlier step (of this or an earlier stage): a setting `{ ref: "stage/step/name" }` (also a stage yield's
 *    theoretical quantity), `onlyIf.ref`;
 *  - step → a step of the same stage: `orderAfter`;
 *  - stage → stage: `uses[]` (the intermediates it uses);
 *  - the answers to warnings, keyed by the warning and its line ("label-basis/<line>") or stage and step
 *    ("order/<stage>/<step>").
 *
 * Removing an item drops the references that only qualify it (a filler's tick, a second API, a ratio, an order rule,
 * a stage's "uses", an answer). A step setting that points at it is LEFT: the step may exist for it ("Weigh Losartan"),
 * and clearing it would change silently what the step does. The master check names it ("… (removed)") and the step
 * settings list it, so the author re-points it or removes the step on the screen.
 */
import { refWords, stepTitle } from '../engine/batch.js';
import { goneWords, materialLines, type MasterDoc, type Stage } from './schema.js';

/** The words for a key that names nothing any more. */
export const removedWords = (key: string) => `${key} (removed)`;

/** A formula line or packing material by its name; a key that names none, as "key (removed)". */
export function lineWords(doc: MasterDoc, key: string): string {
  return materialLines(doc).find((l) => l.key === key)?.name || goneWords(doc, 'line', key);
}
/** A stage by its name; a key that names none, as "key (removed)". */
export function stageWords(doc: MasterDoc, key: string): string {
  return doc.stages.find((s) => s.key === key)?.name || goneWords(doc, 'stage', key);
}
/** A step by its number and title in its stage ("2. Weigh Losartan potassium (API-LOS)"), or "key (removed)". */
export function stepWords(doc: MasterDoc, stage: Stage | undefined, key: string): string {
  const j = stage?.steps.findIndex((t) => t.key === key) ?? -1;
  return j < 0 ? goneWords(doc, 'step', `${stage?.key ?? ''}/${key}`) : `${j + 1}. ${stepTitle(doc, stage!.steps[j]!)}`;
}
/** An earlier step's value ("stage/step/name") in words: "Granulation › Dry to an LOD limit › LOD" (engine/batch.ts). */
export { refWords };

// The answers keyed by a formula line ("<kind>/<line>…") and by a stage and step ("<kind>/<stage>/<step>…").
const LINE_ANSWERS = ['label-basis', 'solvent-wet', 'removed', 'herbal', 'double-adjustment', 'salt-factor'];
const STEP_ANSWERS = ['late-addition', 'order', 'ratio-basis', 'weight-stage', 'tooling', 'two-sided'];

/** The answers whose line, or stage and step, is still in the master (an answer to a removed item is dropped). */
function keptAnswers(doc: MasterDoc): MasterDoc {
  if (!doc.answers) return doc;
  const kept = Object.entries(doc.answers).filter(([k]) => {
    const [kind = '', a = '', b = ''] = k.split('/');
    if (LINE_ANSWERS.includes(kind)) return doc.formula.some((l) => l.key === a);
    if (STEP_ANSWERS.includes(kind)) return doc.stages.some((s) => s.key === a && s.steps.some((t) => t.key === b));
    return true;
  });
  if (kept.length === Object.keys(doc.answers).length) return doc;
  const { answers: _, ...rest } = doc;
  return kept.length ? { ...rest, answers: Object.fromEntries(kept) } : rest;
}

/** The draft with the names of removed items kept (D8), so a reference left to one reads by its name. */
function keepName(doc: MasterDoc, entries: [string, string | undefined][]): MasterDoc {
  const add = entries.filter((e): e is [string, string] => !!e[1]);
  return add.length ? { ...doc, removed: { ...doc.removed, ...Object.fromEntries(add) } } : doc;
}

/**
 * Removes formula line i, and with it every other line's tick that compensates it, a second API that names it, a
 * ratio that names it and its answers. Step settings that name it stay (see above).
 */
export function withoutLine(doc: MasterDoc, i: number): MasterDoc {
  const gone = doc.formula[i]?.key;
  if (gone !== undefined) doc = keepName(doc, [[`line:${gone}`, doc.formula[i]!.name]]);
  const formula = doc.formula.filter((_, j) => j !== i);
  if (gone === undefined || formula.some((l) => l.key === gone)) return { ...doc, formula };
  const lines = formula.map((l) => {
    const a = l.adjust;
    if (!a || !(a.compensates?.includes(gone) || a.content?.second?.line === gone)) return l;
    const next = { ...a };
    if (a.compensates?.includes(gone)) {
      const left = a.compensates.filter((k) => k !== gone);
      if (left.length) next.compensates = left;
      else { delete next.compensates; delete next.ratio; delete next.rangePercent; }
    }
    if (a.content?.second?.line === gone) { const { second: _, ...content } = a.content; next.content = content; }
    if (Object.keys(next).length) return { ...l, adjust: next };
    const { adjust: _, ...rest } = l;
    return rest;
  });
  const ratios = doc.header.ratios?.filter((r) => r.first !== gone && r.second !== gone);
  const header = ratios === undefined || ratios.length === doc.header.ratios!.length ? doc.header
    : ratios.length ? { ...doc.header, ratios } : (({ ratios: _, ...h }) => h)(doc.header);
  return keptAnswers({ ...doc, header, formula: lines });
}

/** Removes packing material i. Its issue and reconciliation steps stay: the master check names them to re-point or remove. */
export function withoutPackMaterial(doc: MasterDoc, i: number): MasterDoc {
  if (!doc.pack) return doc;
  const m = doc.pack.materials[i];
  const named = m ? keepName(doc, [[`line:${m.key}`, m.name]]) : doc;
  return { ...named, pack: { ...doc.pack, materials: doc.pack.materials.filter((_, j) => j !== i) } };
}

/**
 * Removes stage i, and with it every other stage's "uses" of it (screen round 2 Dec 2026, B2) and its answers. A step
 * that reads one of its values stays: the master check names it.
 */
export function withoutStage(doc: MasterDoc, i: number): MasterDoc {
  const gone = doc.stages[i]?.key;
  const st = doc.stages[i];
  if (st) doc = keepName(doc, [[`stage:${st.key}`, st.name], ...st.steps.map((t): [string, string] => [`step:${st.key}/${t.key}`, stepTitle(doc, t)])]);
  const stages = doc.stages.filter((_, j) => j !== i)
    .map((s) => (gone !== undefined && s.uses.includes(gone) && !doc.stages.some((x, j) => j !== i && x.key === gone) ? { ...s, uses: s.uses.filter((k) => k !== gone) } : s));
  return keptAnswers({ ...doc, stages });
}

/**
 * Removes step ti of stage si, and with it the order rule of a step of the same stage that must come after it, and its
 * answers. A step that reads one of its values stays: the master check names it.
 */
export function withoutStep(doc: MasterDoc, si: number, ti: number): MasterDoc {
  if (doc.stages[si]?.steps[ti]) doc = keepName(doc, [[`step:${doc.stages[si]!.key}/${doc.stages[si]!.steps[ti]!.key}`, stepTitle(doc, doc.stages[si]!.steps[ti]!)]]);
  const stage = doc.stages[si];
  if (!stage) return doc;
  const gone = stage.steps[ti]?.key;
  const steps = stage.steps.filter((_, j) => j !== ti).map((t) => {
    if (gone === undefined || t.orderAfter !== gone || stage.steps.some((x, j) => j !== ti && x.key === gone)) return t;
    const { orderAfter: _, ...rest } = t;
    return rest;
  });
  return keptAnswers({ ...doc, stages: doc.stages.map((s, j) => (j === si ? { ...s, steps } : s)) });
}
