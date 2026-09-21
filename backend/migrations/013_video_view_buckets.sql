-- View-count-bucketed video snapshots (#163), to support prioritizing/analyzing
-- high-visibility videos. Reuses public.check_first's video_uuid convention
-- (platform:id) so the two can be joined, without a hard FK: check_first is
-- partitioned monthly (009) and may not yet have a row for a video at the
-- moment its view count is captured.
--
-- Append-only history, not a single row per video kept up to date: view
-- counts grow over time and a video can move between buckets, so each
-- capture is its own row (captured_at). The latest bucket for a video is
-- whichever row has the greatest captured_at.
--
-- view_bucket is derived from view_count via a generated column rather than
-- trusted from the caller, so the two can never disagree.
CREATE TABLE IF NOT EXISTS public.video_view_buckets (
    id BIGSERIAL PRIMARY KEY,
    video_uuid TEXT NOT NULL,
    url TEXT,
    platform_name TEXT,
    view_count BIGINT NOT NULL CHECK (view_count >= 100000),
    view_bucket TEXT GENERATED ALWAYS AS (
        CASE
            WHEN view_count > 1000000 THEN '1m_plus'
            WHEN view_count >= 500000 THEN '500k_1m'
            ELSE '100k_500k'
        END
    ) STORED,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_video_view_buckets_video_uuid
    ON public.video_view_buckets (video_uuid);

-- Primary read pattern: "give me the N most recently captured videos in
-- bucket X" (e.g. for a prioritization job).
CREATE INDEX IF NOT EXISTS idx_video_view_buckets_bucket_captured
    ON public.video_view_buckets (view_bucket, captured_at DESC);

COMMENT ON TABLE public.video_view_buckets IS
    'Append-only view-count snapshots per video, bucketed at 100k-500k / 500k-1m / >1m views. Population mechanism tracked separately (#163 follow-up) -- no source writes here yet.';
