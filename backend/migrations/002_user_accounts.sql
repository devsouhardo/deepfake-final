-- Per-user account state: profile, phone, onboarding, Stripe, access, usage counters.
--
-- Supabase apply order (SQL Editor, in order):
--   001_check_first.sql
--   002_user_accounts.sql          (this file)
--   003_user_video_checks.sql
--   004_auth_rls.sql
--   005_auth_triggers.sql
--
-- Migrations 006 onward are applied in filename order by
-- backend/migrations/run.py (`uv run python -m migrations.run`); this
-- hand-maintained list predates the runner and isn't extended further (#92).
--
-- Dashboard setup (before or after migrations):
--   Authentication → Providers: enable Email, Google, and Phone
--   Project Settings → API: copy Project URL and JWT Secret for backend env
--   Apply each migration file in order via SQL Editor (or psql "$DATABASE_URL" -f …)

CREATE TABLE IF NOT EXISTS public.user_accounts (
    user_id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,

    full_name TEXT,
    email TEXT,
    phone_number TEXT,
    phone_verified_at TIMESTAMPTZ,

    signup_method TEXT CHECK (signup_method IN ('email', 'google')),

    onboarding_status TEXT NOT NULL DEFAULT 'phone_required' CHECK (
        onboarding_status IN (
            'phone_required',
            'card_required',
            'ready',
            'blocked'
        )
    ),

    stripe_customer_id TEXT UNIQUE,
    stripe_subscription_id TEXT UNIQUE,

    payment_status TEXT NOT NULL DEFAULT 'trialing' CHECK (
        payment_status IN (
            'trialing',
            'active',
            'past_due',
            'unpaid',
            'canceled',
            'incomplete',
            'free'
        )
    ),

    access_status TEXT NOT NULL DEFAULT 'trial' CHECK (
        access_status IN (
            'trial',
            'paid',
            'free',
            'blocked'
        )
    ),

    card_added_at TIMESTAMPTZ,
    trial_started_at TIMESTAMPTZ,
    trial_ends_at TIMESTAMPTZ,

    total_videos_checked INTEGER NOT NULL DEFAULT 0,
    total_deepfake_found INTEGER NOT NULL DEFAULT 0,
    total_real_found INTEGER NOT NULL DEFAULT 0,
    total_partial_clean INTEGER NOT NULL DEFAULT 0,
    total_not_sure INTEGER NOT NULL DEFAULT 0,

    usage_date DATE NOT NULL DEFAULT CURRENT_DATE,
    videos_checked_today INTEGER NOT NULL DEFAULT 0,
    deepfake_found_today INTEGER NOT NULL DEFAULT 0,
    real_found_today INTEGER NOT NULL DEFAULT 0,
    partial_clean_today INTEGER NOT NULL DEFAULT 0,
    not_sure_today INTEGER NOT NULL DEFAULT 0,

    last_checked_at TIMESTAMPTZ,
    last_payment_checked_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_accounts_access_status
    ON public.user_accounts (access_status);

CREATE INDEX IF NOT EXISTS idx_user_accounts_stripe_customer_id
    ON public.user_accounts (stripe_customer_id);

COMMENT ON TABLE public.user_accounts IS 'User profile, onboarding, Stripe billing refs, access, and usage counters.';
