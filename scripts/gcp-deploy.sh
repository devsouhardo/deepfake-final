#!/usr/bin/env bash
# Build/push/deploy the ODIN services to Cloud Run. See GCP_DEPLOY.md Steps 5-6.
#
# Usage: scripts/gcp-deploy.sh <service> <verb> [tag]
#   service: agent | backend | landing | all
#   verb:    build (docker build + push) | deploy (gcloud run deploy) | all
#   tag:     optional image tag override (defaults to $TAG env var, then git short SHA)
#
# Run this under `doppler run --project odin-deepfake --config prd --` so the
# stable config (SUPABASE_URL, SITE_URL, GCS_*, THUMBNAIL_CDN_BASE) and the
# five backend secrets below are injected from Doppler instead of manual
# shell exports. Doppler is the place to view/edit them; Secret Manager
# remains what Cloud Run actually reads at runtime (see sync_secrets_from_doppler).
#
# Example: doppler run --project odin-deepfake --config prd -- scripts/gcp-deploy.sh backend all
set -euo pipefail

# --- config -------------------------------------------------------------
readonly PROJECT="odin-deepfake"
readonly REGION="us-central1"
readonly REPO="us-central1-docker.pkg.dev/${PROJECT}/odin"
# GCS is reached with ADC via the workload service accounts — no keys, no endpoint.
readonly GCS_BUCKET="${GCS_BUCKET:-odin-frames}"
readonly GCS_THUMBNAILS_BUCKET="${GCS_THUMBNAILS_BUCKET:-odin-thumbnails}"
readonly THUMBNAIL_CDN_BASE="${THUMBNAIL_CDN_BASE:-https://storage.googleapis.com/odin-thumbnails}"
readonly ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  sed -n '2,9p' "${BASH_SOURCE[0]}"
}

err() {
  echo "error: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || err "$1 is required but not on PATH"
}

preflight() {
  require_cmd gcloud
  require_cmd docker
  require_cmd jq
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 \
    || err "cannot access project '$PROJECT' — check 'gcloud auth login' and IAM permissions"
}

# Secrets a human edits in Doppler (project odin-deepfake, config prd), synced
# into Secret Manager here so Cloud Run keeps reading them by --set-secrets
# reference — the actual values never appear on the gcloud command line or in
# a Cloud Run revision's plain env vars. Skipped (with a warning) if not
# running under `doppler run`, so a manual gcloud-only invocation still works
# against whatever Secret Manager already has.
readonly DOPPLER_SYNCED_SECRETS=(
  SUPABASE_JWT_SECRET
  DATABASE_URL
  STRIPE_SECRET_KEY
  STRIPE_WEBHOOK_SECRET
  STRIPE_PRICE_ID
  STRIPE_PRICE_ID_YEARLY
  STRIPE_PRICE_ID_TESTING
)

sync_secrets_from_doppler() {
  local name value current
  for name in "${DOPPLER_SYNCED_SECRETS[@]}"; do
    value="${!name:-}"
    if [[ -z "$value" ]]; then
      echo "warn: \$${name} is not set — not running under 'doppler run'? Leaving Secret Manager's current version as-is." >&2
      continue
    fi
    current="$(gcloud secrets versions access latest --secret="$name" --project="$PROJECT" 2>/dev/null || true)"
    if [[ "$current" == "$value" ]]; then
      continue
    fi
    printf '%s' "$value" | gcloud secrets versions add "$name" --project="$PROJECT" --data-file=- >/dev/null
    echo "synced $name from Doppler -> Secret Manager (new version)"
  done
}

image_uri() {
  echo "${REPO}/$1:${TAG}"
}

# --- build & push ---------------------------------------------------------

build_and_push() {
  local service="$1" uri
  uri="$(image_uri "$service")"

  case "$service" in
    agent|backend)
      # Both Python images COPY common/ into /app, so the build context must
      # be the repo root, not the service dir (GCP_DEPLOY.md Step 5).
      docker build --platform linux/amd64 -f "${ROOT}/${service}/Dockerfile" -t "$uri" "$ROOT"
      ;;
    landing)
      docker build --platform linux/amd64 -t "$uri" \
        --build-arg "SITE_URL=${SITE_URL:-}" "${ROOT}/landing"
      ;;
    *)
      err "unknown service '$service'"
      ;;
  esac

  docker push "$uri"
}

# --- deploy ---------------------------------------------------------------

lookup_redis_host() {
  gcloud redis instances describe odin-redis --project="$PROJECT" --region="$REGION" \
    --format='value(host)' 2>/dev/null \
    || err "could not look up Memorystore instance 'odin-redis' — has it been created (GCP_DEPLOY.md Step 3)?"
}

lookup_agent_url() {
  gcloud run services describe odin-agent --project="$PROJECT" --region="$REGION" \
    --format='value(status.url)' 2>/dev/null \
    || err "could not look up the 'odin-agent' Cloud Run URL — deploy the agent before the backend"
}

lookup_project_number() {
  gcloud projects describe "$PROJECT" --format='value(projectNumber)' 2>/dev/null \
    || err "could not look up the project number for '$PROJECT'"
}

# `gcloud run deploy` normally routes 100% traffic to the revision it just
# created -- but if the service's traffic was ever pinned to a named revision
# (e.g. a manual `update-traffic --to-revisions=...` during ad-hoc production
# verification) instead of the LATEST tag, a later deploy can silently leave
# live traffic on the old revision while still exiting 0. Caught this once on
# odin-backend after a manual verification pass pinned it — see LOG.md.
verify_traffic() {
  local service="$1" on_latest
  on_latest="$(gcloud run services describe "$service" --project="$PROJECT" --region="$REGION" \
    --format='json(status.traffic)' | jq -r '[.status.traffic[]? | select(.percent == 100)][0].latestRevision // false')"
  [[ "$on_latest" == "true" ]] || err "$service: deployed, but 100% live traffic is not tracking LATEST -- fix with: gcloud run services update-traffic $service --project=$PROJECT --region=$REGION --to-latest"
}

deploy_agent() {
  local flags=(
    --project="$PROJECT"
    --region="$REGION"
    --image="$(image_uri agent)"
    --service-account="odin-agent@${PROJECT}.iam.gserviceaccount.com"
    # Publicly routable but IAM-gated: only the backend's service account can
    # call it (see the invoker binding below). private ingress can't be
    # reached over Direct VPC egress with private-ranges-only.
    --ingress=all
    --no-allow-unauthenticated
    --port=8002
    --cpu=1
    # server.py reads the whole request body into memory with no cap.
    --memory=2Gi
    # matches the agent's internal ThreadPoolExecutor(MAX_CONCURRENT_REQUESTS=8).
    --concurrency=8
    --timeout=300
    --min-instances=0
    --max-instances=20
    --set-env-vars="GEMINI_USE_VERTEX=true,GOOGLE_CLOUD_PROJECT=${PROJECT},GOOGLE_CLOUD_LOCATION=${GOOGLE_CLOUD_LOCATION:-global},GCS_BUCKET=${GCS_BUCKET}"
  )
  gcloud run deploy odin-agent "${flags[@]}"
  verify_traffic odin-agent

  gcloud run services add-iam-policy-binding odin-agent \
    --project="$PROJECT" --region="$REGION" \
    --member="serviceAccount:odin-backend@${PROJECT}.iam.gserviceaccount.com" \
    --role=roles/run.invoker
}

deploy_backend() {
  sync_secrets_from_doppler
  local redis_host agent_url project_number push_audience push_dead_letter_audience
  redis_host="${REDIS_HOST:-$(lookup_redis_host)}"
  agent_url="${AGENT_BASE_URL:-$(lookup_agent_url)}"
  # Cloud Run's default URL is deterministic (https://SERVICE-PROJECT_NUMBER.REGION.run.app),
  # so the push audience is known before the backend's first deploy — no chicken-and-egg
  # with looking up its own service URL. See docs/gcp-infra.md for the subscription config
  # that has to match this exactly.
  project_number="${PROJECT_NUMBER:-$(lookup_project_number)}"
  local backend_url="https://odin-backend-${project_number}.${REGION}.run.app"
  push_audience="${backend_url}/v1/jobs/push"
  # df-jobs-dlq-push signs its OIDC token with its own URL as the audience, not the
  # main push subscription's — the two routes need different expected audiences.
  push_dead_letter_audience="${backend_url}/v1/jobs/push/dead-letter"

  # No deterministic default exists for this one (unlike backend_url/agent_url
  # above) — Supabase project URLs are opaque. Fail loud rather than silently
  # shipping ES256 JWT verification (auth.py:_jwks_url) disabled for every
  # real user session, the same way preflight fails fast on gcloud access.
  local supabase_url="${SUPABASE_URL:?SUPABASE_URL is required (Project Settings -> API -> URL) to verify Supabase ES256 session tokens}"

  # GET /v1/me/checks/events is bounded to CHECK_HISTORY_STREAM_SECONDS (#49)
  # rather than unbounded — read the same default the backend uses
  # (backend/src/deepfake_backend/config.py) so the two can't drift apart.
  local check_history_stream_seconds="${CHECK_HISTORY_STREAM_SECONDS:-720}"
  # Cloud Run's request timeout must stay above the stream deadline with
  # clear headroom, or Cloud Run cuts the SSE stream before it closes
  # cleanly, defeating the clean-close reconnect path added in #49.
  local backend_timeout=$((check_history_stream_seconds + 120))

  local flags=(
    --project="$PROJECT"
    --region="$REGION"
    --image="$(image_uri backend)"
    --service-account="odin-backend@${PROJECT}.iam.gserviceaccount.com"
    --allow-unauthenticated
    --port=8003
    --cpu=2
    --memory=2Gi
    --concurrency=80
    --network=default
    --subnet=default
    --vpc-egress=private-ranges-only
    # T8: jobs run via Pub/Sub push (routes/jobs.py:push_job) instead of an
    # in-process poll loop, so the backend scales to zero like everything
    # else — no --no-cpu-throttling, no --min-instances=1. That pairing was
    # the entire $104.75/mo idle cost; do not put it back.
    --min-instances=0
    --max-instances=10
    --timeout="${backend_timeout}"
    # One --set-env-vars only: gcloud keeps the last flag and silently drops earlier
    # ones. ^;^ switches the delimiter to ';' so URLs containing commas stay intact.
    # AGENT_AUTH_ENABLED defaults to false so local dev works against a plain HTTP
    # agent; on Cloud Run the agent is --no-allow-unauthenticated, so without this
    # every backend->agent call 403s.
    # CHECK_FIRST_ENABLED/USER_DB_ENABLED default to false in Settings (local dev has
    # no Postgres) — without setting them true here, prod silently ships with
    # accounts, billing and check-first all disabled (issue #40). CORS_ALLOW_ORIGINS
    # reuses SITE_URL, the same landing-domain input build_and_push already takes.
    --set-env-vars="^;^REDIS_URL=redis://${redis_host}:6379/0;AGENT_BASE_URL=${agent_url};AGENT_AUTH_ENABLED=true;GCS_BUCKET=${GCS_BUCKET};GCS_THUMBNAILS_BUCKET=${GCS_THUMBNAILS_BUCKET};THUMBNAIL_CDN_BASE=${THUMBNAIL_CDN_BASE};PUBSUB_PROJECT_ID=${PROJECT};PUBSUB_TOPIC=df-jobs;PUBSUB_PUSH_AUDIENCE=${push_audience};PUBSUB_PUSH_DEAD_LETTER_AUDIENCE=${push_dead_letter_audience};PUBSUB_PUSH_SERVICE_ACCOUNT=odin-backend@${PROJECT}.iam.gserviceaccount.com;CHECK_FIRST_ENABLED=true;USER_DB_ENABLED=true;DATABASE_USE_TRANSACTION_POOLER=true;SUPABASE_URL=${supabase_url};CORS_ALLOW_ORIGINS=${CORS_ALLOW_ORIGINS:-${SITE_URL:-}};STRIPE_CHECKOUT_SUCCESS_URL=${STRIPE_CHECKOUT_SUCCESS_URL:-${backend_url}/billing/return/success};STRIPE_CHECKOUT_CANCEL_URL=${STRIPE_CHECKOUT_CANCEL_URL:-${backend_url}/billing/return/cancel};STRIPE_PORTAL_RETURN_URL=${STRIPE_PORTAL_RETURN_URL:-${backend_url}/billing/return/portal}${EXTRA_ENV_VARS:+;${EXTRA_ENV_VARS}}"
    # Secret values live in Secret Manager (GCP_DEPLOY.md Step 4) — never
    # hardcoded here, only the secret names.
    --set-secrets="SUPABASE_JWT_SECRET=SUPABASE_JWT_SECRET:latest,DATABASE_URL=DATABASE_URL:latest,STRIPE_SECRET_KEY=STRIPE_SECRET_KEY:latest,STRIPE_WEBHOOK_SECRET=STRIPE_WEBHOOK_SECRET:latest,STRIPE_PRICE_ID=STRIPE_PRICE_ID:latest,STRIPE_PRICE_ID_YEARLY=STRIPE_PRICE_ID_YEARLY:latest,STRIPE_PRICE_ID_TESTING=STRIPE_PRICE_ID_TESTING:latest"
  )
  gcloud run deploy odin-backend "${flags[@]}"
  verify_traffic odin-backend

  # pubsub_client.publish_job needs this to enqueue at all — without it every
  # POST /v1/videos/{id}/frames 500s inside enqueue_job_if_absent. Idempotent;
  # re-granting on every deploy protects against the topic ever being
  # recreated and losing its IAM policy (df-jobs-dlq below doesn't need a
  # binding here — it's published to only by the Pub/Sub service agent).
  gcloud pubsub topics add-iam-policy-binding df-jobs \
    --project="$PROJECT" \
    --member="serviceAccount:odin-backend@${PROJECT}.iam.gserviceaccount.com" \
    --role="roles/pubsub.publisher" >/dev/null
}

deploy_landing() {
  local flags=(
    --project="$PROJECT"
    --region="$REGION"
    --image="$(image_uri landing)"
    --allow-unauthenticated
    --port=80
    --min-instances=0
    --memory=512Mi
  )
  gcloud run deploy odin-landing "${flags[@]}"
  verify_traffic odin-landing
}

# --- main -------------------------------------------------------------

main() {
  local service="${1:-}" verb="${2:-}"
  TAG="${3:-${TAG:-$(git -C "$ROOT" rev-parse --short HEAD)}}"
  readonly TAG

  case "$service" in
    agent|backend|landing|all) ;;
    -h|--help|"") usage; exit 0 ;;
    *) err "unknown service '$service' (want agent|backend|landing|all)" ;;
  esac
  case "$verb" in
    build|deploy|all) ;;
    *) err "unknown verb '$verb' (want build|deploy|all)" ;;
  esac

  preflight

  local services=("$service")
  [[ "$service" == "all" ]] && services=(agent backend landing)

  if [[ "$verb" == "build" || "$verb" == "all" ]]; then
    for svc in "${services[@]}"; do
      build_and_push "$svc"
    done
  fi
  if [[ "$verb" == "deploy" || "$verb" == "all" ]]; then
    # agent must exist before backend (backend deploy looks up its URL).
    for svc in "${services[@]}"; do
      "deploy_${svc}"
    done
  fi
}

main "$@"
