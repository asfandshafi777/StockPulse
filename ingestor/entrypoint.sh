#!/bin/sh
# Cron-triggered ingestor: one short-lived run at start-up (so the dashboard has data at once),
# then supercronic starts a fresh `python ingest.py` process every INGEST_INTERVAL_MIN minutes.
INTERVAL="${INGEST_INTERVAL_MIN:-5}"
case "$INTERVAL" in ''|*[!0-9]*|0) echo "INGEST_INTERVAL_MIN must be a positive whole number; using 5"; INTERVAL=5;; esac
echo "*/${INTERVAL} * * * * python /app/ingest.py" > /tmp/crontab
python ingest.py || echo "initial ingest failed (will retry on schedule)"
# Absolute path is required: as PID 1 supercronic re-executes itself via argv[0], which fails for a bare name.
exec /usr/local/bin/supercronic /tmp/crontab
