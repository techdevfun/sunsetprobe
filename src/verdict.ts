import type { ApiConfig, Config, Snooze } from "./config.js";
import {
  contentTypeFamily,
  daysUntil,
  extractSignals,
  isoDate,
  parseIsoDate,
} from "./headers.js";
import type { ProbeResult } from "./probe.js";

export type Verdict =
  "GONE" | "SUNSETTING" | "DEPRECATED" | "CHANGED" | "UNREACHABLE" | "OK";

export const SEVERITY: Record<Verdict, number> = {
  GONE: 5,
  SUNSETTING: 4,
  DEPRECATED: 3,
  CHANGED: 2,
  UNREACHABLE: 2,
  OK: 0,
};

export type FailOn = "gone" | "sunsetting" | "deprecated" | "changed" | "never";

export const FAIL_THRESHOLD: Record<FailOn, number> = {
  gone: 5,
  sunsetting: 4,
  deprecated: 3,
  changed: 2,
  never: Number.POSITIVE_INFINITY,
};

export interface Finding {
  verdict: Exclude<Verdict, "OK">;
  code: string;
  message: string;
}

export interface ApiReport {
  name: string;
  url: string;
  criticality: string;
  owner: string | null;
  status: number | null;
  finalUrl: string;
  verdict: Verdict;
  /** Verdict after snooze is applied; drives overall and exit code. */
  effectiveVerdict: Verdict;
  snoozed: boolean;
  snoozeNote: string | null;
  sunsetDate: string | null;
  daysToSunset: number | null;
  successor: string | null;
  findings: Finding[];
  notes: string[];
}

const LOGIN_PATH =
  /\/(login|signin|sign-in|auth|oauth|account\/login)(\/|$|\?)/i;

function statusClass(status: number): number {
  return Math.floor(status / 100);
}

function expected(api: ApiConfig, status: number): boolean {
  if (api.expectStatus) return api.expectStatus.includes(status);
  return status >= 200 && status < 300;
}

/** Evaluate one API's probe result into a verdict with evidence findings. */
export function evaluate(
  api: ApiConfig,
  result: ProbeResult,
  today: Date,
  baseline: ProbeResult | null,
  snoozes: Snooze[],
): ApiReport {
  const findings: Finding[] = [];
  const notes: string[] = [];
  const signals = extractSignals(result.headers, today);

  // Sunset date: header wins, declared config date is the fallback; keep the
  // earlier of the two when both exist, since that is the binding deadline.
  let sunset: Date | null = signals.sunset?.at ?? null;
  let sunsetSource = sunset ? "Sunset header" : null;
  if (signals.sunset?.malformed) {
    notes.push(
      `Sunset header is malformed and was ignored: "${signals.sunset.raw}"`,
    );
  }
  if (api.sunsetDate) {
    const declared = parseIsoDate(api.sunsetDate);
    if (
      declared &&
      (sunset === null || declared.getTime() < sunset.getTime())
    ) {
      sunset = declared;
      sunsetSource = "declared sunsetDate in config";
    }
  }
  const daysToSunset = sunset ? daysUntil(today, sunset) : null;

  if (result.error !== null || result.status === null) {
    findings.push({
      verdict: "UNREACHABLE",
      code: "unreachable",
      message: `probe failed: ${result.error ?? "no response"} (distinct from GONE: retry before declaring it dead)`,
    });
  } else {
    const status = result.status;
    if (status === 410) {
      findings.push({
        verdict: "GONE",
        code: "http-410",
        message:
          "HTTP 410 Gone: the vendor says this resource is permanently removed",
      });
    }
    if (
      status === 404 &&
      baseline?.status !== null &&
      baseline?.status !== undefined &&
      expected(api, baseline.status)
    ) {
      findings.push({
        verdict: "GONE",
        code: "http-404-after-ok",
        message: `HTTP 404 now, but baseline was ${baseline.status}: the endpoint vanished`,
      });
    }
    if (daysToSunset !== null && sunset) {
      if (daysToSunset <= 0) {
        findings.push({
          verdict: "GONE",
          code: "sunset-passed",
          message: `sunset date ${isoDate(sunset)} (${sunsetSource}) has been reached`,
        });
      } else if (daysToSunset <= api.warnDays) {
        findings.push({
          verdict: "SUNSETTING",
          code: "sunset-soon",
          message: `sunsets ${isoDate(sunset)} (${sunsetSource}), ${daysToSunset} day(s) away, inside the ${api.warnDays}-day warning window`,
        });
      } else {
        notes.push(
          `sunset scheduled ${isoDate(sunset)} (${daysToSunset} days away, outside warning window)`,
        );
      }
    }
    // Deprecation signals.
    if (signals.deprecation?.malformed) {
      notes.push(
        `Deprecation header is malformed and was ignored: "${signals.deprecation.raw}"`,
      );
    } else if (signals.deprecation?.deprecated) {
      findings.push({
        verdict: "DEPRECATED",
        code: "deprecation-header",
        message: signals.deprecation.at
          ? `Deprecation header (RFC 9745): deprecated since ${isoDate(signals.deprecation.at)}`
          : "Deprecation header (RFC 9745) present",
      });
    } else if (signals.deprecation?.at) {
      notes.push(
        `deprecation scheduled ${isoDate(signals.deprecation.at)} (Deprecation header)`,
      );
    }
    if (api.deprecated === true) {
      findings.push({
        verdict: "DEPRECATED",
        code: "declared-deprecated",
        message: "declared deprecated in config",
      });
    } else if (typeof api.deprecated === "string") {
      const at = parseIsoDate(api.deprecated);
      if (at && daysUntil(today, at) <= 0) {
        findings.push({
          verdict: "DEPRECATED",
          code: "declared-deprecated",
          message: `declared deprecated since ${api.deprecated} in config`,
        });
      } else if (at) {
        notes.push(`deprecation declared for ${api.deprecated} in config`);
      }
    }
    if (signals.deprecationLink) {
      findings.push({
        verdict: "DEPRECATED",
        code: "deprecation-link",
        message: `Link rel="deprecation" points to ${signals.deprecationLink}`,
      });
    }
    if (
      signals.warning?.code === 299 &&
      /deprecat|sunset|retir|end.of.life|eol/i.test(signals.warning.text)
    ) {
      findings.push({
        verdict: "DEPRECATED",
        code: "warning-299",
        message: `Warning 299: "${signals.warning.text}"`,
      });
    } else if (signals.warning) {
      notes.push(`Warning header: ${signals.warning.raw}`);
    }
    if (signals.retryAfter) {
      notes.push(`Retry-After: ${signals.retryAfter}`);
    }
    // Baseline diff: surface changes that break clients quietly.
    if (baseline && baseline.status !== null) {
      const base = baseline.status;
      if ((status === 401 || status === 403) && base !== 401 && base !== 403) {
        findings.push({
          verdict: "CHANGED",
          code: "auth-wall",
          message: `new auth wall: HTTP ${status} now, baseline was ${base}`,
        });
      } else if (statusClass(status) !== statusClass(base)) {
        findings.push({
          verdict: "CHANGED",
          code: "status-class",
          message: `status class changed: HTTP ${status} now, baseline was ${base}`,
        });
      }
      const baseType = contentTypeFamily(
        baseline.headers["content-type"] ?? null,
      );
      const nowType = contentTypeFamily(signals.contentType);
      if (baseType && nowType && baseType !== nowType) {
        findings.push({
          verdict: "CHANGED",
          code: "content-type",
          message: `content-type family changed: ${nowType} now, baseline was ${baseType}`,
        });
      }
      try {
        const baseHost = new URL(baseline.finalUrl).host;
        const nowHost = new URL(result.finalUrl).host;
        if (baseHost !== nowHost) {
          findings.push({
            verdict: "CHANGED",
            code: "redirect-host",
            message: `final host changed: ${nowHost} now, baseline was ${baseHost}`,
          });
        }
      } catch {
        /* unparseable URLs already failed config validation */
      }
    }
    // Login-like redirect is a change signal even without a baseline: the
    // API URL now lands on a sign-in page instead of serving data.
    try {
      const finalPath = new URL(result.finalUrl).pathname;
      const configPath = new URL(api.url).pathname;
      if (LOGIN_PATH.test(finalPath) && !LOGIN_PATH.test(configPath)) {
        findings.push({
          verdict: "CHANGED",
          code: "login-redirect",
          message: `redirects to a login-like path: ${result.finalUrl}`,
        });
      }
    } catch {
      /* ignore */
    }
    if (
      !expected(api, status) &&
      !findings.some((f) => f.verdict === "GONE" || f.code === "auth-wall")
    ) {
      findings.push({
        verdict: "CHANGED",
        code: "unexpected-status",
        message: `HTTP ${status} is outside the expected status set (${api.expectStatus ? api.expectStatus.join(", ") : "2xx"})`,
      });
    }
  }

  const verdict: Verdict =
    findings.length === 0
      ? "OK"
      : findings.reduce<Verdict>(
          (worst, f) =>
            SEVERITY[f.verdict] > SEVERITY[worst] ? f.verdict : worst,
          "OK",
        );

  // Snooze: quiets SUNSETTING/DEPRECATED/CHANGED with a named owner and a
  // reason. GONE and UNREACHABLE are never snoozed.
  let snoozed = false;
  let snoozeNote: string | null = null;
  const mine = snoozes.filter((s) => s.api === api.name);
  for (const s of mine) {
    const until = parseIsoDate(s.until);
    if (!until) continue;
    if (daysUntil(today, until) >= 0) {
      if (
        verdict === "SUNSETTING" ||
        verdict === "DEPRECATED" ||
        verdict === "CHANGED"
      ) {
        snoozed = true;
        snoozeNote = `snoozed until ${s.until} by ${s.owner}: ${s.reason}`;
      } else if (verdict === "GONE" || verdict === "UNREACHABLE") {
        snoozeNote = `${verdict} cannot be snoozed (snooze by ${s.owner} until ${s.until} ignored)`;
      }
    } else {
      notes.push(`snooze by ${s.owner} expired ${s.until}: ${s.reason}`);
    }
  }

  return {
    name: api.name,
    url: api.url,
    criticality: api.criticality,
    owner: api.owner,
    status: result.status,
    finalUrl: result.finalUrl,
    verdict,
    effectiveVerdict: snoozed ? "OK" : verdict,
    snoozed,
    snoozeNote,
    sunsetDate: sunset ? isoDate(sunset) : null,
    daysToSunset,
    successor: signals.successorLink ?? api.successor,
    findings,
    notes,
  };
}

export interface RunReport {
  today: string;
  overall: Verdict;
  apis: ApiReport[];
}

export function evaluateAll(
  config: Config,
  results: ProbeResult[],
  today: Date,
  baselineResults: ProbeResult[] | null,
): RunReport {
  const byName = new Map(results.map((r) => [r.name, r]));
  const baseByName = new Map((baselineResults ?? []).map((r) => [r.name, r]));
  const apis = config.apis.map((api) => {
    const result =
      byName.get(api.name) ??
      ({
        name: api.name,
        url: api.url,
        method: api.method,
        status: null,
        finalUrl: api.url,
        redirects: [],
        headers: {},
        error: "no recorded response for this api",
      } satisfies ProbeResult);
    return evaluate(
      api,
      result,
      today,
      baseByName.get(api.name) ?? null,
      config.snooze,
    );
  });
  const overall = apis.reduce<Verdict>(
    (worst, a) =>
      SEVERITY[a.effectiveVerdict] > SEVERITY[worst]
        ? a.effectiveVerdict
        : worst,
    "OK",
  );
  return { today: isoDate(today), overall, apis };
}

/** Exit code 1 when any effective verdict meets the fail-on threshold. */
export function exitCodeFor(report: RunReport, failOn: FailOn): number {
  const threshold = FAIL_THRESHOLD[failOn];
  return report.apis.some((a) => SEVERITY[a.effectiveVerdict] >= threshold)
    ? 1
    : 0;
}

export const VERDICT_EXPLANATIONS: Record<Verdict, string> = {
  GONE: "The API is gone: HTTP 410, a sunset date that has been reached, or a 404 where the baseline was healthy. Treat it as an incident: switch to the successor or a fallback now.",
  SUNSETTING:
    "A sunset date (Sunset header or declared in config) falls inside your warning window. Start the migration now; the date is the deadline, not the reminder.",
  DEPRECATED:
    "The vendor marks this deprecated (Deprecation header, deprecation link, Warning 299, or your own config note) but no sunset date is inside the window yet. Plan the move and watch for a date.",
  CHANGED:
    "The surface changed versus baseline: status class, a new 401/403 auth wall, a redirect to another host or a login page, or a content-type family shift. Something broke quietly; diff the baseline to see what.",
  UNREACHABLE:
    "The probe could not complete (network, DNS, timeout, missing env var). This is not proof the API is gone. Retry, check your network and credentials, then decide.",
  OK: "No deprecation or sunset signals, status as expected, surface matches baseline. Keep probing on a schedule; silence today is not a promise about tomorrow.",
};

export function playbook(verdict: "GONE" | "SUNSETTING"): string {
  const lines =
    verdict === "GONE"
      ? [
          "First hour when an API is GONE",
          "1. Confirm it is really gone: re-run sunsetprobe check, then curl the endpoint by hand. Rule out your own network, DNS, and expired credentials (UNREACHABLE is not GONE).",
          "2. Find the blast radius: grep the codebase and configs for the host name; list every feature that calls it and who owns each one.",
          '3. Check for a successor: the report prints Link rel="successor-version" and your config successor field when known. Read the vendor migration doc before writing code.',
          "4. Stop the bleeding: feature-flag the integration off or serve cached/last-known data so users see a degraded feature, not errors.",
          "5. Decide replace vs remove: successor API, alternative vendor, or drop the feature. Write the decision and owner down with a date.",
          "6. Update sunsetprobe.json: point the entry at the successor, take a fresh snapshot, and keep the old entry until traffic is zero.",
        ]
      : [
          "First hour when an API is SUNSETTING",
          "1. Write the date down where the team will see it: ticket, calendar hold before the sunset, owner named. The sunset date is the deadline.",
          "2. Read the vendor notice end to end: successor endpoint, auth changes, quota or pricing changes, and whether data must be exported before the date.",
          "3. Inventory call sites: grep for the host name, list features and owners, estimate the migration in days, not vibes.",
          "4. Spike the successor with one real call using production-shaped data; note every field and error-code difference.",
          "5. Schedule the cutover with buffer: land the new integration behind a flag, dual-run, then flip before the warning window closes.",
          "6. Track it in sunsetprobe.json: set successor, keep warnDays honest, and snooze only with a named owner and a reason.",
        ];
  return lines.join("\n") + "\n";
}
