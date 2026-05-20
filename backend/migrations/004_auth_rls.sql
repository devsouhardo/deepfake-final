-- Row Level Security: users access only their own account and check history.
-- check_first has no client policies (backend service_role bypasses RLS).
--
-- Supabase apply order (SQL Editor, in order):
--   001_check_first.sql
--   002_user_accounts.sql
--   003_user_video_checks.sql
--   004_auth_rls.sql               (this file)
--   005_auth_triggers.sql

ALTER TABLE public.user_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_video_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.check_first ENABLE ROW LEVEL SECURITY;

-- user_accounts: read and update own row (insert via auth trigger only).
CREATE POLICY user_accounts_select_own ON public.user_accounts
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

CREATE POLICY user_accounts_update_own ON public.user_accounts
    FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- user_video_checks: read and write own sessions.
CREATE POLICY user_video_checks_select_own ON public.user_video_checks
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

CREATE POLICY user_video_checks_insert_own ON public.user_video_checks
    FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid());

CREATE POLICY user_video_checks_update_own ON public.user_video_checks
    FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- check_first: no policies for authenticated/anon — no direct client read or write.
-- Backend uses the service_role key (bypasses RLS) for global cache updates.
