#!/usr/bin/env bash
# Read-only measurement pull for Phase 3 of PRODUCTION_READINESS_PLAN.md.
# Never mutates anything — every gcloud call below is a `list`/`describe`/`read`.
#
# Run this *after* `scripts/gcp-deploy.sh all all` has put live traffic on the
# stack. It pulls the numbers #63 needs to decide whether check-history SSE
# should become polling, plus the latency (#44/#45) and logging (#46)
# checkboxes Phase 3 defers until there is real traffic to measure.
#
# Usage: scripts/gcp-measure.sh [--project=PROJECT] [--region=REGION] [--window-minutes=N]
#   PROJECT/REGION default to odin-deepfake/us-central1 (override via env vars
#   or the flags above). WINDOW_MINUTES (default 60) sets how far back the
#   Monitoring/Logging queries look.
#
# Example: scripts/gcp-measure.sh --window-minutes=180
set -euo pipefail

# --- config -------------------------------------------------------------
PROJECT="${PROJECT:-odin-deepfake}"
REGION="${REGION:-us-central1}"
WINDOW_MINUTES="${WINDOW_MINUTES:-60}"
readonly REDIS_INSTANCE="odin-redis"
# Ceilings from scripts/gcp-deploy.sh — kept here as plain numbers rather than
# re-parsed from the deploy script, so update both places if those flags move.
readonly BACKEND_CONCURRENCY=80
readonly BACKEND_MAX_INSTANCES=10
readonly BACKEND_CPU=2
readonly BACKEND_FLEET_CEILING=$((BACKEND_CONCURRENCY * BACKEND_MAX_INSTANCES))

usage() {
  sed -n '2,14p' "${BASH_SOURCE[0]}"
}

err() {
  echo "error: $*" >&2
  exit 1
}

warn() {
  echo "warn:  $*" >&2
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || err "$1 is required but not on PATH"
}

ACCESS_TOKEN=""

preflight() {
  require_cmd gcloud
  require_cmd jq
  require_cmd curl
  gcloud projects describe "$PROJECT" >/dev/null 2>&1 \
    || err "cannot access project '$PROJECT' — check 'gcloud auth login' and IAM permissions"
  # gcloud has no `monitoring time-series list` command in any track (stable, beta, or
  # alpha) — timeSeries.list is only reachable via the raw Monitoring REST API.
  ACCESS_TOKEN="$(gcloud auth print-access-token 2>/dev/null)" \
    || err "could not get an access token via 'gcloud auth print-access-token'"
}

# RFC3339 "N minutes ago", portable across GNU date (Linux / Cloud Shell) and
# BSD date (macOS).
minutes_ago() {
  local mins="$1"
  if date -u -d '-1 minute' >/dev/null 2>&1; then
    date -u -d "-${mins} minutes" +%Y-%m-%dT%H:%M:%SZ
  else
    date -u -v-"${mins}"M +%Y-%m-%dT%H:%M:%SZ
  fi
}

now_iso() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

section() {
  echo
  echo "=== $* ==="
}

# Fetches a time series and prints it as a JSON points array, or "[]" on no
# data / error (with a warning on stderr for the latter).
# $1: metric type, $2: extra filter clause (ANDed in), $3: aligner (optional)
fetch_timeseries() {
  local metric="$1" extra_filter="$2" aligner="${3:-}"
  local filter="metric.type=\"${metric}\" AND resource.labels.project_id=\"${PROJECT}\""
  [[ -n "$extra_filter" ]] && filter="${filter} AND ${extra_filter}"

  local args=(
    -s -G "https://monitoring.googleapis.com/v3/projects/${PROJECT}/timeSeries"
    -H "Authorization: Bearer ${ACCESS_TOKEN}"
    --data-urlencode "filter=${filter}"
    --data-urlencode "interval.startTime=$(minutes_ago "$WINDOW_MINUTES")"
    --data-urlencode "interval.endTime=$(now_iso)"
    --data-urlencode "view=FULL"
  )
  if [[ -n "$aligner" ]]; then
    args+=(
      --data-urlencode "aggregation.alignmentPeriod=$((WINDOW_MINUTES * 60))s"
      --data-urlencode "aggregation.perSeriesAligner=${aligner}"
      --data-urlencode "aggregation.crossSeriesReducer=REDUCE_NONE"
    )
  fi

  local response api_error
  response="$(curl "${args[@]}" 2>/dev/null)" || { echo "[]"; return; }
  api_error="$(echo "$response" | jq -r '.error.message // empty' 2>/dev/null || true)"
  if [[ -n "$api_error" ]]; then
    warn "Monitoring API error for ${metric}: ${api_error}"
    echo "[]"
    return
  fi
  echo "$response" | jq -c '.timeSeries // []' 2>/dev/null || echo "[]"
}

# --- measurements -----------------------------------------------------

measure_backend_concurrency() {
  section "1. Check-history SSE capacity vs concurrency ceiling (#63)"
  echo "Ceiling: --concurrency=${BACKEND_CONCURRENCY} x --max-instances=${BACKEND_MAX_INSTANCES} = ${BACKEND_FLEET_CEILING} concurrent requests fleet-wide."
  echo "(This counts ALL odin-backend requests, not just SSE streams — a busy non-stream"
  echo " endpoint would also show up here. Cross-check with the stream-open count below.)"

  local ts max_val
  # DELTA/DISTRIBUTION-valued metric — ALIGN_MAX isn't a legal aligner for it (the API
  # rejects it outright); ALIGN_PERCENTILE_99 approximates peak concurrency instead.
  # metric.labels.state=active excludes the "idle" series (spare capacity, not load).
  ts="$(fetch_timeseries "run.googleapis.com/container/max_request_concurrencies" \
    'resource.labels.service_name="odin-backend" AND metric.labels.state="active"' "ALIGN_PERCENTILE_99")"
  max_val="$(echo "$ts" | jq -r '[.[].points[]?.value.doubleValue // .[].points[]?.value.int64Value] | map(select(. != null)) | max // empty')"

  if [[ -z "$max_val" ]]; then
    warn "no max_request_concurrencies data in the last ${WINDOW_MINUTES}m — either no traffic yet, or metrics haven't propagated."
  else
    echo "Observed max concurrent requests (odin-backend, last ${WINDOW_MINUTES}m): ${max_val}"
    echo "  -> $(awk -v v="$max_val" -v c="$BACKEND_FLEET_CEILING" 'BEGIN{printf "%.1f%%", (v/c)*100}') of the ${BACKEND_FLEET_CEILING} ceiling."
  fi

  echo
  echo "Stream-open count (proxy for concurrent streams — a rough count of GET"
  echo "/v1/me/checks/events requests started in the window, not true concurrency):"
  local count
  count="$(gcloud logging read \
    "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"odin-backend\" AND httpRequest.requestUrl:\"/v1/me/checks/events\"" \
    --project="$PROJECT" --freshness="${WINDOW_MINUTES}m" --format='value(timestamp)' 2>/dev/null | wc -l | tr -d ' ')"
  echo "  ${count} stream-open log entries in the last ${WINDOW_MINUTES}m."
  echo "  (For true concurrency, correlate stream-open/stream-close timestamps, or add an"
  echo "   app-level gauge next to the #49 per-user counter — this script only has logs/metrics to work with.)"

  local instances
  instances="$(gcloud run services describe odin-backend --project="$PROJECT" --region="$REGION" \
    --format='value(status.traffic[0].latestRevision)' 2>/dev/null || true)"
  echo
  echo "Live revision: ${instances:-<could not describe odin-backend>}"
}

measure_redis_connections() {
  section "2. Redis/Memorystore connection count vs instance limit"

  local desc host tier size_gb state
  desc="$(gcloud redis instances describe "$REDIS_INSTANCE" --project="$PROJECT" --region="$REGION" \
    --format='json(host,tier,memorySizeGb,state)' 2>/dev/null)" || {
    warn "could not describe Memorystore instance '${REDIS_INSTANCE}' — has Phase 3 recreated it yet?"
    return
  }
  host="$(echo "$desc" | jq -r '.host // "unknown"')"
  tier="$(echo "$desc" | jq -r '.tier // "unknown"')"
  size_gb="$(echo "$desc" | jq -r '.memorySizeGb // "unknown"')"
  state="$(echo "$desc" | jq -r '.state // "unknown"')"
  echo "Instance: ${REDIS_INSTANCE}  host=${host}  tier=${tier}  size=${size_gb}GiB  state=${state}"
  echo "(gcloud does not expose a max-clients field directly — cross-reference the"
  echo " connection limit for this tier/size against the Memorystore for Redis docs.)"

  local ts max_val redis_resource_id
  # resource.labels.instance_id on redis_instance is the full resource path, not the
  # bare instance name — an exact match on just "$REDIS_INSTANCE" never matches.
  redis_resource_id="projects/${PROJECT}/locations/${REGION}/instances/${REDIS_INSTANCE}"
  ts="$(fetch_timeseries "redis.googleapis.com/clients/connected" \
    "resource.labels.instance_id=\"${redis_resource_id}\"" "ALIGN_MAX")"
  max_val="$(echo "$ts" | jq -r '[.[].points[]?.value.doubleValue // .[].points[]?.value.int64Value] | map(select(. != null)) | max // empty')"

  if [[ -z "$max_val" ]]; then
    warn "no redis.googleapis.com/clients/connected data in the last ${WINDOW_MINUTES}m."
  else
    echo "Observed max connected clients (last ${WINDOW_MINUTES}m): ${max_val}"
  fi
}

measure_backend_cpu_seconds() {
  section "3. Cloud Run CPU-seconds for odin-backend (idle-stream cost eyeball)"

  local ts total
  ts="$(fetch_timeseries "run.googleapis.com/container/billable_instance_time" \
    'resource.labels.service_name="odin-backend"' "ALIGN_SUM")"
  total="$(echo "$ts" | jq -r '[.[].points[]?.value.doubleValue // .[].points[]?.value.int64Value] | map(select(. != null)) | add // empty')"

  if [[ -z "$total" ]]; then
    warn "no billable_instance_time data in the last ${WINDOW_MINUTES}m."
    return
  fi
  echo "Billable instance-seconds (last ${WINDOW_MINUTES}m): ${total}"
  echo "Approx CPU-seconds (instance-seconds x --cpu=${BACKEND_CPU}): $(awk -v t="$total" -v c="$BACKEND_CPU" 'BEGIN{printf "%.1f", t*c}')"
  echo "(This is fleet-wide, not stream-attributed — compare against a quiet window with"
  echo " no open SSE streams to eyeball how much idle streams alone are costing.)"
}

measure_agent_latency() {
  section "4. backend->agent latency p50/p95 (#44/#45 checkboxes)"
  echo "Uses odin-agent's own request_latencies — its only caller is odin-backend, so this"
  echo "is effectively the backend->agent call latency."

  local p50_ts p95_ts p50 p95
  p50_ts="$(fetch_timeseries "run.googleapis.com/request_latencies" \
    'resource.labels.service_name="odin-agent"' "ALIGN_PERCENTILE_50")"
  p95_ts="$(fetch_timeseries "run.googleapis.com/request_latencies" \
    'resource.labels.service_name="odin-agent"' "ALIGN_PERCENTILE_95")"

  p50="$(echo "$p50_ts" | jq -r '[.[].points[]?.value.doubleValue] | map(select(. != null)) | last // empty')"
  p95="$(echo "$p95_ts" | jq -r '[.[].points[]?.value.doubleValue] | map(select(. != null)) | last // empty')"

  if [[ -z "$p50" && -z "$p95" ]]; then
    warn "no request_latencies data for odin-agent in the last ${WINDOW_MINUTES}m."
  else
    echo "p50: ${p50:-<no data>} ms"
    echo "p95: ${p95:-<no data>} ms"
  fi
}

check_agent_logs_reaching_cloud_logging() {
  section "5. Agent request logs reaching Cloud Logging (#46)"

  local sample_count
  sample_count="$(gcloud logging read \
    "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"odin-agent\"" \
    --project="$PROJECT" --freshness="${WINDOW_MINUTES}m" --format='value(timestamp)' 2>/dev/null | wc -l | tr -d ' ')"

  if [[ "$sample_count" == "0" ]]; then
    warn "no odin-agent log entries found in the last ${WINDOW_MINUTES}m — either no traffic yet,"
    warn "or agent request logging (#46) is still not reaching Cloud Logging. Re-run with"
    warn "traffic on the stack, or widen --window-minutes, before treating this as a failure."
  else
    echo "PASS: ${sample_count} odin-agent log entries in the last ${WINDOW_MINUTES}m."
    echo "Sample of most recent entries:"
    gcloud logging read \
      "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"odin-agent\"" \
      --project="$PROJECT" --freshness="${WINDOW_MINUTES}m" --limit=5 \
      --format='table(timestamp, httpRequest.requestMethod, httpRequest.requestUrl, httpRequest.status, httpRequest.latency)' \
      2>/dev/null || true
  fi
}

# --- main -------------------------------------------------------------

main() {
  for arg in "$@"; do
    case "$arg" in
      --project=*) PROJECT="${arg#*=}" ;;
      --region=*) REGION="${arg#*=}" ;;
      --window-minutes=*) WINDOW_MINUTES="${arg#*=}" ;;
      -h|--help) usage; exit 0 ;;
      *) err "unknown argument '$arg' (want --project=/--region=/--window-minutes=)" ;;
    esac
  done
  readonly PROJECT REGION WINDOW_MINUTES

  preflight

  echo "Measuring project='${PROJECT}' region='${REGION}' window=last ${WINDOW_MINUTES}m"
  echo "(read-only: no gcloud mutation commands are issued by this script)"

  measure_backend_concurrency
  measure_redis_connections
  measure_backend_cpu_seconds
  measure_agent_latency
  check_agent_logs_reaching_cloud_logging

  section "Done"
  echo "Feed these numbers into #63 (SSE vs polling), the #44/#45 latency checkboxes, and"
  echo "the #46 verification checkbox in PRODUCTION_READINESS_PLAN.md's Phase 3 section."
}

main "$@"
