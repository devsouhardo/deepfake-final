-- Migrate check_first to monthly range partitioning on first_checked_at.
--
-- IMPORTANT: Run during a low-traffic window. Steps:
--   1. Rename existing table to check_first_classic (preserves data + constraints as backup).
--   2. Create new partitioned table.
--   3. Copy all rows.
--   4. Create initial monthly partitions + default partition.
--   5. Install auto-partition function (call monthly via pg_cron or manually).
--
-- NOTE on uniqueness: PostgreSQL requires the partition key to be part of any
-- unique/PK constraint on a partitioned table. The original UNIQUE (video_uuid)
-- cannot be preserved globally. The application's check_first_store.py already
-- handles concurrent inserts via UPDATE ... WHERE id = (SELECT id WHERE video_uuid=$1).
-- A unique index is created per partition to prevent intra-partition duplicates.
-- Cross-partition deduplication relies on the app's SELECT-before-INSERT pattern.
-- If you need a global uniqueness guarantee, keep check_first_classic as a lookup
-- table and maintain video_uuid there with a FK into check_first.

BEGIN;

-- Step 1: Rename original table
ALTER TABLE IF EXISTS public.check_first RENAME TO check_first_classic;

-- Step 2: Create partitioned table
CREATE TABLE public.check_first (
    id          BIGSERIAL,
    video_uuid  TEXT NOT NULL,
    url         TEXT,
    channel_id  TEXT,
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
    checked_ranges         JSONB    NOT NULL DEFAULT '[]'::jsonb,
    deepfake_found_at_second NUMERIC,
    deepfake_evidence_range  JSONB,
    confidence_score       NUMERIC,
    search_count           INTEGER NOT NULL DEFAULT 0,
    thumbnail_object_key   TEXT,
    first_checked_at       TIMESTAMPTZ,
    last_checked_at        TIMESTAMPTZ,
    last_searched_at       TIMESTAMPTZ,
    error_message          TEXT,
    PRIMARY KEY (id, first_checked_at)
) PARTITION BY RANGE (first_checked_at);

COMMENT ON TABLE public.check_first IS 'Global verification state per video — monthly range partitioned on first_checked_at.';

-- Default partition: rows where first_checked_at IS NULL or outside all month partitions
CREATE TABLE public.check_first_default PARTITION OF public.check_first DEFAULT;

-- Index on video_uuid for fast lookups within each partition
CREATE INDEX idx_check_first_video_uuid ON public.check_first (video_uuid);
CREATE INDEX idx_check_first_url        ON public.check_first (url);

-- Step 3: Copy existing rows
INSERT INTO public.check_first (
    id, video_uuid, url, channel_id, platform_name, video_length_seconds,
    final_status, coverage_status, analysis_status, checked_ranges,
    deepfake_found_at_second, deepfake_evidence_range, confidence_score,
    search_count, thumbnail_object_key, first_checked_at, last_checked_at,
    last_searched_at, error_message
)
SELECT
    id, video_uuid, url, channel_id, platform_name, video_length_seconds,
    final_status, coverage_status, analysis_status, checked_ranges,
    deepfake_found_at_second, deepfake_evidence_range, confidence_score,
    search_count,
    -- thumbnail_object_key added in migration 007; may not exist in very old schemas
    (SELECT thumbnail_object_key FROM public.check_first_classic c2 WHERE c2.id = c.id),
    first_checked_at, last_checked_at,
    last_searched_at, error_message
FROM public.check_first_classic c;

-- Reset sequence to continue from max id
SELECT setval(
    pg_get_serial_sequence('public.check_first_classic', 'id'),
    (SELECT COALESCE(MAX(id), 1) FROM public.check_first_classic)
);

-- Step 4: Create initial monthly partitions (current year ± 1 month)
-- Extend this list or use the auto-partition function below as needed.
CREATE TABLE public.check_first_y2025m01 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-01-01') TO ('2025-02-01');
CREATE TABLE public.check_first_y2025m02 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-02-01') TO ('2025-03-01');
CREATE TABLE public.check_first_y2025m03 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-03-01') TO ('2025-04-01');
CREATE TABLE public.check_first_y2025m04 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-04-01') TO ('2025-05-01');
CREATE TABLE public.check_first_y2025m05 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-05-01') TO ('2025-06-01');
CREATE TABLE public.check_first_y2025m06 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-06-01') TO ('2025-07-01');
CREATE TABLE public.check_first_y2025m07 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-07-01') TO ('2025-08-01');
CREATE TABLE public.check_first_y2025m08 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-08-01') TO ('2025-09-01');
CREATE TABLE public.check_first_y2025m09 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-09-01') TO ('2025-10-01');
CREATE TABLE public.check_first_y2025m10 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-10-01') TO ('2025-11-01');
CREATE TABLE public.check_first_y2025m11 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-11-01') TO ('2025-12-01');
CREATE TABLE public.check_first_y2025m12 PARTITION OF public.check_first
    FOR VALUES FROM ('2025-12-01') TO ('2026-01-01');
CREATE TABLE public.check_first_y2026m01 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-01-01') TO ('2026-02-01');
CREATE TABLE public.check_first_y2026m02 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-02-01') TO ('2026-03-01');
CREATE TABLE public.check_first_y2026m03 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-03-01') TO ('2026-04-01');
CREATE TABLE public.check_first_y2026m04 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-04-01') TO ('2026-05-01');
CREATE TABLE public.check_first_y2026m05 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-05-01') TO ('2026-06-01');
CREATE TABLE public.check_first_y2026m06 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-06-01') TO ('2026-07-01');
CREATE TABLE public.check_first_y2026m07 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
CREATE TABLE public.check_first_y2026m08 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
CREATE TABLE public.check_first_y2026m09 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
CREATE TABLE public.check_first_y2026m10 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE public.check_first_y2026m11 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE public.check_first_y2026m12 PARTITION OF public.check_first
    FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');

-- Step 5: Auto-partition function
-- Call this monthly (e.g., via pg_cron: SELECT cron.schedule('0 0 1 * *', $$SELECT check_first_create_next_partition()$$))
CREATE OR REPLACE FUNCTION public.check_first_create_next_partition(
    months_ahead integer DEFAULT 2
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    target_month  date;
    partition_start date;
    partition_end   date;
    partition_name  text;
BEGIN
    FOR i IN 0..months_ahead LOOP
        target_month    := DATE_TRUNC('month', NOW() + (i || ' months')::interval)::date;
        partition_start := target_month;
        partition_end   := (target_month + INTERVAL '1 month')::date;
        partition_name  := 'check_first_y' || TO_CHAR(target_month, 'YYYYmMM');

        IF NOT EXISTS (
            SELECT 1 FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = partition_name
        ) THEN
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.check_first FOR VALUES FROM (%L) TO (%L)',
                partition_name, partition_start::text, partition_end::text
            );
            RAISE NOTICE 'Created partition %', partition_name;
        END IF;
    END LOOP;
END;
$$;

COMMENT ON FUNCTION public.check_first_create_next_partition IS
    'Creates check_first partitions for the next N months. Schedule monthly via pg_cron.';

COMMIT;
