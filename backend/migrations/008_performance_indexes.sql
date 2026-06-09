-- Performance indexes for user_video_checks at scale.
-- Apply via Supabase SQL Editor or: psql "$DATABASE_URL" -f backend/migrations/008_performance_indexes.sql

-- Covers list_recent_for_user() which orders by started_at DESC per user.
CREATE INDEX IF NOT EXISTS idx_user_video_checks_user_started
    ON public.user_video_checks (user_id, started_at DESC NULLS LAST);

-- Covers find_active_session() and find_latest_session() which filter on
-- (user_id, video_uuid, session_status). The existing single-column indexes
-- on user_id and video_uuid do not cover this multi-column predicate.
CREATE INDEX IF NOT EXISTS idx_user_video_checks_user_vid_status
    ON public.user_video_checks (user_id, video_uuid, session_status);

-- Covers time-range queries and future archival on check_first.
CREATE INDEX IF NOT EXISTS idx_check_first_first_checked_at
    ON public.check_first (first_checked_at);
