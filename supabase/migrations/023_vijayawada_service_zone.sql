-- =============================================================================
-- Food Direct — Phase 23: Whole-Vijayawada Service Zone (15 km Default)
-- Adds per-restaurant configurable delivery_radius_km (default 15 km, max 50 km)
-- and ensures all existing pilot restaurants serve the full 15 km Vijayawada zone.
-- Does NOT change pricing formulas or the 200 m FDQR1 pickup QR proximity check.
-- =============================================================================

ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS delivery_radius_km NUMERIC(5,2) NOT NULL DEFAULT 15
  CHECK (delivery_radius_km > 0 AND delivery_radius_km <= 50);

UPDATE public.restaurants
SET delivery_radius_km = 15
WHERE delivery_radius_km IS NULL OR delivery_radius_km < 15;
