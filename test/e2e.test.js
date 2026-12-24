import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

const ROOT = new URL("..", import.meta.url).pathname;
const CLI = join(ROOT, "dist", "cli.js");
const TODAY = ["--today", "2026-12-24"];

function runAsync(args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn("node", [CLI, ...args], {
      cwd: opts.cwd ?? ROOT,
      env: { ...process.env, ...(opts.env ?? {}) },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function run(args, opts = {}) {
  const res = spawnSync("node", [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

test("clear example passes with exit 0", () => {
  const r = run([
    "check",
    "--config",
    "examples/clear/sunsetprobe.json",
    "--from-file",
    "examples/clear/recorded.json",
    ...TODAY,
  ]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /overall: OK/);
});

test("sunsetting example fails with exit 1 by default", () => {
  const r = run([
    "check",
    "--config",
    "examples/sunsetting/sunsetprobe.json",
    "--from-file",
    "examples/sunsetting/recorded.json",
    ...TODAY,
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /SUNSETTING/);
  assert.match(r.stdout, /38 day/);
});

test("sunsetting passes with --fail-on gone", () => {
  const r = run([
    "check",
    "--config",
    "examples/sunsetting/sunsetprobe.json",
    "--from-file",
    "examples/sunsetting/recorded.json",
    "--fail-on",
    "gone",
    ...TODAY,
  ]);
  assert.equal(r.code, 0);
});

test("gone example fails with exit 1 and names 410", () => {
  const r = run([
    "check",
    "--config",
    "examples/gone/sunsetprobe.json",
    "--from-file",
    "examples/gone/recorded.json",
    ...TODAY,
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /410 Gone/);
});

test("changed example diff fails and names auth wall", () => {
  const r = run([
    "diff",
    "--config",
    "examples/changed/sunsetprobe.json",
    "--baseline",
    "examples/changed/baseline.json",
    "--from-file",
    "examples/changed/recorded.json",
    ...TODAY,
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /auth wall/);
});

test("--json output parses and carries overall", () => {
  const r = run([
    "check",
    "--config",
    "examples/sunsetting/sunsetprobe.json",
    "--from-file",
    "examples/sunsetting/recorded.json",
    "--json",
    ...TODAY,
  ]);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.overall, "SUNSETTING");
  assert.equal(parsed.apis[0].daysToSunset, 38);
});

test("--sarif writes a file, --summary writes markdown", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  const sarifPath = join(dir, "out.sarif");
  const summaryPath = join(dir, "summary.md");
  const r = run([
    "check",
    "--config",
    "examples/gone/sunsetprobe.json",
    "--from-file",
    "examples/gone/recorded.json",
    "--sarif",
    sarifPath,
    "--summary",
    summaryPath,
    ...TODAY,
  ]);
  assert.equal(r.code, 1);
  const sarif = JSON.parse(readFileSync(sarifPath, "utf8"));
  assert.equal(sarif.runs[0].results[0].ruleId, "sunsetprobe/gone");
  assert.match(readFileSync(summaryPath, "utf8"), /umbrella-weather/);
});

test("init writes starter config and refuses overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  const first = run(["init"], { cwd: dir });
  assert.equal(first.code, 0);
  assert.ok(existsSync(join(dir, "sunsetprobe.json")));
  const second = run(["init"], { cwd: dir });
  assert.equal(second.code, 2);
  assert.match(second.stderr, /refusing to overwrite/);
  const forced = run(["init", "--force"], { cwd: dir });
  assert.equal(forced.code, 0);
});

test("explain and playbook print guidance", () => {
  assert.match(run(["explain", "GONE"]).stdout, /incident/);
  assert.match(run(["explain"]).stdout, /UNREACHABLE/);
  assert.match(run(["playbook", "gone"]).stdout, /First hour/);
  assert.match(run(["playbook", "sunsetting"]).stdout, /deadline/);
  assert.equal(run(["explain", "NOPE"]).code, 2);
});

test("bad config exits 2 with config error", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  writeFileSync(join(dir, "sunsetprobe.json"), JSON.stringify({ apis: [] }));
  const r = run(["check"], { cwd: dir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /config error/);
});

test("snapshot then diff round-trip on recorded input", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  const snap = run(
    [
      "snapshot",
      "--config",
      join(ROOT, "examples/clear/sunsetprobe.json"),
      "--from-file",
      join(ROOT, "examples/clear/recorded.json"),
      "--out",
      join(dir, "baseline.json"),
      ...TODAY,
    ],
    { cwd: dir },
  );
  assert.equal(snap.code, 0);
  const baseline = JSON.parse(readFileSync(join(dir, "baseline.json"), "utf8"));
  assert.equal(baseline.capturedOn, "2026-12-24");
  const diff = run(
    [
      "diff",
      "--config",
      join(ROOT, "examples/clear/sunsetprobe.json"),
      "--baseline",
      join(dir, "baseline.json"),
      "--from-file",
      join(ROOT, "examples/clear/recorded.json"),
      ...TODAY,
    ],
    { cwd: dir },
  );
  assert.equal(diff.code, 0);
});

test("live probe against a local server records and checks", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/old") {
      res.writeHead(200, {
        "content-type": "application/json",
        deprecation: "?1",
        sunset: "Sun, 31 Jan 2027 00:00:00 GMT",
      });
      res.end("{}");
    } else if (req.url === "/redir") {
      res.writeHead(302, { location: "/old" });
      res.end();
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  writeFileSync(
    join(dir, "sunsetprobe.json"),
    JSON.stringify({
      apis: [
        { name: "old-api", url: `http://127.0.0.1:${port}/old` },
        { name: "redir-api", url: `http://127.0.0.1:${port}/redir` },
      ],
    }),
  );
  try {
    const r = await runAsync(
      ["probe", "--record", join(dir, "recorded.json"), ...TODAY],
      { cwd: dir },
    );
    assert.equal(r.code, 1); // SUNSETTING gates by default
    assert.match(r.stdout, /SUNSETTING/);
    const recorded = JSON.parse(
      readFileSync(join(dir, "recorded.json"), "utf8"),
    );
    assert.equal(recorded[0].headers.sunset, "Sun, 31 Jan 2027 00:00:00 GMT");
    assert.equal(recorded[1].redirects.length, 1);
    // Offline replay of the recording gives the same verdict.
    const replay = await runAsync(
      ["check", "--from-file", join(dir, "recorded.json"), ...TODAY],
      { cwd: dir },
    );
    assert.equal(replay.code, 1);
  } finally {
    server.close();
  }
});

test("missing env var is UNREACHABLE and never prints a secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  writeFileSync(
    join(dir, "sunsetprobe.json"),
    JSON.stringify({
      apis: [
        {
          name: "needs-key",
          url: "https://api.acme.example/v1/health",
          headers: { Authorization: "Bearer ${SUNSETPROBE_TEST_MISSING_KEY}" },
        },
      ],
    }),
  );
  const r = run(["check", ...TODAY], { cwd: dir });
  assert.match(r.stdout, /UNREACHABLE/);
  assert.match(r.stdout, /SUNSETPROBE_TEST_MISSING_KEY/);
});

test("MCP server answers initialize, tools/list, tools/call over stdio", async () => {
  const child = spawn("node", [CLI, "mcp"], { cwd: ROOT });
  const lines = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      lines.push(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  });
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "check_config",
      arguments: {
        config: {
          apis: [
            {
              name: "initech-music",
              url: "https://api.initech.example/v1/tracks",
              sunsetDate: "2027-01-31",
            },
          ],
        },
        recorded: [
          {
            name: "initech-music",
            url: "https://api.initech.example/v1/tracks",
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ],
        today: "2026-12-24",
      },
    },
  });
  send({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "explain_verdict", arguments: { verdict: "GONE" } },
  });
  send({ jsonrpc: "2.0", id: 5, method: "bogus/method" });
  await new Promise((resolve) => setTimeout(resolve, 800));
  child.kill();
  const byId = new Map(
    lines.map((l) => {
      const parsed = JSON.parse(l);
      return [parsed.id, parsed];
    }),
  );
  assert.equal(byId.get(1).result.serverInfo.name, "sunsetprobe");
  const toolNames = byId.get(2).result.tools.map((t) => t.name);
  assert.deepEqual(toolNames.sort(), [
    "check_config",
    "explain_verdict",
    "probe_api",
  ]);
  const check = JSON.parse(byId.get(3).result.content[0].text);
  assert.equal(check.overall, "SUNSETTING");
  assert.match(byId.get(4).result.content[0].text, /GONE/);
  assert.equal(byId.get(5).error.code, -32601);
});

test("--help and --version work", () => {
  assert.match(run(["--help"]).stdout, /sunsetprobe/);
  assert.match(run(["--version"]).stdout, /0\.1\.0/);
  assert.equal(run(["frobnicate"]).code, 2);
});

test("live cross-host redirect never receives the config Authorization", async () => {
  const seenByTarget = [];
  const target = createServer((req, res) => {
    seenByTarget.push(req.headers.authorization ?? null);
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  const targetPort = target.address().port;
  const seenByOrigin = [];
  const origin = createServer((req, res) => {
    seenByOrigin.push(req.headers.authorization ?? null);
    if (req.url === "/cross") {
      // Different host name, same machine: still a different origin.
      res.writeHead(302, {
        location: `http://localhost:${targetPort}/landing`,
      });
      res.end();
    } else if (req.url === "/same") {
      res.writeHead(302, { location: "/landing" });
      res.end();
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    }
  });
  await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
  const originPort = origin.address().port;
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  writeFileSync(
    join(dir, "sunsetprobe.json"),
    JSON.stringify({
      apis: [
        {
          name: "cross-api",
          url: `http://127.0.0.1:${originPort}/cross`,
          headers: { Authorization: "Bearer ${SUNSETPROBE_E2E_KEY}" },
        },
        {
          name: "same-api",
          url: `http://127.0.0.1:${originPort}/same`,
          headers: { Authorization: "Bearer ${SUNSETPROBE_E2E_KEY}" },
        },
      ],
    }),
  );
  try {
    const r = await runAsync(["check", ...TODAY], {
      cwd: dir,
      env: { SUNSETPROBE_E2E_KEY: "dummy-e2e-value" },
    });
    assert.equal(r.code, 0);
    assert.ok(!r.stdout.includes("dummy-e2e-value"));
    // Cross-host target got no Authorization; the configured origin did,
    // including on its same-host redirect hop.
    assert.deepEqual(seenByTarget, [null]);
    assert.ok(seenByOrigin.length >= 3);
    assert.ok(
      seenByOrigin.every((v) => v === "Bearer dummy-e2e-value"),
      `origin hops: ${JSON.stringify(seenByOrigin)}`,
    );
  } finally {
    origin.close();
    target.close();
  }
});

test("one run emits JSON verdict and markdown summary together", () => {
  const dir = mkdtempSync(join(tmpdir(), "sunsetprobe-"));
  const summaryPath = join(dir, "summary.md");
  const r = run([
    "check",
    "--config",
    "examples/sunsetting/sunsetprobe.json",
    "--from-file",
    "examples/sunsetting/recorded.json",
    ...TODAY,
    "--json",
    "--summary",
    summaryPath,
  ]);
  assert.equal(r.code, 1);
  const report = JSON.parse(r.stdout);
  assert.equal(report.overall, "SUNSETTING");
  const summary = readFileSync(summaryPath, "utf8");
  assert.match(summary, /SUNSETTING/);
  assert.match(summary, /initech-music/);
});

test("real-world recorded example replays DEPRECATED plus GONE", () => {
  const r = run([
    "check",
    "--config",
    "examples/real-world/sunsetprobe.json",
    "--from-file",
    "examples/real-world/recorded.json",
    ...TODAY,
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /\[DEPRECATED\] mastodon-v1-instance/);
  assert.match(r.stdout, /deprecated since 2022-11-14/);
  assert.match(r.stdout, /\[GONE\] opensea-v1-assets/);
  assert.match(r.stdout, /sunset date 2023-04-01/);
});
