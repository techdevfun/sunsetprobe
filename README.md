# sunsetprobe

Probe the third-party APIs you actually depend on, and get warned before they
disappear. sunsetprobe is a local-first MCP server, CLI and GitHub Action for
teams who would rather read a `Sunset` header in CI than read a shutdown
notice in a forum thread after production breaks.

![sunsetprobe demo](demo/sunsetprobe-demo.gif)

## Why this exists

In December 2026, Deezer reportedly confirmed in a buried community-forum
reply that it would shut down its developer portal and discontinue
unauthenticated public API access in January 2027, with no formal
announcement, no exact date and no migration plan (community thread:
https://en.deezercommunity.com/features-feedback-44/deezer-api-shutdown-in-january-2027-why-has-there-been-no-formal-announcement-83774).
That is how API shutdowns usually reach you: late, vague, and from someone
else's screenshot.

The machine-readable standards already exist. Vendors can send a
`Deprecation` header (RFC 9745), a `Sunset` header (RFC 8594),
`Link: rel="deprecation"` and `rel="successor-version"`, or `Warning: 299`.
Almost nobody checks them. sunsetprobe checks them, on the endpoints you
declare, from your machine or your CI, with no account and no code leaving
the machine.

Honest limit, up front: sunsetprobe cannot predict an unannounced shutdown.
Nobody can. It surfaces the signals vendors do emit and the surface changes
(auth walls, host redirects, content-type shifts) that show up before or
during a shutdown, early enough to act.

What it would and would not have caught in the Deezer case, honestly:

- Would not have caught it early. Deezer emitted no `Deprecation` or `Sunset`
  header and made no formal announcement, so there was no machine-readable
  signal to read before the forum reply. No header watcher fixes that.
- Would have caught the breakage the day it landed, if the endpoint was
  declared with a baseline: unauthenticated access ending shows up as a new
  401/403 auth wall (CHANGED), and a dead route as 404-against-a-healthy-
  baseline or 410 (GONE), failing CI instead of failing silently in
  production weeks later.
- Would catch the next vendor that does emit the standard headers, which is
  the bet: make reading them automatic, so the signal is never sitting
  unread in a response nobody looked at.

## Install (from source)

sunsetprobe is not on npm yet, so install from source:

```bash
git clone https://github.com/techdevfun/sunsetprobe.git && cd sunsetprobe
npm ci --ignore-scripts && npm run build
node dist/cli.js --help
```

Node 20 or newer. Zero runtime dependencies.

## Quick start

Declare the APIs you depend on in `sunsetprobe.json`:

```bash
node dist/cli.js init
```

```json
{
  "apis": [
    {
      "name": "acme-payments",
      "url": "https://api.acme.example/v1/health",
      "expectStatus": 200,
      "criticality": "critical",
      "owner": "platform-team",
      "warnDays": 90,
      "headers": { "Authorization": "Bearer ${ACME_API_KEY}" }
    }
  ]
}
```

Header values may reference environment variables with `${ENV_VAR}`. Resolved
values are sent only while requests stay on the configured origin (same
scheme, host and port) and are never printed: if the API redirects to a
different host, or downgrades https to http, every config header is stripped
before the redirect is followed, so a vendor that starts bouncing traffic to
a login or parked host never receives your API key. A literal secret in the
config earns a warning.

Then check:

```bash
node dist/cli.js check
```

## Try the examples (offline, deterministic)

The examples use recorded responses, so they run with no network. The
`--today` flag pins the date so the output never drifts.

Clear, everything healthy, exit code 0:

```bash
node dist/cli.js check --config examples/clear/sunsetprobe.json --from-file examples/clear/recorded.json --today 2026-12-24
```

Sunsetting: a `Sunset` header 38 days out, inside the 90-day warning window,
exit code 1:

```bash
node dist/cli.js check --config examples/sunsetting/sunsetprobe.json --from-file examples/sunsetting/recorded.json --today 2026-12-24
```

Gone: HTTP 410 and a sunset date already passed, exit code 1:

```bash
node dist/cli.js check --config examples/gone/sunsetprobe.json --from-file examples/gone/recorded.json --today 2026-12-24
```

Changed: diff against a baseline catches a new 401 auth wall and a
content-type shift, exit code 1:

```bash
node dist/cli.js diff --config examples/changed/sunsetprobe.json --baseline examples/changed/baseline.json --from-file examples/changed/recorded.json --today 2026-12-24
```

Real world, recorded 2026-12-24 from live public endpoints (provenance in
`examples/real-world/PROVENANCE.md`): Mastodon v1 still answers 200 but sends
a `Deprecation` header (deprecated since 2022-11-14), and OpenSea v1 answers
410 with a `Sunset` date of 2023-04-01. Overall GONE, exit code 1:

```bash
node dist/cli.js check --config examples/real-world/sunsetprobe.json --from-file examples/real-world/recorded.json --today 2026-12-24
```

## Verdicts

| Verdict | Meaning |
|---|---|
| `GONE` | HTTP 410, a sunset date reached, or 404 where the baseline was healthy |
| `SUNSETTING` | Sunset date inside your `warnDays` window |
| `DEPRECATED` | Deprecation header, deprecation link, `Warning: 299`, or declared in config |
| `CHANGED` | Surface moved vs baseline: status class, new 401/403, host or login redirect, content-type family |
| `UNREACHABLE` | Probe could not complete. Not proof of death; retry first |
| `OK` | No signals, status as expected, surface matches baseline |

`node dist/cli.js explain SUNSETTING` prints what to do next for each verdict,
and `node dist/cli.js playbook gone` prints a first-hour checklist.

Exit codes: 0 pass, 1 gate failed, 2 usage or config error. The gate is
`--fail-on gone|sunsetting|deprecated|changed|never`, default `sunsetting`
(fail on GONE and SUNSETTING). `diff` defaults to `changed`.

## Baseline snapshots and recorded mode

```bash
node dist/cli.js snapshot --out sunsetprobe-baseline.json
node dist/cli.js diff --baseline sunsetprobe-baseline.json
```

`snapshot` records the current surface of every API. `diff` re-probes and
reports CHANGED findings against it. For deterministic CI, record once and
replay offline:

```bash
node dist/cli.js probe --record recorded.json
node dist/cli.js check --from-file recorded.json
```

Reports: `--json` for machines, `--sarif out.sarif` for code scanning,
`--summary summary.md` for a markdown table (handy in job summaries).

## Snoozes, with accountability

A known migration should not page you every day, but silence needs an owner:

```json
{
  "snooze": [
    {
      "api": "acme-payments",
      "until": "2027-02-01",
      "owner": "sam",
      "reason": "v2 migration booked, cutover 2027-01-20"
    }
  ]
}
```

Snoozes quiet SUNSETTING, DEPRECATED and CHANGED until the date. GONE and
UNREACHABLE can never be snoozed. Expired snoozes are reported, not forgotten.

## MCP server

Run it as a local MCP server over stdio and let your agent ask which APIs are
sunsetting:

```bash
node dist/cli.js mcp
```

Client config example:

```json
{
  "mcpServers": {
    "sunsetprobe": {
      "command": "node",
      "args": ["/path/to/sunsetprobe/dist/cli.js", "mcp"]
    }
  }
}
```

Tools: `probe_api` (one live URL), `check_config` (config path or inline
config, recorded responses for offline runs), `explain_verdict`. Hand-rolled
JSON-RPC, no SDK dependency. This is a local stdio server under your own
agent: `probe_api` will probe whatever URL the agent passes, including
localhost, so treat it like any other local tool with network access.

## GitHub Action

```yaml
name: API sunset check
on:
  schedule:
    - cron: "17 6 * * 1"
  workflow_dispatch:
permissions:
  contents: read
jobs:
  sunsetprobe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: techdevfun/sunsetprobe@v0.1.0
        with:
          config: sunsetprobe.json
          fail-on: sunsetting
```

Inputs: `config`, `fail-on`, `today`, `from-file`, `baseline`. Output:
`verdict`. The action builds from its own checkout and writes a markdown
summary to the job summary. Least privilege: `contents: read` is enough;
pass API keys as secrets and reference them with `${ENV_VAR}` in the config.

## Where hosted rivals beat us

Hosted services such as APIWatch, APIDelta, ApiRift, ChangelogRadar and
SunsetWatch watch vendor changelogs continuously, cover named providers out
of the box, and some open fix PRs or send Slack and email alerts. If you want
someone else to watch the vendors for you, they are better at that.
sunsetprobe only sees endpoints you declare and signals they emit. What you
get in return: no account, no code or endpoint list leaving your machine, a
local MCP server for your agent, and a CI gate that runs offline from
recorded responses. Static scanners such as sunsetscan cover a different
axis again: pinned versions in your source code, not live endpoints.

## Roadmap

- npm publish (pending maintainer token), then GitHub Marketplace listing
  and MCP registry entry.
- OpenAPI import to seed the config from a spec you already have.
- Changelog watching is roadmap, not shipped. Today sunsetprobe reads live
  signals and surface changes only.

## Development

```bash
npm ci --ignore-scripts
npm test
npm run lint
npm run preflight
```

MIT licensed. Built by TECHDEV; more tools at https://techdev.fun.
