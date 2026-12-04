#!/usr/bin/env bash
set -euo pipefail

# Automated Midtrans settlement & abandoned-session reconciliation cron runner for Hostinger KVM 2.
# Example crontab entry (every 2 minutes):
# */2 * * * * APP_URL=http://127.0.0.1:3000 CRON_SECRET=your_secret /opt/sakura/scripts/vps/cron-reconcile.sh >> /var/log/sakura-reconcile.log 2>&1

APP_URL="${APP_URL:-http://127.0.0.1:3000}"
CRON_SECRET="${CRON_SECRET:-}"
ENDPOINT="${APP_URL%/}/api/cron/reconcile"

if [[ -n "$CRON_SECRET" ]]; then
  HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/sakura_reconcile_resp.json -w "%{http_code}" \
    -H "x-cron-secret: ${CRON_SECRET}" \
    "$ENDPOINT")
else
  HTTP_CODE=$(curl -sS --max-time 25 -o /tmp/sakura_reconcile_resp.json -w "%{http_code}" \
    "$ENDPOINT")
fi

TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
BODY=$(cat /tmp/sakura_reconcile_resp.json 2>/dev/null || true)

echo "[${TIMESTAMP}] GET ${ENDPOINT} -> HTTP ${HTTP_CODE} ${BODY}"

if [[ "$HTTP_CODE" -lt 200 || "$HTTP_CODE" -ge 300 ]]; then
  exit 1
fi
