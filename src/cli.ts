#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { starterConfig, validateConfig, type Config } from "./config.js";
import { isoDate, parseIsoDate } from "./headers.js";
import { runMcpServer } from "./mcp.js";
import {
  parseBaseline,
  parseRecorded,
  probeApi,
  toRecorded,
  type ProbeResult,
} from "./probe.js";
import {
  renderJson,
  renderSarif,
  renderSummaryMarkdown,
  renderText,
} from "./report.js";
import {
  evaluateAll,
  exitCodeFor,
  playbook,
  VERDICT_EXPLANATIONS,
  type FailOn,
  type Verdict,
} from "./verdict.js";

const VERSION = "0.1.0";

const HELP = `sunsetprobe ${VERSION} - probe the APIs you depend on before they disappear

Usage:
  sunsetprobe check    [--config sunsetprobe.json] [--from-file recorded.json]
                       [--baseline baseline.json] [--today YYYY-MM-DD]
                       [--fail-on gone|sunsetting|deprecated|changed|never]
                       [--json] [--sarif [path]] [--summary [path]]
                       [--timeout ms]
  sunsetprobe probe    [--config ...] [--record recorded.json] [check flags]
  sunsetprobe snapshot [--config ...] [--from-file recorded.json]
                       [--out sunsetprobe-baseline.json] [--today YYYY-MM-DD]
  sunsetprobe diff     [--config ...] --baseline baseline.json
                       [--from-file recorded.json] [--today YYYY-MM-DD]
                       [--fail-on ...] [--json]
  sunsetprobe init     [--config sunsetprobe.json] [--force]
  sunsetprobe explain  [GONE|SUNSETTING|DEPRECATED|CHANGED|UNREACHABLE|OK]
  sunsetprobe playbook [gone|sunsetting]
  sunsetprobe mcp      run the MCP server on stdio

Verdicts: GONE, SUNSETTING, DEPRECATED, CHANGED, UNREACHABLE, OK.
Default --fail-on is sunsetting (fail on GONE and SUNSETTING); diff defaults
to changed. Exit codes: 0 pass, 1 gate failed, 2 usage or config error.
`;

interface Flags {
  config: string;
  fromFile: string | null;
  baseline: string | null;
  today: Date;
  failOn: FailOn | null;
  json: boolean;
  sarif: string | null | undefined; // undefined = off, null = stdout
  summary: string | null | undefined;
  timeoutMs: number;
  record: string | null;
  out: string | null;
  force: boolean;
  positional: string[];
}

function fail(message: string): never {
  process.stderr.write(`sunsetprobe: ${message}\n`);
  process.exit(2);
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    config: "sunsetprobe.json",
    fromFile: null,
    baseline: null,
    today: new Date(),
    failOn: null,
    json: false,
    sarif: undefined,
    summary: undefined,
    timeoutMs: 10_000,
    record: null,
    out: null,
    force: false,
    positional: [],
  };
  const valueFlags = new Set([
    "--config",
    "--from-file",
    "--baseline",
    "--today",
    "--fail-on",
    "--timeout",
    "--record",
    "--out",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const eq = arg.indexOf("=");
    const key = eq > 0 && arg.startsWith("--") ? arg.slice(0, eq) : arg;
    const inline = eq > 0 && arg.startsWith("--") ? arg.slice(eq + 1) : null;
    const takeValue = (): string => {
      if (inline !== null) return inline;
      const next = argv[++i];
      if (next === undefined) fail(`${key} needs a value`);
      return next;
    };
    if (valueFlags.has(key)) {
      const value = takeValue();
      switch (key) {
        case "--config":
          flags.config = value;
          break;
        case "--from-file":
          flags.fromFile = value;
          break;
        case "--baseline":
          flags.baseline = value;
          break;
        case "--today": {
          const parsed = parseIsoDate(value);
          if (!parsed) fail(`--today must be YYYY-MM-DD, got "${value}"`);
          flags.today = parsed;
          break;
        }
        case "--fail-on": {
          const allowed: FailOn[] = [
            "gone",
            "sunsetting",
            "deprecated",
            "changed",
            "never",
          ];
          if (!allowed.includes(value as FailOn)) {
            fail(`--fail-on must be one of ${allowed.join("|")}`);
          }
          flags.failOn = value as FailOn;
          break;
        }
        case "--timeout": {
          const ms = Number(value);
          if (!Number.isFinite(ms) || ms <= 0)
            fail("--timeout must be a positive number of ms");
          flags.timeoutMs = ms;
          break;
        }
        case "--record":
          flags.record = value;
          break;
        case "--out":
          flags.out = value;
          break;
      }
    } else if (key === "--json") {
      flags.json = true;
    } else if (key === "--force") {
      flags.force = true;
    } else if (key === "--sarif" || key === "--summary") {
      // Optional value: --sarif=path, --sarif path, or bare --sarif (stdout).
      let value: string | null = inline;
      if (value === null) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          value = next;
          i++;
        }
      }
      if (key === "--sarif") flags.sarif = value;
      else flags.summary = value;
    } else if (key.startsWith("--")) {
      fail(`unknown flag ${key} (see --help)`);
    } else {
      flags.positional.push(arg);
    }
  }
  return flags;
}

function readJsonFile(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`cannot read ${what} file: ${path}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(
      `${what} file ${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function loadConfig(path: string): Config {
  const raw = readJsonFile(path, "config");
  const { config, errors, warnings } = validateConfig(raw);
  for (const w of warnings) process.stderr.write(`warning: ${w}\n`);
  if (!config) {
    for (const e of errors) process.stderr.write(`config error: ${e}\n`);
    process.exit(2);
  }
  return config;
}

async function gatherResults(
  config: Config,
  flags: Flags,
): Promise<ProbeResult[]> {
  if (flags.fromFile) {
    const raw = readJsonFile(flags.fromFile, "recorded");
    const { results, errors } = parseRecorded(raw);
    if (errors.length > 0) {
      for (const e of errors) process.stderr.write(`recorded error: ${e}\n`);
      process.exit(2);
    }
    return results;
  }
  return Promise.all(
    config.apis.map((api) => probeApi(api, { timeoutMs: flags.timeoutMs })),
  );
}

function loadBaseline(path: string): ProbeResult[] {
  const raw = readJsonFile(path, "baseline");
  const { baseline, errors } = parseBaseline(raw);
  if (!baseline) {
    for (const e of errors) process.stderr.write(`baseline error: ${e}\n`);
    process.exit(2);
  }
  return baseline.results;
}

async function runCheck(flags: Flags, defaultFailOn: FailOn): Promise<number> {
  const config = loadConfig(flags.config);
  const results = await gatherResults(config, flags);
  if (flags.record) {
    writeFileSync(
      flags.record,
      JSON.stringify(toRecorded(results), null, 2) + "\n",
    );
    process.stderr.write(
      `recorded ${results.length} response(s) to ${flags.record}\n`,
    );
  }
  const baseline = flags.baseline ? loadBaseline(flags.baseline) : null;
  const report = evaluateAll(config, results, flags.today, baseline);
  if (flags.sarif !== undefined) {
    const sarif = renderSarif(report, flags.config);
    if (flags.sarif === null) process.stdout.write(sarif);
    else writeFileSync(flags.sarif, sarif);
  }
  if (flags.summary !== undefined) {
    const md = renderSummaryMarkdown(report);
    if (flags.summary === null) process.stdout.write(md);
    else writeFileSync(flags.summary, md);
  }
  if (flags.json) {
    process.stdout.write(renderJson(report));
  } else if (flags.sarif === undefined && flags.summary === undefined) {
    process.stdout.write(renderText(report));
  } else if (flags.sarif !== null && flags.summary !== null) {
    process.stdout.write(renderText(report));
  }
  return exitCodeFor(report, flags.failOn ?? defaultFailOn);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    command === "help"
  ) {
    process.stdout.write(HELP);
    return;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`sunsetprobe ${VERSION}\n`);
    return;
  }
  const flags = parseFlags(rest);
  switch (command) {
    case "check":
    case "probe":
      process.exitCode = await runCheck(flags, "sunsetting");
      return;
    case "diff": {
      if (!flags.baseline) flags.baseline = "sunsetprobe-baseline.json";
      process.exitCode = await runCheck(flags, "changed");
      return;
    }
    case "snapshot": {
      const config = loadConfig(flags.config);
      const results = await gatherResults(config, flags);
      const out = flags.out ?? "sunsetprobe-baseline.json";
      const baseline = {
        version: 1,
        capturedOn: isoDate(flags.today),
        results: toRecorded(results),
      };
      writeFileSync(out, JSON.stringify(baseline, null, 2) + "\n");
      const report = evaluateAll(config, results, flags.today, null);
      process.stdout.write(
        `baseline written to ${out} (${results.length} api(s), overall today: ${report.overall})\n`,
      );
      if (report.overall !== "OK") {
        process.stderr.write(
          "warning: baseline captured while verdicts are not OK; diffs will compare against this state\n",
        );
      }
      return;
    }
    case "init": {
      if (existsSync(flags.config) && !flags.force) {
        fail(
          `${flags.config} already exists; refusing to overwrite (use --force)`,
        );
      }
      writeFileSync(flags.config, starterConfig());
      process.stdout.write(
        `wrote ${flags.config} - edit the apis list, then run: sunsetprobe check\n`,
      );
      return;
    }
    case "explain": {
      const wanted = flags.positional[0]?.toUpperCase();
      if (!wanted) {
        for (const [verdict, text] of Object.entries(VERDICT_EXPLANATIONS)) {
          process.stdout.write(`${verdict}: ${text}\n\n`);
        }
        return;
      }
      const text = VERDICT_EXPLANATIONS[wanted as Verdict];
      if (!text) fail(`unknown verdict "${wanted}"`);
      process.stdout.write(`${wanted}: ${text}\n`);
      return;
    }
    case "playbook": {
      const which = (flags.positional[0] ?? "gone").toLowerCase();
      if (which !== "gone" && which !== "sunsetting") {
        fail("playbook takes gone or sunsetting");
      }
      process.stdout.write(playbook(which === "gone" ? "GONE" : "SUNSETTING"));
      return;
    }
    case "mcp":
      runMcpServer();
      return;
    default:
      process.stderr.write(
        `sunsetprobe: unknown command "${command}"\n\n${HELP}`,
      );
      process.exitCode = 2;
  }
}

void main();
