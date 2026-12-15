import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ignore, { type Ignore } from "ignore";
import { absPath } from "./files";
import { fail, ok, truncate, type Tool } from "./tool";

const ALWAYS_SKIP = new Set([".git", "node_modules", ".hg", ".svn", "__pycache__", ".venv", "venv", "dist", "build", ".next", ".turbo", ".cache", "target", "out"]);

/** Walk files under root honouring .gitignore files and skipping heavy folders. */
export function* walkFiles(root: string, opts: { includeHidden?: boolean; maxFiles?: number } = {}): Generator<string> {
  const max = opts.maxFiles ?? 200_000;
  let count = 0;
  const stack: { dir: string; ig: Ignore[] }[] = [{ dir: root, ig: [] }];
  while (stack.length) {
    const { dir, ig } = stack.pop()!;
    let local = ig;
    const gi = join(dir, ".gitignore");
    if (existsSync(gi)) {
      try {
        local = [...ig, ignore().add(readFileSync(gi, "utf8"))];
        (local[local.length - 1] as any).__base = dir;
      } catch {}
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (ALWAYS_SKIP.has(e.name)) continue;
      if (!opts.includeHidden && e.name.startsWith(".") && e.name !== ".github") continue;
      const full = join(dir, e.name);
      const ignored = local.some((i) => {
        const base = (i as any).__base as string;
        const rel = relative(base, full).split(sep).join("/");
        return rel && !rel.startsWith("..") && i.ignores(e.isDirectory() ? rel + "/" : rel);
      });
      if (ignored) continue;
      if (e.isDirectory()) stack.push({ dir: full, ig: local });
      else if (e.isFile()) {
        yield full;
        if (++count >= max) return;
      }
    }
  }
}

export const GlobTool: Tool<{ pattern: string; path?: string }> = {
  name: "Glob",
  kind: "read",
  readOnly: true,
  description:
    'Fast file pattern matching. Supports glob patterns like "**/*.ts" or "src/**/*.tsx". Returns matching file paths sorted by modification time (newest first). Respects .gitignore.',
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern to match" },
      path: { type: "string", description: "Directory to search in (defaults to the working directory)" },
    },
    required: ["pattern"],
  },
  label: (i) => i.pattern + (i.path ? ` in ${i.path}` : ""),
  async run(input, ctx) {
    const root = absPath(input.path ?? ".", ctx.cwd);
    if (!existsSync(root)) return fail(`Directory does not exist: ${root}`);
    const g = new Bun.Glob(input.pattern);
    const hits: { p: string; m: number }[] = [];
    for (const f of walkFiles(root, { includeHidden: input.pattern.includes("/.") || input.pattern.startsWith(".") })) {
      const rel = relative(root, f).split(sep).join("/");
      if (g.match(rel)) {
        try {
          hits.push({ p: f, m: statSync(f).mtimeMs });
        } catch {}
      }
    }
    hits.sort((a, b) => b.m - a.m);
    if (!hits.length) return ok("No files found", { summary: "0 files" });
    const shown = hits.slice(0, 500).map((h) => h.p);
    return ok(shown.join("\n") + (hits.length > 500 ? `\n(${hits.length - 500} more not shown)` : ""), { summary: `${hits.length} files` });
  },
};

const TYPE_EXT: Record<string, string[]> = {
  js: ["js", "mjs", "cjs", "jsx"],
  ts: ["ts", "tsx", "mts", "cts"],
  py: ["py", "pyi"],
  rust: ["rs"],
  go: ["go"],
  java: ["java"],
  cpp: ["cpp", "cc", "cxx", "hpp", "h", "hh"],
  c: ["c", "h"],
  cs: ["cs"],
  css: ["css", "scss", "less"],
  html: ["html", "htm"],
  json: ["json"],
  md: ["md", "mdx"],
  yaml: ["yml", "yaml"],
  sh: ["sh", "bash"],
  ps: ["ps1", "psm1"],
};

interface GrepInput {
  pattern: string;
  path?: string;
  glob?: string;
  type?: string;
  output_mode?: "content" | "files_with_matches" | "count";
  "-i"?: boolean;
  "-n"?: boolean;
  "-A"?: number;
  "-B"?: number;
  "-C"?: number;
  head_limit?: number;
  multiline?: boolean;
}

export const GrepTool: Tool<GrepInput> = {
  name: "Grep",
  kind: "read",
  readOnly: true,
  description:
    "Content search with JavaScript regular expressions over files (respects .gitignore). " +
    'output_mode: "files_with_matches" (default, paths only), "content" (matching lines, supports -A/-B/-C context and -n), or "count". ' +
    'Filter with glob (e.g. "*.ts") or type (js, ts, py, rust, go, ...). Use head_limit to cap output. multiline lets patterns span lines.',
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression to search for" },
      path: { type: "string", description: "File or directory to search (default: working directory)" },
      glob: { type: "string", description: 'Glob filter for file names, e.g. "*.{ts,tsx}"' },
      type: { type: "string", description: "File type filter: js, ts, py, rust, go, java, cpp, c, cs, css, html, json, md, yaml, sh, ps" },
      output_mode: { type: "string", enum: ["content", "files_with_matches", "count"] },
      "-i": { type: "boolean", description: "Case insensitive" },
      "-n": { type: "boolean", description: "Show line numbers (content mode, default true)" },
      "-A": { type: "number", description: "Lines after each match" },
      "-B": { type: "number", description: "Lines before each match" },
      "-C": { type: "number", description: "Lines of context around each match" },
      head_limit: { type: "number", description: "Limit output to the first N lines/entries (default 250)" },
      multiline: { type: "boolean", description: "Allow the pattern to span lines" },
    },
    required: ["pattern"],
  },
  label: (i) => `"${i.pattern}"` + (i.path ? ` in ${i.path}` : ""),
  async run(input, ctx) {
    const root = absPath(input.path ?? ".", ctx.cwd);
    if (!existsSync(root)) return fail(`Path does not exist: ${root}`);
    let re: RegExp;
    try {
      re = new RegExp(input.pattern, (input["-i"] ? "i" : "") + (input.multiline ? "gms" : "g"));
    } catch (e: any) {
      return fail(`Invalid regex: ${e.message}`);
    }
    const mode = input.output_mode ?? "files_with_matches";
    const limit = input.head_limit ?? 250;
    const before = input["-B"] ?? input["-C"] ?? 0;
    const after = input["-A"] ?? input["-C"] ?? 0;
    const showNum = input["-n"] ?? true;
    const globs = input.glob ? new Bun.Glob(input.glob.includes("/") ? input.glob : `**/${input.glob}`) : undefined;
    const exts = input.type ? TYPE_EXT[input.type] : undefined;

    const files = statSync(root).isFile() ? [root] : Array.from(walkFiles(root));
    const out: string[] = [];
    let total = 0;
    for (const f of files) {
      const rel = relative(root, f).split(sep).join("/") || f;
      if (globs && !globs.match(rel)) continue;
      if (exts && !exts.includes(f.split(".").pop()!.toLowerCase())) continue;
      let text: string;
      try {
        const st = statSync(f);
        if (st.size > 5 * 1024 * 1024) continue;
        const buf = readFileSync(f);
        if (buf.subarray(0, 4000).includes(0)) continue;
        text = buf.toString("utf8");
      } catch {
        continue;
      }
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      if (mode === "files_with_matches") {
        out.push(f);
      } else if (mode === "count") {
        const n = text.match(re)?.length ?? 0;
        out.push(`${f}:${n}`);
        total += n;
      } else {
        const lines = text.split(/\r?\n/);
        const lineRe = new RegExp(input.pattern, input["-i"] ? "i" : "");
        const marks = new Set<number>();
        if (input.multiline) {
          for (const m of text.matchAll(re)) {
            const startLine = text.slice(0, m.index).split("\n").length - 1;
            const span = m[0].split("\n").length;
            for (let k = 0; k < span; k++) marks.add(startLine + k);
          }
        } else lines.forEach((l, i) => lineRe.test(l) && marks.add(i));
        const show = new Set<number>();
        for (const i of marks) for (let k = i - before; k <= i + after; k++) if (k >= 0 && k < lines.length) show.add(k);
        let prev = -2;
        for (const i of [...show].sort((a, b) => a - b)) {
          if (prev >= 0 && i > prev + 1) out.push("--");
          const sepc = marks.has(i) ? ":" : "-";
          out.push(`${f}${sepc}${showNum ? i + 1 + sepc : ""}${lines[i].length > 500 ? lines[i].slice(0, 500) + "…" : lines[i]}`);
          prev = i;
        }
      }
      if (out.length >= limit * 4) break;
    }
    if (!out.length) return ok("No matches found", { summary: "0 matches" });
    const shown = out.slice(0, limit);
    const extra = out.length > limit ? `\n(${out.length - limit} more results truncated; use head_limit or narrow the search)` : "";
    const summary = mode === "files_with_matches" ? `${out.length} files` : mode === "count" ? `${total} matches` : `${shown.length} lines`;
    return ok(truncate(shown.join("\n") + extra), { summary });
  },
};
