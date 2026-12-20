# TrueBatch Tablets: design decisions

Owner decisions of 15 November 2026. Built the Logbook way (the platform Logbook is the model for structure, patterns
and size), not the Batchwright way.

## Product
- **One product per dosage form.** TrueBatch Tablets covers manufacturing, from dispensing to QA release of bulk
  tablets. Packing is a separate product, "TrueBatch Tablets Packing", in this repository on the same engine
  (`docs/packing-design.md`).

## Platform
- Runs on the Medhanta platform. Core provides people, sign-in, permissions, e-signature re-authentication and master
  data. Normal platform sign-in (OIDC through core, one person per browser).
- Optional links: MMS (lots, status, assay, LOD), Logbook (equipment and room status), Deviations, QMS (change
  control numbers). Every link has a hand-entry fallback with a second-person check.
- Sessions as the Logbook's: 15 minutes idle (background polls never count); a tap or a key on the screen counts as
  use (at most one renewal a minute); the session ends with core's sign-on (8 hours).

## Links
Owner decisions of 15 November 2026. Built as the Logbook's link clients: one client (`server/links.ts`) reads each
provider's report views live through `<PROVIDER>_DATABASE_URL`, which the platform writes only while the link is on;
nothing is copied or cached. A read is **absent** (no URL: not licensed or switched off), **down** (refused or not
answering) or **ok**.
- **Ok: pull only.** The value comes from the provider, as read, and is kept with the record (PL-07); it cannot be
  typed over.
- **Absent or down: by hand.** The value is typed from the label or certificate, the step needs a second-person check,
  the value is stored with source `hand` (and whether the link was absent or down), and QA's review lists it.
- **Deviations** (`deviation_v1`): a note's reference must exist; while the link answers its status is Deviations'
  (closed, rejected or cancelled there counts as closed; *cancelled* is Deviations' "Cancelled by QA: not a
  deviation", shown as "cancelled: not a deviation", owner 20 Nov 2026) and QA cannot close it by hand. By hand: a QA person other than the one
  who typed the number closes it. The number flows back (owner, 17 November 2026): a note written without a number
  that Deviations filed a deviation from (`deviation_v1.source_ref` = the note's `deviation_note_v1.source_ref`) is
  that deviation, read live while the link answers: its number and status are shown on the step, the batch screen,
  QA's review and the PDF, and it blocks release until closed there. A number typed while the link was off says
  "typed by hand".
- **A note without a number is decided here** (owner decision 20 Nov 2026; replaces Deviations filing every such note
  on its own, Deviations D-51, D-53 to D-55, D-59). A deviation note written without a number is an *exception* of
  the batch record. A person holding `truebatch.exception.decide` (Packing: `truebatch_packing.exception.decide`;
  granted per employee in the platform's permission register, no role gives it) chooses once: **Close here**, with a
  reason and an e-signature (meaning *Exception closed here*; batch event `exception_closed`), or **Send to
  Deviations** (batch event `exception_sent`, no signature; offered only while the Deviations link is not absent).
  `deviation_note_v1` has two new last columns (0025; Packing 0113): `decision` (`open`, `closed`, `sent`; null for a
  note written with a number) and `sent_at`; the Deviations system files only notes with `sent_at`, keyed by
  `source_ref` as before, and the number then flows back as above. QA's release and rejection wait until every such
  note is closed here or sent and filed in Deviations; closed-here notes show with who, when and why on the step, the
  batch screen, QA's review and the PDF. Production approval does not wait for the decision.
- **For the GMP auditor** (audit views round 2, 5 Dec 2026; `0047`, Packing `0116`; new last columns only, nothing
  stored): `deviation_note_v1` adds `decision_reason` (the reason typed with closing here or sending; an older send may
  have none), `decided_at` and `decided_by` (closed here: the name printed on the e-signature; sent: the person's name,
  sending is not signed), null while open and for a note with a number; `equipment_use_v1` adds `equipment_master_id`,
  the master-data id the machine or room was pulled with, so readers need not match codes across products.
- **QMS** (`change_v1`, planned): the change control at approval must exist and be QA-approved, in a step of
  `CHANGE_STEPS`, and its products must name the master's product (code or name, without case); one that names no
  product is taken with a warning to QA. By hand: another person makes the version effective.
- **Logbook** (`equipment_status_v1`, planned): a machine or room must be fit for use and not in use by another batch,
  and not kept for another product: after an antibiotic the Logbook names in `only_product` (its last column, read
  null-safely through `to_jsonb`, so a view without it means any product) the one product that may follow until a
  product-changeover cleaning is verified there; any other product is refused in plain words, the same product goes on
  (owner, 17 Nov 2026). The product compared is the one the batch publishes (`batch_fact_v1` / `packing_batch_v1`
  `product_code`, the master's header);
  the Logbook's reasons are shown word for word (each without its own closing stop inside our sentence); a status
  older than 5 minutes counts as down. While the link answers, the machine and room pickers offer only what the
  Logbook has and name the ones left out (`shared/engine/picks.ts`, `inLogbook`); absent or down, every one is offered. Line clearance takes
  clean, cleaned on and cleaned by from it; the previous product and batch is offered from this product's own batches
  that named the room or line before (one tap; typed only when another product used it since). An empty picker says
  why: where the machines of its type stand, or that master data has none (owner, 17 Nov 2026). By hand: the status-label questions, each answered yes.
- **MMS** (`lot_v1`, `lot_test_v1`, planned, with numbers): the lot must exist, be the line's material, released, in
  date and not past retest; assay, water, LOD and content come as numbers in %, the assay on the master's basis. By
  hand: the lot label's status and date, the certificate values and their report number. A quantity taken from a lot
  pulled from MMS (a net weight, a packing material issued) may not be more than MMS shows available (owner, 16 Nov
  2026): MMS's balance of the lot (`lot_v1.stock`, in `lot_v1.unit`, MMS D-61) less what this product already used from it as
  its `material_use_v1` gives it (`shared/engine/stock.ts`), checked when it is recorded or corrected and when the
  step is signed done. An MMS whose `lot_v1` has no stock yet, or a lot typed by hand, is not compared. A top-up issue
  (P-17, round 14: a packing material issue or a device assembly's component the step's lot cannot cover): the step
  records `values.lots`, each lot with its part of the quantity issued; the step's lot gives all it has left, the
  lots it tops up from (released lots of the material MMS offers, picked on the screen first expiry first, read from
  MMS, never typed) the rest; each lot is checked as any lot and `material_use_v1` gives a row per lot (what went back
  comes off the last lot first). MMS down: one lot only. What the other
  TrueBatch products used of the same lot (bug fix, 18 Nov 2026: a leaflet lot issued by two packing products went
  below 0 in MMS): `lot_v1.stock_after_use` (MMS D-70, platform 1.20.0), the lot's stock after the use by every
  TrueBatch product linked to MMS, this one included, read through `to_jsonb` like `stock` (null on an older view or
  while MMS has not read every product lately). When it is there, what is available is the lower of it (plus the
  step's own earlier quantity, so a correction is not counted twice) and the figure above; the message then says
  "after use in all TrueBatch products". MMS works it out from its own read of the products, about every minute, so
  two products issuing from the same lot within that minute can both pass (accepted: it is a check, not a lock);
  once MMS has read the first issue, the next one is refused. This product's own uses count at once (the figure
  above). Without `stock_after_use`: this product's own use only, as before.
- **Dispensing in MMS** (owner, 29 Nov 2026: "against the BOM generated by batch record dispensing happens here [in
  MMS] ... connected to balance"; pull, don't type: the weight is entered once, in MMS). TrueBatch publishes
  `report.batch_requirement_v1` (`db/migrations/0039`), one row per weighing step instance (weigh and lubricant steps; a
  sub-batch has its own), keyed by `batch_number` and `line_key` (the formula line's key, `:<portion>` for a split line,
  `@<stage>.<sub>.<step>` where it is not unique: `shared/engine/dispense.ts` lineKeys): `product_code`,
  `product_master_id`, `batch_status` (as `batch_fact_v1.status`), `step_key` (as `lab_request_v1`), `step_name`,
  `material_code`, `material_master_id`, `role`, `target_quantity` and `unit` (the engine's own target: the formula
  line's quantity adjusted as the line says, a lubricant re-scaled to the actual granules; null while it cannot be
  worked out: a target of the lot before the lot is recorded here, a lubricant before the granule weight, a filler before
  the lines it compensates, a step not applicable), `tolerance_pct` (the step's ± %), `target_lot_number` (set when the
  target was worked out with that lot's certificate values: it holds only for that lot), `dispensed` (the step is signed
  done since it was last undone), `read_at`, `data_as_of`, `target_reason` (0040), `undone_at` and `undo_reason` (0041,
  fix 30 Nov 2026: when the step was last undone, "Undo: weigh another lot", and the reason signed; every MMS weighing of
  the line made before `undone_at` is void: TrueBatch never takes it, MMS gives its material back to its lot and the
  line is weighed again). `nominal_quantity` (0045, after `dispensing_rooms` 0044; loop round 3, 1 Dec 2026): while the target is not known, the line's formula quantity for the batch before its lot's adjustment, in `unit`; MMS proposes a lot picked ahead only when it covers at least that. Dispensing ahead (1 Dec 2026): MMS publishes the lot it picked for a line before the batch
  record has one (`report.dispense_lot_pick_v1`: `pick_id`, `batch_number`, `line_key`, the material, `lot_number`,
  `picked_by`, `picked_at`, `product`, `pick_reason`, `change_reason`), read through the MMS link (this product's rows,
  the batch number without case). For a weighing step whose target depends on its lot, not signed and with no lot yet,
  the server records the standing pick (the latest of the line) in the batch record: one insert-only `value` event
  without a person (`mmsPick` in its payload, `db/migrations/0042`), the lot read from MMS with its certificate values
  as any lot is, shown "Lot … picked in MMS by … at …"; the target is then worked out for it and published with
  `target_lot_number`. A new `pick_id` of the line (a changed pick, which MMS allows only while the line has no
  weighing) replaces a lot recorded from an earlier pick. While a pick stands, another lot recorded here is refused
  (MMS's pick rules: change the pick in MMS); after an undo the standing pick is taken again. A pick that cannot be used
  (not released, expired, another material) is not recorded; why is the line's `target_reason`. The target is worked out in the app and kept in the
  insert-only `batch_requirement` (the latest row of a line counts) when it changes: at issue, after every action on
  the batch and once a minute for every unfinished batch (`server/dispense.ts`, the job of `server/late.ts`). Tablets
  only (packing does not migrate it). MMS publishes each weighing (`report.dispense_v1`: lot, container, gross, tare,
  net in kg or g, balance, how it was entered, its tolerance result and QA's decision, who weighed and verified it,
  status dispensed or cancelled; appended `simulated` and `product`), read through the MMS link: only this product's
  rows (`product` = the manifest's product name, `truebatch`), and of those only the weighings that count: dispensed,
  not cancelled, not refused by QA in MMS (`typed_qa_refused`, `outside_qa_refused`: their stock went back), and not
  weighed before the step was last undone. A
  weighing on a simulated balance is refused outside a demo installation; in a demo (`TRUEBATCH_DEMO=1`) it is taken
  and the record says "SIMULATED BALANCE, demo". While TrueBatch may read it, a weighing step takes the
  lot, the balance and the gross and tare weights from there ("Take from MMS"): the sums of the line's dispensed
  weighings, each converted exactly to the step's kg, never typed (typing them is refused). The lot is then read from MMS
  as if picked (released, in date, its certificate values); the balance from master data and the Logbook as if picked,
  its range for the largest weighing made on it; every balance MMS used must be one the step may use. Refused in words:
  no weighing yet, another material, two lots (one weighing step is one lot, as `material_use_v1` publishes it), not
  the lot the step's target was worked out for, gross − tare not the net. The step's own checks are unchanged (net
  within ± tolerance; out of limits it needs a deviation note); a weighing MMS took outside tolerance or typed keeps QA's
  decision there in the record ("outside tolerance, approved by QA (…): reason"). The step is signed only while MMS
  still has the weighings taken (none added or cancelled since). `material_use_v1` counts the weighing once, as before.
  MMS not linked, or publishing no `dispense_v1` TrueBatch may read: typed exactly as before. MMS down: typed from the
  balance print, marked typed by hand (a second person checks, QA's review lists them).
- **Recruitment** (`training_v1`, owner 17 Nov 2026: only trained people sign): one row per person and skill
  (`person_login`, `skill_code`, `skill_title`, `trained_on`, `valid_until`, `qualified`, already false when expired),
  read through `RECRUITMENT_DATABASE_URL`. A master step may name the training it needs (`step.training`: the skill's
  code and title, picked in the designer's Signatures section from the skills `training_v1` lists; typed only while
  the link is off or down; none by default, so existing masters do not change). The plain view says "Done by a
  person trained in SOP-… (Recruitment)". When a person signs such a step as performed or checked, the server reads
  their row by their login and the skill now (`shared/engine/training.ts`, `trainingCheck`): qualified, the signing
  event records `training` (code, title, trained on, valid until, as read) and the signed content includes it; not
  qualified, expired or missing, the signature is refused in plain words ("<name> has no valid training in <skill>
  (Recruitment): ask QA, or another trained person signs."). Link off or down: the sign dialog asks the signer to
  tick "I am trained in <skill>", and the signature records `training` from `hand` ("training typed by hand
  (Recruitment not reachable)"), shown on the step, listed in QA's release review and in the PDF (TB-23). A step
  marked not applicable, a QA hold release and the batch-level signatures do not read training.
- **LIMS** (`coa_v1`, `result_v1`, readers round 2, 19 Nov 2026): QC's certificate of analysis (CoA) and its results,
  read through `LIMS_DATABASE_URL` (`shared/engine/lims.ts`, `server/pull.ts`). While the link answers they are
  PICKED, never typed: (1) a QC result field of a step (`qc` on a number field; round 44: no Tablets block has one now,
  the uniformity-by-weight assay is in-process, below; the rule stays for the editions that use it) takes
  the `reported` figure of a result of this batch's approved CoA in the field's unit, and keeps "LIMS CoA … as
  reported" as its source; (2) QC approval of the batch (or packing batch) takes the CoA number of this batch's
  approved CoA, kept in the approval's payload (`source`) and signed with it; (3) the "QC report or certificate number"
  of a lot typed by hand (MMS off or down) is an approved CoA of that lot and the step's material. Fixed rules
  (`coaRefusal`): only an APPROVED CoA (not one LIMS also rejected), of this batch number (product sample, the batch's
  product code) or this lot number (material sample, the line's material), of a release sample (a lot: release or
  retest); a stability or investigation sample, another batch, lot, product or material is never offered and refused
  with its reason. Absent or down: typed by hand as before, marked "typed by hand: LIMS …" (a step value then needs a
  second-person check and is listed for QA). Not from LIMS: the certificate values of a lot (MMS gives them with the
  lot).
- **LIMS in-process tests** (round 42, owner 19 Nov 2026: in-process lab tests are picked, not typed). A block field
  with `qc: 'in_process'` is an in-process test done in the QC lab on a sample of THIS step (`qc: true` stays the
  release CoA's result, unchanged). When such a step starts, it opens a lab request: the "started" event keeps the
  stage and step in words and the tests (`labRequestOf`; insert-only like every event, so the batches table stays
  insert-only), published as `report.lab_request_v1` (`db/migrations/0019`, columns: `request_id` '<batch number>/<step
  key>' (stage.sub-batch.step.round, so a repeated round or sub-batch has its own), `batch_no`, `product_code`,
  `stage_title`, `step_key`, `step_title`, `tests` ([{name, label, unit, individual: n or null}]), `requested_at`,
  `status` (open, done or cancelled: round 43 below), `read_at`, `data_as_of`). LIMS reads it from every TrueBatch edition as its
  own link, so packing migrates the same file and publishes the same view (empty: no packing block has such a test).
  LIMS publishes its in-process reports in `coa_v1`/`result_v1` with purpose `in_process`, the report number (IPR…) in
  `coa_number`, the `request_id`, and in `result_v1` the `individual_values` (in order) and `figure` (what `reported`
  is: mean, AV or result), all read through to_jsonb (a LIMS without them gives none). Fixed rules (`coaRefusal` with
  the request, `inProcessFit`): only an APPROVED in-process report whose request is this step's (another step, another
  batch or product, a release or other sample, an unapproved report are refused with their reason); the field's unit
  (`sameUnit`); a single number takes the reported figure (a `figure` of mean or AV is refused); a list takes LIMS's
  individual values in LIMS's order, exactly the block's count, never padded or cut (a count that differs is refused
  in words); its `figure` must be the field's (`figure: 'mean'` or `'AV'`), and TrueBatch works the figure out again
  from the same values (the mean, or the T14 acceptance value with the step's coating) and refuses, naming both
  numbers, when it does not agree rounded as LIMS wrote it. Content uniformity is staged: LIMS keeps one result with 10
  values after L1 and 30 after L2 (L1's 10 first). The 10 results pick 10 values (or all 30: L1 and L2 at once); the
  step's own C6 says "test 20 more" when L1 does not pass, and only then the screen asks for the 20 more, which pick
  values 11 to 30 of the 30-value result (refused when its first 10 differ from those recorded) or a 20-value result.
  The block's calculations (mean, RSD, each location; AV, L1 and L2) then run on the picked values exactly as on typed
  ones. Each picked field keeps "LIMS in-process report IPR…: test (request …), n values, mean/AV … as reported,
  analysis …" as its source; the step, QA's review and the PDF show it ("from LIMS …"). While LIMS answers typing is
  refused; the step screen offers the results that fit, says why the others do not, and shows "Waiting for LIMS:
  request <id> (sample not yet approved)" while none is there. Absent or down: typed by hand as before (a second person
  checks it, QA's review lists it). Marked in Tablets: blend uniformity (the 10 location results, figure mean) and
  content uniformity (the 10 and the 20 more, figure AV), the tests the QC lab does on the step's sample. Not marked
  (shop-floor IPC, done at the press or in the IPQC room on the floor): weights, hardness, thickness, friability,
  disintegration, LOD (moisture balance), density and flow, sieve analysis. Round 44 (found by Capsules on the demo):
  the uniformity-by-weight assay is in-process too (`qc: 'in_process'`, a single number: LIMS's figure 'result'), no
  longer the batch's release CoA: the step comes mid-production (after compression), so the operator must not wait for
  full release testing. Its lab request asks QC for the assay of a composite sample of the units (USP <905> weight
  variation); T14 works out the acceptance value from it and the weights. A uniformity-by-weight step started before
  has no lab request for it: its assay is typed (the round 43 rule below, "started before LIMS in-process requests").
- **LIMS in-process tests: rounds and older steps** (round 43). A step with rounds (repeat-until) also takes an
  in-process report of an EARLIER round of the same step (`requestFits`: same batch and stage.sub-batch.step, round up to
  this one; never a later round's, another step's or batch's): a sample of round 1 is often approved while round 2
  runs. One result fills one round: a result another round of the step picked is not offered and refused ("… was used
  in another round of this step: one result fills one round."). The source keeps the result (`ref`) and the request it
  was sampled for (`request`), and says when: "(request …, sampled in round 1 at <time>)", or for a step without rounds
  "(request …, requested <time>)". `lab_request_v1` is replaced in place (`db/migrations/0020`, same name and columns):
  `status` done once a round of the step picked a result of the request, or this round's test was typed by hand;
  cancelled when the round is set not applicable, the step's rounds ended without picking it (the "done" event of the
  round that ends them, `endsTheRounds`: no rounds, the stop check passed or the last round, has `labClosed`), or the
  batch is rejected, terminated or approved by production; open until then. A field whose unit is not set opens no
  test (`labTests`; Tablets' in-process fields have a fixed unit, so this changes nothing here). A step started before
  round 42 has no lab request (its "started" event has none), so no pick could ever come: its in-process fields are
  typed by hand while LIMS answers too, marked "typed by hand: started before LIMS in-process requests" (source state
  `no_request`), checked by a second person and listed in QA's review, as when LIMS is down; a pick is refused.
- **LIMS in-process tests: the field a result answers** (round 44). LIMS's in-process specification names, per test, the
  TrueBatch field it answers (a test of the lab request, `tests[].name`), published at the end of `result_v1` as
  `ipc_field` (read through to_jsonb: an older LIMS gives null). A result that names a field fills only that field
  (`answersField`, `fieldRefusal`): in a step with several fields in one unit a result of one test is never picked into
  another; the step screen offers each field only its own results, and the server refuses another field's ("<test> of
  report <IPR…> answers <field>, not <this field>."). Content uniformity is one test in LIMS: a result holding the
  values of both stages (30) fills either stage, whichever of the two it names. A result that names no field (an older
  LIMS) is matched by its unit as before. The same rule holds for a release CoA's result (`qc: true`) once LIMS names
  a field on it; today it does not, so those are matched by unit.
- **LIMS in-process tests: codes unique within the product** (round 45, agreed with LIMS: its in-process
  specification is per product). Each test of `lab_request_v1.tests` has a `code`, unique within the master
  (`ipcCodes`): '<block id>.<field name>' ('blend-uniformity.results', 'uniformity-by-weight.assay'), with '@<n>' when the
  block is in the master more than once (n: its occurrence, stages and steps in order: 'blend-uniformity.results@2'); a
  sub-batch or a round of the step has the same code (the request id tells them apart). The master check shows an info
  line (ℹ️, not blocking) on each step of such a block: "LIMS specification must map each occurrence". Content
  uniformity is ONE test: code 'content-uniformity', name 'results' (L1's field), `individual` 30, `stages` [10, 20];
  picking is unchanged (a 30-value result fills both stages, a 10-value result L1). LIMS names the code back at the end
  of `result_v1` as `ipc_code` (read through to_jsonb): a result with it fills only the field of that code in this
  step (`answersField`; both stages of content uniformity have its one code), refused otherwise ("<test> of report
  <IPR…> answers in-process test <code>, not <field>."); without it the round 44 rule holds (`ipc_field`, else the
  unit). `lab_request_v1` is replaced in place (`db/migrations/0021`, same name and columns): every test has `code`,
  null for a request opened before round 45 (LIMS matches those by name).
- **Published** (`db/migrations/0006_report_views.sql`): `batch_fact_v1` and `equipment_use_v1` with Batchwright's
  names and columns, so the Logbook and Deviations read TrueBatch as they read Batchwright, and `deviation_note_v1`
  for Deviations to file notes later. `batch_fact_v1` has one more column at its end (`0007`): `manufactured_on`, the
  date of manufacture, the plant-time date the batch's first processing step started (null before), which TrueBatch
  Tablets Packing reads; readers of Batchwright's columns select them by name and are not affected. `0008` adds
  `product_name` and `master_version` at the end (family_code is the master version's number); `0015` adds the
  output counts for OEE and packing: `good_quantity` (the good tablets of the tablet reconciliation, whole),
  `good_unit` ('tablets') and `yield_percent`, null until that step is done; `0017` adds `released_at` (the time of
  QA's release event) and `released_by` (the name printed on its e-signature), null until released, as packing; `0046`
  adds `status_text`, the batch's status in TrueBatch's own words ('manufacturing complete' once every stage has closed,
  which `status` IN_PRODUCTION does not tell apart), for QLIMS to show; it publishes
  `material_use_v1`: per signed weighing step its lot, material and net quantity (status dispensed, or corrected with
  the corrected quantity); MMS reduces the lot's stock by reading it (owner decision), nothing is sent. `0011`: a
  machine or room is in use by its **batch**, not its step or stage (cleaning is due between batches, not between the
  stages of one batch): `equipment_use_v1` has one row per batch and machine or room (sub-batches included), from the
  first start of a step of the batch that names it until every stage of the batch that names it, or whose rooms allow
  its room (by code or area), has closed (the batch event `stage_closed`, recorded once by the action that closes it,
  `0010`), or the production approval or rejection if earlier. So the binder preparation and the granulation in RM-104
  are one use, not dirty between them, and the Logbook marks it dirty after the last; another batch is another use. A
  picked machine or room keeps its room's area for this. A weighing instrument (a balance, by the type rule of
  `shared/engine/picks.ts`) is never a use: shared by the batches weighing on it, it is neither in use by a batch nor
  dirty between weighings; the record keeps which balance was used and the Logbook checks its calibration as before. Both views add `step_name` at the end ("Granulation › Granulate to
  an end point", kept with the step's start); `step` stays the keys. `0013` (17 Nov 2026): the use's `step` and
  `step_name` are the step that names it **last** (the latest started), so the Logbook's "last used by … (stage ›
  step)" names where it was last used. `0014`: a machine or room named only in line clearance steps (a room, the
  packing line) was used by the stage, so its `step_name` is the stage's name ("Blending"); a machine operated in a
  process step keeps that step. `0016` (whole-suite run, S17): a use starts when the machine or room was first
  recorded on a step, not at that step's start, so a room refused until its changeover cleaning was done does not
  overlap that cleaning in the Logbook. `material_use_v1` gives the quantity in the
  material's unit in master data, read when the step is signed done (g and mg exactly in kg for a kg material).
- **Signatures and master versions for the auditor** (release 1.28.42, `db/migrations/0049`): `step_signature_v1`, one
  row per e-signature on a batch step (signer's core employee id, login and printed name, time, and the training the
  signature recorded: from Recruitment or ticked by hand); `master_version_v1`, one row per master version with who
  prepared, checked and approved it, the change control, effective from / to and the batches issued from it.
- **Release certification for the auditor** (release 1.28.44, `db/migrations/0050`): `batch_certification_v1`, one row
  per batch once production has approved its record or it is decided: production's approval (review), QC's approval with
  its report number (LIMS or typed), QA's decision (released, rejected, terminated, abandoned) with each signer's core
  employee id, login, printed name and time, the permission the app checks for the decision, its reason, and the deviation
  notes closed and exceptions decided here on the way. Release itself refuses an open deviation, an undecided exception
  or a yield out of limits, so these are never open on a released row.
- **Readings for CPV** (round 46, `db/migrations/0023`): `reading_v1`, one row per recorded number of a step signed
  done, as the record holds it now (a correction replaces it, `corrected` says so): `reading_id` ('<batch number>/<stage.
  sub-batch.step.round>/<field>/<reading_no>'), `batch_number`, `product_code`, `stage` (name), `step` (keys, as
  `material_use_v1`), `step_name`, `sub_batch`, `round`, `block`, `parameter` (the field's label; a "check a value"
  step: what it checks), `field`, `reading_no` (a list of readings: one row each, in order), `value` (numeric), `unit`,
  `low_limit`, `high_limit` (numeric), `limit_unit` (may differ from `unit`: the reader converts), `limit_of` ('each':
  a C1 on the value; 'mean': a T7 on the list, the limit is the mean's), `recorded_at`, `corrected`, `read_at`,
  `data_as_of`. The limits are the master step's written limit setting the block checks the field against, or a fixed
  limit the block writes (no damaged punch, no device failing its function test); none for an earlier step's result.
  Every number field of the blocks a tablet master may use feeds it (`shared/engine/readings.ts`; the list is kept in
  the database as `reading_parameters`, not published; a test compares the two, so a new number field needs a
  migration). Tablets only (packing does not migrate it). Read by Operations (CPV).
- **Roller compaction and device assembly** (round 46). Roller compaction (`roller-compact`, dry granulation) is a
  periodic block as compression: each round the compactor's set points (roll force in the unit the compactor shows,
  kN/cm, kN or bar; roll gap; roll speed; feed screw speed; mill speed optional), the ribbon (3 thicknesses, their mean;
  density), the fines of the milled granules and the mill screen (as shown, intact), against the master's limits; the
  rounds stop when compaction is finished; the stage's yield is its stage-yield step. Device assembly
  (`device-assembly`, any edition: autoinjector, safety syringe, inhaler) is a yield step: one component from a lot
  (MMS, or the label by hand), the assembly line, the units fed and the devices out; a function test (at least the
  master's number tested, none failing, each works and is complete, the activation force when limits are set); an AQL
  inspection of the good devices (ISO 2859-1, critical, major, minor); yield, accountability of the units fed and of
  the component (one per device). The component used (issued − returned, its `net`) is published in `material_use_v1`
  as a weighing's net (`0022`), so MMS takes it off the lot; the step is checked against MMS's stock as any issue.
- **QA terminates a batch** (owner, 16 Nov 2026): a batch still in production (before production approval) that
  cannot be finished is terminated by QA (`qa.release`) from the batch screen or the "To review" list, with a reason
  and an e-signature meaning "rejected". It is a rejection (batch event `rejected` with `terminated`), so the status is
  rejected (`batch_fact_v1`: REJECTED), the record is kept and takes no more actions, and `equipment_use_v1` ends every
  open use of the batch then (machines and rooms dirty, no longer in use). Screens, review and PDF say "Terminated by
  … at …: reason", followed by what went back to stores.
  **Material of a terminated batch** (owner, 16 Nov 2026, both products): when the batch has used material (signed
  weighings, packing material issued), the "Terminate batch" window also asks, for each lot it used, how much went
  back to stores unused; the rest counts as used (destroyed or in the batch). Refused unless every lot is answered,
  from 0 up to what the batch counts as used of the lot (as published), and only for lots it used. The answers are
  kept in the terminate event, `payload.returns` [{lot, material, value, unit}], in the unit `material_use_v1`
  publishes for the lot, and signed with it. `material_use_v1` (`db/migrations/0012`; packing `0105`) takes them off:
  same columns and rows, `quantity` is now the quantity as before less what was returned of the same lot and unit,
  taken off the batch's uses of that lot from its last step back (stage, sub-batch, step, round), never below 0;
  `data_as_of` is then the later of the step's last event and the termination. So MMS shows the returned material
  available again with no change there. The app counts the same when it compares a lot with MMS's stock
  (`shared/engine/stock.ts`: materialUses, issuedLots, returnProblems). A batch that used no material is asked nothing.
- **Where machines are**: a stage that works machines or names a room chooses the rooms it may run in (master check,
  TB-11); the floor is offered the machines of the field's type standing in those rooms. A balance is offered where
  the weighing is done: in one of the master's **dispensing rooms** (header, picked from master data's rooms; a new
  tablet master starts with none, as a segregated block's booth may also be in a "Dispensing" area (17 Nov 2026 run);
  the rooms where a weighing balance stands are listed first; a master that weighs and names none is ⛔),
  or in a room the stage allows, never in a QC or laboratory area (`shared/engine/picks.ts`, the same rule on the
  server and the screen). Not every area called dispensing: a liquids block's "Liquid dispensing" balance is not
  offered to a tablet weighing. A version approved before the setting reads the rooms of the Dispensing area.
  The designer lists first the areas and rooms where the stage's machines stand (by type, from master data), and the
  master check warns (⚠️, TB-11) when no machine of a step's type stands in the rooms its stage allows, naming where
  the machines of that type stand: the floor's picker would be empty (17 Nov 2026 run: the disintegration tester in
  the QC lab). A warning, not ⛔: master data changes without a new master version, and the floor checks it again.
- **Pick lists from master data** (17 Nov 2026 run): the product pick lists offer the products whose dosage form
  names the product's dosage form (tablets; `web/src/product.ts`), not injections or capsules. Master data does not
  say whether a product is a bulk or a pack, so a pack product is still offered. Rooms read "code · name (area)".
- **What the master check reports**: everything the plain view would show as not set (a required setting, a hold
  time, a stage's responsible role, the stop check of a repeat-until step); an optional setting left empty is left out
  of the plain view's sentences, as the engine leaves it out. A temperature recorded with its optional limits left
  empty is a warning (the disintegration medium, an inlet or forming temperature). A stage's yield on an earlier
  stage's output is ⛔ when the stage adds formula materials (blending with extragranular materials and the
  lubricant: the yield would read above 100 %); the skeletons take blending's yield on the theoretical core batch
  weight. The messages carry no internal codes (rules, templates, failure cases).
- **The changes view shows every change** (round 38, 18 Nov 2026): the review's changes from the previous version
  compare the plain view's lines, so every field of a master has a line (alert limits, a salt form's charge, a stage's
  name, the master data item of the product and of each material, shown only in the changes view). A guard test
  (`test/describe-guard.test.ts`) changes each field of the schema in turn and expects a changed line, so a field added
  later fails until it has one. Safety net: when the versions differ but no line changed, the view says "Changed (not
  described)" with the changed fields' paths, never "No changes".

## Rules and where they are enforced
- 22 TrueBatch GMP rules (EU GMP Part I and Annex 11, 21 CFR 211 and Part 11, Revised Schedule M), listed in
  `rules.md`. Each is checked **once, in the app**.
- The database only protects records: an insert-only audit trail, locked signed records, and only the app may write.

## Engine
- About 40 calculation and check templates, each a small pure function. No formula language.
- Step blocks are **data**: a description of their fields, templates, signatures and limits. One engine runs all blocks.
  The library holds the standard tablet steps, from sifting to the reconciliation of tablets (`shared/blocks/`). A text
  setting may have a fixed list the author picks from.
- A fixed, short list of units. Counts are whole (owner, 17 Nov 2026): tablets counted by weight are rounded to the
  whole tablet, packs from tablets to whole packs (down); a count is named as people count it (tablets, packs, nos).
- A result is shown by its figure and its limit in a few words, with one verdict (the screen's chip, the PDF's
  verdict line); its worked line stays with it ("How it was worked out"; in the PDF under the figure)
  (`shared/engine/plain.ts`, owner 17 Nov 2026). Times are shown to the minute.
- A master version is stored as one JSON document.
- The designer is forms and ordered lists.
- Server timers as the Logbook does them. In a demo installation only (`TRUEBATCH_DEMO=1`, set by the platform for the
  demo customer alone) a person with the demo permission may end a running wait at once; the skip is an insert-only
  step event the timers count as the wait satisfied (owner, 15 November 2026; README "Demo installations"). A mixing
  time (T13 from a start timer to an end timer) is such a wait too: once skipped, its lower limit counts as met, the
  recorded duration and the upper limit are kept, and the result says "DEMO: wait skipped" (16 November 2026).
- The second-person checker signs on their own device.
- Version 1: weights are typed (no balance connection). Since 29 Nov 2026 a plant whose MMS dispenses on its balances
  takes them from MMS ("Dispensing in MMS", Links).
- PDF output as the Logbook does its exports.

## Calculation checks
Owner decision of 15 November 2026. The master check also runs calculation checks: error-proofing of the
calculations while a master is built. They are **not GMP rules** and are not among the 22. A **refusal** (⛔) is a
clear maths error: a calculation the templates library refuses (water or solvent counted twice, a salt factor up to
the weighed form with a potency stated as parent or element, molecules per salt unit ignored, a negative filler or
solvent, IU or CFU turned into a mass, weight variation on coated tablets other than film-coated, a property that does
not mix by mass), or the master's own numbers disagreeing (a batch quantity against per tablet × batch size, one
material twice with two quantities, the coating lines against coated − core, the API per tablet against the label
claim for each strength, mEq without the ion charge, an in-process result without its type, a liquid made in excess
without the amount to apply per charge); it shows on its item and must be fixed. A **warning** (⚠️) is an "it depends"
question only the author can answer (label basis per market and strength, herbal line, ratio basis, double
adjustment, a written salt factor, a weight that does not fit the tooling, a weight target without its stage, a
solvent-wet API, a removed processing aid, a one-sided particle-size limit, a moved order-critical step): the author
picks an answer, with a reason where asked, and the answer is kept in the master document and shown to the checker
and QA. An unanswered warning blocks "Send for review" like a refusal. The list, with the formulation each comes from
(1,000-formulation test, waves 1-5), is in `shared/templates/README.md`.

## Testing
- Tests per rule and per template, and a few browser journeys.
- No Batchwright machinery: no control register, mutation testing, golden batches, API contract package, CLI, sandbox,
  continuity or markets.
## Controls at the line and attached reports (client review, 19 Dec 2026)

- *Line clearance* (`line-clearance` version 2) is a checklist of 12 points. The room's status, its last cleaning and who
  accepted it come from the Logbook (`equipment_status_v1`, `entry_v1`); the room's temperature, humidity and pressure
  difference come from its air handling unit's hourly readings in the Historian (`tag_hourly_v1`), when the master names
  the unit. Pulled facts are never typed while the link answers.
- *Codes at the line* (`shared/engine/scan.ts`, `server/scan.ts`): the batch label and area codes are printed from the
  batch (`/api/batches/:id/labels/pdf`), the container codes by MMS on its dispensed label. `batch-at-line` and
  `material-at-line` refuse another batch, product, area, material, lot or container, and want every dispensed container.
- *Critical parameters*: a field or calculation marked `cpp` is shown as CPP on screen and listed in the record's CPP
  summary. New block versions: vehicle, dissolve, ph-adjust (acid and alkali), make-up, filter-test, filtration; new
  blocks: machine-acceptance, recipe-select, sensor-challenge (`shared/blocks/control.ts`). A recorded batch keeps its versions.
- *Reports attached* (`server/annexes.ts`): dispensing (MMS), cleaning and calibration (Logbook), QC reports and EM
  samples (QLIMS), HVAC and machine data (Historian), read live when the copy is made and printed as linked annexes of the
  record; each also opens as a PDF of its own. A product that does not answer is named in red, the record still opens.
