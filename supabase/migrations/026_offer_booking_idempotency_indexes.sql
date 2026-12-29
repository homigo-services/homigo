-- Read-only checks. Run these before applying this file. Do not delete rows.
-- Both queries must return zero rows. The booking column is sevice_request_id.
--
-- SELECT service_request_id, worker_id, batch_number, count(*)
-- FROM public.worker_service_offers
-- GROUP BY 1, 2, 3
-- HAVING count(*) > 1;
--
-- SELECT sevice_request_id, booking_status, count(*)
-- FROM public.booking
-- WHERE booking_status IS DISTINCT FROM 'cancelled'
-- GROUP BY 1, 2
-- HAVING count(*) > 1;
--
-- One open booking per service request, and one offer per worker in a batch.
-- Apply after 025. Creates indexes only when those tables already exist.
-- This file does not delete or rewrite rows.
-- If hosted data already has two matching rows, this migration fails and
-- leaves 025 in place. Review the duplicates before retrying. Do not drop
-- the lease or outbox from 025 to make this succeed.
-- Rollback: DROP INDEX IF EXISTS the two indexes below. Do not drop the tables.

DO $$
BEGIN
  IF to_regclass('public.worker_service_offers') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = 'idx_worker_offers_one_per_batch_worker'
     ) THEN
    EXECUTE 'CREATE UNIQUE INDEX idx_worker_offers_one_per_batch_worker ON public.worker_service_offers (service_request_id, worker_id, batch_number)';
  END IF;

  IF to_regclass('public.booking') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = 'idx_booking_one_open_service_request'
     ) THEN
    EXECUTE 'CREATE UNIQUE INDEX idx_booking_one_open_service_request ON public.booking (sevice_request_id) WHERE booking_status IS DISTINCT FROM ''cancelled''';
  END IF;
END $$;
