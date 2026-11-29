# PVS Data Fetching

## fetch-pvs-data.sh

Fetch hourly solar and load data from pvs-api for billing periods, outages, or custom analysis windows.

Requires GNU date (`brew install coreutils` on macOS; the script uses `gdate` if present), plus `curl` and `jq`.

### Usage

```bash
.claude/scripts/fetch-pvs-data.sh START_DATE END_DATE [api_url] [output_file]
```

### Arguments

- **START_DATE**, **END_DATE**: calendar days in the **site's** timezone, `YYYY-MM-DD`, both inclusive
- **api_url** (optional): pvs-api base URL. Default: `http://localhost:8081`
- **output_file** (optional): JSON filename. Default: `pvs_data_YYYYMMDD_HHMMSS.json`

### Environment Variables

- **SITE_TZ**: IANA zone name (for example `America/Los_Angeles`). If unset, the script reads `timezone` from `<api_url>/api/config` and fails if it is missing (older databases have no such setting). DST is handled: a day is 23, 24 or 25 hours as the zone dictates.

- **CURL_OPTS**: extra curl flags, for example `--cacert ca.pem` or `-k`. Deployed installs serve pvs-api over HTTPS on 8081, so use `https://host:8081` with this. Pointing at pvs-ui (port 80 or 8080) also works over plain HTTP, since it proxies `/api/`.

### Examples

```bash
# Billing period, local API
.claude/scripts/fetch-pvs-data.sh 2026-09-14 2026-10-12 http://localhost:8081 billing.json

# HTTPS pvs-api with a private CA
CURL_OPTS='--cacert ca.pem' .claude/scripts/fetch-pvs-data.sh 2026-09-14 2026-10-12 https://pvs.example.com:8081 out.json

# Host whose database has no timezone setting
SITE_TZ=America/Los_Angeles .claude/scripts/fetch-pvs-data.sh 2026-09-01 2026-10-24 https://pvs.example.com monthly.json

# Single day
.claude/scripts/fetch-pvs-data.sh 2026-09-22 2026-09-22
```

### Output Format

```json
{
  "since": "2026-09-14T00:00:00-07:00",
  "until": "2026-10-13T00:00:00-07:00",
  "timezone": "America/Los_Angeles",
  "resolution": "hourly (3600-second buckets)",
  "data_points": 690,
  "gap_markers": 1,
  "series": [
    {"t": 1789449600000, "s": 0.5, "l": 2.3},
    {"t": 1789453200000, "s": 1.2, "l": 2.1}
  ]
}
```

`since` is inclusive and `until` is exclusive (local midnight after END_DATE).

Each series point has:
- **t**: bucket start, Unix milliseconds
- **s**: solar power (kW), mean over the bucket
- **l**: load power (kW), mean over the bucket

A point with `s` and `l` null is a **gap marker**: pvs-api inserts one at the midpoint of any hole longer than two buckets. Treat it as missing data, not zero. `data_points` counts real points only.

### How It Works

pvs-api picks the bucket size from the requested span: up to 48 hours gives 5-minute buckets, up to 14 days gives hourly, up to 90 days gives 6-hour. The script requests 7-day windows (a short tail is absorbed into the last window) so every request lands in the hourly band. A range under 3 days is requested with padding and trimmed back to the exact bounds. Windows are merged, deduplicated by `t`, and sorted.

Any HTTP error or unreachable API aborts the run with the URL and status, rather than writing a file with a missing week.

### Data Quality Notes

- Gap markers do not span chunk boundaries; a hole that straddles one may be missing its marker.
- Backfilled seconds are not flagged per point; `/api/data` reports `backfilled_seconds` only as a range summary.
