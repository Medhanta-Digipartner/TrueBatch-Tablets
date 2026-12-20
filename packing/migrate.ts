import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect } from '../server/db.js';
import { MIGRATIONS_DIR, migrate, type Plan } from '../db/migrate.js';

// TrueBatch Tablets Packing's own database: TrueBatch Tablets' migrations (accounts, audit trail, signatures, masters,
// batches and their events: the same tables, no copy of them), with its own app role and without the views TrueBatch
// Tablets publishes (0006 to 0008, 0011 to 0017, 0022, 0023, 0025, 0028, 0031, 0032, 0034, 0039, 0040, 0041, 0043, 0044, 0045, 0046, 0047, 0048, 0049, 0050, 0051, 0052, 0053), then its own migrations (packing/migrations: the views packing publishes).
// Round 42: lab_request_v1 (0019) is migrated here too: LIMS reads it from every TrueBatch edition, the same view.
const here = path.dirname(fileURLToPath(import.meta.url));
export const PACKING_MIGRATIONS_DIR = path.resolve(here, here.includes(`${path.sep}dist${path.sep}`) ? '../../packing/migrations' : 'migrations');
export const PACKING_APP_ROLE = 'truebatch_packing_app';
export const PACKING_PLAN: Plan = { role: PACKING_APP_ROLE, dirs: [{ dir: MIGRATIONS_DIR, skip: ['0006_report_views.sql', '0007_batch_fact_manufactured_on.sql', '0008_published_names_and_material_use.sql', '0011_stage_uses_and_stock_units.sql', '0012_material_use_less_terminate_returns.sql', '0013_equipment_use_last_step.sql', '0014_equipment_use_stage_for_clearance.sql', '0015_batch_fact_output.sql', '0016_equipment_use_from_record.sql', '0017_batch_fact_released_by.sql', '0022_material_use_device_assembly.sql', '0023_reading.sql', '0025_deviation_note_decision.sql', '0028_reading_new_blocks.sql', '0031_material_use_undone.sql', '0032_reading_undone.sql', '0034_reading_dissolution_er.sql', '0039_batch_requirement.sql', '0040_batch_requirement_reason.sql', '0041_batch_requirement_undone.sql', '0043_material_use_from_mms.sql', '0044_batch_requirement_rooms.sql', '0045_batch_requirement_nominal.sql', '0046_batch_fact_status_text.sql', '0047_audit_note_decision_and_equipment_id.sql', '0048_material_use_top_up_lots.sql', '0049_step_signature_master_version.sql', '0050_batch_certification.sql', '0051_reading_control_steps.sql', '0052_record_copies.sql', '0053_record_copy_form.sql'] }, { dir: PACKING_MIGRATIONS_DIR }] };

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL (or DATABASE_URL) is required');
  const sql = connect(url);
  const applied = await migrate(sql, PACKING_PLAN);
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date');
  await sql.end();
}
