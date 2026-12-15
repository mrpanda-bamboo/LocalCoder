import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// isolate LocalCoder's home for tests
const home = mkdtempSync(join(tmpdir(), "lc-home-"));
process.env.LOCALCODER_HOME = home;

const { Agent } = await import("../src/agent");
const { DEFAULT_SETTINGS } = await import("../src/config");
const { OpenAICompatProvider } = await import("../src/provider");
const { SessionStore } = await import("../src/session");

/** A scripted fake model: each request pops the next scripted reply. */
function fakeModel(replies: any[]) {
  const requests: any[] = [];
  const srv = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      requests.push(body);
      const r = replies.shift() ?? { content: "done" };
      const chunks: any[] = [];
      if (r.content) chunks.push({ choices: [{ delta: { content: r.content } }] });
      (r.tools ?? []).forEach((t: any, i: number) => chunks.push({ choices: [{ delta: { tool_calls: [{ index: i, id: `c${Math.random()}`, function: { name: t.name, arguments: JSON.stringify(t.args) } }] } }] }));
      chunks.push({ choices: [{ delta: {}, finish_reason: r.tools ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
      return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  return { srv, requests, url: `http://127.0.0.1:${srv.port}/v1` };
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lc-agent-"));
  writeFileSync(join(dir, "app.js"), "console.log('hello');\n");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function makeAgent(url: string, ui: any = {}, extra: any = {}) {
  const events: any[] = [];
  const agent = new Agent({
    cwd: dir,
    settings: structuredClone(DEFAULT_SETTINGS),
    provider: new OpenAICompatProvider(url),
    model: "test",
    contextLimit: 32000,
    ext: { skills: [], commands: [], agents: [], plugins: [], hooks: {}, mcpServers: {} },
    ui: {
      onEvent: (e: any) => events.push(e),
      requestPermission: ui.requestPermission ?? (async () => ({ behavior: "allow" })),
      askUser: async () => ({}),
      approvePlan: async () => ({ approved: true }),
    },
    ...extra,
  });
  return { agent, events };
}

describe("agent loop", () => {
  test("reads, edits after permission, and finishes", async () => {
    const f = join(dir, "app.js");
    const m = fakeModel([
      { content: "Let me look.", tools: [{ name: "Read", args: { file_path: f } }] },
      { tools: [{ name: "Edit", args: { file_path: f, old_string: "hello", new_string: "world" } }] },
      { content: "Changed hello to world." },
    ]);
    const asked: string[] = [];
    const { agent, events } = makeAgent(m.url, {
      requestPermission: async (r: any) => {
        asked.push(r.tool.name);
        return { behavior: "allow" };
      },
    });
    const out = await agent.send("change hello to world");
    m.srv.stop();
    expect(out).toBe("Changed hello to world.");
    expect(readFileSync(f, "utf8")).toContain("world");
    expect(asked).toEqual(["Edit"]); // Read needs no permission
    expect(events.filter((e) => e.type === "tool-end").length).toBe(2);
    // tool results are sent back to the model with matching ids
    const last = m.requests[2].messages;
    expect(last.filter((x: any) => x.role === "tool").length).toBe(2);
    expect(m.requests[0].tools.some((t: any) => t.function.name === "Bash")).toBe(true);
  });

  test("denied permission is reported to the model as an error", async () => {
    const m = fakeModel([{ tools: [{ name: "Bash", args: { command: "rm -rf build" } }] }, { content: "Okay, I will not." }]);
    const { agent } = makeAgent(m.url, { requestPermission: async () => ({ behavior: "deny", feedback: "never delete" }) });
    await agent.send("clean up");
    m.srv.stop();
    const toolMsg = m.requests[1].messages.find((x: any) => x.role === "tool");
    expect(toolMsg.content).toContain("never delete");
  });

  test("unknown tool and bad arguments become tool errors, not crashes", async () => {
    const m = fakeModel([{ tools: [{ name: "Nope", args: {} }, { name: "Read", args: {} }] }, { content: "recovered" }]);
    const { agent } = makeAgent(m.url);
    expect(await agent.send("x")).toBe("recovered");
    m.srv.stop();
    const tools = m.requests[1].messages.filter((x: any) => x.role === "tool");
    expect(tools[0].content).toContain("Unknown tool");
    expect(tools[1].content).toContain("Missing required parameter");
  });

  test("plan mode blocks edits; ExitPlanMode returns to default", async () => {
    const m = fakeModel([
      { tools: [{ name: "Write", args: { file_path: join(dir, "p.txt"), content: "x" } }] },
      { tools: [{ name: "ExitPlanMode", args: { plan: "1. write p.txt" } }] },
      { content: "planned" },
    ]);
    const { agent } = makeAgent(m.url, {}, { mode: "plan" });
    await agent.send("plan it");
    m.srv.stop();
    expect(m.requests[1].messages.find((x: any) => x.role === "tool").content).toContain("Plan mode");
    expect(agent.mode).toBe("default");
  });

  test("subagents run with their own context and return a report", async () => {
    const m = fakeModel([
      { tools: [{ name: "Task", args: { description: "find files", prompt: "List js files", subagent_type: "Explore" } }] },
      { tools: [{ name: "Glob", args: { pattern: "*.js" } }] }, // subagent turn 1
      { content: "Found app.js" }, // subagent report
      { content: "The subagent found app.js." },
    ]);
    const { agent } = makeAgent(m.url);
    expect(await agent.send("what js files exist?")).toBe("The subagent found app.js.");
    m.srv.stop();
    // the subagent got Explore's restricted tool list
    expect(m.requests[1].tools.map((t: any) => t.function.name)).not.toContain("Edit");
    expect(m.requests[3].messages.find((x: any) => x.role === "tool").content).toBe("Found app.js");
  });

  test("sessions persist and resume; rewind restores files", async () => {
    const f = join(dir, "r.txt");
    writeFileSync(f, "original");
    const m = fakeModel([
      { content: "first answer" },
      { tools: [{ name: "Read", args: { file_path: f } }] },
      { tools: [{ name: "Write", args: { file_path: f, content: "changed" } }] },
      { content: "wrote it" },
    ]);
    const session = new SessionStore(dir);
    const { agent } = makeAgent(m.url, {}, { session });
    await agent.send("hi");
    await agent.send("change r.txt");
    expect(readFileSync(f, "utf8")).toBe("changed");
    const resumed = new SessionStore(dir, session.id).load();
    expect(resumed.length).toBe(agent.messages.length);
    const restored = agent.rewind(1);
    expect(restored).toContain(f);
    expect(readFileSync(f, "utf8")).toBe("original");
    expect(agent.messages.length).toBe(2);
    m.srv.stop();
  });

  test("compaction replaces history with a summary", async () => {
    const m = fakeModel([{ content: "a" }, { content: "b" }, { content: "SUMMARY OF WORK" }]);
    const { agent, events } = makeAgent(m.url);
    await agent.send("one");
    await agent.send("two");
    await agent.maybeCompact(undefined, true);
    m.srv.stop();
    expect(agent.messages.length).toBe(1);
    expect(String(agent.messages[0].content)).toContain("SUMMARY OF WORK");
    expect(events.some((e) => e.type === "compact")).toBe(true);
  });

  test("PreToolUse hook exit code 2 blocks the tool", async () => {
    const m = fakeModel([{ tools: [{ name: "Bash", args: { command: "echo hi" } }] }, { content: "ok" }]);
    const { agent } = makeAgent(m.url);
    agent.opts.settings.hooks = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo 'no shell today' >&2; exit 2" }] }] };
    await agent.send("run it");
    m.srv.stop();
    expect(m.requests[1].messages.find((x: any) => x.role === "tool").content).toContain("no shell today");
  });

  test("/edit puts an earlier message back in the box; /retry asks again", async () => {
    const { findCommand } = await import("../src/commands");
    const f = join(dir, "e.txt");
    writeFileSync(f, "before");
    const m = fakeModel([
      { content: "answer one" },
      { tools: [{ name: "Read", args: { file_path: f } }] },
      { tools: [{ name: "Write", args: { file_path: f, content: "after" } }] },
      { content: "wrote it" },
      { content: "answer two again" },
    ]);
    const session = new SessionStore(dir);
    const { agent } = makeAgent(m.url, {}, { session });
    await agent.send("first question");
    await agent.send("change e.txt");
    let box = "";
    const picks = [0, 0]; // the last message, then "keep the files as they are"
    const titles: string[] = [];
    const submitted: string[] = [];
    const ctx: any = {
      agent,
      rt: {},
      note: () => {},
      resetView: () => {},
      setInput: (t: string) => (box = t),
      submit: (p: string) => submitted.push(p),
      select: async (title: string) => (titles.push(title), picks.shift() ?? null),
    };
    await findCommand({ ext: { commands: [], skills: [], plugins: [] } } as any, "edit")!.run("", ctx);
    expect(box).toBe("change e.txt");
    expect(titles[1]).toContain("1 file(s)");
    expect(readFileSync(f, "utf8")).toBe("after");
    expect(agent.userTurns().map((t) => t.text)).toEqual(["first question"]);
    // retry: the last message is sent again in place of the old answer
    await findCommand({ ext: { commands: [], skills: [], plugins: [] } } as any, "retry")!.run("", ctx);
    expect(submitted).toEqual(["first question"]);
    expect(agent.messages.length).toBe(0);
    m.srv.stop();
  });
});
