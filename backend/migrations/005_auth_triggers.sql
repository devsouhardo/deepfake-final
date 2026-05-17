-- On new Supabase Auth user, create a matching user_accounts row.
--
-- Supabase apply order (SQL Editor, in order):
--   001_check_first.sql
--   002_user_accounts.sql
--   003_user_video_checks.sql
--   004_auth_rls.sql
--   005_auth_triggers.sql          (this file)
--
-- Dashboard: ensure Email, Google, and Phone providers are enabled before signup tests.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    provider TEXT;
    resolved_signup_method TEXT;
BEGIN
    provider := COALESCE(NEW.raw_app_meta_data ->> 'provider', 'email');
    resolved_signup_method := CASE
        WHEN provider = 'google' THEN 'google'
        ELSE 'email'
    END;

    INSERT INTO public.user_accounts (
        user_id,
        email,
        full_name,
        signup_method,
        onboarding_status
    )
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(
            NEW.raw_user_meta_data ->> 'full_name',
            NEW.raw_user_meta_data ->> 'name'
        ),
        resolved_signup_method,
        'phone_required'
    );

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_user();
