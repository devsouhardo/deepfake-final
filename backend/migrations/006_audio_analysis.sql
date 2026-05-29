-- Add audio analysis result columns to check_first.
-- Audio is analyzed once per video after all frame batches come back authentic.
ALTER TABLE public.check_first
  ADD COLUMN IF NOT EXISTS audio_verdict        TEXT,
  ADD COLUMN IF NOT EXISTS audio_confidence     NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS audio_analyzed_at    TIMESTAMPTZ;
