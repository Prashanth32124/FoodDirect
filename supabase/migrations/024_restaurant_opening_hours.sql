-- 024_restaurant_opening_hours.sql
-- Per-restaurant automatic weekly opening hours in IST (Asia/Kolkata).
-- NULL = no per-restaurant schedule (governed solely by is_open + global platform_settings).
-- Empty array [] for a day key = closed all day on that weekday.

ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS opening_hours_ist JSONB NULL DEFAULT NULL;

COMMENT ON COLUMN public.restaurants.opening_hours_ist IS
  'Optional weekly IST (Asia/Kolkata) opening windows keyed by mon..sun, e.g. {"mon":[{"open":"16:30","close":"21:00"}]}. NULL means unrestricted beyond is_open and global platform_settings.';
