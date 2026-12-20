import { PDFDocument } from 'pdf-lib';
import { batchAnnexes } from '../server/annexes.js';
import { pageFrame, render } from '../server/pdf.js';
import { plantDate } from '../shared/plant-time.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Sql } from '../server/db.js';
import { links } from '../server/links.js';
import { batchRecordDoc } from '../server/batch-record.js';
import { bulkDeviations, loadBatch, recordInput } from '../server/routes/batches.js';
import { PACKING } from '../packing/product.js';
import { PACKING_APP_ROLE } from '../packing/migrate.js';
import { call, freshApp, handLabels, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { pdfJson } from './helpers.js';
import { packing } from './packing-fixture.js';
import { openSteps, returnsOf, usesOfLot } from '../shared/engine/index.js';
import { expiryMonth } from '../shared/templates/index.js';
import { findBlock } from '../shared/blocks/index.js';
import { PACK_AFTER_CHECKS, PACK_LINE_CHECKS } from '../shared/blocks/pack-control.js';

// TrueBatch Tablets Packing through its own server: its own permission codes, a packing batch issued from a RELEASED
// bulk batch read from TrueBatch Tablets' batch_fact_v1 (a fake provider schema, read with packing's restricted login),
// the hand fallback with a second person, one active order per line, the whole record run to QC approval and QA release,
// the packing record PDF, its published view, and its insert-only tables.

let t: TestApp;
let provider: Sql;
let TB = '';
const cookies: Record<string, string> = {};
const item = (itemId: string, c: string, name: string) => ({ itemId, code: c, name, version: 1, active: true });
const P = (...codes: string[]) => codes.map((c) => `truebatch_packing.${c}` as const);

beforeAll(async () => {
  t = await freshApp(async (db) => {
    TB = `${db.schema}_tb`;
    // TrueBatch Tablets' published batch_fact_v1, as a table with its columns. manufactured_on (the date the first
    // processing step started) is not the issue date: TB260001 was issued on 31 Oct and started on 3 Nov.
    await db.owner.unsafe(`
      create schema ${TB};
      create table ${TB}.batch_fact_v1 (batch_id uuid, batch_number text, product_code text, strength text, mbr_version_id uuid, family_code text, record_kind text,
        status text, issued_at timestamptz, completed_at timestamptz, released boolean, read_at timestamptz default now(), data_as_of timestamptz default now(), manufactured_on date);
      -- TrueBatch Tablets' deviation_note_v1 and DIVE's deviation_v1 (in the same fake schema): the bulk
      -- batch's open deviations block packing release (whole-suite run, S24).
      create table ${TB}.deviation_note_v1 (note_id bigint, source_ref text, batch_number text, product_code text, step text, note text, reference text, status text,
        noted_at timestamptz, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${TB}.deviation_v1 (number text, status text, classification text, opened_at timestamptz, closed_at timestamptz, product text, batch text,
        batch_norm text, outcome text, read_at timestamptz default now(), data_as_of timestamptz default now(), title text, source_ref text);
      grant usage on schema ${TB} to ${PACKING_APP_ROLE};
      grant select on all tables in schema ${TB} to ${PACKING_APP_ROLE};
      insert into ${TB}.batch_fact_v1 (batch_number, product_code, record_kind, status, issued_at, released, manufactured_on) values
        ('TB260001', 'PRD-001', 'PROCESSING', 'RELEASED', '2026-10-31 06:00+00', true, '2026-11-03'),
        ('TB260002', 'PRD-001', 'PROCESSING', 'QC_APPROVED', '2026-11-05 06:00+00', false, '2026-11-05'),
        ('TB260003', 'PRD-002', 'PROCESSING', 'RELEASED', '2026-11-04 06:00+00', true, '2026-11-04'),
        ('TB260004', 'PRD-001', 'PROCESSING', 'RELEASED', '2026-11-06 06:00+00', true, '2026-11-06'),
        ('TB260005', 'PRD-001', 'PROCESSING', 'RELEASED', '2026-11-07 06:00+00', true, null);`);
    provider = connect(TEST_DATABASE_URL, { role: PACKING_APP_ROLE, link: true });
    return links({ truebatch: provider, deviations: provider }, { truebatch: TB, deviations: TB });
  }, PACKING);
  t.master.products_.push({ ...item('pk-1', 'PK-001', 'Examplol 100 mg tablets, 10 x 10 blister'), strength: '100 mg', dosageForm: 'tablet' },
    { ...item('prd-1', 'PRD-001', 'Examplol 100 mg tablets'), strength: '100 mg', dosageForm: 'tablet' });
  for (const m of packing().pack!.materials) t.master.materials_.push({ ...item(m.materialItemId, m.code, m.name), category: 'packing', unit: m.unit === 'units' ? 'nos' : m.unit });
  t.master.equipment_.push({ ...item('ln-1', 'BL-01', 'Blister line 1'), kind: 'equipment', type: 'blister line', room: 'PK-01' },
    { ...item('ct-1', 'CT-01', 'Cartoner 1'), kind: 'equipment', type: 'Cartoner', room: 'PK-01' },
    { ...item('ln-2', 'BL-02', 'Blister line 2'), kind: 'equipment', type: 'blister line', room: 'PK-02' },
    { ...item('ln-3', 'BL-03', 'Blister line 3'), kind: 'equipment', type: 'blister line', room: 'PK-03' });
  const people = {
    author: P('master.author', 'view'), issuer: P('batch.issue'), op1: P('batch.operate'), chk1: P('batch.check'), sup1: P('batch.supervise'), qc1: P('qc.approve'), qa1: P('qa.release'),
  };
  for (const [name, perms] of Object.entries(people)) {
    await seedUser(t.owner, name, perms);
    cookies[name] = (await login(t.app, name)).cookie;
  }
  await seedUser(t.owner, 'tablets', ['truebatch.batch.operate', 'truebatch.qa.release']);
});
afterAll(async () => {
  await provider?.end();
  await t.owner.unsafe(`drop schema if exists ${TB} cascade`);
  await t.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
type Batch = { batch: { status: string; contentHash: string; actions: string[] }; steps: { id: string; state: string; actions: string[]; contentHash: string; values: Record<string, unknown>;
  source: Record<string, { from: string }>; handFields: { name: string }[]; results: Record<string, { ok: boolean; shown?: string; check?: { pass: boolean } }>; problems: string[] }[] };
const get = async (id: number, who = 'op1') => (await as(who, 'GET', `/api/batches/${id}`)).json() as Batch;
let mv = 0;
async function effective() {
  const res = await as('author', 'POST', '/api/masters', { doc: packing() });
  expect(res.statusCode, res.body).toBe(200);
  const { id } = res.json() as { id: number };
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
  return id;
}
// No Logbook link here: the line's status labels are answered at issue (TB-11).
const issue = (values: Record<string, unknown>) => as('issuer', 'POST', '/api/batches', { masterVersionId: mv, proof: proofFor('issuer'), values: { ...handLabels('line', 'machine'), ...values } });

describe('TrueBatch Tablets Packing: its own product on the platform', () => {
  it('PL-01 packing reads only its own permission codes from core, each as the shared code of the same thing', async () => {
    const me = (await as('op1', 'GET', '/api/me')).json() as { permissions: string[] };
    expect(me.permissions).toEqual(['truebatch.batch.operate']);
    const refused = await login(t.app, 'tablets');
    expect(refused.res.statusCode).toBe(403);
    expect(refused.res.body).toContain('You have no right to use TrueBatch Tablets Packing.');
  });

  it('PL-01 the packing draft manifest declares exactly the packing permission codes and labels, in the platform format', () => {
    const m = JSON.parse(readFileSync(path.join(import.meta.dirname, '../ops/packing.manifest.draft.json'), 'utf8')) as { product: string; database: string; permissions: { code: string; label: string }[]; reads: Record<string, string[]>; publishes: string[] };
    expect(Object.fromEntries(m.permissions.map((p) => [p.code, p.label]))).toEqual(PACKING.permissions);
    expect([m.product, m.database]).toEqual(['truebatch_packing', 'truebatch_packing']);
    for (const p of m.permissions) expect(p.code).toMatch(/^truebatch_packing(\.[a-z0-9_]+)+$/);
    // deviation_note_v1: the bulk batch's deviation notes, for QA's release review (whole-suite run, S24).
    expect(m.reads.truebatch).toEqual(['batch_fact_v1', 'deviation_note_v1', 'batch_record_v1']);
    expect(m.publishes).toEqual(['packing_batch_v1', 'equipment_use_v1', 'material_use_v1', 'deviation_note_v1', 'lab_request_v1', 'master_lab_field_v1', 'pack_v1', 'step_signature_v1', 'master_version_v1', 'printed_material_v1', 'line_check_v1', 'batch_certification_v1']);
  });

  it('PL-01 packing\'s report schema holds exactly the views it publishes: no batch_fact_v1 (that is TrueBatch Tablets\')', async () => {
    const m = JSON.parse(readFileSync(path.join(import.meta.dirname, '../ops/packing.manifest.draft.json'), 'utf8')) as { publishes: string[] };
    const views = async () => (await t.owner.unsafe(`select table_name from information_schema.views where table_schema = $1 order by 1`, [`${t.schema}_report`])).map((r) => r.table_name as string);
    expect(await views()).toEqual([...m.publishes].sort());
    // An installation that got the stray view from Tablets' 0017 loses it with packing 0112.
    await t.owner.unsafe(`create view ${t.schema}_report.batch_fact_v1 as select 1 as x`);
    expect(await views()).toContain('batch_fact_v1');
    await t.owner.unsafe(readFileSync(path.join(import.meta.dirname, '../packing/migrations/0112_drop_stray_batch_fact.sql'), 'utf8'));
    expect(await views()).toEqual([...m.publishes].sort());
  });

  it('PL-06 the packing app login keeps the step events and signatures insert-only', async () => {
    mv = await effective();
    await expect(t.sql`update step_events set kind = 'done'`).rejects.toMatchObject({ code: '42501' });
    await expect(t.sql`delete from signatures`).rejects.toMatchObject({ code: '42501' });
  });
});

describe('a packing batch from a released bulk batch', () => {
  let first = 0;
  it('TB-P2 the issue screen offers the RELEASED bulk batches of the pack\'s bulk product, read from TrueBatch Tablets', async () => {
    const r = (await as('issuer', 'GET', '/api/bulk-batches?product=PRD-001')).json() as { link: string; batches: { batchNo: string }[] };
    expect([r.link, ...r.batches.map((b) => b.batchNo)]).toEqual(['ok', 'TB260005', 'TB260004', 'TB260001']);
    expect((await as('op1', 'GET', '/api/bulk-batches?product=PRD-001')).statusCode).toBe(403);
  });

  it('TB-P2 a packing batch is issued from a RELEASED bulk batch of TrueBatch Tablets: line, bulk and tablets recorded, the date of manufacture pulled (the date its first step started, not its issue date)', async () => {
    const res = await issue({ line: 'ln-1', bulk: 'TB260001', tablets: '100000' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ batchNo: expect.stringMatching(/^TP\d{6}$/) });
    first = (res.json() as { id: number }).id;
    const s = (await get(first)).steps[0]!;
    expect(s).toMatchObject({ state: 'in_progress', values: { bulk: 'TB260001', mfgDate: '2026-11-03', line: { code: 'BL-01' } }, source: { bulk: { from: 'truebatch' }, mfgDate: { from: 'truebatch' } } });
    expect(s.results.expiry).toMatchObject({ ok: true, shown: expect.stringContaining('expiry 10/2028') });
    expect(s.results.packs).toMatchObject({ ok: true, shown: '100000 tablets ÷ 10 tablets = 10000 packs' });
    // The pulled date cannot be typed over.
    const r = await as('op1', 'POST', `/api/batches/${first}/steps/0.1.0.1/record`, { values: { mfgDate: '2026-11-01' } });
    expect(r.json()).toMatchObject({ problems: ['Date of manufacture of the bulk comes from TrueBatch Tablets and cannot be typed over'] });
  });

  it('TB-P2 bulk must be released: a bulk batch not released, of another product, or unknown is refused', async () => {
    const no = async (bulk: string) => (await issue({ line: 'ln-2', bulk, tablets: '1000' })).json() as { problems: string[] };
    expect((await no('TB260002')).problems).toEqual(['Bulk batch TB260002 is qc approved in TrueBatch Tablets: only a released bulk batch may be packed.']);
    expect((await no('TB260003')).problems).toEqual(['Bulk batch TB260003 is PRD-002 in TrueBatch Tablets, not PRD-001 Examplol 100 mg tablets.']);
    expect((await no('TB269999')).problems).toEqual(['Bulk batch TB269999 is not in TrueBatch Tablets.']);
    expect((await no('TB260005')).problems).toEqual(['Bulk batch TB260005 has no date of manufacture in TrueBatch Tablets (no processing step started).']);
    expect((await issue({ line: 'ln-2', bulk: 'TB260001' })).json()).toMatchObject({ problems: ['Bulk tablets issued is not recorded'] });
  });

  it('TB-P7 one active packing order per line: a line with a batch being packed takes no other', async () => {
    const res = await issue({ line: 'ln-1', bulk: 'TB260004', tablets: '50000' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'line_in_use', problems: [expect.stringMatching(/^Line BL-01 has an active packing order: batch TP\d{6} \(PK-001\) is still being packed\. One packing order per line\.$/)] });
  });

  it('TB-P2 without the TrueBatch Tablets link the bulk is typed from its labels (RELEASED), and a second person checks it', async () => {
    await t.owner.unsafe(`revoke select on ${TB}.batch_fact_v1 from ${PACKING_APP_ROLE}`);
    try {
      // TB-P8: a typed date of manufacture is a real date, never in the future (plant time).
      const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const future = await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000', mfgDate: tomorrow, 'bulk.released': 'yes', 'bulk.product': 'yes' });
      expect(future.statusCode).toBe(400);
      expect(future.json()).toMatchObject({ problems: [`The date of manufacture ${plantDate(tomorrow)} is in the future: give the date on the bulk labels.`] });
      expect((await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000', mfgDate: '6/11/2026', 'bulk.released': 'yes', 'bulk.product': 'yes' })).json())
        .toMatchObject({ problems: ['Date of manufacture of the bulk: give a date, e.g. 2026-11-15.'] });
      const notReleased = await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000', mfgDate: '2026-11-06', 'bulk.released': 'no', 'bulk.product': 'yes' });
      expect(notReleased.json()).toMatchObject({ problems: [expect.stringContaining('the bulk container labels say RELEASED (QA) for this batch number: if not, do not use it')] });
      const res = await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000', mfgDate: '2026-11-06', 'bulk.released': 'yes', 'bulk.product': 'yes' });
      expect(res.statusCode, res.body).toBe(200);
      const id = (res.json() as { id: number }).id;
      const s = (await get(id)).steps[0]!;
      expect(s.source.bulk).toEqual({ from: 'hand', link: 'truebatch', state: 'down' });
      expect(s.handFields.map((f) => f.name)).toEqual(expect.arrayContaining(['bulk.released', 'bulk.product']));
      // The issuer cannot check it; the review lists the hand entry for QA.
      const review = (await as('qa1', 'GET', `/api/batches/${id}/review`)).json() as { hand: { field: string; link: string }[] };
      expect(review.hand.map((h) => `${h.field} ${h.link}`)).toContain('bulk truebatch');
      const done = await as('op1', 'POST', `/api/batches/${id}/steps/0.1.0.1/record`, { values: { received: 'yes' } });
      expect(done.statusCode).toBe(200);
      const signed = await as('op1', 'POST', `/api/batches/${id}/steps/0.1.0.1/done`, { proof: proofFor('op1'), contentHash: (await get(id)).steps[0]!.contentHash });
      expect(signed.statusCode, signed.body).toBe(200);
      expect((await get(id, 'chk1')).steps[0]).toMatchObject({ state: 'done_awaiting_check', actions: ['check', 'send-back', 'note'] });
    } finally {
      await t.owner.unsafe(`grant select on ${TB}.batch_fact_v1 to ${PACKING_APP_ROLE}`);
    }
  });

  it('TB-21 QA terminates a packing batch in production (owner, 16 Nov 2026): rejected with its reason, its line use ended, the line takes the next order', async () => {
    const id = (await t.owner<{ id: number }[]>`select id::int from batches order by id desc limit 1`)[0]!.id;
    expect((await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000' })).json()).toMatchObject({ error: 'line_in_use' });
    // The bulk checked, then foil and forming film issued before the line broke down.
    expect((await as('chk1', 'POST', `/api/batches/${id}/steps/0.1.0.1/check`, { proof: proofFor('chk1'), contentHash: (await get(id)).steps[0]!.contentHash })).statusCode).toBe(200);
    for (const [key, values] of [['0.1.1.1', { lot: 'FOIL-9', issued: '1250' }], ['0.1.2.1', { lot: 'PVC-9', issued: '800' }]] as const) {
      expect((await as('op1', 'POST', `/api/batches/${id}/steps/${key}/start`)).statusCode).toBe(200);
      const rec = await as('op1', 'POST', `/api/batches/${id}/steps/${key}/record`, { values: { ...values, ...handLabels('lot', 'lot'), matches: 'yes' } });
      expect(rec.statusCode, rec.body).toBe(200);
      const done = await as('op1', 'POST', `/api/batches/${id}/steps/${key}/done`, { proof: proofFor('op1'), contentHash: (await get(id)).steps.find((x) => x.id === key)!.contentHash });
      expect(done.statusCode, done.body).toBe(200);
    }
    const b = await get(id, 'qa1');
    expect(b.batch.actions).toEqual(['terminate']);
    // In production the packing record says what is still to come.
    const live = pdfJson(batchRecordDoc(await recordInput(t.sql, (await loadBatch(t.sql, id))!), 'QA1'));
    for (const text of ['not reconciled yet', '"Not started"']) expect(live).toContain(text);
    // The window asks, per lot issued, what went back to stores unused: up to what was issued, in the published unit.
    // The bulk tablets issued come first: what went back of them can be issued to another packing batch (bulkLeft).
    expect((b.batch as unknown as { issued: object[] }).issued).toEqual([{ lot: 'TB260004', material: 'bulk PRD-001 · Examplol 100 mg tablets', value: '50000', unit: 'tablets' }, { lot: 'FOIL-9', material: 'PM-101 · Printed aluminium foil', value: '1250', unit: 'm' }, { lot: 'PVC-9', material: expect.stringMatching(/^PM-102 · /), value: '800', unit: 'm' }]);
    const terminate = (returns?: object[]) => as('qa1', 'POST', `/api/batches/${id}/terminate`, { proof: proofFor('qa1'), contentHash: b.batch.contentHash, reason: 'Blister line 2 down for repair', ...(returns ? { returns } : {}) });
    expect((await terminate()).json()).toMatchObject({ error: 'invalid_values', problems: ['Say how much of lot TB260004 (bulk PRD-001 · Examplol 100 mg tablets) went back to stores unused: 0 if none.',
      expect.stringMatching(/^Say how much of lot FOIL-9 /), expect.stringMatching(/^Say how much of lot PVC-9 /)] });
    const bulk = { lot: 'TB260004', value: '20000', unit: 'tablets' };
    expect((await terminate([{ ...bulk, value: '50001' }, { lot: 'FOIL-9', value: '1300', unit: 'm' }, { lot: 'PVC-9', value: '0', unit: 'm' }])).json())
      .toMatchObject({ problems: ['Lot TB260004: 50000 tablets was issued to this batch; 50001 tablets cannot have gone back to stores.', 'Lot FOIL-9: 1250 m was issued to this batch; 1300 m cannot have gone back to stores.'] });
    const r = await terminate([bulk, { lot: 'FOIL-9', value: '300', unit: 'm' }, { lot: 'PVC-9', value: '0', unit: 'm' }]);
    expect(r.statusCode, r.body).toBe(200);
    expect((await get(id)).batch).toMatchObject({ status: 'rejected', actions: [] });
    const no = (await t.owner<{ no: string }[]>`select batch_no as no from batches where id = ${id}`)[0]!.no;
    expect(await t.owner.unsafe(`select status from ${t.schema}_report.packing_batch_v1 where batch_number = $1`, [no])).toEqual([{ status: 'REJECTED' }]);
    // Release 1.28.44: batch_certification_v1 gives the termination as QA's decision, with its reason and the permission checked.
    expect(await t.owner.unsafe(`select decision, status, decided_by, decision_meaning, decision_permission, decision_reason, production_approved_at, bulk_batch_number
      from ${t.schema}_report.batch_certification_v1 where batch_number = $1`, [no])).toEqual([{ decision: 'terminated', status: 'rejected', decided_by: 'QA1', decision_meaning: 'rejected',
      decision_permission: 'truebatch_packing.qa.release', decision_reason: 'Blister line 2 down for repair', production_approved_at: null, bulk_batch_number: null }]);
    // material_use_v1 gives back what went back to stores; the app counts the same (shared/engine/stock.ts).
    const used = await t.owner.unsafe(`select lot_number, quantity::text, unit from ${t.schema}_report.material_use_v1 where batch_number = $1 order by lot_number`, [no]);
    expect(used).toEqual([{ lot_number: 'FOIL-9', quantity: '950', unit: 'm' }, { lot_number: 'PVC-9', quantity: '800', unit: 'm' }]);
    const l = (await loadBatch(t.sql, id))!;
    expect(['FOIL-9', 'PVC-9'].map((lot) => usesOfLot(l.doc, openSteps(l.doc, l.events, l.now).steps, lot, returnsOf(l.batchEvents))[0]!.quantity.value)).toEqual(['950', '800']);
    const record = pdfJson(batchRecordDoc(await recordInput(t.sql, l), 'QA1'));
    expect(record).toMatch(/Terminated by QA1 at [^"]* IST: Blister line 2 down for repair · Back to stores unused: lot TB260004 \(bulk PRD-001 · Examplol 100 mg tablets\) 20000 tablets, lot FOIL-9 \(PM-101 · Printed aluminium foil\) 300 m, lot PVC-9 \([^)]*\) 0 m; the rest counts as used/);
    // The packing materials it stopped before issuing say so in plain words, not "Lot —: —".
    for (const text of ['Lot FOIL-9: 1250 m · 1.2 Issue Printed aluminium foil (PM-101)', 'not issued · 1.4 Issue Carton (PM-103)', 'not issued · 1.5 Issue Leaflet (PM-104)']) expect(record).toContain(text);
    expect(record).not.toContain('Lot —');
    // What it stopped before doing reads "terminated", never as still to come (owner, 16 Nov 2026).
    for (const text of ['"not reconciled (terminated)"', '"Terminated, not started"']) expect(record).toContain(text);
    expect(record).not.toMatch(/\byet\b|"Not started"|"In progress"|so far/);
    expect((await issue({ line: 'ln-2', bulk: 'TB260004', tablets: '50000' })).statusCode).toBe(200);
  });

  it('TB-P6 the packing record runs to the end: materials issued and reconciled, checks alongside the line, finished goods; QC approves it, then QA releases it, and the line is free again', async () => {
    const id = first;
    const step = async (key: string, values: Record<string, unknown>) => {
      let s = (await get(id)).steps.find((x) => x.id === key)!;
      if (s.actions.includes('start')) expect((await as('op1', 'POST', `/api/batches/${id}/steps/${key}/start`)).statusCode).toBe(200);
      const r = await as('op1', 'POST', `/api/batches/${id}/steps/${key}/record`, { values });
      expect(r.statusCode, `${key}: ${r.body}`).toBe(200);
      s = (await get(id)).steps.find((x) => x.id === key)!;
      const d = await as('op1', 'POST', `/api/batches/${id}/steps/${key}/done`, { proof: proofFor('op1'), contentHash: s.contentHash });
      expect(d.statusCode, `${key} done: ${d.body}`).toBe(200);
      s = (await get(id, 'chk1')).steps.find((x) => x.id === key)!;
      if (s.state === 'done_awaiting_check') {
        const c = await as('chk1', 'POST', `/api/batches/${id}/steps/${key}/check`, { proof: proofFor('chk1'), contentHash: s.contentHash });
        expect(c.statusCode, `${key} check: ${c.body}`).toBe(200);
      }
      return s;
    };
    const yes = (...names: string[]) => Object.fromEntries(names.map((n) => [n, 'yes']));
    const line = { line: 'ln-1', ...handLabels('line', 'machine') };
    await step('0.1.0.1', { received: 'yes' });
    const issued: Record<string, string> = { foil: '1250', pvc: '1250', carton: '1000', leaflet: '1000' };
    for (const [i, k] of Object.keys(issued).entries()) await step(`0.1.${i + 1}.1`, { lot: `${k.toUpperCase()}-1`, ...handLabels('lot', 'lot'), issued: issued[k], matches: 'yes' });
    // Loop round 1 (30 Nov 2026): the line clearance takes only the line the batch was issued to.
    expect((await as('op1', 'POST', `/api/batches/${id}/steps/1.1.0.1/start`)).statusCode).toBe(200);
    const other = await as('op1', 'POST', `/api/batches/${id}/steps/1.1.0.1/record`, { values: { line: 'ln-2', ...handLabels('line', 'machine') } });
    expect(other.json()).toMatchObject({ problems: expect.arrayContaining(['Packing line: this batch was issued to line BL-01, not BL-02. Clear and record line BL-01.']) });
    await step('1.1.0.1', { ...line, ...yes('noPrevious', 'coderCleared', 'rejectsEmpty', 'clean'), cleanedOn: '2026-11-15 07:00', cleanedBy: 'CLEANER ONE' });
    // A9 (fix round 21 Nov 2026): the line is several machines: the cartoner is recorded at line set-up.
    await step('1.1.1.1', { machine2: 'ct-1', ...handLabels('machine2', 'machine'), ...yes('components', 'changeParts', 'coderSet', 'specimens') });
    const coding = await step('1.1.2.1', { printedBatch: 'TB260001', printedMfg: 'NOV.2026', printedExpiry: 'OCT.2028', printedMrp: 'Rs. 125.00', ...yes('legible', 'packingDone') });
    expect(coding.results.expiryCheck).toMatchObject({ check: { pass: true } });
    await step('1.1.3.1', { sealTemp: '175', ...yes('pockets', 'seal', 'packingDone') });
    const leak = await step('1.1.4.1', { vacuum: '500', tested: '20', leaking: '0', packingDone: 'yes' });
    // A new batch reads its counts in packs, whole (17 Nov 2026 run, F22/F24/F39): the signed batches before keep their text.
    expect(leak.values).toMatchObject({ tested: { value: '20', unit: 'packs' }, leaking: { value: '0', unit: 'packs' } });
    expect(leak.results.plan).toMatchObject({ check: { pass: true, shown: expect.stringMatching(/^Sample 20 of 10000 \(level S-2\)/) } });
    await step('1.1.5.1', yes('appearance', 'complete', 'samplesKept', 'packingDone'));
    await step('1.1.6.1', { cartons: '10', ...yes('leaflet', 'count', 'coded', 'packingDone') });
    // The packing stage is closed: the line stays in use by the batch (its reconciliation and line clearance run in the
    // packing rooms, PK-01's area), not dirty before the batch is finished with it.
    const lineUse = async () => (await t.owner.unsafe(`select ended_at is not null as ended from ${t.schema}_report.equipment_use_v1 where equipment_code = 'BL-01'
      and batch_number = (select batch_no from batches where id = $1)`, [id]))[0];
    expect(await t.owner`select 1 from batch_events where batch_id = ${id} and kind = 'stage_closed' and payload->>'stage' = '1'`).toHaveLength(1);
    expect(await lineUse()).toEqual({ ended: false });
    const fg = await step('2.1.0.1', { packs: '9800', cartons: '980', shippers: '20', samples: '40', returnedWeight: '0.375', rejectWeight: '0.125' });
    expect(fg.results.accountability).toMatchObject({ check: { pass: true } });
    // Before the reconciliation MMS takes off the whole quantity issued.
    const usedOf = async (lot: string) => (await t.owner.unsafe(`select quantity::text from ${t.schema}_report.material_use_v1 where lot_number = $1
      and batch_number = (select batch_no from batches where id = $2)`, [lot, id]))[0]?.quantity as string | undefined;
    expect(await usedOf('FOIL-1')).toBe('1250');
    await step('2.1.1.1', { used: '1176', destroyed: '20', returned: '54' });
    // Once the reconciliation is signed, what went back to stores uncoded is no longer used (destroyed material is).
    expect(await usedOf('FOIL-1')).toBe('1196');
    // Loop round 2 (1 Dec 2026): the forming film (not printed) is counted back; MMS books only what was used.
    expect(await usedOf('PVC-1')).toBe('1250');
    const back = await step('2.1.2.1', { returned: '30' });
    expect(back.results.used).toMatchObject({ ok: true, value: '1220' });
    expect(await usedOf('PVC-1')).toBe('1220');
    await step('2.1.3.1', { used: '984', destroyed: '6', returned: '10' });
    await step('2.1.4.1', { used: '980', destroyed: '0', returned: '20' });
    await step('2.1.5.1', { what: 'Foil 20 m, cartons 6', method: 'shredded', destroyed: 'yes' });
    await step('2.1.6.1', { ...line, ...yes('noLeftover', 'coderCleared', 'leftoversDone') });

    let b = await get(id, 'sup1');
    expect(b.batch.status).toBe('manufacturing complete');
    expect((await as('sup1', 'POST', `/api/batches/${id}/production-approve`, { proof: proofFor('sup1'), contentHash: b.batch.contentHash })).statusCode).toBe(200);
    // TB-21: QC signs first (the finished packed product tested and complies, with the QC report number), then QA releases.
    b = await get(id, 'qa1');
    expect(b.batch).toMatchObject({ status: 'production approved', actions: [] });
    const early = await as('qa1', 'POST', `/api/batches/${id}/release`, { proof: proofFor('qa1'), contentHash: b.batch.contentHash });
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ problems: ['Not possible while the batch is production approved.'] });
    expect(((await as('qa1', 'GET', '/api/batches/to-review')).json() as { id: number }[]).find((x) => x.id === id)).toBeUndefined();
    const forQc = (await as('qc1', 'GET', '/api/batches/to-review')).json() as { id: number; waiting: string; actions: string[] }[];
    expect(forQc.find((x) => x.id === id)).toMatchObject({ waiting: 'QC', actions: ['qc-approve'] });
    b = await get(id, 'qc1');
    const qc = await as('qc1', 'POST', `/api/batches/${id}/qc-approve`, { proof: proofFor('qc1'), contentHash: b.batch.contentHash, reportNo: 'QC-26-0101' });
    expect(qc.statusCode, qc.body).toBe(200);
    const [qcRow] = await t.owner.unsafe(`select status from ${t.schema}_report.packing_batch_v1 where batch_number = $1`, [(await loadBatch(t.sql, id))!.batch.batchNo]);
    expect(qcRow).toEqual({ status: 'QC_APPROVED' });
    b = await get(id, 'qa1');
    expect(b.batch).toMatchObject({ status: 'QC approved', actions: ['release', 'reject'] });
    const toReview = (await as('qa1', 'GET', '/api/batches/to-review')).json() as { id: number; waiting: string }[];
    expect(toReview.find((x) => x.id === id)).toMatchObject({ waiting: 'QA' });
    // Whole-suite run, S24: the bulk batch's deviations still open are shown in QA's review and block release until they
    // are closed in the Deviations system: one by the number on its TrueBatch Tablets note, one Deviations filed from a
    // note written without a number (its source_ref), one only naming the bulk batch there. A closed one, a note without
    // a deviation, or another batch's deviation, does not.
    await t.owner.unsafe(`insert into ${TB}.deviation_note_v1 (note_id, source_ref, batch_number, step, note, reference, status) values
        (11, 'truebatch:note:11', 'TB260001', 'Compression › Check the tablets', 'Hardness low at 10:00', 'DEV-2026-0045', 'open'),
        (12, 'truebatch:note:12', 'TB260001', 'Blending › Blend', 'Room refused at line clearance', null, null),
        (13, 'truebatch:note:13', 'TB260001', 'Coating › Coat', 'Spray stopped', 'DEV-2026-0044', 'closed'),
        (14, 'truebatch:note:14', 'TB260001', 'Coating › Coat', 'Just a remark', null, null),
        (15, 'truebatch:note:15', 'TB260003', 'Blending › Blend', 'Another batch', 'DEV-2026-0046', 'open');
      insert into ${TB}.deviation_v1 (number, status, batch, batch_norm, title, source_ref, closed_at) values
        ('DEV-2026-0045', 'closure', 'TB260001', 'tb260001', 'Low hardness', null, null),
        ('DEV-2026-0047', 'investigation', 'TB260001', 'tb260001', 'Room refused', 'truebatch:note:12', null),
        ('DEV-2026-0044', 'closed', 'TB260001', 'tb260001', 'Spray stopped', null, now()),
        ('DEV-2026-0048', 'capa', 'TB260001', 'tb260001', 'Label mix-up found at packing', null, null),
        ('DEV-2026-0049', 'cancelled', 'TB260001', 'tb260001', 'Not a deviation after all', null, null),
        ('DEV-2026-0046', 'investigation', 'TB260003', 'tb260003', 'Another bulk batch', null, null)`);
    const review = async () => ((await as('qa1', 'GET', `/api/batches/${id}/review`)).json() as { bulk: unknown }).bulk;
    expect(await review()).toEqual({ bulk: 'TB260001', state: 'ok', open: [
      { number: 'DEV-2026-0045', status: 'closure', title: 'Low hardness', step: 'Compression › Check the tablets' },
      { number: 'DEV-2026-0047', status: 'investigation', title: 'Room refused', step: 'Blending › Blend' },
      { number: 'DEV-2026-0048', status: 'capa', title: 'Label mix-up found at packing', step: null }] });
    const release = (extra: object = {}) => as('qa1', 'POST', `/api/batches/${id}/release`, { proof: proofFor('qa1'), contentHash: b.batch.contentHash, ...extra });
    const held = await release({ bulkChecked: 'typed is no way round an open deviation' });
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ problems: [
      'Deviation DEV-2026-0045 of the bulk batch TB260001 (Compression › Check the tablets) is still open in DIVE (waiting for closure): it is closed there first',
      'Deviation DEV-2026-0047 of the bulk batch TB260001 (Blending › Blend) is still open in DIVE (under investigation): it is closed there first',
      'Deviation DEV-2026-0048 of the bulk batch TB260001 is still open in DIVE (waiting for its CAPA): it is closed there first'] });
    // The PDF lists them too.
    const open = pdfJson(batchRecordDoc({ ...await recordInput(t.sql, (await loadBatch(t.sql, id))!), bulk: await bulkDeviations(t.app, (await loadBatch(t.sql, id))!) }, 'QA'));
    for (const text of ['Open deviations of the bulk batch TB260001', 'Deviation DEV-2026-0047 of the bulk batch TB260001', 'Label mix-up found at packing']) expect(open).toContain(text);
    await t.owner.unsafe(`update ${TB}.deviation_v1 set status = 'closed', closed_at = now() where number in ('DEV-2026-0045', 'DEV-2026-0047', 'DEV-2026-0048')`);
    expect(await review()).toEqual({ bulk: 'TB260001', state: 'ok', open: [] });
    // The TrueBatch Tablets link does not answer (its view refused): the bulk deviations are not checked, and QA confirms
    // by hand, typed, before release.
    await t.owner.unsafe(`revoke select on ${TB}.deviation_note_v1 from ${PACKING_APP_ROLE}`);
    expect(await review()).toEqual({ bulk: 'TB260001', state: 'down', link: 'truebatch', open: [] });
    const unchecked = await release();
    expect(unchecked.statusCode).toBe(409);
    expect(unchecked.json()).toMatchObject({ problems: ['Bulk deviations not checked (TrueBatch Tablets link down): bulk batch TB260001. Check them in DIVE and type what you found.'] });
    const rel = await release({ bulkChecked: 'Checked in DIVE: none open for TB260001' });
    expect(rel.statusCode, rel.body).toBe(200);
    await t.owner.unsafe(`grant select on ${TB}.deviation_note_v1 to ${PACKING_APP_ROLE}`);
    const [relEv] = await t.owner`select payload from batch_events where batch_id = ${id} and kind = 'released'`;
    expect(relEv!.payload).toMatchObject({ bulk: { bulk: 'TB260001', state: 'down', link: 'truebatch', typed: 'Checked in DIVE: none open for TB260001' } });
    expect((await get(id, 'qa1')).batch.status).toBe('released');

    // TB-22 for packing: the packing record PDF, with the pack, the bulk and the packing materials.
    const pdf = pdfJson(batchRecordDoc(await recordInput(t.sql, (await loadBatch(t.sql, id))!, t.app.master), 'QA'));
    for (const text of ['Packing record TP', 'TrueBatch Tablets Packing', 'batch TB260001', 'expiry 10/2028', 'QC report QC-26-0101', 'Packing materials', 'Lot FOIL-1: 1250 m', '1176 m used',
      'Bulk deviations not checked (TrueBatch Tablets link down): bulk batch TB260001; QA confirmed by hand (typed): Checked in DIVE: none open for TB260001']) expect(pdf).toContain(text);
    // A count in master data's name for it (cartons in nos), as on screen and in MMS: per pack (1 carton per 10 packs, not 0.1 nos), the lots issued, the values.
    for (const text of ['"1 carton per 10 packs"', 'Lot CARTON-1: 1000 nos']) expect(pdf).toContain(text);
    // A label beside its value (the record's value grid).
    for (const re of [/"Quantity issued".{0,200}?"1000 nos"/, /"Used in good packs".{0,200}?"980 nos"/]) expect(pdf).toMatch(re);
    for (const text of ['"0.1 units"', '"0.1 nos"', 'Lot CARTON-1: 1000 units', '"1000 units"']) expect(pdf).not.toContain(text);
    // The reconciliation's worked line counts as its fields do, in the steps and in the packing materials table.
    expect(pdf).toMatch(/\(980 nos used \+ \d+ nos destroyed \+ \d+ nos returned\) ÷ 1000 nos/);
    expect(pdf).not.toMatch(/\d+ units (used|destroyed|returned)|÷ 1000 units/);
    // A new batch's counts in packs, whole, and the leak test's plan in plain words (17 Nov 2026 run, F22/F24/F39).
    // Screen round 3 Dec 2026 (D9): whole numbers of five digits or more grouped as on the pages.
    for (const text of ['Sample 20 of 10,000 (level S-2). leaking: accept 0, reject 1 (AQL 0.65); found 0: accept.',
      '10,000 packs', '1,00,000 tablets ÷ 10 tablets = 10,000 packs', 
      '9800 packs ÷ 10,000 packs × 100 = 98.0 %', '10 tablets × 9800 packs = 98,000 tablets']) expect(pdf).toContain(text);
    for (const [l, v] of [['Packs tested', '20 packs'], ['Packs that leak', '0 packs'], ['Cartons checked', '10 nos'], ['Good packs in finished cartons', '9800 packs']]) expect(pdf, l).toMatch(new RegExp(`"${l}".{0,400}?"${v}"`));
    expect(pdf).not.toMatch(/Packs (tested|that leak): \d+ units|Theoretical packs: \d+ units|\d\.0+ packs|Lot 10000, level/);
    // A check's line that states its own question says it once.
    expect(pdf).toContain('"Packing finished"');
    expect(pdf).not.toMatch(/Packing finished: Packing finished/i);
    const res = await as('qa1', 'GET', `/api/batches/${id}/pdf`);
    expect(res.headers['content-type']).toContain('application/pdf');

    // The published view, for MMS finished goods later.
    const [row] = await t.owner.unsafe(`select batch_number, coded_batch_number, product_code, bulk_product_code, pack_type, units_per_pack, mfg_date, expiry_month, packs::text, cartons::text, status, released, shippers::text,
        good_quantity::text, good_unit, yield_percent::text
      from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260001'`);
    // The output counts (for OEE): the good packs and the yield in packs of the finished goods step.
    expect(row).toMatchObject({ coded_batch_number: 'TB260001', product_code: 'PK-001', bulk_product_code: 'PRD-001', pack_type: 'blister', units_per_pack: 10, mfg_date: '2026-11-03',
      expiry_month: '2028-10', packs: '9800', cartons: '980', status: 'RELEASED', released: true, shippers: '20', good_quantity: '9800', good_unit: 'packs', yield_percent: '98.00' });
    // For MMS (GMP traceability of the FG lot it receives): who released the batch, as signed, and when.
    const [relAt] = await t.owner<{ at: Date }[]>`select at from batch_events where batch_id = ${id} and kind = 'released'`;
    expect(await t.owner.unsafe(`select released_at, released_by from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260001'`))
      .toEqual([{ released_at: relAt!.at, released_by: 'QA1' }]);
    // Loop round 5: the CoA QC approved it with (the QC report of the record), for MMS's FG lot (lot_v1.qc_report_ref).
    expect(await t.owner.unsafe(`select coa_number from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260001'`)).toEqual([{ coa_number: 'QC-26-0101' }]);
    // Release 1.28.44 (auditor views round 4): the packing record's approval and the release certification, each signer
    // with their core employee id, and the bulk batch whose deviations QA's release checked (here typed: the link was down).
    const [cert] = await t.owner.unsafe(`select record_type, decision, status, decided_at, decided_by, decided_by_login, decided_by_employee_id is not null as has_employee, decision_meaning,
        decision_permission, production_approved_by, production_approved_by_employee_id is not null as prod_employee, qc_approved_by, qc_report_number, qc_report_source,
        deviations_closed_by_qa, exceptions_closed, exceptions_sent_to_dive, bulk_batch_number, bulk_deviations_link, bulk_deviations_typed
      from ${t.schema}_report.batch_certification_v1 where batch_number = (select batch_no from batches where id = $1)`, [id]);
    expect(cert).toEqual({ record_type: 'PACKAGING', decision: 'released', status: 'released', decided_at: relAt!.at, decided_by: 'QA1', decided_by_login: 'qa1', has_employee: true,
      decision_meaning: 'released', decision_permission: 'truebatch_packing.qa.release', production_approved_by: 'SUP1', prod_employee: true, qc_approved_by: 'QC1',
      qc_report_number: 'QC-26-0101', qc_report_source: 'hand', deviations_closed_by_qa: 0, exceptions_closed: 0, exceptions_sent_to_dive: 0, bulk_batch_number: 'TB260001',
      bulk_deviations_link: 'down', bulk_deviations_typed: 'Checked in DIVE: none open for TB260001' });
    // Auditor round 3: pack_v1 gives the pack type of the released product, under the pack's and the bulk's product codes
    // (the codes QLIMS names them by), with the packing batches QA released of the master version.
    const [packed] = await t.owner.unsafe(`select product_code, bulk_product_code, pack_type from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260001'`);
    const packs = await t.owner.unsafe(`select product_code, bulk_product_code, pack_type, master_state, released_batches, last_released_at
      from ${t.schema}_report.pack_v1 where product_code = $1 and released_batches > 0`, [packed!.product_code]);
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ product_code: packed!.product_code, bulk_product_code: packed!.bulk_product_code, pack_type: packed!.pack_type, master_state: 'effective' });
    expect(packs[0]!.last_released_at.getTime()).toBeGreaterThanOrEqual(relAt!.at.getTime());
    // For the Logbook: the line used, as TrueBatch Tablets publishes its machines. For MMS: the packing materials issued,
    // per lot, in the material's unit, as TrueBatch Tablets publishes what it dispensed.
    const batchNo = (await loadBatch(t.sql, id))!.batch.batchNo;
    // One use of the line, for its whole packing stage (not the line named at issue, nor the clearance after packing);
    // named only in the line clearance, it was used by the stage: the Logbook reads "(Packing)".
    expect(await lineUse()).toEqual({ ended: true });
    const eq = await t.owner.unsafe(`select equipment_code, equipment_type, room_code, step, step_name, ended_at is not null as ended from ${t.schema}_report.equipment_use_v1 where batch_number = $1`, [batchNo]);
    expect(eq.filter((x) => x.equipment_code === 'BL-01')).toEqual([{ equipment_code: 'BL-01', equipment_type: 'blister line', room_code: 'PK-01', step: 'packing/clearance', step_name: 'Packing', ended: true }]);
    expect(eq.filter((x) => x.equipment_code === 'CT-01')).toMatchObject([{ equipment_type: 'Cartoner', room_code: 'PK-01', ended: true }]);
    // Whole-suite run, S17: the use starts when the line was recorded on the line clearance, not when that step started.
    const [use] = await t.owner.unsafe(`select started_at from ${t.schema}_report.equipment_use_v1 where batch_number = $1 and equipment_code = 'BL-01'`, [batchNo]);
    const [rec] = await t.owner<{ at: Date }[]>`select min(at) as at from step_events where batch_id = ${id} and stage = 1 and sub = 1 and step = 0 and kind = 'value'`;
    expect(use!.started_at).toEqual(rec!.at);
    // Audit views round 2 (0116): the master-data id the line was pulled with.
    const [pulledLine] = await t.owner.unsafe(`select equipment_master_id from ${t.schema}_report.equipment_use_v1 where batch_number = $1 and equipment_code = 'BL-01'`, [batchNo]);
    expect(pulledLine!.equipment_master_id).toBe('ln-1');
    const used = await t.owner.unsafe(`select lot_number, material_code, material_master_id, quantity::text, unit, step, status
      from ${t.schema}_report.material_use_v1 where batch_number = $1 order by step`, [batchNo]);
    // A count in master data's unit (nos). A printed material: issued less returned to stores uncoded (cartons 1000 − 10,
    // leaflets 1000 − 20, foil 1250 − 54); the forming film, not printed, less what was counted back (1250 − 30, loop round 2).
    expect(used).toEqual([['CARTON-1', 'PM-103', 'pm-ctn', '990', 'nos', 'issue/issue-carton'], ['FOIL-1', 'PM-101', 'pm-foil', '1196', 'm', 'issue/issue-foil'],
      ['LEAFLET-1', 'PM-104', 'pm-lft', '980', 'nos', 'issue/issue-leaflet'], ['PVC-1', 'PM-102', 'pm-pvc', '1220', 'm', 'issue/issue-pvc']]
      .map(([lot_number, material_code, material_master_id, quantity, unit, step]) => ({ lot_number, material_code, material_master_id, quantity, unit, step, status: 'dispensed' })));
    // Release 1.28.42 (auditor views round 2, request 9): each printed material from issue to reconciliation and the
    // destruction of the coded leftovers, with who did and who checked each part.
    expect(await t.owner.unsafe(`select material_code, coded, lots, issued_quantity::text, unit, issued_by, issue_checked_by, label_matches_master, specimens_attached,
        used_quantity::text, destroyed_quantity::text, returned_quantity::text, unaccounted_quantity::text, reconciled_within_limit, reconciled_by, reconciliation_checked_by,
        destruction_method, destroyed_by, destruction_witnessed_by
      from ${t.schema}_report.printed_material_v1 where batch_number = $1 order by material_code`, [batchNo])).toEqual([
      ['PM-101', true, 'FOIL-1', '1250', 'm', '1176', '20', '54'], ['PM-103', true, 'CARTON-1', '1000', 'units', '984', '6', '10'], ['PM-104', false, 'LEAFLET-1', '1000', 'units', '980', '0', '20'],
    ].map(([material_code, coded, lots, issued_quantity, unit, used_quantity, destroyed_quantity, returned_quantity]) => ({ material_code, coded, lots, issued_quantity, unit,
      issued_by: 'OP1', issue_checked_by: 'CHK1', label_matches_master: 'yes', specimens_attached: 'yes', used_quantity, destroyed_quantity, returned_quantity,
      unaccounted_quantity: '0', reconciled_within_limit: true, reconciled_by: 'OP1', reconciliation_checked_by: 'CHK1', destruction_method: 'shredded', destroyed_by: 'OP1', destruction_witnessed_by: 'CHK1' })));
    // Request 25: the line checks, one row per signed round, with the values recorded and whether all its checks passed.
    const checks = await t.owner.unsafe(`select check_type, round, checked_by, second_person, within_limits, out_of_limit_checks, recorded_values
      from ${t.schema}_report.line_check_v1 where batch_number = $1 order by step, round`, [batchNo]);
    expect(checks.map((c) => [c.check_type, c.checked_by, c.second_person, c.within_limits, c.out_of_limit_checks])).toEqual([['carton-check', 'OP1', null, true, null],
      ['coding-check', 'OP1', null, true, null], ['forming-check', 'OP1', null, true, null], ['online-inspection', 'OP1', null, true, null], ['leak-test', 'OP1', null, true, null],
      ['line-setup', 'OP1', 'CHK1', true, null]]);
    expect(checks.find((c) => c.check_type === 'leak-test')!.recorded_values).toMatchObject({ tested: { unit: 'packs', value: '20' }, leaking: { unit: 'packs', value: '0' } });
    expect(checks.find((c) => c.check_type === 'coding-check')!.recorded_values).toMatchObject({ printedBatch: 'TB260001', legible: 'yes' });
    // Request 21: every step signature with its signer; each checked step by a second person.
    const sigs = await t.owner.unsafe(`select step, action, meaning, signed_by, signed_by_login, signed_by_employee_id is not null as has_employee from ${t.schema}_report.step_signature_v1
      where batch_number = $1 order by signature_id`, [batchNo]);
    expect(sigs.length).toBeGreaterThan(20);
    expect(sigs.filter((x) => x.step === 'end/destruction')).toEqual([{ step: 'end/destruction', action: 'done', meaning: 'performed', signed_by: 'OP1', signed_by_login: 'op1', has_employee: true },
      { step: 'end/destruction', action: 'checked', meaning: 'verified', signed_by: 'CHK1', signed_by_login: 'chk1', has_employee: true }]);
    // Request 20: the packing master version, a PACKAGING record, with the batches issued from it.
    const [pmv] = await t.owner.unsafe(`select m.record_type, m.master_state, m.batches_issued > 0 as issued from ${t.schema}_report.master_version_v1 m
      join ${t.schema}_report.pack_v1 p on p.master_version_id = m.master_version_id where p.product_code = $1`, [packed!.product_code]);
    expect(pmv).toEqual({ record_type: 'PACKAGING', master_state: 'effective', issued: true });
    // The app works out the same quantities when it compares a lot with MMS's stock (shared/engine/stock.ts).
    const done = (await loadBatch(t.sql, id))!;
    const steps = openSteps(done.doc, done.events, done.now).steps;
    for (const u of used as unknown as { lot_number: string; quantity: string }[]) expect(usesOfLot(done.doc, steps, u.lot_number).map((x) => x.quantity.value)).toEqual([u.quantity]);
    const cols = async (v: string) => (await t.owner.unsafe(`select string_agg(column_name || ' ' || data_type, ', ' order by ordinal_position) as c from information_schema.columns
      where table_schema = $1 and table_name = $2`, [`${t.schema}_report`, v]))[0]!.c as string;
    expect(await cols('material_use_v1')).toBe('batch_number text, lot_number text, material_code text, material_master_id text, quantity numeric, unit text, '
      + 'dispensed_at timestamp with time zone, step text, event_id bigint, status text, read_at timestamp with time zone, data_as_of timestamp with time zone, step_name text');
    expect(await cols('equipment_use_v1')).toBe('batch_number text, equipment_code text, equipment_type text, room_code text, step text, '
      + 'started_at timestamp with time zone, ended_at timestamp with time zone, read_at timestamp with time zone, data_as_of timestamp with time zone, step_name text, '
      + 'equipment_master_id text');
    expect(await cols('deviation_note_v1')).toBe('note_id bigint, source_ref text, batch_number text, product_code text, step text, note text, reference text, status text, '
      + 'noted_at timestamp with time zone, read_at timestamp with time zone, data_as_of timestamp with time zone, decision text, sent_at timestamp with time zone, '
      + 'decision_reason text, decided_at timestamp with time zone, decided_by text');

    // TB-P7: the line takes the next order once this one is finished.
    expect((await issue({ line: 'ln-1', bulk: 'TB260004', tablets: '50000' })).statusCode).toBe(200);
    // Its shippers are not counted yet: null, so MMS asks for them (the last column, for MMS finished goods).
    expect(await t.owner.unsafe(`select distinct shippers from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260004'`)).toEqual([{ shippers: null }]);
    // Nor its output: null until the finished goods step is done.
    expect(await t.owner.unsafe(`select distinct good_quantity, good_unit, yield_percent from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260004'`))
      .toEqual([{ good_quantity: null, good_unit: 'packs', yield_percent: null }]);
    // Nor who released it: null until QA releases.
    expect(await t.owner.unsafe(`select distinct released_at, released_by from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260004'`))
      .toEqual([{ released_at: null, released_by: null }]);
    // Nor its CoA: null until QC approves.
    expect(await t.owner.unsafe(`select distinct coa_number from ${t.schema}_report.packing_batch_v1 where coded_batch_number = 'TB260004'`)).toEqual([{ coa_number: null }]);
    expect((await cols('packing_batch_v1')).split(', ').slice(-7)).toEqual(['shippers numeric', 'good_quantity numeric', 'good_unit text', 'yield_percent numeric',
      'released_at timestamp with time zone', 'released_by text', 'coa_number text']);
  });

  it('pull, don\'t type: the tablets issued are what is left of the bulk batch\'s good tablets (batch_fact_v1.good_quantity) less what other packing batches were issued; a part issue may be typed, more is refused', async () => {
    // TB260004: 30000 of the terminated batch (50000 less 20000 back), then 50000 and 50000 typed (no good quantity yet).
    await t.owner.unsafe(`alter table ${TB}.batch_fact_v1 add column good_quantity numeric; update ${TB}.batch_fact_v1 set good_quantity = 48000 where batch_number = 'TB260004';
      insert into ${TB}.batch_fact_v1 (batch_number, product_code, record_kind, status, issued_at, released, manufactured_on, good_quantity) values
        ('TB260006', 'PRD-001', 'PROCESSING', 'RELEASED', '2026-11-08 06:00+00', true, '2026-11-08', 48000)`);
    t.master.equipment_.push({ ...item('ln-4', 'BL-04', 'Blister line 4'), kind: 'equipment', type: 'blister line', room: 'PK-01' },
      { ...item('ln-5', 'BL-05', 'Blister line 5'), kind: 'equipment', type: 'blister line', room: 'PK-02' });
    type Offer = { batchNo: string; goodQuantity: string | null; issued?: string; left?: string };
    const offers = async () => ((await as('issuer', 'GET', '/api/bulk-batches?product=PRD-001')).json() as { batches: Offer[] }).batches.map((b) => [b.batchNo, b.goodQuantity, b.issued, b.left]);
    expect(await offers()).toEqual([['TB260006', '48000', '0', '48000'], ['TB260005', null, undefined, undefined], ['TB260004', '48000', '130000', '0'], ['TB260001', null, undefined, undefined]]);
    // All of TB260004 is issued already.
    expect((await issue({ line: 'ln-3', bulk: 'TB260004' })).json()).toMatchObject({ problems: ['All 48000 good tablets of bulk batch TB260004 are already issued to other packing batches: nothing is left to issue.'] });
    // More than is left is refused; a part issue is taken.
    expect((await issue({ line: 'ln-3', bulk: 'TB260006', tablets: '50000' })).json())
      .toMatchObject({ problems: ['Only 48000 tablets of bulk batch TB260006 are left to issue (48000 good tablets, 0 already issued to other packing batches): issue 48000 or less.'] });
    const part = await issue({ line: 'ln-3', bulk: 'TB260006', tablets: '30000' });
    expect(part.statusCode, part.body).toBe(200);
    const a = (part.json() as { id: number }).id;
    const s = (await get(a)).steps[0]!;
    expect(s).toMatchObject({ values: { tablets: { value: '30000', unit: 'tablets' } }, source: { tablets: { from: 'truebatch' } } });
    expect(s.results.packs).toMatchObject({ ok: true, shown: '30000 tablets ÷ 10 tablets = 3000 packs' });
    // A second packing batch of the same bulk is offered what is left: 18000.
    expect((await offers())[0]).toEqual(['TB260006', '48000', '30000', '18000']);
    const rest = await issue({ line: 'ln-4', bulk: 'TB260006' });
    expect(rest.statusCode, rest.body).toBe(200);
    const b = (rest.json() as { id: number }).id;
    expect((await get(b)).steps[0]!.values.tablets).toEqual({ value: '18000', unit: 'tablets' });
    expect((await issue({ line: 'ln-5', bulk: 'TB260006', tablets: '1' })).json()).toMatchObject({ problems: [expect.stringMatching(/^All 48000 good tablets of bulk batch TB260006 are already issued/)] });
    // The second is terminated: 18000 went back unused, so 18000 can be issued again.
    const qa = await get(b, 'qa1');
    const end = await as('qa1', 'POST', `/api/batches/${b}/terminate`, { proof: proofFor('qa1'), contentHash: (qa.batch as { contentHash: string }).contentHash, reason: 'Wrong line',
      returns: [{ lot: 'TB260006', value: '18000', unit: 'tablets' }] });
    expect(end.statusCode, end.body).toBe(200);
    expect((await offers())[0]).toEqual(['TB260006', '48000', '30000', '18000']);
    // The first batch's tablets corrected on the floor: up to what is left besides its own issue.
    const fix = (tablets: string) => as('op1', 'POST', `/api/batches/${a}/steps/0.1.0.1/record`, { values: { tablets } });
    expect((await fix('48001')).json()).toMatchObject({ problems: [expect.stringMatching(/^Only 48000 tablets of bulk batch TB260006 are left to issue \(48000 good tablets, 0 already issued/)] });
    const fixed = await fix('40000');
    expect(fixed.statusCode, fixed.body).toBe(200);
    expect((await get(a)).steps[0]!.values.tablets).toEqual({ value: '40000', unit: 'tablets' });
    const again = await issue({ line: 'ln-4', bulk: 'TB260006' });
    expect(again.statusCode, again.body).toBe(200);
    expect((await get((again.json() as { id: number }).id)).steps[0]!.values.tablets).toEqual({ value: '8000', unit: 'tablets' });
    // A6 (fix round 21 Nov 2026): a bulk batch larger than the packing master's batch (100000 tablets): not typed, the
    // issue is the master's batch, not all of the bulk; the rest stays for the next packing batch.
    await t.owner.unsafe(`insert into ${TB}.batch_fact_v1 (batch_number, product_code, record_kind, status, issued_at, released, manufactured_on, good_quantity) values
      ('TB260007', 'PRD-001', 'PROCESSING', 'RELEASED', '2026-11-09 06:00+00', true, '2026-11-09', 250000)`);
    const plan = await issue({ line: 'ln-5', bulk: 'TB260007' });
    expect(plan.statusCode, plan.body).toBe(200);
    expect((await get((plan.json() as { id: number }).id)).steps[0]!.values.tablets).toEqual({ value: '100000', unit: 'tablets' });
    expect((await offers())[0]).toEqual(['TB260007', '250000', '100000', '150000']);
  });
});

describe('fix 1121 B1: the shelf life comes from master data when it holds one', () => {
  const pk = () => t.master.products_.find((p) => p.code === 'PK-001')!;
  const setMd = (months: number | null, rule: 'month before' | 'same month' | null = null) => Object.assign(pk(), { shelfLifeMonths: months, expiryRule: rule });
  afterAll(() => { setMd(null); });
  const saved = async () => {
    const res = await as('author', 'POST', '/api/masters', { doc: packing() });
    expect(res.statusCode, res.body).toBe(200);
    const { id } = res.json() as { id: number };
    return { id, doc: ((await as('author', 'GET', `/api/master-versions/${id}`)).json() as { doc: ReturnType<typeof packing> }).doc,
      problems: ((await as('author', 'GET', `/api/master-versions/${id}/checks`)).json() as { problems: { level: string; message: string }[] }).problems };
  };

  it('TB-P8 linked: the master takes master data\'s shelf life and expiry rule on save, with its source, over a typed one; no warning', async () => {
    setMd(36, 'same month');
    const { doc, problems } = await saved();
    expect(doc.pack).toMatchObject({ shelfLifeMonths: 36, expiryRule: 'same month', shelfLifeFrom: { code: 'PK-001', version: 1 } });
    expect(problems.filter((p) => p.message.includes('shelf life'))).toEqual([]);
    // The expiry is worked out from it: 3 Nov 2026 + 36 months, same month.
    expect(expiryMonth('2026-11-03', String(doc.pack!.shelfLifeMonths), doc.pack!.expiryRule)).toBe('2029-11');
  });

  it('TB-P8 standalone: master data has none, so the typed shelf life stays (no source) and the master check warns', async () => {
    setMd(null);
    const { doc, problems } = await saved();
    expect(doc.pack).toMatchObject({ shelfLifeMonths: 24, expiryRule: 'month before' });
    expect(doc.pack!.shelfLifeFrom).toBeUndefined();
    expect(problems).toContainEqual(expect.objectContaining({ level: 'warning', message: expect.stringContaining('Master data has no shelf life for PK-001: the 24 months typed here are used') }));
  });

  it('TB-P8 a master whose shelf life master data has since changed is not sent for review, nor issued', async () => {
    setMd(36, 'same month');
    const { id } = await saved();
    setMd(30, 'same month');
    const sub = await as('author', 'POST', `/api/master-versions/${id}/submit`, { proof: proofFor('author'), contentHash: '0'.repeat(64) });
    expect(sub.statusCode).toBe(409);
    expect(sub.json()).toMatchObject({ error: 'shelf_life_changed', message: expect.stringContaining('Master data now gives PK-001 a shelf life of 30 months') });
    for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
    const res = await as('issuer', 'POST', '/api/batches', { masterVersionId: id, proof: proofFor('issuer'), values: { ...handLabels('line', 'machine'), line: 'ln-3', bulk: 'TB260004', tablets: '1000' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'shelf_life_changed' });
    await t.owner`update master_versions set state = 'retired' where id = ${id}`;
  });

  it('TB-P8 an effective master made before master data held the shelf life still issues when the values are the same', async () => {
    setMd(null);
    const { id } = await saved();
    setMd(24, 'month before');
    for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
    const res = await as('issuer', 'POST', '/api/batches', { masterVersionId: id, proof: proofFor('issuer'), values: { ...handLabels('line', 'machine'), line: 'ln-3', bulk: 'TB260004', tablets: '1000' } });
    expect(res.json()).not.toMatchObject({ error: 'shelf_life_changed' });
  });
});

describe('release 1.28.44: the camera challenge in line_check_v1', () => {
  it('release 1.28.44: the code reader / camera / label counter challenge says which device and when (optional choices); line_check_v1 gives both', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users where username = 'op1'`;
    const step = (key: string) => ({ key, block: { id: 'vision-challenge', version: 1 }, checker: true, settings: {} });
    // A packing master with the challenge at the start and at the end of the line, recorded straight in the tables.
    const doc = packing();
    doc.stages.push({ ...doc.stages.at(-1)!, key: 'chal', name: 'Packing line', steps: [step('start'), step('end')] } as never);
    const si = doc.stages.length - 1;
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('TP-CHAL-1', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (s: number, kind: string, payload: object) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id) values (${b!.id}, ${si}, 1, ${s}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id})`;
    const yes = { wrongRejected: 'yes', missingRejected: 'yes', goodAccepted: 'yes' };
    const ok = { challenge: { ok: true } };
    await e(0, 'started', {}); await e(0, 'value', { values: { device: 'code reader', occasion: 'start', ...yes }, results: ok }); await e(0, 'done', {});
    await e(1, 'started', {}); await e(1, 'value', { values: { ...yes, goodAccepted: 'no' }, results: { challenge: { ok: false } } }); await e(1, 'done', {});
    expect(await t.owner.unsafe(`select step, check_type, within_limits, out_of_limit_checks, challenge_device, challenge_when from ${t.schema}_report.line_check_v1 where batch_number = 'TP-CHAL-1' order by step`))
      .toEqual([{ step: 'chal/end', check_type: 'vision-challenge', within_limits: false, out_of_limit_checks: 'challenge', challenge_device: null, challenge_when: null },
        { step: 'chal/start', check_type: 'vision-challenge', within_limits: true, out_of_limit_checks: null, challenge_device: 'code reader', challenge_when: 'start' }]);
    // The block offers both as optional choices from a fixed list.
    const f = findBlock({ id: 'vision-challenge', version: 1 })!.fields;
    expect(f.filter((x) => x.optional).map((x) => [x.name, x.kind, x.options])).toEqual([['device', 'choice', ['camera', 'code reader', 'label counter']],
      ['occasion', 'choice', ['start', 'every N packs', 'end', 'after a stop']]]);
  });
});

describe('client review, 20 Dec 2026: the complete packing record', () => {
  const pages = async (res: { rawPayload: Buffer }) => (await PDFDocument.load(res.rawPayload)).getPageCount();
  const one = () => t.owner<{ id: number; batch_no: string }[]>`select b.id::int, b.batch_no from batches b join step_events e on e.batch_id = b.id where e.payload->'values'->>'bulk' = 'TB260001' order by b.id limit 1`.then((r) => r[0]!);

  it('TB-P10 the packing record carries the whole batch record of the bulk tablets; one not there yet is said', async () => {
    const { id } = await one();
    const pdf = async () => { const r = await as('qa1', 'GET', `/api/batches/${id}/pdf`); expect(r.statusCode, r.body.slice(0, 300)).toBe(200); return r; };
    const without = await pages(await pdf()); // no view yet: the index says the batch record is not attached
    const batch = await render(pageFrame('Batch record TB260001', 'QA', [{ text: 'Stage 1', id: 's1' }, { text: 'Stage 2', id: 's2', pageBreak: 'before' }]));
    await t.owner.unsafe(`create table ${TB}.batch_record_v1 (batch_number text, made_at timestamptz default now(), contents jsonb, pdf bytea); grant select on ${TB}.batch_record_v1 to ${PACKING_APP_ROLE}`);
    await t.owner`insert into ${t.owner(`${TB}.batch_record_v1`)} (batch_number, contents, pdf) values ('TB260001', ${t.owner.json([{ title: 'Stage 1', id: 's1' }, { title: 'Stage 2', id: 's2' }])}, ${batch})`;
    const res = await pdf();
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="packing-record-TP\d{6}\.pdf"$/);
    expect(await pages(res)).toBe(without + 2);
  });

  it('TB-P11 every deviation of the batch is attached with its investigation, its CAPAs and who signed', async () => {
    const { id, batch_no: no } = await one();
    await t.owner.unsafe(`
      create table ${TB}.deviation_detail_v1 (number text, status text, title text, classification text, event_at timestamptz, raised_by text, raised_at timestamptz, investigator text, root_cause text, root_cause_category text, five_whys text, batch_disposition text, closed_by text, closed_at timestamptz);
      create table ${TB}.capa_v1 (number text, status text, description text, due_date date, deviation_number text, closed_at timestamptz);
      grant select on ${TB}.deviation_detail_v1, ${TB}.capa_v1 to ${PACKING_APP_ROLE};
      insert into ${TB}.deviation_v1 (number, status, batch, batch_norm, title) values ('DEV-2026-0090', 'closed', '${no}', '${no.toLowerCase()}', 'Label roll changed late');
      insert into ${TB}.deviation_detail_v1 values ('DEV-2026-0090', 'closed', '${'Label roll changed late '.repeat(8)}cleaned a', 'minor', '2026-11-10 05:00+00', 'OP ONE', '2026-11-10 06:00+00', 'QA ONE', 'No low-roll alarm', 'machine', 'Why 1 / Why 2', 'Batch released', 'QA ONE', '2026-11-12 06:00+00');
      insert into ${TB}.capa_v1 values ('CAPA-1', 'closed', 'Fit a low-roll alarm', '2026-11-20', 'DEV-2026-0090', '2026-11-18 06:00+00'), ('CAPA-2', 'open', 'Sent to ASSURE', null, 'DEV-2026-0090', null);`);
    const qms = t.app.links.qms;
    Object.assign(t.app.links, { qms: { ...qms, capas: async () => ({ state: 'ok', value: [{ capa_number: 'QCAPA-1', deviation_number: 'DEV-2026-0090', dev_capa_number: 'CAPA-2', title: 'Low-roll alarm on every line', status: 'in_progress', status_text: 'Being implemented', effective: null, owner_name: 'QA ONE', plan_owner_name: 'ENG ONE',
      corrective_actions: [{ action: 'none' }], preventive_actions: [{ action: 'Fit the alarm', owner: 'ENG ONE', due: '2026-12-20' }] }] }) } });
    try {
      const a = (await batchAnnexes(t.app, t.sql, (await loadBatch(t.sql, id))!)).find((x) => x.kind === 'deviation')!;
      expect(a).toMatchObject({ reference: 'DEV-2026-0090', source: 'DIVE' });
      expect(a.facts![0]![1]).toBe(`${'Label roll changed late '.repeat(8)}cleaned …`);   // cut by DIVE at 200 characters: whole words only
      expect(a.verdict).toBeUndefined();
      const [investigation, capa, signed] = a.tables.map((x) => x.rows.map((r) => r.cells));
      expect(investigation).toEqual([['Why it happened', 'Why 1\nWhy 2'], ['Root cause', 'No low-roll alarm Category: machine.'], ['Decision on the batch', 'Batch released']]);
      // CAPA-2 went to ASSURE: it is shown once, as ASSURE has it.
      expect(capa!.map((c) => c.slice(0, 2))).toEqual([['QCAPA-1', 'ASSURE'], ['CAPA-1', 'DIVE']]);
      expect(capa![0]).toEqual(['QCAPA-1', 'ASSURE', 'Low-roll alarm on every line', '—', 'Fit the alarm (ENG ONE, due 20 Dec 2026)', 'ENG ONE', '—', 'Being implemented', 'Not checked yet']);
      expect(signed!.map((c) => c.slice(0, 2))).toEqual([['Raised', 'OP ONE'], ['Closed', 'QA ONE']]);
      const p = await as('qa1', 'GET', `/api/batches/${id}/reports/${a.id}/pdf`);
      expect([p.statusCode, p.headers['content-type']]).toEqual([200, 'application/pdf']);
    } finally {
      Object.assign(t.app.links, { qms });
      await t.owner.unsafe(`delete from ${TB}.deviation_v1 where number = 'DEV-2026-0090'`);
    }
  });
});
