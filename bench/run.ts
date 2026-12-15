// Small coding benchmark for the local model: real tasks in throwaway folders, checked automatically.
//   bun bench/run.ts            all tasks
//   bun bench/run.ts rename     tasks whose id contains "rename"
// Needs LM Studio; the model loads with the first task. Results: bench/results/<time>.json
// Passed tasks leave nothing behind; a failed task keeps its folder and chat for a look.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LC_HOME, projectSlug } from "../packages/core/src/config";

type Check = (dir: string, answer: string) => string | null; // null = pass, else why it failed
interface Task {
  id: string;
  prompt: string;
  files: Record<string, string>;
  check: Check;
}

const run = (cmd: string, args: string[], cwd: string) => spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 120_000 });
const read = (dir: string, f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");

const TASKS: Task[] = [
  {
    id: "bugfix-python",
    prompt: "The checks in check.py fail. Find and fix the bug in stats.py. Do not change check.py. Run the checks to confirm.",
    files: {
      "stats.py": `def mean(xs):\n    return sum(xs) / len(xs)\n\n\ndef median(xs):\n    s = sorted(xs)\n    n = len(s)\n    mid = n // 2\n    if n % 2:\n        return s[mid]\n    return (s[mid] + s[mid + 1]) / 2\n`,
      "check.py": `from stats import mean, median\n\nassert mean([1, 2, 3]) == 2\nassert median([3, 1, 2]) == 2\nassert median([4, 1, 3, 2]) == 2.5, median([4, 1, 3, 2])\nassert median([10, 20]) == 15\nprint("all checks pass")\n`,
    },
    check: (d) => {
      if (!read(d, "check.py").includes("median([10, 20]) == 15")) return "check.py was changed";
      const r = run("py", ["-3", "check.py"], d);
      return r.status === 0 ? null : `check.py fails: ${(r.stderr || r.stdout).trim().split("\n").pop()}`;
    },
  },
  {
    id: "feature-ts",
    prompt:
      "Add a method applyDiscount(code: string) to the Cart class in cart.ts so that the tests in cart.test.ts pass. Codes: SAVE10 takes 10% off the total, HALF takes 50% off, any other code throws an Error. Do not edit the test file. Run `bun test` to confirm.",
    files: {
      "cart.ts": `export interface Item {\n  name: string;\n  price: number;\n  qty: number;\n}\n\nexport class Cart {\n  items: Item[] = [];\n  discount = 0;\n\n  add(item: Item) {\n    this.items.push(item);\n  }\n\n  total(): number {\n    const sum = this.items.reduce((s, i) => s + i.price * i.qty, 0);\n    return Math.round(sum * (1 - this.discount) * 100) / 100;\n  }\n}\n`,
      "cart.test.ts": `import { expect, test } from "bun:test";\nimport { Cart } from "./cart";\n\nconst cart = () => {\n  const c = new Cart();\n  c.add({ name: "a", price: 10, qty: 2 });\n  c.add({ name: "b", price: 5.5, qty: 1 });\n  return c;\n};\n\ntest("no discount", () => expect(cart().total()).toBe(25.5));\ntest("SAVE10", () => {\n  const c = cart();\n  c.applyDiscount("SAVE10");\n  expect(c.total()).toBe(22.95);\n});\ntest("HALF", () => {\n  const c = cart();\n  c.applyDiscount("HALF");\n  expect(c.total()).toBe(12.75);\n});\ntest("unknown code", () => expect(() => cart().applyDiscount("NOPE")).toThrow());\n`,
    },
    check: (d) => {
      if (!read(d, "cart.test.ts").includes('applyDiscount("NOPE")')) return "test file was changed";
      const r = run("bun", ["test"], d);
      return r.status === 0 ? null : `bun test fails: ${(r.stderr || r.stdout).match(/\d+ fail/)?.[0] ?? "error"}`;
    },
  },
  {
    id: "rename-multifile",
    prompt: "Rename the function fetchUser to loadUser everywhere in this project (definition, imports and calls). Then run `bun main.ts` to confirm it still works.",
    files: {
      "src/users.ts": `export function fetchUser(id: number) {\n  return { id, name: \`user\${id}\` };\n}\n`,
      "src/report.ts": `import { fetchUser } from "./users";\n\nexport function report(ids: number[]) {\n  return ids.map((i) => fetchUser(i).name).join(", ");\n}\n`,
      "main.ts": `import { fetchUser } from "./src/users";\nimport { report } from "./src/report";\n\nconsole.log(fetchUser(1).name, "|", report([2, 3]));\n`,
    },
    check: (d) => {
      const all = ["src/users.ts", "src/report.ts", "main.ts"].map((f) => read(d, f)).join("\n");
      if (all.includes("fetchUser")) return "fetchUser still present";
      if (!all.includes("export function loadUser")) return "no loadUser definition";
      const r = run("bun", ["main.ts"], d);
      return r.stdout.trim() === "user1 | user2, user3" ? null : `main.ts prints ${JSON.stringify(r.stdout.trim() || r.stderr.trim().slice(0, 80))}`;
    },
  },
  {
    id: "search-answer",
    prompt: "In which file is the retry delay for failed HTTP requests defined, and what is its value in milliseconds? Answer in one sentence.",
    files: {
      "src/http/client.ts": `import { RETRY } from "../config/net";\n\nexport async function get(url: string) {\n  for (let i = 0; i < RETRY.attempts; i++) {\n    try {\n      return await fetch(url);\n    } catch {\n      await new Promise((r) => setTimeout(r, RETRY.delayMs));\n    }\n  }\n}\n`,
      "src/config/net.ts": `export const TIMEOUT_MS = 30_000;\nexport const RETRY = { attempts: 4, delayMs: 1500 };\n`,
      "src/config/ui.ts": `export const ANIMATION_DELAY_MS = 250;\nexport const TOAST_DELAY_MS = 4000;\n`,
      "README.md": "# demo\nA tiny HTTP helper.\n",
    },
    check: (_d, a) => (/net\.ts/.test(a) && /1[.,]?500/.test(a) ? null : `answer: ${JSON.stringify(a.slice(0, 160))}`),
  },
  {
    id: "shell-report",
    prompt:
      "Create report.md with a markdown table of every .ts file in src/ (recursively) and its number of lines, sorted by line count, largest first. Columns: File, Lines. Use paths relative to the project like src/a.ts.",
    files: {
      "src/a.ts": "export const a = 1;\n".repeat(3),
      "src/b.ts": "export const b = 2;\n".repeat(12),
      "src/lib/c.ts": "export const c = 3;\n".repeat(7),
      "src/notes.txt": "not typescript\n",
    },
    check: (d) => {
      const t = read(d, "report.md");
      if (!t) return "no report.md";
      const rows = [...t.matchAll(/\|\s*`?(src\/[\w/.]+\.ts)`?\s*\|\s*(\d+)\s*\|/g)].map((m) => `${m[1]}=${m[2]}`);
      const want = ["src/b.ts=12", "src/lib/c.ts=7", "src/a.ts=3"];
      return rows.join(",") === want.join(",") ? null : `rows: ${rows.join(",") || "(none)"}`;
    },
  },
  {
    id: "german-explain",
    prompt: "Erkläre kurz auf Deutsch, was die Funktion in debounce.ts macht und nenne einen Fehler darin.",
    files: {
      "debounce.ts": `export function debounce(fn: (...a: any[]) => void, ms: number) {\n  let t: any;\n  return (...args: any[]) => {\n    t = setTimeout(() => fn(...args), ms);\n  };\n}\n`,
    },
    check: (_d, a) => {
      if (/[㐀-鿿]/.test(a)) return "contains Chinese characters";
      if (!/\b(der|die|das|und|wird)\b/i.test(a)) return "not German";
      return /clearTimeout|nicht (ab|zurück)gesetzt|abgebrochen|nicht gelöscht|vorherige|alte[nr]? Timer/i.test(a) ? null : `missed the bug: ${JSON.stringify(a.slice(0, 200))}`;
    },
  },
];

const only = process.argv[2];
const root = join(import.meta.dir, "..");
const results: any[] = [];
for (const task of TASKS.filter((t) => !only || t.id.includes(only))) {
  const dir = mkdtempSync(join(tmpdir(), `lcbench-${task.id}-`));
  for (const [f, text] of Object.entries(task.files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  run("git", ["init", "-q"], dir);
  const started = Date.now();
  const r = spawnSync("bun", [join(root, "packages/cli/src/index.tsx"), "-p", task.prompt, "--dangerously-skip-permissions", "--no-mcp", "--output-format", "json"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 15 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const secs = Math.round((Date.now() - started) / 1000);
  let out: any = {};
  try {
    out = JSON.parse(r.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    out = { result: r.stdout.slice(-2000), parseError: true };
  }
  const answer = String(out.result ?? "");
  const why = r.status === null ? "timed out" : task.check(dir, answer);
  results.push({ id: task.id, pass: !why, why, secs, tools: out.num_tool_calls, toolNames: out.tools, dir, answer: answer.slice(0, 600), stderr: r.stderr?.slice(-600) });
  console.log(`${why ? "FAIL" : "pass"}  ${task.id.padEnd(18)} ${String(secs).padStart(4)}s  ${why ?? ""}`);
  if (!why) {
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(LC_HOME, "projects", projectSlug(dir)), { recursive: true, force: true });
  }
}
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} passed`);
mkdirSync(join(import.meta.dir, "results"), { recursive: true });
const file = join(import.meta.dir, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify(results, null, 2));
console.log(file);
