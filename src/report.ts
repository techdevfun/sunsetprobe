import type { ApiReport, RunReport } from "./verdict.js";

const MARK: Record<string, string> = {
  GONE: "[GONE]",
  SUNSETTING: "[SUNSETTING]",
  DEPRECATED: "[DEPRECATED]",
  CHANGED: "[CHANGED]",
  UNREACHABLE: "[UNREACHABLE]",
  OK: "[OK]",
};

export function renderText(report: RunReport): string {
  const lines: string[] = [];
  lines.push(
    `sunsetprobe check - ${report.today} - overall: ${report.overall}`,
  );
  for (const api of report.apis) {
    const status = api.status === null ? "no response" : `HTTP ${api.status}`;
    const snooze = api.snoozed ? " (snoozed)" : "";
    lines.push("");
    lines.push(
      `${MARK[api.verdict]} ${api.name} - ${status} - ${api.url}${snooze}`,
    );
    if (api.finalUrl !== api.url) lines.push(`  final URL: ${api.finalUrl}`);
    if (api.sunsetDate) {
      lines.push(
        `  sunset: ${api.sunsetDate} (${api.daysToSunset} day(s) from today)`,
      );
    }
    if (api.successor) lines.push(`  successor: ${api.successor}`);
    if (api.owner) lines.push(`  owner: ${api.owner}`);
    for (const f of api.findings) lines.push(`  - ${f.message}`);
    for (const n of api.notes) lines.push(`  note: ${n}`);
    if (api.snoozeNote) lines.push(`  ${api.snoozeNote}`);
  }
  lines.push("");
  const counts = new Map<string, number>();
  for (const a of report.apis) {
    counts.set(a.effectiveVerdict, (counts.get(a.effectiveVerdict) ?? 0) + 1);
  }
  const summary = [...counts.entries()].map(([k, v]) => `${v} ${k}`).join(", ");
  lines.push(`summary: ${summary} (effective verdicts, snoozes applied)`);
  return lines.join("\n") + "\n";
}

export function renderJson(report: RunReport): string {
  return JSON.stringify(report, null, 2) + "\n";
}

export function renderSummaryMarkdown(report: RunReport): string {
  const lines: string[] = [];
  lines.push(`## sunsetprobe - overall: ${report.overall} (${report.today})`);
  lines.push("");
  lines.push("| API | Verdict | Status | Sunset | Successor | Owner |");
  lines.push("|---|---|---|---|---|---|");
  for (const api of report.apis) {
    const verdict = api.snoozed ? `${api.verdict} (snoozed)` : api.verdict;
    lines.push(
      `| ${api.name} | ${verdict} | ${api.status ?? "-"} | ${api.sunsetDate ?? "-"} | ${api.successor ?? "-"} | ${api.owner ?? "-"} |`,
    );
  }
  const flagged = report.apis.filter((a) => a.findings.length > 0);
  if (flagged.length > 0) {
    lines.push("");
    for (const api of flagged) {
      lines.push(`### ${api.name}`);
      for (const f of api.findings)
        lines.push(`- **${f.verdict}** ${f.message}`);
      if (api.snoozeNote) lines.push(`- ${api.snoozeNote}`);
    }
  }
  return lines.join("\n") + "\n";
}

const SARIF_LEVEL: Record<string, string> = {
  GONE: "error",
  SUNSETTING: "error",
  DEPRECATED: "warning",
  CHANGED: "warning",
  UNREACHABLE: "warning",
};

export function renderSarif(report: RunReport, configPath: string): string {
  const rules = [
    "GONE",
    "SUNSETTING",
    "DEPRECATED",
    "CHANGED",
    "UNREACHABLE",
  ].map((v) => ({
    id: `sunsetprobe/${v.toLowerCase()}`,
    name: v,
    shortDescription: { text: `API verdict ${v}` },
    fullDescription: {
      text: `sunsetprobe found an API in state ${v}; see the finding message for evidence.`,
    },
    defaultConfiguration: { level: SARIF_LEVEL[v] },
  }));
  const results = report.apis.flatMap((api: ApiReport) =>
    api.findings.map((f) => ({
      ruleId: `sunsetprobe/${f.verdict.toLowerCase()}`,
      level: api.snoozed ? "note" : SARIF_LEVEL[f.verdict],
      message: { text: `${api.name}: ${f.message}` },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: configPath },
            region: { startLine: 1 },
          },
        },
      ],
      properties: {
        api: api.name,
        code: f.code,
        verdict: f.verdict,
        snoozed: api.snoozed,
        sunsetDate: api.sunsetDate,
        successor: api.successor,
      },
    })),
  );
  return (
    JSON.stringify(
      {
        version: "2.1.0",
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        runs: [
          {
            tool: {
              driver: {
                name: "sunsetprobe",
                version: "0.1.0",
                informationUri: "https://github.com/techdevfun/sunsetprobe",
                rules,
              },
            },
            results,
          },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}
