import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Sql } from '../server/db.js';
import { links } from '../server/links.js';
import { batchRecordDoc } from '../server/batch-record.js';
import { loadBatch, recordInput } from '../server/routes/batches.js';
import { PACKING } from '../packing/product.js';
import { PACKING_APP_ROLE } from '../packing/migrate.js';
import { Dec } from '../shared/templates/index.js';
import { lotShares, materialUses, splitIssue, type StepView } from '../shared/engine/index.js';
import { call, freshApp, handLabels, login, pdfJson, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { small } from './engine-fixture.js';
import { pack, packing } from './packing-fixture.js';

// P-17 (round 14, the demo plant: 12,554 ampoules left in a lot could not be used, the issue needed more): an issue
// step tops up from more released lots (MMS, FEFO). The step's lot gives all it has left, the lots it tops up from the
// rest, first expiry first; each lot keeps the lot checks (released, in date, the step's material, stock) and
// material_use_v1, the stock checks, the pick list and the printed record count each lot for its part.

let t: TestApp;
let provider: Sql;
let MMS = '';
const cookies: Record<string, string> = {};
const item = (itemId: string, c: string, name: string) => ({ itemId, code: c, name, version: 1, active: true });
const P = (...codes: string[]) => codes.map((c) => `truebatch_packing.${c}` as const);

beforeAll(async () => {
  t = await freshApp(async (db) => {
    MMS = `${db.schema}_mms`;
    await db.owner.unsafe(`
      create schema ${MMS};
      create table ${MMS}.lot_v1 (lot_number text, kind text, material_master_id text, material_code text, product_master_id text, product_code text, status text,
        expiry_date date, retest_date date, qc_report_ref text, read_at timestamptz default now(), data_as_of timestamptz default now(), stock numeric, unit text);
      create table ${MMS}.lot_test_v1 (lot_number text, report_ref text, test text, value numeric, unit text, basis text, read_at timestamptz default now(), data_as_of timestamptz default now());
      insert into ${MMS}.lot_v1 (lot_number, kind, material_master_id, material_code, status, expiry_date, qc_report_ref, stock, unit) values
        ('CT-A', 'material', 'pm-ctn', 'PM-103', 'approved', '2099-05-31', 'QC-1', 600, 'nos'),
        ('CT-B', 'material', 'pm-ctn', 'PM-103', 'approved', '2099-09-30', 'QC-2', 1000, 'nos'),
        ('CT-C', 'material', 'pm-ctn', 'PM-103', 'approved', '2099-07-31', 'QC-3', 300, 'nos'),
        ('CT-D', 'material', 'pm-ctn', 'PM-103', 'approved', '2099-12-31', 'QC-4', 200, 'nos'),
        ('CT-E', 'material', 'pm-ctn', 'PM-103', 'approved', '2099-11-30', 'QC-5', 1000, 'nos'),
        ('CT-Q', 'material', 'pm-ctn', 'PM-103', 'quarantine', '2099-01-31', 'QC-6', 1000, 'nos'),
        ('CT-X', 'material', 'pm-ctn', 'PM-103', 'approved', '2020-01-31', 'QC-7', 1000, 'nos'),
        ('FL-1', 'material', 'pm-foil', 'PM-101', 'approved', '2099-01-31', 'QC-8', 1000, 'm');
      grant usage on schema ${MMS} to ${PACKING_APP_ROLE};
      grant select on all tables in schema ${MMS} to ${PACKING_APP_ROLE};`);
    provider = connect(TEST_DATABASE_URL, { role: PACKING_APP_ROLE, link: true });
    return links({ mms: provider }, { mms: MMS });
  }, PACKING);
  t.master.products_.push({ ...item('pk-1', 'PK-001', 'Examplol 100 mg tablets, 10 x 10 blister'), strength: '100 mg', dosageForm: 'tablet' },
    { ...item('prd-1', 'PRD-001', 'Examplol 100 mg tablets'), strength: '100 mg', dosageForm: 'tablet' });
  for (const m of packing().pack!.materials) t.master.materials_.push({ ...item(m.materialItemId, m.code, m.name), category: 'packing', unit: m.unit === 'units' ? 'nos' : m.unit });
  t.master.equipment_.push({ ...item('ln-1', 'BL-01', 'Blister line 1'), kind: 'equipment', type: 'blister line', room: 'PK-01' },
    { ...item('ln-2', 'BL-02', 'Blister line 2'), kind: 'equipment', type: 'blister line', room: 'PK-02' },
    { ...item('ln-3', 'BL-03', 'Blister line 3'), kind: 'equipment', type: 'blister line', room: 'PK-03' });
  for (const [name, perms] of Object.entries({ author: P('master.author'), issuer: P('batch.issue'), op1: P('batch.operate'), chk1: P('batch.check') })) {
    await seedUser(t.owner, name, perms);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => {
  await provider?.end();
  await t.owner.unsafe(`drop schema if exists ${MMS} cascade`);
  await t.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
type Detail = { steps: { id: string; contentHash: string; values: Record<string, unknown>; source: Record<string, { shown?: string }> }[] };
const stepOf = async (id: number, key: string) => ((await as('op1', 'GET', `/api/batches/${id}`)).json() as Detail).steps.find((s) => s.id === key)!;
async function batch(line: string) {
  const res = await as('author', 'POST', '/api/masters', { doc: master() });
  const mv = (res.json() as { id: number }).id;
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${mv}`;
  const b = await as('issuer', 'POST', '/api/batches', { masterVersionId: mv, proof: proofFor('issuer'),
    values: { line, ...handLabels('line', 'machine'), bulk: 'TB260001', tablets: '100000', mfgDate: '2026-11-03', 'bulk.released': 'yes', 'bulk.product': 'yes' } });
  expect(b.statusCode, b.body).toBe(200);
  const id = (b.json() as { id: number }).id;
  expect((await as('op1', 'POST', `/api/batches/${id}/steps/0.1.0.1/record`, { values: { received: 'yes' } })).statusCode).toBe(200);
  expect((await as('op1', 'POST', `/api/batches/${id}/steps/0.1.0.1/done`, { proof: proofFor('op1'), contentHash: (await stepOf(id, '0.1.0.1')).contentHash })).statusCode).toBe(200);
  expect((await as('chk1', 'POST', `/api/batches/${id}/steps/0.1.0.1/check`, { proof: proofFor('chk1'), contentHash: (await stepOf(id, '0.1.0.1')).contentHash })).statusCode).toBe(200);
  expect((await as('op1', 'POST', `/api/batches/${id}/steps/${CARTON}/start`)).statusCode).toBe(200);
  return id;
}
// The cartons issued first (the issue steps run in order): the carton issue step is 0.1.1.1.
const master = () => { const m = pack().materials; return packing({ materials: [m[2]!, ...m.filter((x) => x.key !== 'carton')] }); };
const CARTON = '0.1.1.1';
const record = (id: number, values: object) => as('op1', 'POST', `/api/batches/${id}/steps/${CARTON}/record`, { values });
const done = async (id: number) => as('op1', 'POST', `/api/batches/${id}/steps/${CARTON}/done`, { proof: proofFor('op1'), contentHash: (await stepOf(id, CARTON)).contentHash });
const part = (lot: string, value: string) => ({ lot, value, unit: 'units' });

describe('P-17: an issue tops up from more released lots, FEFO', () => {
  let first = 0;
  let second = 0;
  beforeAll(async () => {
    first = await batch('ln-1');
    second = await batch('ln-2');
  });

  it('one lot that cannot cover the issue is refused as before; the top-up takes all of it, then the other lots first expiry first', async () => {
    // One lot that covers it: the same one-click path, no lots recorded.
    expect((await record(first, { lot: 'CT-A', issued: '100', matches: 'yes' })).statusCode).toBe(200);
    expect((await stepOf(first, CARTON)).values.lots).toBeUndefined();
    expect((await record(first, { issued: '1500' })).json()).toMatchObject({ error: 'not_in_stock', problems: ['Lot CT-A has only 600 units left; enter 600 or less, or take another lot.'] });
    // The lots it tops up from are put in FEFO order (CT-C expires before CT-B), after the step's lot.
    const r = await record(first, { lots: ['CT-A', 'CT-B', 'CT-C'], issued: '1500' });
    expect(r.statusCode, r.body).toBe(200);
    const s = await stepOf(first, CARTON);
    expect(s.values).toMatchObject({ lot: 'CT-A', issued: { value: '1500', unit: 'units' }, lots: [part('CT-A', '600'), part('CT-C', '300'), part('CT-B', '600')] });
    expect(s.source.lots?.shown).toMatch(/^top-up from MMS lot CT-B: .*; MMS lot CT-C: /);
    expect((await done(first)).statusCode).toBe(200);
    // material_use_v1: one row per lot, each for its part (MMS takes each off its own lot).
    const used = await t.owner.unsafe(`select lot_number, quantity::text, unit from ${t.schema}_report.material_use_v1 where step like '%' order by lot_number`);
    expect(used.map((x) => [x.lot_number, Number(x.quantity), x.unit])).toEqual([['CT-A', 600, 'nos'], ['CT-B', 600, 'nos'], ['CT-C', 300, 'nos']]);
    // The printed record shows every lot with its part.
    const pdf = pdfJson(batchRecordDoc(await recordInput(t.sql, (await loadBatch(t.sql, first))!, t.app.master), 'QA'));
    expect(pdf).toContain('Lot CT-A: 600 nos + lot CT-C: 300 nos + lot CT-B: 600 nos = 1500 nos');
    expect(pdf).toMatch(/"Lots issued \(top-up\)".{0,200}?"Lot CT-A: 600 nos \+ lot CT-C: 300 nos \+ lot CT-B: 600 nos"/);
  });

  it('the stock checks and the pick list count each lot for its part (a lot used only as a top-up too)', async () => {
    type Lots = { lots: { lotNumber: string; left: string | null }[] };
    const pick = ((await as('op1', 'GET', `/api/mms/lots?material=pm-ctn&batch=${second}&step=${CARTON}`)).json() as Lots).lots;
    expect(pick.map((l) => [l.lotNumber, l.left])).toEqual([['CT-B', '400'], ['CT-E', '1000'], ['CT-D', '200']]);
    expect((await record(second, { lot: 'CT-B', issued: '401', matches: 'yes' })).json()).toMatchObject({ problems: ['Lot CT-B has only 400 units left; enter 400 or less, or take another lot.'] });
  });

  it('each lot keeps the lot checks: released, in date, the step\'s material; a lot not needed and the last lot beyond its stock are refused', async () => {
    const problems = async (lots: string[], issued = '900') => (await record(second, { lots, issued, matches: 'yes' })).json() as { error: string; problems: string[] };
    expect(await problems(['CT-B', 'CT-Q'])).toMatchObject({ error: 'invalid_values', problems: ['Lot CT-Q is in quarantine in MMS: only a released lot may be used.'] });
    expect(await problems(['CT-B', 'CT-X'])).toMatchObject({ problems: ['Lot CT-X expired on 31 Jan 2020.'] });
    expect(await problems(['CT-B', 'FL-1'])).toMatchObject({ problems: [expect.stringMatching(/^Lot FL-1 is PM-101 in MMS, not PM-103 /)] });
    expect(await problems(['CT-B', 'CT-B'])).toMatchObject({ problems: ['Lots: give each lot once.'] });
    expect(await problems(['CT-B', 'CT-E'], '300')).toMatchObject({ error: 'not_in_stock', problems: ['Lot CT-B covers the issue: no top-up from lot CT-E is needed.'] });
    // CT-B gives its 400, CT-D the other 500 but has 200: one more lot is needed.
    expect(await problems(['CT-B', 'CT-D'])).toMatchObject({ error: 'not_in_stock', problems: ['Lot CT-D has only 200 units left, not the 500 units it would give; top up from one more lot as well.'] });
    // With CT-E too: FEFO puts CT-E (November) before CT-D (December), and CT-B and CT-E cover it.
    expect(await problems(['CT-B', 'CT-D', 'CT-E'])).toMatchObject({ problems: ['Lots CT-B and CT-E cover the issue: no top-up from lot CT-D is needed.'] });
    expect((await stepOf(second, CARTON)).values.lot).toBeUndefined();
  });

  it('a new quantity issued is split again over the same lots; one lot recorded again takes the top-up lots away', async () => {
    expect((await record(second, { lots: ['CT-B', 'CT-E'], issued: '900', matches: 'yes' })).statusCode).toBe(200);
    expect((await stepOf(second, CARTON)).values.lots).toEqual([part('CT-B', '400'), part('CT-E', '500')]);
    expect((await record(second, { issued: '1000' })).statusCode).toBe(200);
    const s = await stepOf(second, CARTON);
    expect(s.values.lots).toEqual([part('CT-B', '400'), part('CT-E', '600')]);
    expect(s.source.lots?.shown).toMatch(/^top-up from MMS lot CT-E: /);
    expect((await record(second, { lot: 'CT-E', issued: '1000' })).statusCode).toBe(200);
    expect((await stepOf(second, CARTON)).values.lots).toBeUndefined();
    expect((await done(second)).statusCode).toBe(200);
    const used = await t.owner.unsafe(`select lot_number, quantity::text from ${t.schema}_report.material_use_v1 where lot_number in ('CT-B', 'CT-E') order by lot_number`);
    expect(used.map((x) => [x.lot_number, Number(x.quantity)])).toEqual([['CT-B', 600], ['CT-E', 1000]]);
  });

  it('MMS down: no top-up (its lots and their stock come from MMS); a lot typed by hand stays possible', async () => {
    const third = await batch('ln-3');
    await t.owner.unsafe(`revoke select on all tables in schema ${MMS} from ${PACKING_APP_ROLE}`);
    try {
      expect((await record(third, { lots: ['CT-A', 'CT-B'], issued: '100', matches: 'yes' })).json()).toMatchObject({ problems: [expect.stringMatching(/^A top-up from another lot is read from MMS, and MMS does not answer now/)] });
      expect((await record(third, { lot: 'CT-A', ...handLabels('lot', 'lot'), issued: '100', matches: 'yes' })).statusCode).toBe(200);
    } finally {
      await t.owner.unsafe(`grant select on all tables in schema ${MMS} to ${PACKING_APP_ROLE}`);
    }
  });
});

describe('P-17: the split and each lot\'s part (shared/engine/stock.ts)', () => {
  const q = (value: string) => ({ value, unit: 'units' });
  it('splitIssue: the step\'s lot first, then FEFO (no expiry last); each lot but the last gives what it has left', () => {
    const lot = (l: string, expiry: string | null, left: string | null) => ({ lot: l, expiry, left: left === null ? null : new Dec(left) });
    expect(splitIssue(q('20000'), [lot('A', '2027-12-31', '12554'), lot('C', null, '50000'), lot('B', '2027-06-30', '9000')]))
      .toEqual({ error: 'Lots A and B cover the issue: no top-up from lot C is needed.' });
    expect(splitIssue(q('20000'), [lot('A', '2027-12-31', '12554'), lot('C', null, '50000'), lot('B', '2027-06-30', '5000')]))
      .toEqual({ lots: [part('A', '12554'), part('B', '5000'), part('C', '2446')] });
    expect(splitIssue(q('20000'), [lot('A', null, '0'), lot('B', null, '50000')])).toEqual({ error: 'Lot A has nothing left; take another lot.' });
    expect(splitIssue(q('20000'), [lot('A', null, null), lot('B', null, '50000')])).toEqual({ error: 'MMS gives no stock for lot A: issue from it alone, without a top-up.' });
    expect(splitIssue(q('20000'), [lot('A', null, '100')])).toEqual({ error: 'Give the lot and at least one lot to top up from.' });
  });

  it('lotShares: what was used comes off the lots in turn, so what went back comes off the last lot first', () => {
    const values = { lot: 'A', issued: q('20000'), lots: [part('A', '12554'), part('B', '7446')] };
    expect(lotShares(values, q('20000'))).toEqual([{ lot: 'A', quantity: q('12554') }, { lot: 'B', quantity: q('7446') }]);
    expect(lotShares(values, q('15000'))).toEqual([{ lot: 'A', quantity: q('12554') }, { lot: 'B', quantity: q('2446') }]);
    expect(lotShares(values, q('10000'))).toEqual([{ lot: 'A', quantity: q('10000') }, { lot: 'B', quantity: q('0') }]);
    expect(lotShares({ lot: 'A', issued: q('5') }, q('5'))).toEqual([{ lot: 'A', quantity: q('5') }]);
  });

  it('materialUses: a top-up issue is one use per lot, in the unit published', () => {
    const doc = packing();
    const at = doc.stages.flatMap((st, stage) => st.steps.map((x, step) => ({ x, stage, step })))
      .find((y) => y.x.block.id === 'pack-material-issue' && (y.x.settings.material as { formula: string }).formula === 'carton')!;
    const v = { key: { stage: at.stage, sub: 1, step: at.step, round: 1 }, id: `${at.stage}.1.${at.step}.1`, results: {}, source: {},
      values: { lot: 'A', issued: q('20000'), lots: [part('A', '12554'), part('B', '7446')] }, events: [{ kind: 'done', payload: { stockUnit: 'nos' } }] } as unknown as StepView;
    expect(materialUses(doc, [v]).map((u) => [u.lot, u.quantity])).toEqual([['A', { value: '12554', unit: 'nos' }], ['B', { value: '7446', unit: 'nos' }]]);
  });
});

describe('P-17: a device assembly\'s components from two lots (TrueBatch Tablets material_use_v1)', () => {
  let tb: TestApp;
  let link: Sql;
  let M = '';
  const tbCookies: Record<string, string> = {};
  beforeAll(async () => {
    tb = await freshApp(async (db) => {
      M = `${db.schema}_mms`;
      await db.owner.unsafe(`
        create schema ${M};
        create table ${M}.lot_v1 (lot_number text, kind text, material_master_id text, material_code text, product_master_id text, product_code text, status text,
          expiry_date date, retest_date date, qc_report_ref text, read_at timestamptz default now(), data_as_of timestamptz default now(), stock numeric, unit text);
        create table ${M}.lot_test_v1 (lot_number text, report_ref text, test text, value numeric, unit text, basis text, read_at timestamptz default now(), data_as_of timestamptz default now());
        insert into ${M}.lot_v1 (lot_number, kind, material_master_id, material_code, status, expiry_date, qc_report_ref, stock, unit) values
          ('HS-1', 'material', 'm', 'M', 'approved', '2099-05-31', 'QC-1', 600, 'nos'),
          ('HS-2', 'material', 'm', 'M', 'approved', '2099-09-30', 'QC-2', 1000, 'nos');
        grant usage on schema ${M} to truebatch_app;
        grant select on all tables in schema ${M} to truebatch_app;`);
      link = connect(TEST_DATABASE_URL, { role: 'truebatch_app', link: true });
      return links({ mms: link }, { mms: M });
    });
    tb.master.products_.push({ ...item('p', 'P', 'P'), strength: '100 mg', dosageForm: 'tablet' });
    tb.master.materials_.push({ ...item('m', 'M', 'Autoinjector housing'), category: 'component', unit: 'nos' });
    tb.master.equipment_.push({ ...item('al-1', 'AL-01', 'Assembly line 1'), kind: 'equipment', type: 'assembly line', room: 'AS-01' });
    for (const [name, perms] of Object.entries({ author: ['truebatch.master.author'], issuer: ['truebatch.batch.issue'], op1: ['truebatch.batch.operate'] } as const)) {
      await seedUser(tb.owner, name, perms);
      tbCookies[name] = (await login(tb.app, name)).cookie;
    }
  });
  afterAll(async () => {
    await link?.end();
    await tb.owner.unsafe(`drop schema if exists ${M} cascade`);
    await tb.close();
  });
  const tbAs = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(tb.app, tbCookies[who]!, method, url, body);

  it('the components issued come from both lots; what went back comes off the second lot; material_use_v1 gives a row per lot', async () => {
    const DEVICE = { component: { formula: 'x' }, theoretical: '1000 units', functionSample: '5', level: 'II', criticalAql: '0', majorAql: '0.65', minorAql: '2.5',
      yieldLimit: { low: '97.0', high: '100.5', unit: '%' }, accountabilityLimit: { low: '99.0', high: '100.5', unit: '%' } };
    const doc = small([{ role: 'Assembly operator', steps: [{ key: 'assemble', block: { id: 'device-assembly', version: 1 }, checker: true, settings: DEVICE }] }]);
    const m = await tbAs('author', 'POST', '/api/masters', { doc });
    expect(m.statusCode, m.body).toBe(200);
    const mv = (m.json() as { id: number }).id;
    for (const s of ['in_review', 'approved', 'effective']) await tb.owner`update master_versions set state = ${s} where id = ${mv}`;
    const b = await tbAs('issuer', 'POST', '/api/batches', { masterVersionId: mv, proof: proofFor('issuer') });
    expect(b.statusCode, b.body).toBe(200);
    const id = (b.json() as { id: number }).id;
    const key = '0.1.0.1';
    expect((await tbAs('op1', 'POST', `/api/batches/${id}/steps/${key}/start`)).statusCode).toBe(200);
    const r = await tbAs('op1', 'POST', `/api/batches/${id}/steps/${key}/record`, { values: { lots: ['HS-1', 'HS-2'], machine: 'al-1', ...handLabels('machine', 'machine'),
      issued: '1010', unitsIn: '1000', tested: '5', failed: '0', works: 'yes', complete: 'yes', inspected: '80', critical: '0', major: '0', minor: '1', good: '980', rejected: '10',
      samples: '5', componentRejects: '5', returned: '5' } });
    expect(r.statusCode, r.body).toBe(200);
    const s = ((await tbAs('op1', 'GET', `/api/batches/${id}`)).json() as Detail).steps.find((x) => x.id === key)!;
    expect(s.values.lots).toEqual([part('HS-1', '600'), part('HS-2', '410')]);
    const d = await tbAs('op1', 'POST', `/api/batches/${id}/steps/${key}/done`, { proof: proofFor('op1'), contentHash: s.contentHash });
    expect(d.statusCode, d.body).toBe(200);
    // 1010 issued, 5 back to stores: 1005 used, 600 of HS-1 and 405 of HS-2.
    const used = await tb.owner.unsafe(`select lot_number, quantity::text, unit from ${tb.schema}_report.material_use_v1 order by lot_number`);
    expect(used.map((x) => [x.lot_number, Number(x.quantity), x.unit])).toEqual([['HS-1', 600, 'nos'], ['HS-2', 405, 'nos']]);
    const pdf = pdfJson(batchRecordDoc(await recordInput(tb.sql, (await loadBatch(tb.sql, id))!, tb.app.master), 'QA'));
    expect(pdf).toContain('Lot HS-1: 600 nos + lot HS-2: 410 nos issued; used 1005 units');
  });
});
