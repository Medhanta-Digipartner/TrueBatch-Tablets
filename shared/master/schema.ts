/**
 * A master version is ONE JSON document: the header, the formula, and the stages in order with their steps in order.
 * This schema checks only its shape; whether it makes a good master is for checks.ts. A draft may be incomplete.
 */
import { z } from 'zod';

const decimal = z.string().regex(/^\d+(\.\d+)?$/, 'a plain decimal, e.g. "250.0"');
export const keySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'lower-case letters, digits and -');
const text = (max = 200) => z.string().trim().max(max);

export const limitSchema = z.object({
  low: z.string().optional(), high: z.string().optional(), unit: z.string(),
  lowStrict: z.boolean().optional(), highStrict: z.boolean().optional(),
  alertLow: z.string().optional(), alertHigh: z.string().optional(),
}).strict();

// A step setting: a value as written ("0.5", "250.0 mg"), a limit, or a reference to an earlier step's field or
// calculation ("stage/step/name"), to a formula line (its batch quantity, adjusted when asked; or its label claim, for a
// block setting with formulaField) or to the header.
export const HEADER_VALUES = ['batchSize', 'coreWeight', 'coatedWeight', 'coreBatch', 'coatedBatch'] as const;
// The header values per tablet: the only ones a block setting with notBatch 'tablet' takes (the others are per batch).
export const PER_TABLET_HEADERS: readonly (typeof HEADER_VALUES)[number][] = ['coreWeight', 'coatedWeight'];
export const settingValueSchema = z.union([
  text(),
  limitSchema,
  z.object({ ref: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+\/[a-zA-Z0-9]+$/, 'stage/step/name') }).strict(),
  z.object({ formula: keySchema, adjusted: z.boolean().optional() }).strict(),
  z.object({ header: z.enum(HEADER_VALUES) }).strict(),
]);

const flowSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  // Rounds of the same step until the stop check passes, at most maxRounds (then a deviation note is needed).
  z.object({ kind: z.literal('repeat-until'), maxRounds: z.number().int().min(1).max(500).optional(), stop: z.string().optional() }).strict(),
  z.object({ kind: z.literal('optional-with-reason') }).strict(),
  z.object({ kind: z.literal('qa-hold') }).strict(),
]);

export const stepSchema = z.object({
  key: keySchema,
  block: z.object({ id: z.string(), version: z.number().int().min(1) }).strict(),
  // The name people read (e.g. "Punch and die check — after compression"); without it, the block's name and material.
  name: text(120).optional(),
  instruction: text(4000).optional(),
  settings: z.record(z.string(), settingValueSchema).default({}),
  // The performer always signs; a second person checks when true.
  checker: z.boolean(),
  // The next step waits for the check (otherwise it opens when this step is done).
  waitForCheck: z.boolean().default(false),
  critical: z.boolean().default(false),
  minMinutes: z.number().int().positive().max(10_000).optional(),
  everyMinutes: z.number().int().positive().max(10_000).optional(),
  // F6 with a changing interval: after `afterMinutes` from the first round, a round every `everyMinutes` (F0030).
  everyMinutesLater: z.object({ afterMinutes: z.number().int().positive().max(10_000), everyMinutes: z.number().int().positive().max(10_000) }).strict().optional(),
  // F4 by a rule: the step is done only when a header value is within the limit (F0040: the bag premix only for a
  // batch of at most 50 kg); otherwise it is not applicable, with no operator choice.
  // F4 by a value recorded in the batch (template round 22 Nov 2026): instead of a header value, `ref` is an earlier step's
  // field or calculation ("stage/step/name"); the step waits for that value, then is done only when it is within the limit.
  onlyIf: z.object({ header: z.enum(['batchSize', 'coreBatch']).optional(), ref: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+\/[a-zA-Z0-9]+$/, 'stage/step/name').optional(), limit: limitSchema }).strict().optional(),
  // F6 with an interval that changes by a value (as the target nears): when this step's latest round has `field` (a number
  // it records, or one of its calculations) within the limit, the next round comes after `everyMinutes` instead.
  everyMinutesBy: z.object({ field: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/), limit: limitSchema, everyMinutes: z.number().int().positive().max(10_000) }).strict().optional(),
  // A spray of a liquid made in excess: the amount of liquid to apply per amount charged (F0339: 971 g per 150 g).
  applyPerCharge: z.object({ liquid: text(40), charge: text(40) }).strict().optional(),
  // Order-critical: this step must come after the step with this key in the same stage (F0318: the drug after the PVP).
  orderAfter: keySchema.optional(),
  flow: flowSchema.default({ kind: 'none' }),
  // Only trained people sign (owner, 17 Nov 2026): the skill Recruitment publishes (training_v1) that the performer and
  // the checker must hold, picked from Recruitment's list (typed only while the link is off). None: anyone may sign.
  training: z.object({ code: text(60).min(1), title: text(200).optional() }).strict().optional(),
}).strict();

export const stageSchema = z.object({
  key: keySchema,
  name: text().min(1),
  kind: z.enum(['normal', 'preparation', 'sub-batch']),
  count: z.number().int().min(2).max(50).optional(),
  roomTypes: z.array(text()).max(20).default([]),
  machineTypes: z.array(text()).max(50).default([]),
  role: text().default(''),
  produces: z.object({ name: text().min(1), holdHours: z.number().positive().max(100_000).optional() }).strict().optional(),
  // Stages whose intermediate this stage uses (preparations must be closed first; their hold time ends here).
  uses: z.array(keySchema).max(20).default([]),
  steps: z.array(stepSchema).max(200),
}).strict();

const form = z.object({
  name: text().min(1), mw: decimal, moleculesPerUnit: z.number().int().min(1).optional(), hydrateOrSolvate: z.boolean().optional(),
  // The ion's charge, for a label claim in mEq (F0393).
  charge: z.number().int().min(1).max(4).optional(),
  // The molecular weight is an average that varies by lot (HP-β-cyclodextrin): the lot's certificate gives it (F0018);
  // `mw` is then the nominal value.
  mwFromLot: z.boolean().optional(),
}).strict();

export const lineSchema = z.object({
  key: keySchema,
  materialItemId: z.string().min(1).max(100),
  code: text(),
  name: text(),
  mgPerTablet: decimal,
  // A solvent is removed in processing (granulation water) and is not part of the tablet weight.
  role: z.enum(['api', 'excipient', 'solvent']),
  place: z.enum(['intragranular', 'extragranular', 'binder', 'coating']),
  layer: z.number().int().min(1).max(10).optional(),
  // The API's label claim per tablet ("20 mg", "10 mEq", "60000 IU"), on the basis the label-basis answer gives; checked
  // against the mg per tablet, and used only by a block setting that reads it (uniformity by weight, T14).
  labelClaim: text(40).optional(),
  // A batch quantity as written in the source ("120.000 kg"); only checked against mg per tablet × batch size (T8).
  batchQuantity: text(40).optional(),
  // Settings of the adjustment templates, applied in this order: T11 salt factor, T9 potency or T18 content, T16
  // overage; or, for a filler, T10 compensation of the named lines.
  adjust: z.object({
    // `factor`: the salt factor as written in the formula; only checked against the molecular weights, never used.
    salt: z.object({ from: form, to: form, factor: decimal.optional() }).strict().optional(),
    potency: z.object({
      basis: z.enum(['as is', 'anhydrous', 'dried', 'ignited', 'anhydrous and solvent-free']),
      standardIs: z.enum(['anhydrous', 'hydrate or solvate']).optional(),
      assayExpressedAs: z.enum(['anhydrous substance', 'hydrate']).optional(),
      potencyAs: z.enum(['parent', 'element']).optional(),
      assayAbove100: z.enum(['use', 'treat as 100']).optional(),
    }).strict().optional(),
    content: z.object({
      formulaQuantityIs: z.enum(['dry', 'wet']), nominalContent: z.string().optional(), contentSource: z.enum(['certificate', 'in-process result']).optional(),
      // What an in-process result is: the content, or a relative assay in % of theoretical (F0205).
      resultType: z.enum(['content', 'percent of theoretical']).optional(),
      // Another API in the same material (layered particles, F0187): its formula line, and the % of its target the
      // weighed quantity may deliver; the lot's content of it is asked at dispensing.
      second: z.object({ line: keySchema, low: decimal, high: decimal }).strict().optional(),
      // The quantity may be taken from more than one lot (T20): the earlier lot's weight and content are recorded and the
      // rest is worked out from this lot.
      partLots: z.boolean().optional(),
    }).strict().optional(),
    overage: z.object({ percent: decimal, maxPercent: decimal.optional() }).strict().optional(),
    compensates: z.array(keySchema).max(20).optional(),
    // Several fillers share the excess in a ratio (T10): this filler's part (e.g. "60" of 60 : 40). Every filler that
    // compensates the same lines then has one.
    ratio: decimal.optional(),
    // The formula gives a range (± 5 %) for a compensating filler (F0036): the range is only the limit the compensation must
    // stay within, never a quantity the operator picks.
    rangePercent: decimal.optional(),
  }).strict().optional(),
  // The quantity is split into portions (T19: intra and extra granular, geometric dilution): each a % of the quantity;
  // the last has none and is what is left. A weighing step names the portion it weighs.
  portions: z.array(z.object({ name: text(40).min(1), percent: decimal.optional() }).strict()).min(2).max(6).optional(),
}).strict();

export const headerSchema = z.object({
  productItemId: z.string().min(1).max(100),
  productCode: text(),
  productName: text(),
  batchSize: z.string().regex(/^[1-9]\d{0,9}$/, 'a whole number of tablets'),
  coreWeightMg: decimal,
  coatedWeightMg: decimal.optional(),
  // The die bore area from the tooling record, to check that the target weight fits the tooling (F0135).
  dieAreaMm2: decimal.optional(),
  // Other strengths compressed from the same blend at their own core weight (F0225, F0366).
  otherStrengths: z.array(z.object({ name: text().min(1), labelClaim: text(40), coreWeightMg: decimal }).strict()).max(10).optional(),
  // TB-11: the rooms of master data (codes) where this product's materials are weighed; a balance is offered there or
  // in a room the stage allows (shared/engine/picks.ts). A version made before this setting has none.
  dispensingRooms: z.array(text()).max(20).optional(),
  // Materials whose ratio sets the exposure (F0494: release-controlling excipients): the ratio first : second of their
  // adjusted quantities must stay within low to high (second = 1).
  ratios: z.array(z.object({ first: keySchema, second: keySchema, low: decimal, high: decimal }).strict()).max(5).optional(),
}).strict();

// The author's answer to a calculation warning (checks.ts), keyed by the warning and its item. `about` is the warning
// as answered: when the warning reads differently (the item changed), it needs a new answer.
export const answerSchema = z.object({ about: text(1000), choice: text().min(1), reason: text(1000) }).strict();

// TrueBatch Tablets Packing (TB-P1): a packing master is per product, pack type and size, and destination. Its header
// names the finished pack product, the standard packing batch in tablets (batchSize) and the theoretical weight of one
// bulk tablet (coreWeightMg, for counts by weight); `pack` holds the rest. Its formula is empty: the packing materials
// are `pack.materials`, and a step setting { formula: key } names one of them.
export const PACK_TYPES = ['blister', 'strip', 'bottle'] as const;
export const PACK_MATERIAL_KINDS = ['foil', 'forming film', 'carton', 'leaflet', 'label', 'shipper', 'bottle', 'closure', 'desiccant', 'other'] as const;
export const DESTINATIONS = ['India domestic', 'Export'] as const;
export const packMaterialSchema = z.object({
  key: keySchema,
  materialItemId: z.string().min(1).max(100),
  code: text(),
  name: text(),
  kind: z.enum(PACK_MATERIAL_KINDS),
  // Printed (artwork): issued only by its step with a second person, reconciled to zero (TB-P4, TB-P6).
  printed: z.boolean(),
  // Coded on the line with the batch number, dates and MRP (TB-P5, TB-P9); leftovers are destroyed.
  coded: z.boolean(),
  perPack: decimal,
  unit: z.enum(['units', 'm', 'g']),
}).strict();
export const packSchema = z.object({
  bulkItemId: z.string().min(1).max(100),
  bulkCode: text(),
  bulkName: text(),
  type: z.enum(PACK_TYPES),
  // Tablets in one blister, strip or bottle, and packs in one carton.
  unitsPerPack: z.number().int().min(1).max(10_000),
  packsPerCarton: z.number().int().min(1).max(1000),
  // The approved shelf life (TB-P8): the expiry is worked out from it, never typed.
  shelfLifeMonths: z.number().int().min(1).max(120),
  // "month before": expiry = month of manufacture + shelf life − 1 (use before the end of that month).
  expiryRule: z.enum(['month before', 'same month']).default('month before'),
  // Set by the server when master data holds the pack product's shelf life (platform 1.26.13): the two values above are
  // then master data's, copied on every save (read-only in the designer), with the product version they came from.
  // Absent: master data has none, so the shelf life typed on the master is used (and the master check warns).
  shelfLifeFrom: z.object({ code: text(), version: z.number().int().min(1) }).strict().optional(),
  destination: z.enum(DESTINATIONS),
  // Maximum retail price per pack in rupees (India domestic, TB-P9).
  mrp: decimal.optional(),
  // The pack's GTIN, for checking the codes of the customer's serialisation system.
  gtin: z.string().regex(/^\d{14}$/, '14 digits').optional(),
  serialisation: z.boolean().default(false),
  materials: z.array(packMaterialSchema).max(50),
}).strict();

export const masterSchema = z.object({
  header: headerSchema,
  formula: z.array(lineSchema).max(100),
  stages: z.array(stageSchema).max(50),
  answers: z.record(z.string().max(120), answerSchema).optional(),
  pack: packSchema.optional(),
  // Screen round part 3 (D8): the names of removed lines, packing materials, stages and steps ("line:<key>",
  // "stage:<key>", "step:<stage>/<step>"), kept when they are removed, so a reference left to one is named, not keyed.
  removed: z.record(z.string().max(90), z.string().max(300)).optional(),
}).strict();

export type MasterDoc = z.infer<typeof masterSchema>;

/** A removed item in words: its name when the draft kept it (D8), else its key; then "(removed)". */
export const goneWords = (doc: Pick<MasterDoc, 'removed'> | undefined, kind: 'line' | 'stage' | 'step', key: string): string =>
  `${doc?.removed?.[`${kind}:${key}`] ?? key.split('/').at(-1)} (removed)`;
export type Stage = z.infer<typeof stageSchema>;
export type Step = z.infer<typeof stepSchema>;
export type FormulaLine = z.infer<typeof lineSchema>;
export type SettingValue = z.infer<typeof settingValueSchema>;
export type Limit = z.infer<typeof limitSchema>;
export type Answer = z.infer<typeof answerSchema>;
export type Pack = z.infer<typeof packSchema>;
export type PackMaterial = z.infer<typeof packMaterialSchema>;

/**
 * Round 4 (API TA260014: two purified water lines both read "Purified water" in the formula table): a line whose material
 * another line also uses may say which use it is after master data's name, "Purified water (binder)".
 * The use as written there; '' when the name is master data's name alone.
 */
export const lineUse = (name: string, base: string): string =>
  name.startsWith(`${base} (`) && name.endsWith(')') ? name.slice(base.length + 2, -1) : '';
/** Whether another formula line uses this line's material. */
export const sharedMaterial = (doc: Pick<MasterDoc, 'formula'>, l: Pick<FormulaLine, 'materialItemId'>): boolean =>
  doc.formula.filter((x) => x.materialItemId === l.materialItemId).length > 1;

/** Every material a step may name: the formula lines, or a packing master's packing materials. */
export const materialLines = (doc: MasterDoc): (FormulaLine | PackMaterial)[] => [...doc.formula, ...(doc.pack?.materials ?? [])];

const PLACE_WORDS: Record<FormulaLine['place'], string> = { intragranular: 'intragranular', extragranular: 'extragranular', binder: 'binder solution', coating: 'coating' };
/**
 * Screen round 3 Dec 2026 (D12): what tells a line from another line of the same name ("layer 1", "extragranular",
 * "coating layer 2"), for lists and titles where both appear (a bilayer tablet's material in both layers); '' when no
 * other line has its name. As a last resort its place in the list ("line 3").
 */
export function lineQualifier(doc: MasterDoc, key: string): string {
  const all = materialLines(doc);
  const i = all.findIndex((l) => l.key === key);
  const l = all[i];
  if (!l) return '';
  const twins = all.filter((x) => x.key !== key && x.name === l.name);
  if (!twins.length) return '';
  const f = (x: FormulaLine | PackMaterial) => ('place' in x ? x : undefined);
  const me = f(l);
  const layer = (x: FormulaLine | undefined) => (x && x.place !== 'coating' ? x.layer : undefined);
  const parts: string[] = [];
  if (me && twins.some((t) => layer(f(t)) !== layer(me)) && layer(me) !== undefined) parts.push(`layer ${layer(me)}`);
  if (me && twins.some((t) => f(t)?.place !== me.place)) parts.push(me.place === 'coating' && me.layer ? `coating layer ${me.layer}` : PLACE_WORDS[me.place]);
  else if (me && me.place === 'coating' && twins.some((t) => f(t)?.layer !== me.layer) && me.layer) parts.push(`coating layer ${me.layer}`);
  return parts.length ? parts.join(', ') : `line ${i + 1}`;
}
/** A line's name, with what tells it from another line of the same name (lineQualifier): "MCC PH101 (layer 1)". */
export const lineName = (doc: MasterDoc, l: { key: string; name: string }): string => { const q = lineQualifier(doc, l.key); return q ? `${l.name} (${q})` : l.name; };

// 'deleted': a draft deleted with a reason (fix round 21 Nov 2026, A4); kept, no longer listed.
export const MASTER_STATES = ['draft', 'in_review', 'approved', 'effective', 'retired', 'deleted'] as const;
export type MasterState = (typeof MASTER_STATES)[number];
