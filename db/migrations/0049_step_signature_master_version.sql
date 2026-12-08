-- Release 1.28.42 (auditor views round 2, requests 20 and 21): two new published views of TrueBatch Tablets. Nothing
-- stored: both read the signatures, events and master versions when read. Columns only ever added at the end.
--
-- step_signature_v1: one row per e-signature on a batch step (performed, checked, not applicable, undone, a hold QA
-- released), with the signer (core employee id, login, printed name), the time, and the training the signature
-- recorded (read from Recruitment at signing, or ticked by hand while Recruitment was not reachable). For "who did and
-- who checked each step, and were they trained at that time".
--
-- master_version_v1: one row per master record version (any state) with who prepared, checked and approved it and
-- when (from the signed master events), the change control QA approved it with, when it became effective and when it
-- was retired, and the batches issued from it. master_version_id is batch_fact_v1.mbr_version_id.
--
-- Packing migrates its own copy (packing/migrations/0119), not this file.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create view step_signature_v1 with (security_barrier) as
select g.id as signature_id, b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  v.doc->'stages'->e.stage->>'name' as stage, (v.doc->'stages'->e.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), pl.place, (v.doc->'stages'->e.stage->>'name') || ' › ' || (st.step->>'key')) as step_name,
  st.step->'block'->>'id' as block, e.sub as sub_batch, e.round, e.kind as action, g.meaning,
  u.employee_id as signed_by_employee_id, u.username as signed_by_login, g.printed_name as signed_by, g.signed_at,
  e.payload->'training'->>'code' as training_code, e.payload->'training'->>'title' as training_title,
  e.payload->'training'->>'from' as training_source,
  case when e.payload->'training'->>'trainedOn' ~ '^\d{4}-\d{2}-\d{2}' then left(e.payload->'training'->>'trainedOn', 10)::date end as trained_on,
  case when e.payload->'training'->>'validUntil' ~ '^\d{4}-\d{2}-\d{2}' then left(e.payload->'training'->>'validUntil', 10)::date end as training_valid_until,
  e.payload->>'reason' as reason, now() as read_at, g.signed_at as data_as_of
from signatures g
join step_events e on g.object_type = 'step_event' and e.id = g.object_id
join batches b on b.id = e.batch_id
join master_versions v on v.id = b.master_version_id
join users u on u.id = g.user_id
cross join lateral (select v.doc->'stages'->e.stage->'steps'->e.step as step) st
left join lateral (
  select x.payload->>'where' as place from step_events x
  where x.batch_id = e.batch_id and x.stage = e.stage and x.sub = e.sub and x.step = e.step and x.round = e.round and x.kind = 'started'
  order by x.id limit 1
) pl on true;

revoke all on step_signature_v1 from public;
comment on view step_signature_v1 is 'One row per e-signature on a batch step: the step, the action (done, checked, not_applicable, undone, qa_released_hold), the signer (core employee id, login, printed name), when, and the training the signature recorded (training_source recruitment: read from Recruitment at signing; hand: ticked while Recruitment was not reachable; null: the master step names no training).';

create view master_version_v1 with (security_barrier) as
select md5('truebatch:master_version:' || v.id)::uuid as master_version_id, v.master_id, v.doc->'header'->>'productCode' as product_code,
  v.doc->'header'->>'productName' as product_name,
  case when jsonb_typeof(v.doc->'pack') = 'object' then 'PACKAGING' else 'MANUFACTURING' end as record_type,
  v.version_no as master_version, v.state as master_state, cu.full_name as created_by, v.created_at,
  ev.prepared_by, ev.prepared_at, ev.checked_by, ev.checked_at, ev.approved_by, ev.approved_at, ev.change_control,
  ev.effective_from, ev.effective_to, coalesce(ev.returned, 0) as times_returned,
  (select max(p.version_no) from master_versions p where p.master_id = v.master_id and p.version_no < v.version_no) as previous_version,
  coalesce(bi.n, 0) as batches_issued, now() as read_at, greatest(v.created_at, ev.last, bi.last) as data_as_of
from master_versions v
join users cu on cu.id = v.created_by
left join lateral (
  select (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'submitted'))[1] as prepared_by,
    max(x.at) filter (where x.kind = 'submitted') as prepared_at,
    (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'passed'))[1] as checked_by,
    max(x.at) filter (where x.kind = 'passed') as checked_at,
    (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'approved'))[1] as approved_by,
    max(x.at) filter (where x.kind = 'approved') as approved_at,
    (array_agg(x.payload->>'changeControl' order by x.id desc) filter (where x.kind = 'approved'))[1] as change_control,
    max(x.at) filter (where x.kind = 'effective') as effective_from, max(x.at) filter (where x.kind = 'retired') as effective_to,
    (count(*) filter (where x.kind = 'returned'))::int as returned, max(x.at) as last
  from master_events x left join signatures g on g.object_type = 'master_event' and g.object_id = x.id
  where x.version_id = v.id
) ev on true
left join lateral (select count(*)::int as n, max(b.issued_at) as last from batches b where b.master_version_id = v.id) bi on true;

revoke all on master_version_v1 from public;
comment on view master_version_v1 is 'One row per master record version: product, record type, version, state, who prepared, checked and approved it and when (signed master events; the last of each when it went round more than once), the change control of the approval, effective from (made effective) and to (retired), the previous version of the same master and the batches issued from it.';

reset search_path;
