#!/usr/bin/env bash
# Read-only drift check: diffs live gcloud state against what `dev` expects.
# Never mutates anything — every gcloud call below is a `list`/`describe`.
#
# Usage: scripts/gcp-verify.sh
#
# Exits 0 if everything matches, non-zero if any check fails (drift found)
# or if gcloud/project access is unavailable.
set -euo pipefail

# --- config -------------------------------------------------------------
readonly PROJECT="odin-deepfake"
readonly REGION="us-central1"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ROOT
readonly INFRA_DOC="${ROOT}/docs/gcp-infra.md"

# Env var names gcp-deploy.sh sets on each service (names only — values are
# either dynamic (URLs looked up at deploy time) or secret refs, so this
# checks presence, not value equality). Keep in sync with deploy_backend()
# / deploy_agent() in scripts/gcp-deploy.sh.
readonly BACKEND_REQUIRED_ENV_VARS=(
  REDIS_URL AGENT_BASE_URL AGENT_AUTH_ENABLED
  GCS_BUCKET GCS_THUMBNAILS_BUCKET THUMBNAIL_CDN_BASE
  PUBSUB_PROJECT_ID PUBSUB_TOPIC PUBSUB_PUSH_AUDIENCE
  PUBSUB_PUSH_DEAD_LETTER_AUDIENCE PUBSUB_PUSH_SERVICE_ACCOUNT
  CHECK_FIRST_ENABLED USER_DB_ENABLED SUPABASE_URL CORS_ALLOW_ORIGINS
  STRIPE_CHECKOUT_SUCCESS_URL STRIPE_CHECKOUT_CANCEL_URL STRIPE_PORTAL_RETURN_URL
)
readonly BACKEND_REQUIRED_SECRETS=(
  SUPABASE_JWT_SECRET DATABASE_URL STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET STRIPE_PRICE_ID
)
readonly AGENT_REQUIRED_ENV_VARS=(
  GEMINI_USE_VERTEX GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION GCS_BUCKET
)

# --- output helpers -------------------------------------------------------

PASS_COUNT=0
FAIL_COUNT=0

usage() {
  sed -n '2,7p' "${BASH_SOURCE[0]}"
}

err() {
  echo "error: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || err "$1 is required but not on PATH"
}

pass() {
  echo "PASS  $*"
  PASS_COUNT=$((PASS_COUNT + 1))
}

fail() {
  echo "FAIL  $*"
  FAIL_COUNT=$((FAIL_COUNT + 1))
}

preflight() {
  require_cmd gcloud
  require_cmd jq
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 \
    || err "cannot access project '$PROJECT' — check 'gcloud auth login' and IAM permissions"
}

# --- checks -----------------------------------------------------------

check_images() {
  local repo_tip svc image tag
  repo_tip="$(git -C "$ROOT" rev-parse --short HEAD)"
  for svc in odin-agent odin-backend odin-landing; do
    image="$(gcloud run services describe "$svc" --project="$PROJECT" --region="$REGION" \
      --format='value(spec.template.spec.containers[0].image)' 2>/dev/null)" || {
      fail "$svc: could not describe service"
      continue
    }
    tag="${image##*:}"
    if [[ "$tag" == "$repo_tip" ]]; then
      pass "$svc: image tag ($tag) matches repo tip"
    else
      fail "$svc: image tag ($tag) does not match repo tip ($repo_tip)"
    fi
  done
}

check_env_vars() {
  local svc="$1"
  shift
  local -a required=("$@")
  local live_env var found

  live_env="$(gcloud run services describe "$svc" --project="$PROJECT" --region="$REGION" \
    --format='json(spec.template.spec.containers[0].env)' 2>/dev/null)" || {
    fail "$svc: could not describe service for env var check"
    return
  }

  for var in "${required[@]}"; do
    found="$(echo "$live_env" | jq -r --arg name "$var" \
      '.spec.template.spec.containers[0].env // [] | any(.name == $name)')"
    if [[ "$found" == "true" ]]; then
      pass "$svc: env var $var is set"
    else
      fail "$svc: env var $var is missing"
    fi
  done
}

check_memorystore() {
  local count section_text
  count="$(gcloud redis instances list --project="$PROJECT" --region="$REGION" \
    --format='value(name)' 2>/dev/null | wc -l | tr -d ' ')"

  if [[ ! -f "$INFRA_DOC" ]]; then
    fail "memorystore: $INFRA_DOC not found, cannot determine what dev expects"
    return
  fi

  # Pull just the Memorystore section (between its heading and the next '## ').
  section_text="$(awk '/^## Memorystore/{flag=1; next} /^## /{flag=0} flag' "$INFRA_DOC")"

  if echo "$section_text" | grep -q '^\*\*Deleted\.\*\*'; then
    if [[ "$count" == "0" ]]; then
      pass "memorystore: docs say deleted, live list returns 0 items"
    else
      fail "memorystore: docs say deleted, but live list returns $count instance(s) — docs are stale"
    fi
  else
    if [[ "$count" != "0" ]]; then
      pass "memorystore: docs say provisioned, live list returns $count instance(s)"
    else
      fail "memorystore: docs say provisioned, but live list returns 0 instances — docs are stale"
    fi
  fi
}

check_pubsub_audience() {
  local sub="$1" expected_path="$2" project_number backend_url expected actual
  project_number="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)' 2>/dev/null)" || {
    fail "pubsub: could not look up project number for audience check"
    return
  }
  backend_url="https://odin-backend-${project_number}.${REGION}.run.app"
  expected="${backend_url}${expected_path}"

  actual="$(gcloud pubsub subscriptions describe "$sub" --project="$PROJECT" \
    --format='value(pushConfig.oidcToken.audience)' 2>/dev/null)" || {
    fail "pubsub: could not describe subscription $sub"
    return
  }

  if [[ "$actual" == "$expected" ]]; then
    pass "pubsub: $sub push audience matches ($actual)"
  else
    fail "pubsub: $sub push audience is '$actual', expected '$expected'"
  fi
}

check_pubsub_publisher_binding() {
  local topic="$1" member="$2" has_binding
  has_binding="$(gcloud pubsub topics get-iam-policy "$topic" --project="$PROJECT" \
    --format='json' 2>/dev/null | jq -r --arg member "$member" \
    '.bindings // [] | any(.role == "roles/pubsub.publisher" and (.members // [] | index($member) != null))')" || {
    fail "pubsub: could not get IAM policy for topic $topic"
    return
  }

  if [[ "$has_binding" == "true" ]]; then
    pass "pubsub: $member has roles/pubsub.publisher on $topic"
  else
    fail "pubsub: $member is missing roles/pubsub.publisher on $topic"
  fi
}

# --- main -------------------------------------------------------------

main() {
  case "${1:-}" in
    -h|--help) usage; exit 0 ;;
  esac

  preflight

  echo "Checking Cloud Run images vs repo tip ($(git -C "$ROOT" rev-parse --short HEAD))..."
  check_images
  echo

  echo "Checking odin-backend required env vars..."
  check_env_vars odin-backend "${BACKEND_REQUIRED_ENV_VARS[@]}" "${BACKEND_REQUIRED_SECRETS[@]}"
  echo

  echo "Checking odin-agent required env vars..."
  check_env_vars odin-agent "${AGENT_REQUIRED_ENV_VARS[@]}"
  echo

  echo "Checking Memorystore instance presence vs docs/gcp-infra.md..."
  check_memorystore
  echo

  echo "Checking Pub/Sub push audiences..."
  check_pubsub_audience df-jobs-push /v1/jobs/push
  check_pubsub_audience df-jobs-dlq-push /v1/jobs/push/dead-letter
  echo

  echo "Checking Pub/Sub publisher IAM bindings..."
  check_pubsub_publisher_binding df-jobs "serviceAccount:odin-backend@${PROJECT}.iam.gserviceaccount.com"
  echo

  echo "-----------------------------------------------------------"
  echo "Summary: $PASS_COUNT passed, $FAIL_COUNT failed"

  if [[ "$FAIL_COUNT" -gt 0 ]]; then
    echo "Drift detected — see FAIL lines above."
    exit 1
  fi
  echo "No drift detected."
}

main "$@"
