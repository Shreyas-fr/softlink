#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3001}"
API_KEY="${API_KEY:-os_demo_transporter_key_2026}"
ENDPOINT="${BASE_URL%/}/api/v1/oneship/webhooks/events"

DUPLICATE=false
for arg in "$@"; do
  if [[ "$arg" == "--duplicate" ]]; then
    DUPLICATE=true
  fi
done

PAYLOAD='{"external_shipment_id":"FWD-1024","event":"ARRIVED_AT_PORT","timestamp":"2026-11-29T09:30:00Z","source":"transporter_system"}'
WEBHOOK_HMAC_SECRET="${WEBHOOK_HMAC_SECRET:-}"

send_event() {
  local label="$1"
  local response
  local -a extra_headers=()

  if [[ -n "$WEBHOOK_HMAC_SECRET" ]]; then
    local sig_hex
    sig_hex="$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac "$WEBHOOK_HMAC_SECRET" | awk '{print $NF}')"
    extra_headers+=(-H "X-Webhook-Signature: sha256=${sig_hex}")
  fi

  response="$(curl -sS -w $'\n%{http_code}' -X POST "$ENDPOINT" \
    -H "Content-Type: application/json" \
    -H "X-API-Key: ${API_KEY}" \
    "${extra_headers[@]}" \
    -d "$PAYLOAD")"

  local http_code
  http_code="$(printf '%s\n' "$response" | tail -n 1)"
  local body
  body="$(printf '%s\n' "$response" | sed '$d')"

  echo "[$label] HTTP ${http_code}"
  echo "$body"
  LAST_HTTP_CODE="$http_code"
}

LAST_HTTP_CODE=""
send_event "request-1"

if [[ "$DUPLICATE" == "true" ]]; then
  echo ""
  send_event "request-2 (duplicate)"
  if [[ "$LAST_HTTP_CODE" != "409" ]]; then
    echo "ERROR: Expected HTTP 409 on duplicate delivery, got HTTP ${LAST_HTTP_CODE}" >&2
    exit 1
  fi
  echo "Verified duplicate webhook rejected with HTTP 409."
fi
