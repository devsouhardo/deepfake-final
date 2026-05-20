-- Global per-video verification state (Supabase Postgres / public schema).
-- Apply via Supabase SQL Editor or: psql "$DATABASE_URL" -f backend/migrations/001_check_first.sql

CREATE TABLE IF NOT EXISTS public.check_first (
    id BIGSERIAL PRIMARY KEY,
    video_uuid TEXT NOT NULL,
    url TEXT,
    channel_id TEXT,
    platform_name TEXT,
    video_length_seconds NUMERIC,
    final_status TEXT CHECK (
        final_status IS NULL
        OR final_status IN ('Deepfake', 'Real', 'Not Sure')
    ),
    coverage_status TEXT NOT NULL DEFAULT 'none' CHECK (
        coverage_status IN ('none', 'partial', 'full')
    ),
    analysis_status TEXT NOT NULL DEFAULT 'pending' CHECK (
        analysis_status IN ('pending', 'processing', 'paused', 'completed', 'failed')
    ),
    checked_ranges JSONB NOT NULL DEFAULT '[]'::jsonb,
    deepfake_found_at_second NUMERIC,
    deepfake_evidence_range JSONB,
    confidence_score NUMERIC,
    search_count INTEGER NOT NULL DEFAULT 0,
    first_checked_at TIMESTAMPTZ,
    last_checked_at TIMESTAMPTZ,
    last_searched_at TIMESTAMPTZ,
    error_message TEXT,
    CONSTRAINT check_first_video_uuid_unique UNIQUE (video_uuid)
);

CREATE INDEX IF NOT EXISTS idx_check_first_url ON public.check_first (url);

COMMENT ON TABLE public.check_first IS 'Global verification state per video (not user-specific).';
