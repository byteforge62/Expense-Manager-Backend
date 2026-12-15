#!/usr/bin/env bash
#
# Pings the deployed backend so a free Render instance does not sleep.
#
# Render stops an idle free instance after 15 minutes and needs 30-60 seconds
# to start it again — longer than the 25 seconds the Vercel edge proxy allows,
# so the first sign-in after a long idle time fails. A ping every 5 minutes
# keeps the instance up.
#
# One run is one long job (5h50m by default). GitHub starts scheduled workflows
# hours late and only a few times a day, so the workflow queues the next run
# itself when this one ends. The job writes every ping to the console and to
# the run summary, so the record stays visible after the log expires.
#
# Environment:
#   BACKEND_URL            backend origin (default: the deployed service)
#   KEEP_WARM_MINUTES      how long to keep pinging (default: 350 = 5h50m)
#   PING_INTERVAL_SECONDS  pause between pings (default: 300)
#   GITHUB_STEP_SUMMARY    written when the runner provides it
set -uo pipefail

url="${BACKEND_URL:-https://expense-manager-backend-cxbo.onrender.com}"
url="${url%/}/health"
minutes="${KEEP_WARM_MINUTES:-350}"
interval="${PING_INTERVAL_SECONDS:-300}"
summary="${GITHUB_STEP_SUMMARY:-}"
body_file="${TMPDIR:-/tmp}/keep-warm-health.json"

end=$((SECONDS + minutes * 60))
ok=0
failed=0
missed=0

row() {
  # Console line for the job log, plus a table row for the run summary.
  echo "$1"
  if [ -n "$summary" ]; then
    echo "$2" >>"$summary"
  fi
}

if [ -n "$summary" ]; then
  {
    echo "## Keep backend warm"
    echo
    echo "\`$url\` every ${interval}s for up to ${minutes} minutes."
    echo
    echo "| Time (UTC) | HTTP | Took | Result |"
    echo "| --- | --- | --- | --- |"
  } >>"$summary"
fi

echo "Pinging $url every ${interval}s for up to ${minutes} minutes."

while [ "$SECONDS" -lt "$end" ]; do
  stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  started=$SECONDS

  # A cold start can take a minute, so each attempt allows 120s.
  code="$(curl --silent --show-error --location \
    --max-time 120 \
    --output "$body_file" \
    --write-out '%{http_code}' \
    "$url" 2>/dev/null || echo 000)"
  took=$((SECONDS - started))

  if [ "$code" = "200" ] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "$body_file" 2>/dev/null; then
    ok=$((ok + 1))
    missed=0
    row "$stamp  HTTP $code  ${took}s  ok" "| $stamp | $code | ${took}s | ok |"
  else
    failed=$((failed + 1))
    missed=$((missed + 1))
    body="$(head -c 200 "$body_file" 2>/dev/null | tr '\n' ' ')"
    row "$stamp  HTTP $code  ${took}s  failed: $body" "| $stamp | $code | ${took}s | failed |"

    # Three misses in a row is a real outage, not a slow boot. Keep pinging:
    # ending the job here would break the chain and let the backend sleep.
    if [ "$missed" -eq 3 ]; then
      echo "::warning::Three pings in a row failed; the backend is not answering. Still pinging."
    fi
  fi

  # Do not oversleep past the end of this run.
  remaining=$((end - SECONDS))
  if [ "$remaining" -gt 0 ]; then
    if [ "$remaining" -lt "$interval" ]; then
      sleep "$remaining"
    else
      sleep "$interval"
    fi
  fi
done

echo "Loop finished: $ok ok, $failed failed."
if [ -n "$summary" ]; then
  {
    echo
    echo "**Loop finished:** $ok ok, $failed failed."
  } >>"$summary"
fi

# Exit non-zero only when nothing succeeded, so the workflow shows a failure
# for a completely dead backend while still queueing the next run.
if [ "$ok" -eq 0 ]; then
  exit 1
fi
