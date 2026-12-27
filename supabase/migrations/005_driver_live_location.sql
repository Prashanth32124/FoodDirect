-- Add live GPS heading and update timestamp columns for real-time driver tracking
ALTER TABLE public.driver_profiles
  ADD COLUMN IF NOT EXISTS current_heading DOUBLE PRECISION
    CHECK (current_heading IS NULL OR (current_heading >= 0 AND current_heading <= 360)),
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_driver_profiles_location_updated
  ON public.driver_profiles(location_updated_at DESC)
  WHERE current_lat IS NOT NULL AND current_lng IS NOT NULL;
