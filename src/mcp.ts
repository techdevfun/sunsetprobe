import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { validateConfig, type ApiConfig } from "./config.js";
import { probeApi, parseRecorded, type ProbeResult } from "./probe.js";
import {
  evaluate,
  evaluateAll,
  VERDICT_EXPLANATIONS,
  type Verdict,
} from "./verdict.js";
import { parseIsoDate } from "./headers.js";

/**
 * Hand-rolled MCP server over stdio JSON-RPC. No SDK dependency: initialize,
 * ping, tools/list, tools/call. An agent asks "which of my APIs is
 * sunsetting?" and gets the same verdicts the CLI gates CI with.
 */

export const TOOLS = [
  {
    name: "probe_api",
    description:
      "Probe one live API URL and report its sunset verdict (GONE, SUNSETTING, DEPRECATED, CHANGED, UNREACHABLE, OK) with evidence from Deprecation/Sunset/Link/Warning headers.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "http(s) URL to probe" },
        method: { type: "string", enum: ["GET", "HEAD"], default: "GET" },
        name: { type: "string", description: "label for the API" },
        today: {
          type: "string",
          description: "YYYY-MM-DD override for deterministic checks",
        },
        warnDays: { type: "number", default: 90 },
      },
      required: ["url"],
    },
  },
  {
    name: "check_config",
    description:
      "Check every API in a sunsetprobe config (path or inline object) and return per-API verdicts plus the overall verdict. Pass recorded responses to run offline.",
    inputSchema: {
      type: "object",
      properties: {
        configPath: { type: "string", description: "path to sunsetprobe.json" },
        config: { type: "object", description: "inline config object" },
        recorded: {
          type: "array",
          description: "recorded responses for offline checking",
        },
        today: { type: "string", description: "YYYY-MM-DD override" },
      },
    },
  },
  {
    name: "explain_verdict",
    description:
      "Explain what a sunsetprobe verdict means and what to do next.",
    inputSchema: {
      type: "object",
      properties: {
        verdict: {
          type: "string",
          enum: [
            "GONE",
            "SUNSETTING",
            "DEPRECATED",
            "CHANGED",
            "UNREACHABLE",
            "OK",
          ],
        },
      },
      required: ["verdict"],
    },
  },
];

function todayFrom(value: unknown): Date {
  if (typeof value === "string") {
    const parsed = parseIsoDate(value);
    if (parsed) return parsed;
  }
  return new Date();
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  if (name === "explain_verdict") {
    const verdict = String(args["verdict"] ?? "").toUpperCase() as Verdict;
    const text = VERDICT_EXPLANATIONS[verdict];
    if (!text)
      return {
        text: `unknown verdict: ${String(args["verdict"])}`,
        isError: true,
      };
    return {
      text: JSON.stringify({ verdict, explanation: text }, null, 2),
      isError: false,
    };
  }
  if (name === "probe_api") {
    const url = args["url"];
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return { text: "probe_api needs an http(s) url", isError: true };
    }
    const api: ApiConfig = {
      name: typeof args["name"] === "string" ? args["name"] : url,
      url,
      method: args["method"] === "HEAD" ? "HEAD" : "GET",
      expectStatus: null,
      criticality: "normal",
      owner: null,
      successor: null,
      sunsetDate: null,
      deprecated: null,
      warnDays: typeof args["warnDays"] === "number" ? args["warnDays"] : 90,
      headers: {},
    };
    const result = await probeApi(api);
    const report = evaluate(api, result, todayFrom(args["today"]), null, []);
    return { text: JSON.stringify(report, null, 2), isError: false };
  }
  if (name === "check_config") {
    let raw: unknown = args["config"];
    if (raw === undefined && typeof args["configPath"] === "string") {
      try {
        raw = JSON.parse(readFileSync(args["configPath"], "utf8"));
      } catch (err) {
        return {
          text: `cannot read config: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    }
    if (raw === undefined) {
      return {
        text: "check_config needs configPath or an inline config",
        isError: true,
      };
    }
    const { config, errors, warnings } = validateConfig(raw);
    if (!config) {
      return {
        text: JSON.stringify({ errors, warnings }, null, 2),
        isError: true,
      };
    }
    let results: ProbeResult[];
    if (Array.isArray(args["recorded"])) {
      const parsed = parseRecorded(args["recorded"]);
      if (parsed.errors.length > 0) {
        return {
          text: JSON.stringify({ errors: parsed.errors }, null, 2),
          isError: true,
        };
      }
      results = parsed.results;
    } else {
      results = await Promise.all(config.apis.map((api) => probeApi(api)));
    }
    const report = evaluateAll(config, results, todayFrom(args["today"]), null);
    return {
      text: JSON.stringify({ ...report, warnings }, null, 2),
      isError: false,
    };
  }
  return { text: `unknown tool: ${name}`, isError: true };
}

interface RpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleRequest(
  req: RpcRequest,
): Promise<Record<string, unknown> | null> {
  const id = req.id ?? null;
  const reply = (result: unknown): Record<string, unknown> => ({
    jsonrpc: "2.0",
    id,
    result,
  });
  switch (req.method) {
    case "initialize":
      return reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "sunsetprobe", version: "0.1.0" },
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const params = req.params ?? {};
      const toolName = String(params["name"] ?? "");
      const args = (params["arguments"] ?? {}) as Record<string, unknown>;
      const { text, isError } = await callTool(toolName, args);
      return reply({ content: [{ type: "text", text }], isError });
    }
    default:
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: `method not found: ${String(req.method)}`,
        },
      };
  }
}

export function runMcpServer(): void {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let req: RpcRequest;
    try {
      req = JSON.parse(trimmed) as RpcRequest;
    } catch {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "parse error" },
        }) + "\n",
      );
      return;
    }
    void handleRequest(req).then((res) => {
      if (res !== null) process.stdout.write(JSON.stringify(res) + "\n");
    });
  });
}
