-- Migration 033: add Geyser Service & Repair and make existing-worker
-- Google Form updates atomic.
-- MANUAL EXECUTION ONLY. Do not apply without explicit approval.
-- Do not run from the application. Do not replay failed form submissions.
--
-- This migration:
-- 1. Creates required unique indexes only after duplicate checks.
--    If duplicates exist, the migration fails and does not skip the index.
--    Live worker mobiles are unique on the normalized 10-digit Indian number,
--    including +91, 91, spaces, and separators.
-- 2. Inserts public.services."Geyser Service & Repair" if it is missing,
--    using explicit catalog defaults. It does not copy pricing, commission,
--    duration, or other business settings from another service.
-- 3. Does not change existing service IDs, names, codes, or settings.
-- 4. Adds a transaction function that merges submitted worker_services and
--    updates the existing worker profile together.
-- 5. Preserves every existing worker_services row. It never deletes,
--    replaces, or deactivates unrelated services.
-- 6. Does not write worker_documents, worker_code, status, is_verified,
--    is_available, or deleted_at.
-- 7. Does not alter unrelated RPC permissions, payment RPC grants, or RLS.

CREATE OR REPLACE FUNCTION public.normalize_indian_mobile(p_mobile text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN length(digits) = 12 AND digits LIKE '91%' THEN substr(digits, 3)
    WHEN length(digits) = 11 AND digits LIKE '0%' THEN substr(digits, 2)
    ELSE digits
  END
  FROM (
    SELECT regexp_replace(coalesce(p_mobile, ''), '\D', '', 'g') AS digits
  ) normalized;
$$;

REVOKE ALL ON FUNCTION public.normalize_indian_mobile(text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.normalize_indian_mobile(text) TO service_role;

DO $$
DECLARE
  duplicate_normalized_mobiles integer;
  duplicate_worker_services integer;
  mobile_index_def text;
  mobile_index_unique boolean;
  worker_service_index_def text;
  worker_service_index_unique boolean;
BEGIN
  SELECT count(*)
  INTO duplicate_normalized_mobiles
  FROM (
    SELECT public.normalize_indian_mobile(mobile_number) AS normalized_mobile
    FROM public.workers
    WHERE deleted_at IS NULL
      AND coalesce(public.normalize_indian_mobile(mobile_number), '') <> ''
    GROUP BY public.normalize_indian_mobile(mobile_number)
    HAVING count(*) > 1
  ) duplicates;

  IF duplicate_normalized_mobiles > 0 THEN
    RAISE EXCEPTION
      'Cannot create idx_workers_live_normalized_mobile: % live normalized mobile values are duplicated',
      duplicate_normalized_mobiles;
  END IF;

  DROP INDEX IF EXISTS public.idx_workers_live_mobile_number;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_workers_live_normalized_mobile
    ON public.workers (public.normalize_indian_mobile(mobile_number))
    WHERE deleted_at IS NULL
      AND coalesce(public.normalize_indian_mobile(mobile_number), '') <> '';

  SELECT pg_get_indexdef(i.oid), ix.indisunique
  INTO mobile_index_def, mobile_index_unique
  FROM pg_class i
  JOIN pg_index ix ON ix.indexrelid = i.oid
  JOIN pg_class t ON t.oid = ix.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'workers'
    AND i.relname = 'idx_workers_live_normalized_mobile';

  IF mobile_index_def IS NULL
     OR mobile_index_unique IS NOT TRUE
     OR position('normalize_indian_mobile(mobile_number)' IN lower(mobile_index_def)) = 0
     OR position('deleted_at is null' IN lower(mobile_index_def)) = 0
     OR (
       position('coalesce(normalize_indian_mobile(mobile_number)' IN lower(mobile_index_def)) = 0
       AND position('coalesce(public.normalize_indian_mobile(mobile_number)' IN lower(mobile_index_def)) = 0
     )
     OR position('<>' IN mobile_index_def) = 0 THEN
    RAISE EXCEPTION
      'idx_workers_live_normalized_mobile exists with an incorrect definition: %',
      coalesce(mobile_index_def, '<missing>');
  END IF;

  SELECT count(*)
  INTO duplicate_worker_services
  FROM (
    SELECT worker_id, service_id
    FROM public.worker_services
    GROUP BY worker_id, service_id
    HAVING count(*) > 1
  ) duplicates;

  IF duplicate_worker_services > 0 THEN
    RAISE EXCEPTION
      'Cannot create idx_worker_services_worker_service: % worker/service pairs are duplicated',
      duplicate_worker_services;
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_services_worker_service
    ON public.worker_services (worker_id, service_id);

  SELECT pg_get_indexdef(i.oid), ix.indisunique
  INTO worker_service_index_def, worker_service_index_unique
  FROM pg_class i
  JOIN pg_index ix ON ix.indexrelid = i.oid
  JOIN pg_class t ON t.oid = ix.indrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'worker_services'
    AND i.relname = 'idx_worker_services_worker_service';

  IF worker_service_index_def IS NULL
     OR worker_service_index_unique IS NOT TRUE
     OR position('(worker_id, service_id)' IN lower(worker_service_index_def)) = 0
     OR position(' where ' IN lower(worker_service_index_def)) > 0 THEN
    RAISE EXCEPTION
      'idx_worker_services_worker_service exists with an incorrect definition: %',
      coalesce(worker_service_index_def, '<missing>');
  END IF;
END $$;

DO $$
DECLARE
  service_name_column TEXT;
  has_service_code BOOLEAN;
  geyser_exists BOOLEAN;
  existing_code_count INTEGER;
  three_letter_code_count INTEGER;
  geyser_code TEXT := 'GEY';
  insert_columns TEXT := '';
  insert_values TEXT := '';
  catalog_column RECORD;
  explicit_value TEXT;
BEGIN
  SELECT c.column_name
  INTO service_name_column
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'services'
    AND c.column_name IN ('name', 'service_name', 'title')
  ORDER BY CASE c.column_name
    WHEN 'service_name' THEN 1
    WHEN 'name' THEN 2
    ELSE 3
  END
  LIMIT 1;

  IF service_name_column IS NULL THEN
    RAISE EXCEPTION 'public.services has no name/service_name/title column';
  END IF;

  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1
       FROM public.services s
       WHERE lower(trim(s.%I)) = lower($1)
     )',
    service_name_column
  )
  INTO geyser_exists
  USING 'Geyser Service & Repair';

  IF geyser_exists THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'services'
      AND c.column_name = 'service_code'
  )
  INTO has_service_code;

  IF has_service_code THEN
    EXECUTE
      'SELECT count(*) FROM public.services WHERE service_code IS NOT NULL AND btrim(service_code) <> '''''
    INTO existing_code_count;

    EXECUTE
      'SELECT count(*) FROM public.services WHERE service_code ~ ''^[A-Z]{3}$'''
    INTO three_letter_code_count;

    IF existing_code_count = 0 OR three_letter_code_count <> existing_code_count THEN
      RAISE EXCEPTION
        'Cannot insert Geyser Service & Repair: existing service_code values are not the 3-letter uppercase catalog convention';
    END IF;

    EXECUTE
      'SELECT count(*) FROM public.services WHERE upper(btrim(service_code)) = $1'
    INTO existing_code_count
    USING geyser_code;

    IF existing_code_count > 0 THEN
      RAISE EXCEPTION
        'Cannot insert Geyser Service & Repair: service_code % is already used',
        geyser_code;
    END IF;
  END IF;

  FOR catalog_column IN
    SELECT c.column_name, c.is_nullable, c.column_default
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = 'services'
    ORDER BY c.ordinal_position
  LOOP
    IF catalog_column.column_name = 'id' THEN
      CONTINUE;
    END IF;

    IF catalog_column.column_name IN ('created_at', 'updated_at')
       AND catalog_column.column_default IS NOT NULL THEN
      CONTINUE;
    END IF;

    explicit_value := CASE catalog_column.column_name
      WHEN service_name_column THEN quote_literal('Geyser Service & Repair')
      WHEN 'service_code' THEN quote_literal(geyser_code)
      WHEN 'customer_rate' THEN '0'
      WHEN 'lead_charges' THEN '30'
      WHEN 'commission_type' THEN quote_literal('percentage')
      WHEN 'commission_value' THEN '20'
      WHEN 'is_active' THEN 'true'
      WHEN 'created_at' THEN 'now()'
      WHEN 'updated_at' THEN 'now()'
      ELSE NULL
    END;

    IF explicit_value IS NULL THEN
      IF catalog_column.is_nullable = 'YES'
         OR catalog_column.column_default IS NOT NULL THEN
        CONTINUE;
      END IF;

      RAISE EXCEPTION
        'Cannot insert Geyser Service & Repair: no safe explicit default for required column %',
        catalog_column.column_name;
    END IF;

    IF insert_columns <> '' THEN
      insert_columns := insert_columns || ', ';
      insert_values := insert_values || ', ';
    END IF;

    insert_columns := insert_columns || format('%I', catalog_column.column_name);
    insert_values := insert_values || explicit_value;
  END LOOP;

  IF insert_columns = '' THEN
    RAISE EXCEPTION 'Cannot insert Geyser Service & Repair: no insertable catalog columns found';
  END IF;

  EXECUTE format(
    $sql$
    INSERT INTO public.services (%s)
    SELECT %s
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.services existing
      WHERE lower(trim(existing.%I)) = lower('Geyser Service & Repair')
    )
    $sql$,
    insert_columns,
    insert_values,
    service_name_column
  );
END $$;

CREATE OR REPLACE FUNCTION public.apply_existing_google_form_worker_update(
  p_worker_id uuid,
  p_full_name text,
  p_gender text,
  p_qualification text,
  p_preferred_timing text,
  p_experience_years integer,
  p_area text,
  p_pincode text,
  p_address_line text,
  p_alternate_mobile text,
  p_service_ids uuid[],
  p_new_service_experience integer
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted_at timestamptz;
  v_service_count integer;
  v_years integer;
BEGIN
  IF p_worker_id IS NULL THEN
    RAISE EXCEPTION 'worker id is required';
  END IF;

  IF p_full_name IS NULL OR btrim(p_full_name) = '' THEN
    RAISE EXCEPTION 'full name is required';
  END IF;

  IF p_area IS NULL OR btrim(p_area) = '' THEN
    RAISE EXCEPTION 'area is required';
  END IF;

  IF btrim(p_area) ~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'area must be a place name, not only numbers';
  END IF;

  IF p_pincode IS NULL OR btrim(p_pincode) !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'pincode must be exactly 6 digits';
  END IF;

  IF p_address_line IS NULL OR btrim(p_address_line) = '' THEN
    RAISE EXCEPTION 'address is required';
  END IF;

  IF p_service_ids IS NULL OR array_length(p_service_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'at least one service is required';
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT requested.service_id
    FROM unnest(p_service_ids) AS requested(service_id)
    WHERE requested.service_id IS NOT NULL
  )
  INTO p_service_ids;

  IF p_service_ids IS NULL OR array_length(p_service_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'at least one service is required';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(p_service_ids) AS requested(service_id)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.services s
      WHERE s.id = requested.service_id
    )
  ) THEN
    RAISE EXCEPTION 'unknown service';
  END IF;

  SELECT deleted_at
  INTO v_deleted_at
  FROM public.workers
  WHERE id = p_worker_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'existing worker not found';
  END IF;

  IF v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'existing worker is deleted';
  END IF;

  PERFORM 1
  FROM public.worker_services
  WHERE worker_id = p_worker_id
  FOR UPDATE;

  v_years := CASE
    WHEN p_new_service_experience IS NULL OR p_new_service_experience < 0 THEN 0
    ELSE p_new_service_experience
  END;

  INSERT INTO public.worker_services (
    worker_id,
    service_id,
    is_active,
    experience_years
  )
  SELECT
    p_worker_id,
    requested.service_id,
    true,
    v_years
  FROM (
    SELECT DISTINCT requested_ids.service_id
    FROM unnest(p_service_ids) AS requested_ids(service_id)
  ) AS requested
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.worker_services existing
    WHERE existing.worker_id = p_worker_id
      AND existing.service_id = requested.service_id
  );

  UPDATE public.worker_services ws
  SET is_active = true
  WHERE ws.worker_id = p_worker_id
    AND ws.service_id = ANY (p_service_ids);

  UPDATE public.workers
  SET
    "Full name" = p_full_name,
    gender = CASE
      WHEN p_gender IS NULL OR btrim(p_gender) = '' THEN gender
      ELSE p_gender
    END,
    qualification = CASE
      WHEN p_qualification IS NULL OR btrim(p_qualification) = '' THEN qualification
      ELSE p_qualification
    END,
    preferred_timing = CASE
      WHEN p_preferred_timing IS NULL OR btrim(p_preferred_timing) = '' THEN preferred_timing
      ELSE p_preferred_timing
    END,
    experience_years = CASE
      WHEN p_experience_years IS NULL THEN experience_years
      ELSE p_experience_years
    END,
    area = p_area,
    pincode = p_pincode,
    address_line = p_address_line,
    alternatr_mobile = CASE
      WHEN p_alternate_mobile IS NULL OR btrim(p_alternate_mobile) = '' THEN alternatr_mobile
      ELSE p_alternate_mobile
    END,
    updated_at = now()
  WHERE id = p_worker_id;

  SELECT count(DISTINCT service_id)
  INTO v_service_count
  FROM public.worker_services
  WHERE worker_id = p_worker_id;

  RETURN v_service_count;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_existing_google_form_worker_update(
  uuid, text, text, text, text, integer, text, text, text, text, uuid[], integer
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_existing_google_form_worker_update(
  uuid, text, text, text, text, integer, text, text, text, text, uuid[], integer
) TO service_role;
