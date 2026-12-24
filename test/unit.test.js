import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDeprecation,
  parseSunset,
  parseLink,
  parseWarning,
  extractSignals,
  contentTypeFamily,
  daysUntil,
  parseIsoDate,
} from "../dist/headers.js";
import { validateConfig, resolveHeaders } from "../dist/config.js";
import {
  parseRecorded,
  parseBaseline,
  probeApi,
  sameOrigin,
  toRecorded,
} from "../dist/probe.js";
import { evaluate, evaluateAll, exitCodeFor } from "../dist/verdict.js";
import {
  renderSarif,
  renderSummaryMarkdown,
  renderText,
} from "../dist/report.js";

const TODAY = parseIsoDate("2026-12-24");

function api(overrides = {}) {
  return {
    name: "acme",
    url: "https://api.acme.example/v1/health",
    method: "GET",
    expectStatus: null,
    criticality: "normal",
    owner: null,
    successor: null,
    sunsetDate: null,
    deprecated: null,
    warnDays: 90,
    headers: {},
    ...overrides,
  };
}
function result(overrides = {}) {
  return {
    name: "acme",
    url: "https://api.acme.example/v1/health",
    method: "GET",
    status: 200,
    finalUrl: "https://api.acme.example/v1/health",
    redirects: [],
    headers: { "content-type": "application/json" },
    error: null,
    ...overrides,
  };
}

// --- RFC 9745 Deprecation header ---
test("deprecation ?1 means deprecated now", () => {
  assert.equal(parseDeprecation("?1", TODAY).deprecated, true);
});
test("deprecation ?0 means not deprecated", () => {
  assert.equal(parseDeprecation("?0", TODAY).deprecated, false);
});
test("deprecation bare true accepted", () => {
  assert.equal(parseDeprecation("true", TODAY).deprecated, true);
});
test("deprecation bare false accepted", () => {
  assert.equal(parseDeprecation("false", TODAY).deprecated, false);
});
test("deprecation @past-date is deprecated with date", () => {
  const s = parseDeprecation("@" + Date.UTC(2026, 11, 21) / 1000, TODAY); // 2026-12-21
  assert.equal(s.deprecated, true);
  assert.equal(s.at.toISOString().slice(0, 10), "2026-12-21");
});
test("deprecation @future-date is scheduled, not yet deprecated", () => {
  const s = parseDeprecation("@" + Date.UTC(2030, 0, 1) / 1000, TODAY); // 2030-01-01
  assert.equal(s.deprecated, false);
  assert.ok(s.at);
});
test("deprecation malformed value is flagged, not thrown", () => {
  const s = parseDeprecation("soon-ish", TODAY);
  assert.equal(s.malformed, true);
  assert.equal(s.deprecated, false);
});
test("deprecation missing header is null", () => {
  assert.equal(parseDeprecation(undefined, TODAY), null);
});

// --- RFC 8594 Sunset header ---
test("sunset IMF-fixdate parses", () => {
  const s = parseSunset("Sun, 31 Jan 2027 00:00:00 GMT");
  assert.equal(s.at.toISOString().slice(0, 10), "2027-01-31");
  assert.equal(s.malformed, false);
});
test("sunset malformed value is flagged", () => {
  assert.equal(parseSunset("next spring").malformed, true);
});
test("sunset missing header is null", () => {
  assert.equal(parseSunset(undefined), null);
});

// --- Link relations ---
test("link deprecation and successor-version parsed", () => {
  const links = parseLink(
    '<https://x.example/docs>; rel="deprecation", <https://x.example/v2>; rel="successor-version"',
  );
  assert.equal(links.length, 2);
  assert.equal(links[0].rel, "deprecation");
  assert.equal(links[1].href, "https://x.example/v2");
});
test("link with extra params and unquoted rel", () => {
  const links = parseLink(
    '<https://x.example/v2>; rel=successor-version; type="application/json"',
  );
  assert.equal(links[0].rel, "successor-version");
  assert.equal(links[0].params.type, "application/json");
});
test("link garbage yields no relations", () => {
  assert.deepEqual(parseLink("not a link header"), []);
  assert.deepEqual(parseLink(undefined), []);
});

// --- Warning ---
test("warning 299 with text parsed", () => {
  const w = parseWarning('299 - "Deprecated API, use v2"');
  assert.equal(w.code, 299);
  assert.match(w.text, /Deprecated/);
});
test("warning malformed still returns raw text", () => {
  const w = parseWarning("heads up");
  assert.equal(w.code, null);
  assert.equal(w.text, "heads up");
});

// --- helpers ---
test("contentTypeFamily strips parameters", () => {
  assert.equal(
    contentTypeFamily("application/json; charset=utf-8"),
    "application/json",
  );
  assert.equal(contentTypeFamily(null), null);
});
test("daysUntil counts whole days and negatives", () => {
  assert.equal(daysUntil(TODAY, parseIsoDate("2027-01-31")), 38);
  assert.equal(daysUntil(TODAY, parseIsoDate("2026-12-01")), -23);
  assert.equal(daysUntil(TODAY, TODAY), 0);
});
test("parseIsoDate rejects impossible dates", () => {
  assert.equal(parseIsoDate("2026-02-30"), null);
  assert.equal(parseIsoDate("24-12-2026"), null);
  assert.ok(parseIsoDate("2026-12-24"));
});
test("extractSignals pulls every signal", () => {
  const s = extractSignals(
    {
      deprecation: "?1",
      sunset: "Sun, 31 Jan 2027 00:00:00 GMT",
      link: '<https://x.example/v2>; rel="successor-version"',
      warning: '299 - "Deprecated"',
      "retry-after": "120",
      "content-type": "application/json",
    },
    TODAY,
  );
  assert.equal(s.deprecation.deprecated, true);
  assert.equal(s.successorLink, "https://x.example/v2");
  assert.equal(s.retryAfter, "120");
});

// --- config validation ---
test("valid minimal config passes with defaults", () => {
  const { config, errors } = validateConfig({
    apis: [{ name: "a", url: "https://a.example/" }],
  });
  assert.deepEqual(errors, []);
  assert.equal(config.apis[0].method, "GET");
  assert.equal(config.apis[0].warnDays, 90);
});
test("config rejects empty apis", () => {
  assert.ok(validateConfig({ apis: [] }).errors.length > 0);
});
test("config rejects non-http url", () => {
  const { errors } = validateConfig({
    apis: [{ name: "a", url: "ftp://a.example/" }],
  });
  assert.match(errors.join(" "), /http/);
});
test("config rejects duplicate names", () => {
  const { errors } = validateConfig({
    apis: [
      { name: "a", url: "https://a.example/" },
      { name: "a", url: "https://b.example/" },
    ],
  });
  assert.match(errors.join(" "), /duplicated/);
});
test("config rejects bad method, criticality, sunsetDate, warnDays", () => {
  for (const bad of [
    { method: "POST" },
    { criticality: "urgent" },
    { sunsetDate: "Jan 2027" },
    { warnDays: -1 },
    { expectStatus: 42 },
  ]) {
    const { errors } = validateConfig({
      apis: [{ name: "a", url: "https://a.example/", ...bad }],
    });
    assert.ok(errors.length > 0, JSON.stringify(bad));
  }
});
test("expectStatus number normalizes to array", () => {
  const { config } = validateConfig({
    apis: [{ name: "a", url: "https://a.example/", expectStatus: 204 }],
  });
  assert.deepEqual(config.apis[0].expectStatus, [204]);
});
test("plain secret header warns, env ref does not", () => {
  const plain = validateConfig({
    apis: [
      {
        name: "a",
        url: "https://a.example/",
        headers: { Authorization: "Bearer literal-secret" },
      },
    ],
  });
  assert.match(plain.warnings.join(" "), /plain secret/);
  const ref = validateConfig({
    apis: [
      {
        name: "a",
        url: "https://a.example/",
        headers: { Authorization: "Bearer ${MY_KEY}" },
      },
    ],
  });
  assert.deepEqual(ref.warnings, []);
});
test("malformed env ref is an error", () => {
  const { errors } = validateConfig({
    apis: [
      { name: "a", url: "https://a.example/", headers: { "X-Key": "${}" } },
    ],
  });
  assert.match(errors.join(" "), /malformed/);
});
test("resolveHeaders substitutes env and reports missing", () => {
  const a = api({
    headers: { Authorization: "Bearer ${K1}", "X-Other": "${K2}" },
  });
  const { headers, missing } = resolveHeaders(a, { K1: "secret-value" });
  assert.equal(headers.Authorization, "Bearer secret-value");
  assert.deepEqual(missing, ["K2"]);
});
test("snooze needs owner and reason", () => {
  const { errors } = validateConfig({
    apis: [{ name: "a", url: "https://a.example/" }],
    snooze: [{ api: "a", until: "2027-02-01" }],
  });
  assert.match(errors.join(" "), /owner/);
  assert.match(errors.join(" "), /reason/);
});
test("snooze for unknown api warns", () => {
  const { warnings, errors } = validateConfig({
    apis: [{ name: "a", url: "https://a.example/" }],
    snooze: [
      { api: "ghost", until: "2027-02-01", owner: "sam", reason: "planned" },
    ],
  });
  assert.deepEqual(errors, []);
  assert.match(warnings.join(" "), /unknown api/);
});

// --- verdict matrix ---
test("clean 200 is OK", () => {
  assert.equal(evaluate(api(), result(), TODAY, null, []).verdict, "OK");
});
test("410 is GONE", () => {
  assert.equal(
    evaluate(api(), result({ status: 410 }), TODAY, null, []).verdict,
    "GONE",
  );
});
test("sunset inside warn window is SUNSETTING with days", () => {
  const r = evaluate(
    api(),
    result({ headers: { sunset: "Sun, 31 Jan 2027 00:00:00 GMT" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "SUNSETTING");
  assert.equal(r.daysToSunset, 38);
});
test("sunset outside warn window stays OK with a note", () => {
  const r = evaluate(
    api({ warnDays: 30 }),
    result({ headers: { sunset: "Sun, 31 Jan 2027 00:00:00 GMT" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "OK");
  assert.match(r.notes.join(" "), /outside warning window/);
});
test("sunset date reached is GONE", () => {
  const r = evaluate(
    api({ sunsetDate: "2026-12-24" }),
    result(),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "GONE");
});
test("declared sunsetDate inside window is SUNSETTING", () => {
  const r = evaluate(
    api({ sunsetDate: "2027-02-01" }),
    result(),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "SUNSETTING");
});
test("earlier of header and declared sunset wins", () => {
  const r = evaluate(
    api({ sunsetDate: "2027-06-01" }),
    result({ headers: { sunset: "Sun, 31 Jan 2027 00:00:00 GMT" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.sunsetDate, "2027-01-31");
});
test("deprecation header alone is DEPRECATED", () => {
  const r = evaluate(
    api(),
    result({ headers: { deprecation: "?1" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "DEPRECATED");
});
test("declared deprecated true is DEPRECATED", () => {
  assert.equal(
    evaluate(api({ deprecated: true }), result(), TODAY, null, []).verdict,
    "DEPRECATED",
  );
});
test("future declared deprecation is only a note", () => {
  const r = evaluate(
    api({ deprecated: "2027-03-01" }),
    result(),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "OK");
  assert.match(r.notes.join(" "), /declared for 2027-03-01/);
});
test("deprecation link is DEPRECATED and successor is surfaced", () => {
  const r = evaluate(
    api(),
    result({
      headers: {
        link: '<https://x.example/docs>; rel="deprecation", <https://x.example/v2>; rel="successor-version"',
      },
    }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "DEPRECATED");
  assert.equal(r.successor, "https://x.example/v2");
});
test("warning 299 about deprecation is DEPRECATED", () => {
  const r = evaluate(
    api(),
    result({ headers: { warning: '299 - "This API is deprecated"' } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "DEPRECATED");
});
test("warning 299 unrelated is only a note", () => {
  const r = evaluate(
    api(),
    result({ headers: { warning: '299 - "Slow response expected"' } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "OK");
});
test("network failure is UNREACHABLE, not GONE", () => {
  const r = evaluate(
    api(),
    result({ status: null, error: "timeout after 10000ms" }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "UNREACHABLE");
});
test("404 with healthy baseline is GONE", () => {
  const r = evaluate(
    api(),
    result({ status: 404 }),
    TODAY,
    result({ status: 200 }),
    [],
  );
  assert.equal(r.verdict, "GONE");
});
test("404 without baseline is CHANGED unexpected-status", () => {
  const r = evaluate(api(), result({ status: 404 }), TODAY, null, []);
  assert.equal(r.verdict, "CHANGED");
});
test("new 401 auth wall vs baseline is CHANGED", () => {
  const r = evaluate(
    api(),
    result({ status: 401 }),
    TODAY,
    result({ status: 200 }),
    [],
  );
  assert.equal(r.verdict, "CHANGED");
  assert.match(r.findings.map((f) => f.code).join(","), /auth-wall/);
});
test("status class change vs baseline is CHANGED", () => {
  const r = evaluate(
    api({ expectStatus: [200, 503] }),
    result({ status: 503 }),
    TODAY,
    result({ status: 200 }),
    [],
  );
  assert.equal(r.verdict, "CHANGED");
});
test("content-type family change vs baseline is CHANGED", () => {
  const r = evaluate(
    api(),
    result({ headers: { "content-type": "text/html" } }),
    TODAY,
    result({ headers: { "content-type": "application/json; charset=utf-8" } }),
    [],
  );
  assert.equal(r.verdict, "CHANGED");
});
test("final host change vs baseline is CHANGED", () => {
  const r = evaluate(
    api(),
    result({ finalUrl: "https://api.other.example/v1/health" }),
    TODAY,
    result(),
    [],
  );
  assert.equal(r.verdict, "CHANGED");
});
test("login redirect without baseline is CHANGED", () => {
  const r = evaluate(
    api(),
    result({ finalUrl: "https://api.acme.example/login?next=/v1/health" }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "CHANGED");
});
test("expected 401 in expectStatus is OK", () => {
  const r = evaluate(
    api({ expectStatus: [401] }),
    result({ status: 401 }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "OK");
});
test("malformed sunset header is a note, verdict unaffected", () => {
  const r = evaluate(
    api(),
    result({ headers: { sunset: "soon" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "OK");
  assert.match(r.notes.join(" "), /malformed/);
});
test("worst finding wins: GONE over DEPRECATED", () => {
  const r = evaluate(
    api(),
    result({ status: 410, headers: { deprecation: "?1" } }),
    TODAY,
    null,
    [],
  );
  assert.equal(r.verdict, "GONE");
  assert.equal(r.findings.length, 2);
});

// --- snooze ---
const snooze = {
  api: "acme",
  until: "2027-02-01",
  owner: "sam",
  reason: "migration booked",
};
test("active snooze quiets SUNSETTING effective verdict", () => {
  const r = evaluate(api({ sunsetDate: "2027-01-31" }), result(), TODAY, null, [
    snooze,
  ]);
  assert.equal(r.verdict, "SUNSETTING");
  assert.equal(r.effectiveVerdict, "OK");
  assert.equal(r.snoozed, true);
});
test("expired snooze does not quiet anything", () => {
  const r = evaluate(api({ sunsetDate: "2027-01-31" }), result(), TODAY, null, [
    { ...snooze, until: "2026-12-01" },
  ]);
  assert.equal(r.effectiveVerdict, "SUNSETTING");
  assert.match(r.notes.join(" "), /expired/);
});
test("GONE cannot be snoozed", () => {
  const r = evaluate(api(), result({ status: 410 }), TODAY, null, [snooze]);
  assert.equal(r.effectiveVerdict, "GONE");
  assert.match(r.snoozeNote, /cannot be snoozed/);
});

// --- overall + exit codes ---
function reportFor(verdicts) {
  return {
    today: "2026-12-24",
    overall: "OK",
    apis: verdicts.map((v) => ({ effectiveVerdict: v })),
  };
}
test("exit code default threshold: SUNSETTING fails, DEPRECATED passes", () => {
  assert.equal(exitCodeFor(reportFor(["SUNSETTING"]), "sunsetting"), 1);
  assert.equal(exitCodeFor(reportFor(["DEPRECATED"]), "sunsetting"), 0);
  assert.equal(exitCodeFor(reportFor(["GONE"]), "sunsetting"), 1);
});
test("exit code fail-on variants", () => {
  assert.equal(exitCodeFor(reportFor(["DEPRECATED"]), "deprecated"), 1);
  assert.equal(exitCodeFor(reportFor(["CHANGED"]), "changed"), 1);
  assert.equal(exitCodeFor(reportFor(["UNREACHABLE"]), "changed"), 1);
  assert.equal(exitCodeFor(reportFor(["GONE"]), "never"), 0);
  assert.equal(exitCodeFor(reportFor(["SUNSETTING"]), "gone"), 0);
});
test("evaluateAll overall is worst effective verdict", () => {
  const { config } = validateConfig({
    apis: [
      { name: "a", url: "https://a.example/" },
      { name: "b", url: "https://b.example/", sunsetDate: "2027-01-15" },
    ],
  });
  const report = evaluateAll(
    config,
    [
      {
        ...result(),
        name: "a",
        url: "https://a.example/",
        finalUrl: "https://a.example/",
      },
      {
        ...result(),
        name: "b",
        url: "https://b.example/",
        finalUrl: "https://b.example/",
      },
    ],
    TODAY,
    null,
  );
  assert.equal(report.overall, "SUNSETTING");
});
test("missing recorded response is UNREACHABLE", () => {
  const { config } = validateConfig({
    apis: [{ name: "a", url: "https://a.example/" }],
  });
  const report = evaluateAll(config, [], TODAY, null);
  assert.equal(report.apis[0].verdict, "UNREACHABLE");
});

// --- recorded / baseline formats ---
test("recorded round-trip through toRecorded and parseRecorded", () => {
  const parsed = parseRecorded(toRecorded([result()]));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.results[0].status, 200);
});
test("recorded accepts {recorded: [...]} wrapper", () => {
  const parsed = parseRecorded({ recorded: toRecorded([result()]) });
  assert.equal(parsed.results.length, 1);
});
test("recorded rejects garbage", () => {
  assert.ok(parseRecorded({ nope: true }).errors.length > 0);
  assert.ok(parseRecorded([{ name: 3 }]).errors.length > 0);
});
test("baseline parse keeps capturedOn", () => {
  const { baseline, errors } = parseBaseline({
    version: 1,
    capturedOn: "2026-11-24",
    results: toRecorded([result()]),
  });
  assert.deepEqual(errors, []);
  assert.equal(baseline.capturedOn, "2026-11-24");
});

// --- reports ---
test("sarif output is valid 2.1.0 with results per finding", () => {
  const { config } = validateConfig({
    apis: [{ name: "acme", url: "https://api.acme.example/v1/health" }],
  });
  const report = evaluateAll(config, [result({ status: 410 })], TODAY, null);
  const sarif = JSON.parse(renderSarif(report, "sunsetprobe.json"));
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].results[0].ruleId, "sunsetprobe/gone");
  assert.equal(sarif.runs[0].results[0].level, "error");
});
test("markdown summary has a row per api", () => {
  const { config } = validateConfig({
    apis: [{ name: "acme", url: "https://api.acme.example/v1/health" }],
  });
  const report = evaluateAll(config, [result()], TODAY, null);
  const md = renderSummaryMarkdown(report);
  assert.match(md, /\| acme \| OK \| 200 \|/);
});
test("text report names overall and summary", () => {
  const { config } = validateConfig({
    apis: [{ name: "acme", url: "https://api.acme.example/v1/health" }],
  });
  const report = evaluateAll(config, [result()], TODAY, null);
  const text = renderText(report);
  assert.match(text, /overall: OK/);
  assert.match(text, /summary: 1 OK/);
});

// --- redirect header safety: config headers stay on the configured origin ---
function redirectFetch(chain, seen) {
  return async (url, init) => {
    seen.push({ url: String(url), headers: { ...init.headers } });
    const next = chain[String(url)];
    if (next) {
      return new Response(null, { status: 302, headers: { location: next } });
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}
const KEYED_API = {
  headers: {
    Authorization: "Bearer ${SUNSETPROBE_TEST_KEY}",
    "X-Api-Key": "${SUNSETPROBE_TEST_KEY}",
  },
};
const KEY_ENV = { SUNSETPROBE_TEST_KEY: "dummy-test-value" };

test("sameOrigin compares scheme, host and port", () => {
  assert.equal(sameOrigin("https://a.example/x", "https://a.example/y"), true);
  assert.equal(sameOrigin("https://a.example/x", "https://b.example/x"), false);
  assert.equal(sameOrigin("https://a.example/x", "http://a.example/x"), false);
  assert.equal(
    sameOrigin("https://a.example:8443/x", "https://a.example/x"),
    false,
  );
  assert.equal(sameOrigin("not a url", "https://a.example/x"), false);
});

test("cross-host redirect does not receive config headers", async () => {
  const seen = [];
  const r = await probeApi(
    api({ url: "https://api.acme.example/v1/health", ...KEYED_API }),
    {
      env: KEY_ENV,
      fetchImpl: redirectFetch(
        {
          "https://api.acme.example/v1/health":
            "https://login.other.example/landing",
        },
        seen,
      ),
    },
  );
  assert.equal(r.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].headers.Authorization, "Bearer dummy-test-value");
  assert.equal(seen[1].headers.Authorization, undefined);
  assert.equal(seen[1].headers["X-Api-Key"], undefined);
  assert.equal(seen[1].headers["user-agent"], "sunsetprobe/0.1.0");
});

test("same-host redirect still receives config headers", async () => {
  const seen = [];
  const r = await probeApi(
    api({ url: "https://api.acme.example/v1/health", ...KEYED_API }),
    {
      env: KEY_ENV,
      fetchImpl: redirectFetch(
        { "https://api.acme.example/v1/health": "/v2/health" },
        seen,
      ),
    },
  );
  assert.equal(r.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].url, "https://api.acme.example/v2/health");
  assert.equal(seen[1].headers.Authorization, "Bearer dummy-test-value");
  assert.equal(seen[1].headers["X-Api-Key"], "dummy-test-value");
});

test("https-to-http downgrade redirect strips config headers", async () => {
  const seen = [];
  const r = await probeApi(
    api({ url: "https://api.acme.example/v1/health", ...KEYED_API }),
    {
      env: KEY_ENV,
      fetchImpl: redirectFetch(
        {
          "https://api.acme.example/v1/health":
            "http://api.acme.example/v1/health",
        },
        seen,
      ),
    },
  );
  assert.equal(r.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].headers.Authorization, "Bearer dummy-test-value");
  assert.equal(seen[1].headers.Authorization, undefined);
  assert.equal(seen[1].headers["X-Api-Key"], undefined);
});

test("port-change redirect strips config headers", async () => {
  const seen = [];
  await probeApi(
    api({ url: "https://api.acme.example/v1/health", ...KEYED_API }),
    {
      env: KEY_ENV,
      fetchImpl: redirectFetch(
        {
          "https://api.acme.example/v1/health":
            "https://api.acme.example:8443/v1/health",
        },
        seen,
      ),
    },
  );
  assert.equal(seen[1].headers.Authorization, undefined);
});
