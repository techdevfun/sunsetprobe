# Real-world recorded example - provenance

Recorded from the live public endpoints on 2026-12-24 with sunsetprobe
itself, no credentials:

```bash
node dist/cli.js probe --config examples/real-world/sunsetprobe.json \
  --record examples/real-world/recorded.json --today 2026-12-24
```

What the vendors actually sent that day:

- `GET https://mastodon.social/api/v1/instance` returned HTTP 200 with a
  `Deprecation` header (RFC 9745 structured date, deprecated since
  2022-11-14). Verdict: DEPRECATED, while the endpoint still works. This is
  the early-warning case sunsetprobe exists for.
- `GET https://api.opensea.io/api/v1/assets` returned HTTP 410 with
  `Sunset: Sat, 01 Apr 2023 00:00:00 GMT`. Verdict: GONE.

Replay offline, deterministically:

```bash
node dist/cli.js check --config examples/real-world/sunsetprobe.json \
  --from-file examples/real-world/recorded.json --today 2026-12-24
```

Expected: overall GONE, exit code 1 (1 DEPRECATED, 1 GONE). Live endpoints
change over time; the recording is a dated snapshot, not a promise about
what either vendor sends today. Re-run the probe command above to refresh it.
