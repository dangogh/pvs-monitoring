#!/bin/bash
# Fetch hourly solar/load data from pvs-api for analysis.
# Usage: fetch-pvs-data.sh START_DATE END_DATE [api_url] [output_file]
# Dates are YYYY-MM-DD calendar days in the SITE's timezone, both inclusive.
# Requires GNU date (gdate from `brew install coreutils`, or date on Linux).
# Site timezone: $SITE_TZ if set, else "timezone" from <api_url>/api/config.

set -euo pipefail

if [[ $# -lt 2 ]]; then
  cat >&2 <<EOF
Usage: $0 START_DATE END_DATE [api_url] [output_file]
  Dates: YYYY-MM-DD in the site timezone, both inclusive
  api_url default: http://localhost:8081
  SITE_TZ=<IANA zone> overrides the zone reported by /api/config
  CURL_OPTS="--cacert ca.pem" (or -k) for an HTTPS pvs-api, as deployed installs run
Example: $0 2026-09-14 2026-10-12 http://localhost:8081 billing.json
EOF
  exit 1
fi

START_DATE=$1
END_DATE=$2
API_URL=${3:-http://localhost:8081}
OUTPUT_FILE=${4:-pvs_data_$(date +%Y%m%d_%H%M%S).json}

# pvs-api picks the bucket size from the span: <=48h gives 5-minute buckets,
# <=14d gives hourly, <=90d gives 6-hour. Every request must fall in the hourly band.
CHUNK_SECS=$((7 * 86400))
MIN_SPAN_SECS=$((3 * 86400))   # shorter requests are padded; output is trimmed after

DATE=$(command -v gdate || command -v date)
if ! "$DATE" --version 2>/dev/null | grep -q 'GNU coreutils'; then
  echo "Error: GNU date required (brew install coreutils, then gdate)" >&2
  exit 1
fi

for cmd in curl jq; do
  command -v "$cmd" >/dev/null || { echo "Error: $cmd not found" >&2; exit 1; }
done

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# curl_json URL DEST: GET a URL, keep the body in DEST, report URL and HTTP status on failure.
curl_json() {
  local code
  # shellcheck disable=SC2086  # CURL_OPTS is deliberately word-split
  code=$(curl -sS ${CURL_OPTS:-} -o "$2" -w '%{http_code}' "$1") || {
    echo "Error: request failed: $1" >&2
    return 1
  }
  if [[ $code != 200 ]]; then
    echo "Error: HTTP $code from $1" >&2
    head -c 300 "$2" >&2 || true
    return 1
  fi
}

if [[ -z ${SITE_TZ:-} ]]; then
  curl_json "$API_URL/api/config" "$TMP/config.json"
  SITE_TZ=$(jq -r '.timezone // empty' "$TMP/config.json")
  if [[ -z $SITE_TZ ]]; then
    echo "Error: $API_URL/api/config has no timezone; set SITE_TZ=<IANA zone>" >&2
    exit 1
  fi
fi

# GNU date treats an unknown zone as UTC without complaint, so check the zone exists.
if [[ ! -f /usr/share/zoneinfo/$SITE_TZ ]]; then
  echo "Error: unknown timezone '$SITE_TZ' (want an IANA name like America/Los_Angeles)" >&2
  exit 1
fi

# site_epoch "<date expr>": epoch seconds of that wall-clock time in the site zone.
site_epoch() { TZ=$SITE_TZ "$DATE" -d "$1" +%s; }
site_fmt()   { TZ=$SITE_TZ "$DATE" -d "@$1" "$2"; }

for d in "$START_DATE" "$END_DATE"; do
  [[ $d =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "Error: bad date '$d' (want YYYY-MM-DD)" >&2; exit 1; }
done
start_utc=$(site_epoch "$START_DATE 00:00") || { echo "Error: invalid start date $START_DATE" >&2; exit 1; }
end_utc=$(site_epoch "$END_DATE + 1 day") || { echo "Error: invalid end date $END_DATE" >&2; exit 1; }
if (( end_utc <= start_utc )); then
  echo "Error: END_DATE must not be before START_DATE" >&2
  exit 1
fi

since_iso=$(site_fmt "$start_utc" --iso-8601=seconds)
until_iso=$(site_fmt "$end_utc" --iso-8601=seconds)
echo "Fetching $START_DATE..$END_DATE in $SITE_TZ from $API_URL"
echo "  Range: $since_iso to $until_iso (end exclusive), hourly buckets"

chunk=0
current=$start_utc
: > "$TMP/points.jsonl"
while (( current < end_utc )); do
  chunk_end=$((current + CHUNK_SECS))
  # Absorb a short tail into this chunk (at most 7d + 3d, under the 14d limit).
  (( end_utc - chunk_end < MIN_SPAN_SECS )) && chunk_end=$end_utc
  req_until=$chunk_end
  (( req_until - current < MIN_SPAN_SECS )) && req_until=$((current + MIN_SPAN_SECS))

  chunk=$((chunk + 1))
  echo -n "  [$chunk] $(site_fmt "$current" '+%Y-%m-%d') to $(site_fmt $((chunk_end - 1)) '+%Y-%m-%d')... "
  curl_json "${API_URL}/api/data?since=$current&until=$req_until" "$TMP/chunk.json"
  jq -e 'type == "object"' "$TMP/chunk.json" >/dev/null || { echo "Error: unexpected response from $API_URL" >&2; exit 1; }
  echo "$(jq '(.series // []) | length' "$TMP/chunk.json") points"   # null series = no data in range
  jq -c '(.series // [])[]' "$TMP/chunk.json" >> "$TMP/points.jsonl"

  current=$chunk_end
done

# Dedupe by timestamp, trim any padding to [start, end), sort. Gap sentinels (null s/l) stay.
jq -s --argjson lo "$((start_utc * 1000))" --argjson hi "$((end_utc * 1000))" '
  group_by(.t) | map(first) | map(select(.t >= $lo and .t < $hi)) | sort_by(.t)
' "$TMP/points.jsonl" > "$TMP/series.json"

jq --arg since "$since_iso" --arg until "$until_iso" --arg tz "$SITE_TZ" '
  {
    since: $since,
    until: $until,
    timezone: $tz,
    resolution: "hourly (3600-second buckets)",
    data_points: (map(select(.s != null)) | length),
    gap_markers: (map(select(.s == null)) | length),
    series: .
  }' "$TMP/series.json" > "$OUTPUT_FILE"

echo "Saved $(jq .data_points "$OUTPUT_FILE") points and $(jq .gap_markers "$OUTPUT_FILE") gap markers to $OUTPUT_FILE"
