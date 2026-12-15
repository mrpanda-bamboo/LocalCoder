import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "../src/config";
import { decide, parseRule, splitCompound, suggestRule } from "../src/permissions";
import { recoverTextToolCalls, OpenAICompatProvider } from "../src/provider";
import { Checkpoints } from "../src/session";
import { parseFrontmatter } from "../src/extensions";
import { BashTool, EditTool, GlobTool, GrepTool, ReadTool, WriteTool } from "../src/tools";
import type { ToolContext } from "../src/tools/tool";

let dir: string;
const ctx = (): ToolContext =>
  ({
    cwd: dir,
    signal: new AbortController().signal,
    settings: structuredClone(DEFAULT_SETTINGS),
    readFiles: new Map(),
    recordCheckpoint: () => {},
    todos: [],
    setTodos: () => {},
    shells: new Map(),
    mode: "default",
    setMode: () => {},
    depth: 0,
  }) as any;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lc-test-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\nexport function hello() {\n  return 'hi';\n}\n");
  writeFileSync(join(dir, "src", "b.js"), "const b = 2;\n");
  writeFileSync(join(dir, ".gitignore"), "ignored/\n");
  mkdirSync(join(dir, "ignored"));
  writeFileSync(join(dir, "ignored", "x.ts"), "hello");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("file tools", () => {
  test("Read returns numbered lines and records the read", async () => {
    const c = ctx();
    const r = await ReadTool.run({ file_path: join(dir, "src", "a.ts") }, c);
    expect(r.isError).toBeFalsy();
    expect(String(r.content)).toContain("     1\texport const a = 1;");
    expect(c.readFiles.size).toBe(1);
  });

  test("Edit requires a prior Read", async () => {
    const r = await EditTool.run({ file_path: join(dir, "src", "a.ts"), old_string: "a = 1", new_string: "a = 2" }, ctx());
    expect(r.isError).toBe(true);
    expect(String(r.content)).toContain("must Read");
  });

  test("Edit replaces a unique string and returns a diff", async () => {
    const c = ctx();
    await ReadTool.run({ file_path: join(dir, "src", "a.ts") }, c);
    const r = await EditTool.run({ file_path: join(dir, "src", "a.ts"), old_string: "return 'hi';", new_string: "return 'hello';" }, c);
    expect(r.isError).toBeFalsy();
    expect(readFileSync(join(dir, "src", "a.ts"), "utf8")).toContain("return 'hello';");
    expect(r.display?.diff).toBeDefined();
  });

  test("Edit rejects ambiguous matches unless replace_all", async () => {
    const f = join(dir, "dup.txt");
    writeFileSync(f, "x\nx\n");
    const c = ctx();
    await ReadTool.run({ file_path: f }, c);
    expect((await EditTool.run({ file_path: f, old_string: "x", new_string: "y" }, c)).isError).toBe(true);
    expect((await EditTool.run({ file_path: f, old_string: "x", new_string: "y", replace_all: true }, c)).isError).toBeFalsy();
    expect(readFileSync(f, "utf8")).toBe("y\ny\n");
  });

  test("Edit keeps CRLF line endings", async () => {
    const f = join(dir, "crlf.txt");
    writeFileSync(f, "one\r\ntwo\r\n");
    const c = ctx();
    await ReadTool.run({ file_path: f }, c);
    const r = await EditTool.run({ file_path: f, old_string: "one\ntwo", new_string: "1\n2" }, c);
    expect(r.isError).toBeFalsy();
    expect(readFileSync(f, "utf8")).toBe("1\r\n2\r\n");
  });

  test("Write creates new files without a read", async () => {
    const r = await WriteTool.run({ file_path: join(dir, "new", "file.txt"), content: "hello" }, ctx());
    expect(r.isError).toBeFalsy();
    expect(readFileSync(join(dir, "new", "file.txt"), "utf8")).toBe("hello");
  });
});

describe("search tools", () => {
  test("Glob honours .gitignore", async () => {
    const r = await GlobTool.run({ pattern: "**/*.ts" }, ctx());
    expect(String(r.content)).toContain("a.ts");
    expect(String(r.content)).not.toContain("x.ts");
  });

  test("Grep content mode with line numbers", async () => {
    const r = await GrepTool.run({ pattern: "function \\w+", output_mode: "content" }, ctx());
    expect(String(r.content)).toMatch(/a\.ts:2:export function hello/);
  });

  test("Grep type filter", async () => {
    const r = await GrepTool.run({ pattern: "const", type: "js" }, ctx());
    expect(String(r.content)).toContain("b.js");
    expect(String(r.content)).not.toContain("a.ts");
  });
});

describe("shell", () => {
  test("Bash runs in the working directory", async () => {
    const r = await BashTool.run({ command: "ls src" }, ctx());
    expect(String(r.content)).toContain("a.ts");
  });
  test("Bash reports non-zero exit codes", async () => {
    const r = await BashTool.run({ command: "exit 3" }, ctx());
    expect(r.isError).toBe(true);
    expect(String(r.content)).toContain("exit code 3");
  });
});

describe("permissions", () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  test("parses rules", () => {
    expect(parseRule("Bash(git status:*)")).toEqual({ tool: "Bash", content: "git status:*" });
    expect(parseRule("Read")).toEqual({ tool: "Read", content: undefined });
  });
  test("read-only tools are allowed, edits ask, plan mode denies edits", () => {
    expect(decide(ReadTool, { file_path: "x" }, "default", s, "C:\\p").behavior).toBe("allow");
    expect(decide(EditTool, { file_path: "C:\\p\\x" }, "default", s, "C:\\p").behavior).toBe("ask");
    expect(decide(EditTool, { file_path: "C:\\p\\x" }, "acceptEdits", s, "C:\\p").behavior).toBe("allow");
    expect(decide(EditTool, { file_path: "C:\\elsewhere\\x" }, "acceptEdits", s, "C:\\p").behavior).toBe("ask");
    expect(decide(EditTool, { file_path: "C:\\p\\x" }, "plan", s, "C:\\p").behavior).toBe("deny");
  });
  test("Bash prefix rules and compound commands", () => {
    const s2 = { ...s, permissions: { ...s.permissions, allow: ["Bash(npm run test:*)"] } };
    expect(decide(BashTool, { command: "npm run test -- --watch" }, "default", s2, "C:\\p").behavior).toBe("allow");
    expect(decide(BashTool, { command: "npm run test && rm -rf /" }, "default", s2, "C:\\p").behavior).toBe("ask");
    expect(decide(BashTool, { command: "git status && git diff" }, "default", s, "C:\\p").behavior).toBe("allow");
    expect(splitCompound("a && b | c; d")).toEqual(["a", "b", "c", "d"]);
  });
  test("deny rules win, even in bypass mode", () => {
    const s3 = { ...s, permissions: { ...s.permissions, deny: ["Bash(rm:*)"] } };
    expect(decide(BashTool, { command: "rm -rf x" }, "bypassPermissions", s3, "C:\\p").behavior).toBe("deny");
  });
  test("suggests prefix rules", () => {
    expect(suggestRule(BashTool, { command: "git commit -m x" })).toBe("Bash(git commit:*)");
  });
});

describe("provider helpers", () => {
  test("recovers Qwen-style text tool calls", () => {
    const r = recoverTextToolCalls('ok <tool_call>\n{"name": "Read", "arguments": {"file_path": "a"}}\n</tool_call>');
    expect(r.calls[0].function.name).toBe("Read");
    expect(JSON.parse(r.calls[0].function.arguments)).toEqual({ file_path: "a" });
    expect(r.rest).toBe("ok");
  });

  test("streams text, <think> reasoning and tool calls from an OpenAI-compatible server", async () => {
    const chunks = [
      { choices: [{ delta: { content: "<thi" } }] },
      { choices: [{ delta: { content: "nk>pondering</think>Hello " } }] },
      { choices: [{ delta: { content: "world" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "Read", arguments: '{"file_' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'path":"x"}' } }] }, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
    ];
    const srv = Bun.serve({
      port: 0,
      fetch: () => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }),
    });
    const p = new OpenAICompatProvider(`http://127.0.0.1:${srv.port}/v1`);
    const r = await p.complete({ model: "m", messages: [{ role: "user", content: "hi" }] });
    srv.stop();
    expect(r.reasoning).toBe("pondering");
    expect(r.content).toBe("Hello world");
    expect(r.toolCalls[0].function).toEqual({ name: "Read", arguments: '{"file_path":"x"}' });
    expect(r.usage?.total_tokens).toBe(15);
  });
});

describe("checkpoints", () => {
  test("restores files changed since a turn", () => {
    const f = join(dir, "cp.txt");
    writeFileSync(f, "v0");
    const cp = new Checkpoints(dir, "test-session-" + Date.now());
    cp.currentTurn = 0;
    cp.record(f);
    writeFileSync(f, "v1");
    cp.currentTurn = 1;
    cp.record(f);
    writeFileSync(f, "v2");
    const nf = join(dir, "created.txt");
    cp.record(nf);
    writeFileSync(nf, "new");
    cp.restore(1);
    expect(readFileSync(f, "utf8")).toBe("v1");
    expect(require("node:fs").existsSync(nf)).toBe(false);
    cp.restore(0);
    expect(readFileSync(f, "utf8")).toBe("v0");
  });
});

describe("extensions", () => {
  test("parses frontmatter", () => {
    const r = parseFrontmatter("---\nname: grill-me\ndescription: Interview the user\n  relentlessly\n---\nBody");
    expect(r.meta.name).toBe("grill-me");
    expect(r.meta.description).toBe("Interview the user relentlessly");
    expect(r.body).toBe("Body");
  });
});

import { makeToolSearchTool } from "../src/tools/toolsearch";

test("ToolSearch loads deferred tools by select and keywords", async () => {
  const mk = (name: string, description: string) => ({ name, description, parameters: { type: "object", properties: {} }, kind: "exec", readOnly: false, run: async () => ({ content: "" }) }) as any;
  const deferred = [mk("mcp__game__mine", "Mine blocks of a type"), mk("mcp__game__craft", "Craft an item"), mk("mcp__docs__search", "Search documents")];
  const loaded: string[] = [];
  const ts = makeToolSearchTool(() => deferred.filter((t) => !loaded.includes(t.name)), (n) => loaded.push(...n));
  const r1 = await ts.run({ query: "select:mcp__game__craft" }, {} as any);
  expect(String(r1.content)).toContain('"name":"mcp__game__craft"');
  expect(loaded).toEqual(["mcp__game__craft"]);
  const r2 = await ts.run({ query: "+game blocks" }, {} as any);
  expect(String(r2.content)).toContain("mcp__game__mine");
  expect(String(r2.content)).not.toContain("mcp__docs__search");
  const r3 = await ts.run({ query: "select:mcp__game__craft" }, {} as any);
  expect(String(r3.content)).toContain("No deferred tools");
});

test("worktree isolation keeps changed worktrees and removes clean ones", async () => {
  const { createWorktree, finishWorktree } = await import("../src/worktree");
  const repo = mkdtempSync(join(tmpdir(), "lc-wt-"));
  const git = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  const clean = await createWorktree(repo, "Clean job");
  expect(clean.branch).toStartWith("localcoder/clean-job-");
  expect(await finishWorktree(clean)).toContain("removed");
  const dirty = await createWorktree(repo, "dirty");
  writeFileSync(join(dirty.path, "b.txt"), "b");
  const msg = await finishWorktree(dirty);
  expect(msg).toContain("b.txt");
  expect(msg).toContain(dirty.branch);
  expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8")).toContain(".localcoder/worktrees/");
  git("worktree", "remove", "--force", dirty.path);
  rmSync(repo, { recursive: true, force: true });
});

test("Browser and Computer are deferred behind ToolSearch", async () => {
  const { Agent } = await import("../src/agent");
  const { BUILTIN_TOOLS } = await import("../src/tools");
  const a: any = Object.create(Agent.prototype);
  a.loadedDeferred = new Set<string>();
  a.opts = { settings: { ...DEFAULT_SETTINGS, toolSearch: "auto" } };
  const deferred = a.deferredTools(BUILTIN_TOOLS).map((t: any) => t.name);
  expect(deferred).toContain("Browser");
  if (process.platform === "win32") expect(deferred).toContain("Computer");
  expect(deferred).not.toContain("Read");
  a.loadedDeferred.add("Browser");
  expect(a.deferredTools(BUILTIN_TOOLS).map((t: any) => t.name)).not.toContain("Browser");
});
