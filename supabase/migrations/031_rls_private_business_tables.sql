-- Private business tables and worker document storage.
-- Apply after 001, 002, 004, and 009. Does not edit earlier migrations.
-- Does not rerun 022–030. Does not change the online payment function.
-- Does not delete or rewrite customers, bookings, workers, offers, or payments.
-- service_role keeps access and bypasses RLS. anon and authenticated do not.

DROP POLICY IF EXISTS "Allow all operations" ON public.booking;

ALTER TABLE public.booking ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."service-request" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "homigo_workers_select" ON public.workers;
DROP POLICY IF EXISTS "homigo_workers_insert" ON public.workers;
DROP POLICY IF EXISTS "homigo_workers_update" ON public.workers;

DROP POLICY IF EXISTS "homigo_worker_documents_select" ON public.worker_documents;
DROP POLICY IF EXISTS "homigo_worker_documents_insert" ON public.worker_documents;
DROP POLICY IF EXISTS "homigo_worker_documents_update" ON public.worker_documents;
DROP POLICY IF EXISTS "homigo_worker_documents_delete" ON public.worker_documents;

REVOKE ALL ON TABLE public.booking FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.customers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public."service-request" FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.services FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.workers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.worker_documents FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.booking TO service_role;
GRANT ALL ON TABLE public.customers TO service_role;
GRANT ALL ON TABLE public."service-request" TO service_role;
GRANT ALL ON TABLE public.services TO service_role;
GRANT ALL ON TABLE public.workers TO service_role;
GRANT ALL ON TABLE public.worker_documents TO service_role;

ALTER TABLE public.worker_services ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "homigo_worker_services_select" ON public.worker_services;
DROP POLICY IF EXISTS "homigo_worker_services_insert" ON public.worker_services;
DROP POLICY IF EXISTS "homigo_worker_services_update" ON public.worker_services;
DROP POLICY IF EXISTS "homigo_worker_services_delete" ON public.worker_services;

REVOKE ALL ON TABLE public.worker_services FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.worker_services TO service_role;

-- Worker document files were public. Admin review now uses short-lived signed URLs
-- created by the service role. No existing storage object is deleted.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    UPDATE storage.buckets
    SET public = false
    WHERE id = 'worker-documents';
  END IF;

  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "homigo_worker_documents_storage_select" ON storage.objects;
    DROP POLICY IF EXISTS "homigo_worker_documents_storage_insert" ON storage.objects;
    DROP POLICY IF EXISTS "homigo_worker_documents_storage_update" ON storage.objects;
    DROP POLICY IF EXISTS "homigo_worker_documents_storage_delete" ON storage.objects;
  END IF;
END $$;
