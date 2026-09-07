-- Track processed Stripe webhook event ids so delivery is idempotent.
--
-- Stripe webhook delivery is at-least-once: the same event.id can be (and
-- per Stripe's own docs, sometimes is) delivered more than once, whether via
-- retries after a non-2xx response or manual resends from the dashboard.
-- StripeService checks this table before dispatching an event and skips
-- (returning 200, so Stripe stops retrying) if the event id is already here.
--
-- Retention: Stripe retries failed webhooks for several days by default.
-- processed_at is indexed so rows older than Stripe's retry window (30+
-- days is a comfortable margin) can be pruned periodically if the table
-- grows large enough to matter; no automatic pruning job is set up here.

CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
    event_id     TEXT PRIMARY KEY,
    event_type   TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_processed_at
    ON public.stripe_webhook_events (processed_at);

COMMENT ON TABLE public.stripe_webhook_events IS
    'Processed Stripe webhook event ids, for idempotent at-least-once delivery handling.';
