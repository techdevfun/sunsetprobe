/**
 * Rule 7 preflight: publishable files must be plain ASCII English with no
 * internal names, no personal email addresses, no bare 9-10 digit runs and
 * no global npm install command for this package (it is not on npm yet).
 * Binary files (the demo GIF) are skipped; the transcript is scanned.
 */
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, extname } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;

// Assembled from fragments so this scanner never ships a literal internal
// name and never trips on its own list. The public account name is allowed.
const FORBIDDEN = [
  "tran" + "myphuc",
  "luyen" + "thi",
  "sgh" + "asia",
  "jack" + "app",
  "ha" + "tch",
  "sand" + "box",
  "ivi" + ".asia",
];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);
const SKIP_FILES = new Set(["package-lock.json"]);
const BINARY_EXTS = new Set([".gif", ".png", ".jpg", ".jpeg"]);
const LONG_DIGITS = /\b\d{9,10}\b/;
const NPM_GLOBAL = /npm\s+(install|i)\s+(-g|--global)\s+sunsetprobe/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

let failures = 0;

function scan(path) {
  const rel = relative(ROOT, path);
  const buf = readFileSync(path);
  if (BINARY_EXTS.has(extname(path).toLowerCase()) || buf.includes(0)) return;
  const text = buf.toString("utf8");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const where = `${rel}:${i + 1}`;
    for (const ch of line) {
      if (ch.codePointAt(0) > 127) {
        console.error(`${where}: non-ASCII character ${JSON.stringify(ch)}`);
        failures++;
        break;
      }
    }
    const lower = line.toLowerCase();
    for (const bad of FORBIDDEN) {
      if (lower.includes(bad)) {
        console.error(`${where}: forbidden internal name`);
        failures++;
      }
    }
    // RFC 9745 Deprecation values are structured dates ("@<epoch-seconds>"),
    // which are 10 digits by design in recorded real-world responses.
    const scrubbed = line.replace(/"deprecation":\s*"@\d+"/gi, "");
    if (LONG_DIGITS.test(scrubbed)) {
      console.error(`${where}: bare 9-10 digit run`);
      failures++;
    }
    if (NPM_GLOBAL.test(line)) {
      console.error(
        `${where}: global npm install command for an unpublished package`,
      );
      failures++;
    }
    if (EMAIL.test(line)) {
      console.error(`${where}: email address in publishable file`);
      failures++;
    }
  });
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    const stat = lstatSync(path);
    if (stat.isDirectory()) walk(path);
    else if (!SKIP_FILES.has(entry)) scan(path);
  }
}

walk(ROOT);
if (failures > 0) {
  console.error(`preflight FAILED with ${failures} problem(s)`);
  process.exit(1);
}
console.log("preflight OK: publishable files are clean ASCII English");
