-- Per-user check sessions (history); global video truth lives in check_first.
--
-- Supabase apply order (SQL Editor, in order):
--   001_check_first.sql
--   002_user_accounts.sql
--   003_user_video_checks.sql      (this file)
--   004_auth_rls.sql
--   005_auth_triggers.sql
--
-- Migrations 006 onward are applied in filename order by
-- backend/migrations/run.py (`uv run python -m migrations.run`); this
-- hand-maintained list predates the runner and isn't extended further (#92).
--
-- Requires 001_check_first and 002_user_accounts (FK to auth.users and check_first).

CREATE TABLE IF NOT EXISTS public.user_video_checks (
    id BIGSERIAL PRIMARY KEY,

    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    video_uuid TEXT NOT NULL REFERENCES public.check_first (video_uuid) ON DELETE CASCADE,

    checked_from_second NUMERIC,
    checked_to_second NUMERIC,

    result_shown TEXT CHECK (
        result_shown IN (
            'Deepfake',
            'Real',
            'Not Sure',
            'Partial Clean'
        )
    ),

    session_status TEXT NOT NULL DEFAULT 'started' CHECK (
        session_status IN (
            'started',
            'processing',
            'completed',
            'interrupted',
            'failed'
        )
    ),

    frames_sent_count INTEGER NOT NULL DEFAULT 0,
    agent_batches_completed INTEGER NOT NULL DEFAULT 0,

    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_video_checks_user_id
    ON public.user_video_checks (user_id);

CREATE INDEX IF NOT EXISTS idx_user_video_checks_video_uuid
    ON public.user_video_checks (video_uuid);

COMMENT ON TABLE public.user_video_checks IS 'User-specific check sessions and results per video.';
