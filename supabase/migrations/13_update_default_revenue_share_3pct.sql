-- Migration 13: Update Default Revenue Share to 97% Owner / 3% Platform
-- Note: Historical ledger rows in public.chair_slip_payments remain strictly immutable.
-- Only location defaults and locations still on the legacy 95/5 split are updated.

-- 1. Update column defaults on public.locations
ALTER TABLE public.locations
  ALTER COLUMN owner_share_pct SET DEFAULT 97.00,
  ALTER COLUMN system_share_pct SET DEFAULT 3.00,
  ALTER COLUMN income_breakdown SET DEFAULT '[
    {"entity": "OWNER", "party_name": "Pemilik Lahan / Owner", "percentage": 97, "is_default": true},
    {"entity": "SYSTEM", "party_name": "Platform / System", "percentage": 3, "is_default": false}
  ]'::jsonb;

-- 2. Update active locations still using the legacy 95.00 / 5.00 split
UPDATE public.locations
SET
  owner_share_pct = 97.00,
  system_share_pct = 3.00,
  income_breakdown = jsonb_build_array(
    jsonb_build_object(
      'entity', 'OWNER',
      'party_name', 'Owner (' || name || ')',
      'percentage', 97,
      'is_default', true
    ),
    jsonb_build_object(
      'entity', 'SYSTEM',
      'party_name', 'Platform / System',
      'percentage', 3,
      'is_default', false
    )
  ),
  updated_at = now()
WHERE deleted_at IS NULL
  AND ROUND(owner_share_pct::numeric, 2) = 95.00
  AND ROUND(system_share_pct::numeric, 2) = 5.00;

NOTIFY pgrst, 'reload schema';
