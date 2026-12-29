-- Location catalog, area verification, and worker-area approvals.
-- Local review only. Do not apply to hosted Supabase without explicit approval.
-- Preserves existing customers, bookings, workers, and service requests.
-- Seeds Palghar city, PIN 401404, and the agreed Palghar localities.
-- Does not delete or overwrite existing customer, booking, or area rows.

CREATE TABLE IF NOT EXISTS public.location_cities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  state_name TEXT NOT NULL,
  city_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT location_cities_state_city_unique UNIQUE (state_name, city_name)
);

CREATE TABLE IF NOT EXISTS public.location_pincodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id UUID NOT NULL REFERENCES public.location_cities (id),
  pincode TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_serviceable BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT location_pincodes_pin_format CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  CONSTRAINT location_pincodes_pin_unique UNIQUE (pincode)
);

CREATE TABLE IF NOT EXISTS public.location_areas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id UUID NOT NULL REFERENCES public.location_cities (id),
  parent_area_id UUID REFERENCES public.location_areas (id),
  area_name TEXT NOT NULL,
  area_kind TEXT NOT NULL DEFAULT 'main',
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_serviceable BOOLEAN NOT NULL DEFAULT false,
  verification_status TEXT NOT NULL DEFAULT 'approved',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT location_areas_kind_check CHECK (area_kind IN ('main', 'sub', 'society', 'colony')),
  CONSTRAINT location_areas_verification_check CHECK (
    verification_status IN ('approved', 'pending', 'rejected')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS location_areas_unique_name
  ON public.location_areas (city_id, COALESCE(parent_area_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(area_name));

CREATE TABLE IF NOT EXISTS public.location_area_pincodes (
  area_id UUID NOT NULL REFERENCES public.location_areas (id),
  pincode_id UUID NOT NULL REFERENCES public.location_pincodes (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (area_id, pincode_id)
);

CREATE TABLE IF NOT EXISTS public.area_verification_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID,
  service_request_id UUID,
  city_id UUID REFERENCES public.location_cities (id),
  pincode TEXT NOT NULL,
  entered_name TEXT NOT NULL,
  parent_area_id UUID REFERENCES public.location_areas (id),
  status TEXT NOT NULL DEFAULT 'pending',
  rejection_reason TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT area_verification_status_check CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE TABLE IF NOT EXISTS public.area_verification_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.area_verification_requests (id),
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT area_verification_audit_action_check CHECK (
    action IN ('submitted', 'approved', 'rejected')
  )
);

CREATE TABLE IF NOT EXISTS public.worker_area_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id UUID NOT NULL,
  area_id UUID NOT NULL REFERENCES public.location_areas (id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  approved_by TEXT,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT worker_area_approvals_unique UNIQUE (worker_id, area_id)
);

ALTER TABLE public."service-request"
  ADD COLUMN IF NOT EXISTS area_verification_status TEXT,
  ADD COLUMN IF NOT EXISTS area_verification_request_id UUID,
  ADD COLUMN IF NOT EXISTS area_rejection_reason TEXT;

INSERT INTO public.location_cities (state_name, city_name, is_active)
VALUES ('Maharashtra', 'Palghar', true)
ON CONFLICT (state_name, city_name) DO NOTHING;

INSERT INTO public.location_pincodes (city_id, pincode, is_active, is_serviceable)
SELECT id, '401404', true, true
FROM public.location_cities
WHERE state_name = 'Maharashtra' AND city_name = 'Palghar'
ON CONFLICT (pincode) DO NOTHING;

INSERT INTO public.location_areas (
  city_id,
  parent_area_id,
  area_name,
  area_kind,
  is_active,
  is_serviceable,
  verification_status
)
SELECT
  c.id,
  NULL,
  v.area_name,
  'main',
  true,
  true,
  'approved'
FROM public.location_cities c
CROSS JOIN (
  VALUES
    ('Palghar West'),
    ('Palghar East'),
    ('Alyali'),
    ('Tembhode'),
    ('Vevur / Vevoor'),
    ('Navli / Navali'),
    ('Lokmanya Nagar'),
    ('Gothanpur'),
    ('Gholvira')
) AS v(area_name)
WHERE c.state_name = 'Maharashtra'
  AND c.city_name = 'Palghar'
  AND NOT EXISTS (
    SELECT 1
    FROM public.location_areas a
    WHERE a.city_id = c.id
      AND a.parent_area_id IS NULL
      AND lower(a.area_name) = lower(v.area_name)
  );

INSERT INTO public.location_area_pincodes (area_id, pincode_id)
SELECT a.id, p.id
FROM public.location_areas a
JOIN public.location_cities c ON c.id = a.city_id
JOIN public.location_pincodes p ON p.pincode = '401404' AND p.city_id = c.id
WHERE c.state_name = 'Maharashtra'
  AND c.city_name = 'Palghar'
  AND a.parent_area_id IS NULL
  AND lower(a.area_name) IN (
    'palghar west',
    'palghar east',
    'alyali',
    'tembhode',
    'vevur / vevoor',
    'navli / navali',
    'lokmanya nagar',
    'gothanpur',
    'gholvira'
  )
ON CONFLICT DO NOTHING;

ALTER TABLE public.location_cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_pincodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_area_pincodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.area_verification_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.area_verification_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_area_approvals ENABLE ROW LEVEL SECURITY;
