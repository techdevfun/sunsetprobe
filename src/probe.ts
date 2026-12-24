import type { ApiConfig } from "./config.js";
import { resolveHeaders } from "./config.js";

export interface RedirectHop {
  status: number;
  from: string;
  to: string;
}

export interface ProbeResult {
  name: string;
  url: string;
  method: string;
  /** Final HTTP status, or null when the request never completed. */
  status: number | null;
  finalUrl: string;
  redirects: RedirectHop[];
  /** Lowercase response header map (signal headers plus content-type). */
  headers: Record<string, string>;
  /** Network/timeout failure description; null on a completed response. */
  error: string | null;
}

const KEEP_HEADERS = [
  "deprecation",
  "sunset",
  "link",
  "warning",
  "retry-after",
  "content-type",
];

export interface ProbeOptions {
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  maxRedirects?: number;
}

/**
 * Probe one API: manual redirect handling so the chain is evidence, a hard
 * timeout, and only the signal headers kept. Config headers are sent only
 * while the request URL stays on the configured origin (same scheme, host
 * and port): a cross-origin redirect or an https-to-http downgrade strips
 * every config header, so a vendor that starts redirecting to a login,
 * parked or hostile host never receives the caller's API key. Resolved
 * values are never returned or printed.
 */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
export async function probeApi(
  api: ApiConfig,
  opts: ProbeOptions = {},
): Promise<ProbeResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxRedirects = opts.maxRedirects ?? 5;
  const { headers: authHeaders, missing } = resolveHeaders(
    api,
    opts.env ?? process.env,
  );
  if (missing.length > 0) {
    return {
      name: api.name,
      url: api.url,
      method: api.method,
      status: null,
      finalUrl: api.url,
      redirects: [],
      headers: {},
      error: `missing environment variable(s): ${[...new Set(missing)].join(", ")}`,
    };
  }
  const redirects: RedirectHop[] = [];
  let current = api.url;
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        const onConfiguredOrigin = sameOrigin(current, api.url);
        res = await fetchImpl(current, {
          method: api.method,
          headers: {
            "user-agent": "sunsetprobe/0.1.0",
            ...(onConfiguredOrigin ? authHeaders : {}),
          },
          redirect: "manual",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const location = res.headers.get("location");
      const isRedirect =
        res.status >= 300 && res.status < 400 && location !== null;
      if (isRedirect && hop < maxRedirects) {
        const to = new URL(location, current).toString();
        redirects.push({ status: res.status, from: current, to });
        current = to;
        continue;
      }
      const headers: Record<string, string> = {};
      for (const key of KEEP_HEADERS) {
        const v = res.headers.get(key);
        if (v !== null) headers[key] = v;
      }
      return {
        name: api.name,
        url: api.url,
        method: api.method,
        status: res.status,
        finalUrl: current,
        redirects,
        headers,
        error: null,
      };
    }
    return {
      name: api.name,
      url: api.url,
      method: api.method,
      status: null,
      finalUrl: current,
      redirects,
      headers: {},
      error: `too many redirects (>${maxRedirects})`,
    };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? `timeout after ${timeoutMs}ms`
          : err.message
        : String(err);
    return {
      name: api.name,
      url: api.url,
      method: api.method,
      status: null,
      finalUrl: current,
      redirects,
      headers: {},
      error: message,
    };
  }
}

/** Recorded format: what `probe --record` writes and `check --from-file` reads. */
export interface RecordedEntry {
  name: string;
  url: string;
  method?: string;
  status: number | null;
  finalUrl?: string;
  redirects?: RedirectHop[];
  headers?: Record<string, string>;
  error?: string | null;
}

export function toRecorded(results: ProbeResult[]): RecordedEntry[] {
  return results.map((r) => ({
    name: r.name,
    url: r.url,
    method: r.method,
    status: r.status,
    finalUrl: r.finalUrl,
    redirects: r.redirects,
    headers: r.headers,
    error: r.error,
  }));
}

export function parseRecorded(input: unknown): {
  results: ProbeResult[];
  errors: string[];
} {
  const errors: string[] = [];
  const list = Array.isArray(input)
    ? input
    : typeof input === "object" &&
        input !== null &&
        Array.isArray((input as { recorded?: unknown }).recorded)
      ? (input as { recorded: unknown[] }).recorded
      : null;
  if (list === null) {
    return {
      results: [],
      errors: ["recorded file must be a JSON array of captured responses"],
    };
  }
  const results: ProbeResult[] = [];
  list.forEach((raw, i) => {
    if (typeof raw !== "object" || raw === null) {
      errors.push(`recorded[${i}] must be an object`);
      return;
    }
    const e = raw as Record<string, unknown>;
    if (typeof e["name"] !== "string" || typeof e["url"] !== "string") {
      errors.push(`recorded[${i}] needs name and url strings`);
      return;
    }
    const headers: Record<string, string> = {};
    if (typeof e["headers"] === "object" && e["headers"] !== null) {
      for (const [k, v] of Object.entries(
        e["headers"] as Record<string, unknown>,
      )) {
        if (typeof v === "string") headers[k.toLowerCase()] = v;
      }
    }
    results.push({
      name: e["name"],
      url: e["url"],
      method: typeof e["method"] === "string" ? e["method"] : "GET",
      status: typeof e["status"] === "number" ? e["status"] : null,
      finalUrl: typeof e["finalUrl"] === "string" ? e["finalUrl"] : e["url"],
      redirects: Array.isArray(e["redirects"])
        ? (e["redirects"] as RedirectHop[])
        : [],
      headers,
      error: typeof e["error"] === "string" ? e["error"] : null,
    });
  });
  return { results, errors };
}

/** Baseline snapshot file shape written by `snapshot`. */
export interface Baseline {
  version: 1;
  capturedOn: string;
  results: ProbeResult[];
}

export function parseBaseline(input: unknown): {
  baseline: Baseline | null;
  errors: string[];
} {
  if (typeof input !== "object" || input === null) {
    return { baseline: null, errors: ["baseline must be a JSON object"] };
  }
  const obj = input as Record<string, unknown>;
  const inner = parseRecorded(obj["results"]);
  if (inner.errors.length > 0) return { baseline: null, errors: inner.errors };
  return {
    baseline: {
      version: 1,
      capturedOn:
        typeof obj["capturedOn"] === "string" ? obj["capturedOn"] : "unknown",
      results: inner.results,
    },
    errors: [],
  };
}
