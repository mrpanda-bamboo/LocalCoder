import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fail, ok, truncate, type Tool, type ToolContext } from "./tool";

export function absPath(p: string, cwd: string) {
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p);
}

export function displayPath(p: string, cwd: string) {
  const r = relative(cwd, p);
  return r && !r.startsWith("..") ? r : p;
}

const IMAGE_EXT: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

function isBinary(buf: Buffer) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export const ReadTool: Tool<{ file_path: string; offset?: number; limit?: number }> = {
  name: "Read",
  kind: "read",
  readOnly: true,
  description:
    "Reads a file from the local filesystem. file_path should be absolute (relative paths resolve against the working directory). " +
    "By default reads up to 2000 lines from the start; use offset (1-based line) and limit for large files. " +
    "Output is in cat -n format with line numbers. Images (png, jpg, gif, webp) are returned as images you can see. " +
    "You must Read a file before you Edit or overwrite it. Prefer reading several files in parallel when useful.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path of the file to read" },
      offset: { type: "number", description: "1-based line number to start reading from" },
      limit: { type: "number", description: "Number of lines to read" },
    },
    required: ["file_path"],
  },
  label: (i) => i.file_path,
  ruleContent: (i) => i.file_path,
  async run(input, ctx) {
    const p = absPath(input.file_path, ctx.cwd);
    if (!existsSync(p)) return fail(`File does not exist: ${p}`);
    const st = statSync(p);
    if (st.isDirectory()) return fail(`${p} is a directory. Use Glob or Bash (ls) to list it.`);
    const ext = extname(p).toLowerCase();
    if (IMAGE_EXT[ext]) {
      if (st.size > 8 * 1024 * 1024) return fail("Image larger than 8 MB.");
      const b64 = readFileSync(p).toString("base64");
      ctx.readFiles.set(p, st.mtimeMs);
      return {
        content: [
          { type: "text", text: `Image file ${p}:` },
          { type: "image_url", image_url: { url: `data:${IMAGE_EXT[ext]};base64,${b64}` } },
        ],
        display: { summary: `Read image (${Math.round(st.size / 1024)} KB)` },
      };
    }
    const buf = readFileSync(p);
    if (isBinary(buf)) return fail(`${p} appears to be a binary file.`);
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    const start = Math.max(1, input.offset ?? 1);
    const limit = input.limit ?? 2000;
    const slice = lines.slice(start - 1, start - 1 + limit);
    ctx.readFiles.set(p, st.mtimeMs);
    if (!text.length) return ok("<system-reminder>The file exists but is empty.</system-reminder>", { summary: "Read 0 lines" });
    const body = slice.map((l, i) => `${String(start + i).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + "…" : l}`).join("\n");
    const more = start - 1 + slice.length < lines.length ? `\n\n(File has ${lines.length} lines; showing ${start}-${start - 1 + slice.length}. Use offset to read more.)` : "";
    return ok(truncate(body + more, 100_000), { summary: `Read ${slice.length} lines` });
  },
};

function requireFreshRead(p: string, ctx: ToolContext): string | undefined {
  if (!existsSync(p)) return;
  const seen = ctx.readFiles.get(p);
  if (seen === undefined) return `You must Read ${p} before modifying it.`;
  const now = statSync(p).mtimeMs;
  if (now > seen + 1) return `${p} was modified since you last read it. Read it again before editing.`;
}

function writeText(p: string, content: string, ctx: ToolContext) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
  ctx.readFiles.set(p, statSync(p).mtimeMs);
}

export const WriteTool: Tool<{ file_path: string; content: string }> = {
  name: "Write",
  kind: "edit",
  readOnly: false,
  description:
    "Writes a file to the local filesystem, overwriting it if it exists. If the file exists you must Read it first. " +
    "Prefer Edit for changes to existing files. Never create documentation files unless asked.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path of the file to write" },
      content: { type: "string", description: "The full content to write" },
    },
    required: ["file_path", "content"],
  },
  label: (i) => i.file_path,
  ruleContent: (i) => i.file_path,
  async run(input, ctx) {
    const p = absPath(input.file_path, ctx.cwd);
    const err = requireFreshRead(p, ctx);
    if (err) return fail(err);
    const before = existsSync(p) ? readFileSync(p, "utf8") : "";
    ctx.recordCheckpoint(p);
    writeText(p, input.content, ctx);
    const lines = input.content.split("\n").length;
    return ok(before ? `The file ${p} has been overwritten.` : `File created successfully at: ${p}`, {
      diff: { path: p, before, after: input.content },
      summary: before ? `Wrote ${lines} lines` : `Created (${lines} lines)`,
    });
  },
};

/** Replace while tolerating CRLF files: the model always sends LF. */
function normalizeForMatch(text: string) {
  const crlf = text.includes("\r\n");
  return { text: crlf ? text.replace(/\r\n/g, "\n") : text, crlf };
}

export const EditTool: Tool<{ file_path: string; old_string: string; new_string: string; replace_all?: boolean }> = {
  name: "Edit",
  kind: "edit",
  readOnly: false,
  description:
    "Performs exact string replacement in a file. You must Read the file first. old_string must match the file exactly " +
    "(without the line-number prefix from Read) and must be unique unless replace_all is true. Include enough surrounding " +
    "lines to make it unique. Use replace_all to rename across the file.",
  parameters: {
    type: "object",
    properties: {
      file_path: { type: "string", description: "Absolute path of the file to modify" },
      old_string: { type: "string", description: "The exact text to replace" },
      new_string: { type: "string", description: "The replacement text (must differ from old_string)" },
      replace_all: { type: "boolean", description: "Replace every occurrence (default false)" },
    },
    required: ["file_path", "old_string", "new_string"],
  },
  label: (i) => i.file_path,
  ruleContent: (i) => i.file_path,
  async run(input, ctx) {
    const p = absPath(input.file_path, ctx.cwd);
    if (input.old_string === input.new_string) return fail("old_string and new_string are identical.");
    if (!existsSync(p)) {
      if (input.old_string === "") {
        ctx.recordCheckpoint(p);
        writeText(p, input.new_string, ctx);
        return ok(`Created ${p}`, { diff: { path: p, before: "", after: input.new_string } });
      }
      return fail(`File does not exist: ${p}`);
    }
    const err = requireFreshRead(p, ctx);
    if (err) return fail(err);
    const raw = readFileSync(p, "utf8");
    const { text, crlf } = normalizeForMatch(raw);
    const oldS = input.old_string.replace(/\r\n/g, "\n");
    const newS = input.new_string.replace(/\r\n/g, "\n");
    const count = oldS ? text.split(oldS).length - 1 : 0;
    if (count === 0) return fail(`old_string not found in ${p}. Re-read the file and copy the text exactly, including whitespace.`);
    if (count > 1 && !input.replace_all)
      return fail(`old_string occurs ${count} times in ${p}. Add more context to make it unique, or set replace_all.`);
    const after = input.replace_all ? text.split(oldS).join(newS) : text.replace(oldS, () => newS);
    ctx.recordCheckpoint(p);
    writeText(p, crlf ? after.replace(/\n/g, "\r\n") : after, ctx);
    return ok(`The file ${p} has been updated${input.replace_all ? ` (${count} replacements)` : ""}.`, {
      diff: { path: p, before: text, after },
    });
  },
};

export const NotebookEditTool: Tool<{ notebook_path: string; cell_number: number; new_source: string; edit_mode?: "replace" | "insert" | "delete"; cell_type?: "code" | "markdown" }> = {
  name: "NotebookEdit",
  kind: "edit",
  readOnly: false,
  description: "Edits a cell of a Jupyter notebook (.ipynb): replace, insert (before cell_number) or delete. cell_number is 0-based.",
  parameters: {
    type: "object",
    properties: {
      notebook_path: { type: "string" },
      cell_number: { type: "number" },
      new_source: { type: "string" },
      edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
      cell_type: { type: "string", enum: ["code", "markdown"] },
    },
    required: ["notebook_path", "cell_number", "new_source"],
  },
  label: (i) => i.notebook_path,
  ruleContent: (i) => i.notebook_path,
  async run(input, ctx) {
    const p = absPath(input.notebook_path, ctx.cwd);
    if (!existsSync(p)) return fail(`Notebook not found: ${p}`);
    const nb = JSON.parse(readFileSync(p, "utf8"));
    const mode = input.edit_mode ?? "replace";
    const src = input.new_source.split(/(?<=\n)/);
    ctx.recordCheckpoint(p);
    if (mode === "delete") nb.cells.splice(input.cell_number, 1);
    else if (mode === "insert")
      nb.cells.splice(input.cell_number, 0, { cell_type: input.cell_type ?? "code", source: src, metadata: {}, ...(input.cell_type === "markdown" ? {} : { outputs: [], execution_count: null }) });
    else {
      const c = nb.cells[input.cell_number];
      if (!c) return fail(`Cell ${input.cell_number} does not exist.`);
      c.source = src;
      if (input.cell_type) c.cell_type = input.cell_type;
    }
    writeFileSync(p, JSON.stringify(nb, null, 1), "utf8");
    ctx.readFiles.set(p, statSync(p).mtimeMs);
    return ok(`Notebook ${p}: ${mode} cell ${input.cell_number}.`);
  },
};
