-- Binds a history session to the scan that created it (#83).
--
-- Without this, job completion re-derives "the session" as the latest
-- non-failed row for (user_id, video_uuid), which two overlapping scans of
-- the same video make ambiguous: a redelivered or slow batch from an
-- abandoned first scan resolves to a second scan's row instead of its own.
--
-- Nullable and additive only -- user_video_checks is FK'd and written on
-- every check_start, so this must never lock or reject an insert. Existing
-- rows backfill as NULL and keep resolving via find_latest_session's
-- (user_id, video_uuid, started_at DESC) fallback.
ALTER TABLE public.user_video_checks
    ADD COLUMN IF NOT EXISTS scan_id TEXT;

-- Primary lookup path once a row has scan_id: resolve by the exact scan.
CREATE INDEX IF NOT EXISTS idx_user_video_checks_user_vid_scan
    ON public.user_video_checks (user_id, video_uuid, scan_id);

-- idx_user_video_checks_user_vid_status (008) covers the equality
-- predicate on session_status but not the ORDER BY started_at DESC LIMIT 1
-- sort that both that fallback query and this one perform.
CREATE INDEX IF NOT EXISTS idx_user_video_checks_user_vid_started
    ON public.user_video_checks (user_id, video_uuid, started_at DESC);
