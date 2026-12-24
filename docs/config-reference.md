# Config reference

`sunsetprobe.json` has two top-level keys: `apis` (required, non-empty) and
`snooze` (optional).

## apis[]

| Field | Type | Default | Notes |
|---|---|---|---|
| `name` | string | required | Unique label used in reports, baselines and snoozes |
| `url` | string | required | http(s) endpoint to probe; pick a cheap, representative route |
| `method` | `GET` or `HEAD` | `GET` | HEAD is gentler; some APIs only send signals on GET |
| `expectStatus` | number or number[] | any 2xx | Statuses that count as healthy, e.g. `401` for an auth-gated health route |
| `criticality` | `critical` or `normal` | `normal` | Carried into reports for triage |
| `owner` | string | - | Team or person who gets paged by the report |
| `successor` | string | - | Replacement endpoint, printed when the API flags; a `successor-version` link header overrides it |
| `sunsetDate` | `YYYY-MM-DD` | - | Declared sunset from vendor comms; the earlier of this and the Sunset header wins |
| `deprecated` | boolean or `YYYY-MM-DD` | - | Declared deprecation from vendor comms |
| `warnDays` | number | `90` | SUNSETTING window before the sunset date |
| `headers` | object | `{}` | Sent only while requests stay on the configured origin (same scheme, host, port); stripped on cross-origin redirects and https-to-http downgrades. Values may use `${ENV_VAR}` references. Literal secrets earn a warning |

## snooze[]

| Field | Type | Notes |
|---|---|---|
| `api` | string | Must match an `apis[].name` |
| `until` | `YYYY-MM-DD` | Snooze is active through this date |
| `owner` | string | Required: a named human |
| `reason` | string | Required: why silence is safe until then |

Snoozes apply to SUNSETTING, DEPRECATED and CHANGED. GONE and UNREACHABLE
ignore snoozes. Expired snoozes show up as notes so they get cleaned up.

## Recorded format

`probe --record recorded.json` writes, and `check --from-file recorded.json`
reads, a JSON array of captured responses:

```json
[
  {
    "name": "acme-payments",
    "url": "https://api.acme.example/v1/health",
    "method": "GET",
    "status": 200,
    "finalUrl": "https://api.acme.example/v1/health",
    "redirects": [],
    "headers": { "content-type": "application/json" },
    "error": null
  }
]
```

Only signal headers are kept: `deprecation`, `sunset`, `link`, `warning`,
`retry-after`, `content-type`. Baseline files wrap the same array with
`version` and `capturedOn`.
