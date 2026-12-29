-- Allow an in-flight webhook claim so a crash can be retried.
-- Depends on 013_whatsapp_processed_events.sql, which created this check
-- with only 'processed' and 'failed'. Does not update or delete rows.
-- Safe to run once; the drop/add is idempotent.
-- 'processing' means a handler owns the message. Age alone does not take it
-- back. Migration 025 adds the lease and ownership token used for recovery.

ALTER TABLE public.whatsapp_processed_events
  DROP CONSTRAINT IF EXISTS whatsapp_processed_events_status_valid;

ALTER TABLE public.whatsapp_processed_events
  ADD CONSTRAINT whatsapp_processed_events_status_valid
  CHECK (status IN ('processing', 'processed', 'failed'));
