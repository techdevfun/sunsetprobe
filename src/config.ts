import { parseIsoDate } from "./headers.js";

export type Criticality = "critical" | "normal";

export interface ApiConfig {
  name: string;
  url: string;
  method: "GET" | "HEAD";
  /** Accepted status codes; null means any 2xx. */
  expectStatus: number[] | null;
  criticality: Criticality;
  owner: string | null;
  successor: string | null;
  /** Declared sunset date (YYYY-MM-DD) from vendor comms, when known. */
  sunsetDate: string | null;
  /** Declared deprecation: true, or a YYYY-MM-DD date. */
  deprecated: boolean | string | null;
  warnDays: number;
  headers: Record<string, string>;
}

export interface Snooze {
  api: string;
  until: string;
  owner: string;
  reason: string;
}

export interface Config {
  apis: ApiConfig[];
  snooze: Snooze[];
}

export interface Validation {
  config: Config | null;
  errors: string[];
  warnings: string[];
}

const SECRET_HEADER =
  /^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie)$/i;
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate a parsed sunsetprobe.json object. Never throws. */
export function validateConfig(input: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(input)) {
    return {
      config: null,
      errors: ["config root must be a JSON object"],
      warnings,
    };
  }
  const rawApis = input["apis"];
  if (!Array.isArray(rawApis) || rawApis.length === 0) {
    errors.push("config.apis must be a non-empty array");
  }
  const apis: ApiConfig[] = [];
  const names = new Set<string>();
  if (Array.isArray(rawApis)) {
    rawApis.forEach((raw, i) => {
      const where = `apis[${i}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object`);
        return;
      }
      const name = raw["name"];
      const url = raw["url"];
      if (typeof name !== "string" || name.trim() === "") {
        errors.push(`${where}.name is required`);
        return;
      }
      if (names.has(name)) errors.push(`${where}.name "${name}" is duplicated`);
      names.add(name);
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
        errors.push(`${where} (${name}).url must be an http(s) URL`);
        return;
      }
      try {
        new URL(url);
      } catch {
        errors.push(`${where} (${name}).url is not a valid URL`);
        return;
      }
      const methodRaw = raw["method"] ?? "GET";
      if (methodRaw !== "GET" && methodRaw !== "HEAD") {
        errors.push(`${where} (${name}).method must be GET or HEAD`);
        return;
      }
      let expectStatus: number[] | null = null;
      const es = raw["expectStatus"];
      if (es !== undefined) {
        const list = Array.isArray(es) ? es : [es];
        if (
          list.length === 0 ||
          list.some((s) => typeof s !== "number" || s < 100 || s > 599)
        ) {
          errors.push(
            `${where} (${name}).expectStatus must be a status code or array of them`,
          );
          return;
        }
        expectStatus = list as number[];
      }
      const criticality = raw["criticality"] ?? "normal";
      if (criticality !== "critical" && criticality !== "normal") {
        errors.push(
          `${where} (${name}).criticality must be critical or normal`,
        );
        return;
      }
      const sunsetDate = raw["sunsetDate"] ?? null;
      if (
        sunsetDate !== null &&
        (typeof sunsetDate !== "string" || !parseIsoDate(sunsetDate))
      ) {
        errors.push(`${where} (${name}).sunsetDate must be YYYY-MM-DD`);
        return;
      }
      const deprecated = raw["deprecated"] ?? null;
      if (
        deprecated !== null &&
        typeof deprecated !== "boolean" &&
        (typeof deprecated !== "string" || !parseIsoDate(deprecated))
      ) {
        errors.push(
          `${where} (${name}).deprecated must be true/false or YYYY-MM-DD`,
        );
        return;
      }
      const warnDays = raw["warnDays"] ?? 90;
      if (
        typeof warnDays !== "number" ||
        warnDays < 0 ||
        !Number.isFinite(warnDays)
      ) {
        errors.push(`${where} (${name}).warnDays must be a number >= 0`);
        return;
      }
      const headers: Record<string, string> = {};
      const rawHeaders = raw["headers"] ?? {};
      if (!isRecord(rawHeaders)) {
        errors.push(`${where} (${name}).headers must be an object`);
        return;
      }
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (typeof v !== "string") {
          errors.push(`${where} (${name}).headers["${k}"] must be a string`);
          continue;
        }
        headers[k] = v;
        if (SECRET_HEADER.test(k) && !v.includes("${")) {
          warnings.push(
            `${name}: header "${k}" looks like a plain secret in the config file; ` +
              `use a \${ENV_VAR} reference instead`,
          );
        }
        const stripped = v.replace(ENV_REF, "");
        if (stripped.includes("${")) {
          errors.push(
            `${where} (${name}).headers["${k}"] has a malformed \${ENV_VAR} reference`,
          );
        }
      }
      apis.push({
        name,
        url,
        method: methodRaw,
        expectStatus,
        criticality,
        owner: typeof raw["owner"] === "string" ? raw["owner"] : null,
        successor:
          typeof raw["successor"] === "string" ? raw["successor"] : null,
        sunsetDate: sunsetDate as string | null,
        deprecated: deprecated as boolean | string | null,
        warnDays,
        headers,
      });
    });
  }
  const snooze: Snooze[] = [];
  const rawSnooze = input["snooze"] ?? [];
  if (!Array.isArray(rawSnooze)) {
    errors.push("config.snooze must be an array");
  } else {
    rawSnooze.forEach((raw, i) => {
      const where = `snooze[${i}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object`);
        return;
      }
      const { api, until, owner, reason } = raw as Record<string, unknown>;
      if (typeof api !== "string" || api === "") {
        errors.push(`${where}.api is required`);
        return;
      }
      if (typeof until !== "string" || !parseIsoDate(until)) {
        errors.push(`${where} (${api}).until must be YYYY-MM-DD`);
        return;
      }
      let snoozeOk = true;
      if (typeof owner !== "string" || owner.trim() === "") {
        errors.push(
          `${where} (${api}).owner is required: a snooze needs a named owner`,
        );
        snoozeOk = false;
      }
      if (typeof reason !== "string" || reason.trim() === "") {
        errors.push(
          `${where} (${api}).reason is required: a snooze needs a reason`,
        );
        snoozeOk = false;
      }
      if (!snoozeOk) return;
      if (!names.has(api)) {
        warnings.push(
          `${where} names unknown api "${api}"; it will never match`,
        );
      }
      snooze.push({
        api,
        until,
        owner: owner as string,
        reason: reason as string,
      });
    });
  }
  return {
    config: errors.length === 0 ? { apis, snooze } : null,
    errors,
    warnings,
  };
}

/**
 * Resolve ${ENV_VAR} references in header values. Returns the resolved map
 * plus the names of any missing variables. Resolved values must never be
 * printed; callers send them only on the configured origin (see probe.ts).
 */
export function resolveHeaders(
  api: ApiConfig,
  env: Record<string, string | undefined>,
): { headers: Record<string, string>; missing: string[] } {
  const headers: Record<string, string> = {};
  const missing: string[] = [];
  for (const [k, v] of Object.entries(api.headers)) {
    headers[k] = v.replace(ENV_REF, (_whole, varName: string) => {
      const value = env[varName];
      if (value === undefined) {
        missing.push(varName);
        return "";
      }
      return value;
    });
  }
  return { headers, missing };
}

export function starterConfig(): string {
  return (
    JSON.stringify(
      {
        apis: [
          {
            name: "example-payments",
            url: "https://api.example.com/v1/health",
            method: "GET",
            expectStatus: 200,
            criticality: "critical",
            owner: "your-team",
            warnDays: 90,
            headers: { Authorization: "Bearer ${EXAMPLE_API_KEY}" },
          },
          {
            name: "example-maps",
            url: "https://maps.example.net/v2/status",
            method: "HEAD",
            criticality: "normal",
            owner: "your-team",
          },
        ],
        snooze: [],
      },
      null,
      2,
    ) + "\n"
  );
}
