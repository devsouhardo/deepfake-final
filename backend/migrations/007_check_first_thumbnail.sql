-- Store S3 object key for scan thumbnail (first captured frame, public thumbnails bucket).
ALTER TABLE public.check_first
  ADD COLUMN IF NOT EXISTS thumbnail_object_key TEXT;
