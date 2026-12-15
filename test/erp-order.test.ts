// Start a batch from the ERP order (pull, don't type): the ERP Connector's erp_order_v1 (a fake provider schema, read
// with the app's restricted login as on the platform, through ERP_DATABASE_URL while the link is on). Only the plant's
// own ERP's released orders of the right kind for a product with an effective master (matched by master data's
// erp_code) and a batch not started yet are offered; the batch takes the order's batch number and keeps the order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Sql } from '../server/db.js';
import { links } from '../server/links.js';
import { PACKING } from '../packing/product.js';
import { PACKING_APP_ROLE } from '../packing/migrate.js';
import { call, freshApp, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { tablet } from './engine-fixture.js';
import { packing } from './packing-fixture.js';

const item = (itemId: string, c: string, name: string) => ({ itemId, code: c, name, version: 1, active: true });
const ERP_TABLE = (s: string) => `create table ${s}.erp_order_v1 (system text, system_label text, simulated boolean, order_number text, order_kind text,
  material_code text, plant text, quantity numeric, unit text, batch_number text, planned_start date, planned_end date, status text,
  confirmed_quantity numeric, version int, read_at timestamptz default now(), data_as_of timestamptz default now())`;
type Orders = { link: string; orders: { orderNumber: string; batchNo: string; masterVersionId: number; productCode: string; batchSize: string; quantity: string; unit: string }[] };

let t: TestApp;
let provider: Sql;
let ERP = '';
let yy = '';
let mv = 0;
const cookies: Record<string, string> = {};
const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
const issue = (erpOrder?: string, masterVersionId = mv) => as('issuer', 'POST', '/api/batches', { masterVersionId, proof: proofFor('issuer'), ...(erpOrder ? { erpOrder } : {}) });
const orders = async () => (await as('issuer', 'GET', '/api/erp/orders')).json() as Orders;

beforeAll(async () => {
  t = await freshApp(async (db) => {
    ERP = `${db.schema}_erp`;
    await db.owner.unsafe(`create schema ${ERP}; ${ERP_TABLE(ERP)}; grant usage on schema ${ERP} to truebatch_app; grant select on all tables in schema ${ERP} to truebatch_app;`);
    provider = connect(TEST_DATABASE_URL, { role: 'truebatch_app', link: true });
    return links({ erp: provider }, { erp: ERP });
  });
  // The plant year's two digits, as the batch counter takes them.
  yy = (await t.owner<{ yy: string }[]>`select right(extract(year from now() at time zone 'Asia/Kolkata')::int::text, 2) as yy`)[0]!.yy;
  t.master.products_.push({ ...item('prd-1', 'PRD-001', 'Examplol 100 mg film-coated tablets'), strength: '100 mg', dosageForm: 'tablet', erpCode: '30000001' },
    { ...item('prd-2', 'PRD-002', 'Otherol 50 mg tablets'), strength: '50 mg', dosageForm: 'tablet', erpCode: '30000002' });
  for (const l of tablet().formula) t.master.materials_.push({ ...item(l.materialItemId, l.code, l.name), category: null, unit: 'kg' });
  t.master.equipment_.push({ ...item('eq-bal', 'BAL-01', 'Balance 60 kg'), kind: 'instrument', type: 'balance', room: 'DSP-01' },
    { ...item('eq-str', 'STR-01', 'Stirrer'), kind: 'equipment', type: 'stirrer', room: 'GRN-01' },
    { ...item('eq-prs', 'PRS-01', 'Tablet press'), kind: 'equipment', type: 'tablet press', room: 'CMP-01' });
  for (const [name, perms] of Object.entries({ author: ['truebatch.master.author', 'truebatch.view'], issuer: ['truebatch.batch.issue'], viewer: ['truebatch.view'] } as const)) {
    await seedUser(t.owner, name, [...perms]);
    cookies[name] = (await login(t.app, name)).cookie;
  }
  const res = await as('author', 'POST', '/api/masters', { doc: tablet() });
  expect(res.statusCode, res.body).toBe(200);
  mv = (res.json() as { id: number }).id;
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${mv}`;
  const b = (n: string) => `TB${yy}${n}`;
  await t.owner.unsafe(`insert into ${ERP}.erp_order_v1 (system, order_number, order_kind, material_code, plant, quantity, unit, batch_number, planned_start, status, version) values
    ('erp', '1000145', 'process', '30000001', 'NV01', 200000, 'EA', '${b('0045')}', '2026-12-21', 'released', 1),
    ('erp', '1000144', 'process', '30000001', 'NV01', 150000, 'EA', '${b('0044')}', '2026-12-17', 'released', 1),
    ('erp', '1000140', 'process', '30000001', 'NV01', 200000, 'EA', '${b('0040')}', '2026-12-01', 'completed', 1),
    ('erp', '1000141', 'process', '30000001', 'NV01', 200000, 'EA', '${b('0041')}', '2026-12-02', 'created', 1),
    ('erp', '1000225', 'process', '30000002', 'NV01', 150000, 'EA', '${b('0225')}', '2026-12-18', 'released', 1),
    ('erp', '1000999', 'process', '39999999', 'NV01', 1000, 'EA', '${b('0999')}', '2026-12-18', 'released', 1),
    ('erp', '2000433', 'production', '30000001', 'NV01', 20000, 'EA', 'TP${yy}0033', '2026-12-20', 'released', 1),
    ('sandbox', '1009001', 'process', '30000001', '1010', 5000, 'EA', '${b('0901')}', '2026-12-10', 'released', 1)`);
});
afterAll(async () => {
  await provider?.end();
  await t.owner.unsafe(`drop schema if exists ${ERP} cascade`);
  await t.close();
});

describe('Start a batch from the ERP order', () => {
  it('offers the plant ERP\'s released process orders of a product with an effective master (erp_code), earliest first, with the master', async () => {
    const r = await orders();
    expect(r.link).toBe('ok');
    // Not: completed or only created, another product without a master here, an unknown material, a production order
    // (packing), another system's sample row.
    expect(r.orders.map((o) => o.orderNumber)).toEqual(['1000144', '1000145']);
    expect(r.orders[0]).toMatchObject({ batchNo: `TB${yy}0044`, masterVersionId: mv, productCode: 'PRD-001', batchSize: tablet().header.batchSize, quantity: '150000', unit: 'EA' });
    expect((await as('viewer', 'GET', '/api/erp/orders')).statusCode).toBe(403);
  });

  it('issuing from an order takes its batch number and keeps the order; it is offered no more and cannot be started twice', async () => {
    const res = await issue('1000145');
    expect(res.statusCode, res.body).toBe(200);
    const { id, batchNo } = res.json() as { id: number; batchNo: string };
    expect(batchNo).toBe(`TB${yy}0045`);
    expect((await t.owner`select erp_order from batches where id = ${id}`)[0]!.erp_order).toBe('1000145');
    // In the signed issue content too, as the audit trail keeps it.
    const [a] = await t.owner<{ v: { erpOrder: string; batchNo: string } }[]>`select new_value as v from audit_log where action = 'batch.issued' and object_id = ${String(id)}`;
    expect(a!.v).toMatchObject({ erpOrder: '1000145', batchNo: `TB${yy}0045` });
    expect(((await as('viewer', 'GET', `/api/batches/${id}`)).json() as { batch: { erpOrder: string } }).batch.erpOrder).toBe('1000145');
    expect((await orders()).orders.map((o) => o.orderNumber)).toEqual(['1000144']);
    expect((await issue('1000145')).json()).toMatchObject({ error: 'erp_batch_started' });
  });

  it('the server reads the order again: unknown, not released, another kind or another product is refused', async () => {
    expect((await issue('1009001')).json()).toMatchObject({ error: 'erp_order_unknown' });   // another system's row
    expect((await issue('1000140')).json()).toMatchObject({ error: 'erp_order_not_open' });
    expect((await issue('2000433')).json()).toMatchObject({ error: 'erp_order_kind' });
    expect((await issue('1000225')).json()).toMatchObject({ error: 'erp_order_product' });
    // Master data without the product's erp_code (an older platform): no order matches it.
    t.master.products_[0]!.erpCode = null;
    try {
      expect((await orders()).orders).toEqual([]);
      expect((await issue('1000144')).json()).toMatchObject({ error: 'erp_order_product' });
    } finally { t.master.products_[0]!.erpCode = '30000001'; }
  });

  it('without an order the counter\'s next number skips a number an ERP order took', async () => {
    await t.owner`insert into batch_counters (year, last_no) values (extract(year from now() at time zone 'Asia/Kolkata')::int, 44)
      on conflict (year) do update set last_no = 44`;
    const res = await issue();
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { batchNo: string }).batchNo).toBe(`TB${yy}0046`);
  });

  it('link down: nothing offered, and an order picked before is refused in words (issue without it)', async () => {
    await t.owner.unsafe(`alter table ${ERP}.erp_order_v1 rename to erp_order_old`);
    try {
      expect(await orders()).toEqual({ link: 'down', orders: [] });
      expect((await issue('1000144')).json()).toMatchObject({ error: 'erp_off', problems: ['The ERP link is not answering: issue the batch without the ERP order.'] });
    } finally { await t.owner.unsafe(`alter table ${ERP}.erp_order_old rename to erp_order_v1`); }
  });
});

describe('Start a packing batch from the ERP order', () => {
  let p: TestApp;
  let PERP = '';
  let pprovider: Sql;
  afterAll(async () => {
    await pprovider?.end();
    await p?.owner.unsafe(`drop schema if exists ${PERP} cascade`);
    await p?.close();
  });
  it('packing offers production orders for its pack masters, never process orders; link absent: none', async () => {
    p = await freshApp(async (db) => {
      PERP = `${db.schema}_erp`;
      await db.owner.unsafe(`create schema ${PERP}; ${ERP_TABLE(PERP)}; grant usage on schema ${PERP} to ${PACKING_APP_ROLE}; grant select on all tables in schema ${PERP} to ${PACKING_APP_ROLE};
        insert into ${PERP}.erp_order_v1 (system, order_number, order_kind, material_code, quantity, unit, batch_number, planned_start, status) values
          ('erp', '2000433', 'production', '31000001', 20000, 'EA', 'TP260033', '2026-12-20', 'released'),
          ('erp', '1000145', 'process', '31000001', 200000, 'EA', 'TB260045', '2026-12-21', 'released');`);
      pprovider = connect(TEST_DATABASE_URL, { role: PACKING_APP_ROLE, link: true });
      return links({ erp: pprovider }, { erp: PERP });
    }, PACKING);
    p.master.products_.push({ ...item('pk-1', 'PK-001', 'Examplol 100 mg tablets, 10 x 10 blister'), strength: '100 mg', dosageForm: 'tablet', erpCode: '31000001' },
      { ...item('prd-1', 'PRD-001', 'Examplol 100 mg tablets'), strength: '100 mg', dosageForm: 'tablet' });
    for (const m of packing().pack!.materials) p.master.materials_.push({ ...item(m.materialItemId, m.code, m.name), category: 'packing', unit: m.unit === 'units' ? 'nos' : m.unit });
    await seedUser(p.owner, 'pauthor', ['truebatch_packing.master.author', 'truebatch_packing.view']);
    await seedUser(p.owner, 'pissuer', ['truebatch_packing.batch.issue']);
    const pa = (await login(p.app, 'pauthor')).cookie;
    const pi = (await login(p.app, 'pissuer')).cookie;
    const res = await call(p.app, pa, 'POST', '/api/masters', { doc: packing() });
    expect(res.statusCode, res.body).toBe(200);
    const id = (res.json() as { id: number }).id;
    for (const s of ['in_review', 'approved', 'effective']) await p.owner`update master_versions set state = ${s} where id = ${id}`;
    const r = (await call(p.app, pi, 'GET', '/api/erp/orders')).json() as Orders;
    expect(r.link).toBe('ok');
    expect(r.orders.map((o) => [o.orderNumber, o.batchNo, o.masterVersionId])).toEqual([['2000433', 'TP260033', id]]);
  });
  it('link absent (no ERP_DATABASE_URL): nothing offered', async () => {
    const plain = await freshApp();
    try {
      await seedUser(plain.owner, 'issuer2', ['truebatch.batch.issue']);
      const c = (await login(plain.app, 'issuer2')).cookie;
      expect((await call(plain.app, c, 'GET', '/api/erp/orders')).json()).toEqual({ link: 'absent', orders: [] });
    } finally { await plain.close(); }
  });
});
