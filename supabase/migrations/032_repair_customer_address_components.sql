-- Restore structured customer address columns used by the WhatsApp PIN flow.
-- This is safe to run if migration 019 was already applied.
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS flat_number TEXT,
  ADD COLUMN IF NOT EXISTS building_name TEXT,
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS state TEXT;

COMMENT ON COLUMN public.customers.flat_number IS
  'Flat, house, door, or plot identifier extracted from the service address.';
COMMENT ON COLUMN public.customers.building_name IS
  'Building, society, or property name extracted from the service address.';
COMMENT ON COLUMN public.customers.city IS
  'Broad city/region parsed from the address (not used alone for worker matching).';
COMMENT ON COLUMN public.customers.state IS
  'State parsed from the address when present.';
