-- Start a batch from the ERP order (pull, don't type): the ERP process order (bulk) or production order (packing) the
-- batch was issued from, as read from the ERP Connector's erp_order_v1 at issue; null for a batch issued without one.
-- The batch number is then the order's. Written once with the batch row (batches stays insert-only, 0018).
-- Packing migrates this file too (packing/migrate.ts), with its own app role.
alter table batches add column erp_order text check (erp_order is null or erp_order ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]{0,39}$');
grant insert (erp_order) on batches to truebatch_app;
