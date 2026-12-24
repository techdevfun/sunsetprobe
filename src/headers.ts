/**
 * Parsers for the machine-readable deprecation signals an HTTP API can emit:
 * Deprecation (RFC 9745), Sunset (RFC 8594), Link relations, Warning 299.
 * Every parser is total: malformed input yields a flagged result, never a throw.
 */

export interface DeprecationSignal {
  /** True when the resource is deprecated now (or at a past date). */
  deprecated: boolean;
  /** Deprecation date when the header carried one. */
  at: Date | null;
  malformed: boolean;
  raw: string;
}

/**
 * RFC 9745: `Deprecation: @<unix-seconds>` or a boolean structured field
 * `Deprecation: ?1` / `?0`. Some servers send bare `true` / `false`; accept
 * those too. A future date means "will be deprecated then", not yet.
 */
export function parseDeprecation(
  value: string | undefined,
  today: Date,
): DeprecationSignal | null {
  if (value === undefined) return null;
  const raw = value.trim();
  if (raw === "?1" || raw.toLowerCase() === "true") {
    return { deprecated: true, at: null, malformed: false, raw };
  }
  if (raw === "?0" || raw.toLowerCase() === "false") {
    return { deprecated: false, at: null, malformed: false, raw };
  }
  const m = /^@(-?\d+)$/.exec(raw);
  if (m) {
    const seconds = Number(m[1]);
    const at = new Date(seconds * 1000);
    if (Number.isNaN(at.getTime())) {
      return { deprecated: false, at: null, malformed: true, raw };
    }
    return {
      deprecated: at.getTime() <= today.getTime(),
      at,
      malformed: false,
      raw,
    };
  }
  return { deprecated: false, at: null, malformed: true, raw };
}

export interface SunsetSignal {
  /** Sunset date at UTC midnight granularity of the parsed instant. */
  at: Date | null;
  malformed: boolean;
  raw: string;
}

/** RFC 8594: `Sunset: <IMF-fixdate>`, e.g. `Sun, 31 Jan 2027 00:00:00 GMT`. */
export function parseSunset(value: string | undefined): SunsetSignal | null {
  if (value === undefined) return null;
  const raw = value.trim();
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return { at: null, malformed: true, raw };
  }
  return { at: new Date(ms), malformed: false, raw };
}

export interface LinkRelation {
  rel: string;
  href: string;
  params: Record<string, string>;
}

/** Parse an RFC 8288 Link header into its relations. Tolerant of spacing. */
export function parseLink(value: string | undefined): LinkRelation[] {
  if (!value) return [];
  const out: LinkRelation[] = [];
  // Split on commas that start a new <...> segment.
  const parts = value.split(/,\s*(?=<)/);
  for (const part of parts) {
    const m = /^\s*<([^>]*)>\s*(.*)$/.exec(part);
    if (!m) continue;
    const href = m[1] ?? "";
    const rest = m[2] ?? "";
    const params: Record<string, string> = {};
    for (const pm of rest.matchAll(
      /;\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^;]*))/g,
    )) {
      const key = (pm[1] ?? "").toLowerCase();
      params[key] = (pm[2] ?? pm[3] ?? "").trim();
    }
    const rels = (params["rel"] ?? "").split(/\s+/).filter(Boolean);
    for (const rel of rels) {
      out.push({ rel: rel.toLowerCase(), href, params });
    }
  }
  return out;
}

export interface WarningSignal {
  code: number | null;
  text: string;
  raw: string;
}

/** Warning header, e.g. `299 - "Deprecated API"`. Code 299 is misc persistent. */
export function parseWarning(value: string | undefined): WarningSignal | null {
  if (value === undefined) return null;
  const raw = value.trim();
  const m = /^(\d{3})\s+\S+\s+"([^"]*)"/.exec(raw);
  if (m) {
    return { code: Number(m[1]), text: m[2] ?? "", raw };
  }
  const codeOnly = /^(\d{3})\b/.exec(raw);
  return {
    code: codeOnly ? Number(codeOnly[1]) : null,
    text: raw,
    raw,
  };
}

export interface Signals {
  deprecation: DeprecationSignal | null;
  sunset: SunsetSignal | null;
  links: LinkRelation[];
  deprecationLink: string | null;
  successorLink: string | null;
  warning: WarningSignal | null;
  retryAfter: string | null;
  contentType: string | null;
}

/** Extract every signal sunsetprobe understands from a lowercase header map. */
export function extractSignals(
  headers: Record<string, string>,
  today: Date,
): Signals {
  const links = parseLink(headers["link"]);
  const find = (rel: string): string | null =>
    links.find((l) => l.rel === rel)?.href ?? null;
  return {
    deprecation: parseDeprecation(headers["deprecation"], today),
    sunset: parseSunset(headers["sunset"]),
    links,
    deprecationLink: find("deprecation"),
    successorLink: find("successor-version"),
    warning: parseWarning(headers["warning"]),
    retryAfter: headers["retry-after"] ?? null,
    contentType: headers["content-type"] ?? null,
  };
}

/** Content-type family: the part before parameters, lowercased. */
export function contentTypeFamily(value: string | null): string | null {
  if (!value) return null;
  const base = value.split(";")[0]?.trim().toLowerCase() ?? "";
  return base === "" ? null : base;
}

/** Whole days from `today` (UTC date) to `target`; negative when past. */
export function daysUntil(today: Date, target: Date): number {
  const a = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  const b = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate(),
  );
  return Math.round((b - a) / 86_400_000);
}

/** Parse a strict YYYY-MM-DD date to UTC midnight, or null when invalid. */
export function parseIsoDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return date;
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
