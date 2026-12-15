import { isAbsolute, relative, resolve } from "node:path";
import { localSettingsPath, updateSettingsFile, type Settings } from "./config";
import type { AgentDef, Extensions } from "./extensions";
import { runHooks } from "./hooks";
import type { McpManager } from "./mcp";
import { decide, suggestRule } from "./permissions";
import { buildSystemPrompt, COMPACT_PROMPT, memoryDir } from "./prompt";
import { recordUsage } from "./usage";
import { foreignWords, looksGerman, ScriptFilter } from "./script";
import { estimateTokens, textOf, type OpenAICompatProvider, type ToolSpec } from "./provider";
import { Checkpoints, SessionStore } from "./session";
import { BUILTIN_TOOLS, makeSkillTool, READ_ONLY_TOOL_NAMES } from "./tools";
import { makeToolSearchTool } from "./tools/toolsearch";
import { createWorktree, finishWorktree, type Worktree } from "./worktree";
import type { BackgroundShell, Tool, ToolContext, ToolResult } from "./tools/tool";
import type { ChatMessage, ContentPart, PermissionMode, Question, TodoItem, Usage } from "./types";

export type AgentEvent =
  | { type: "turn-start" }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  /** The streamed answer was corrected afterwards (words in a foreign script fixed): show this text instead. */
  | { type: "text-replace"; text: string }
  | { type: "assistant-message"; message: ChatMessage }
  | { type: "tool-start"; id: string; name: string; label: string; input: any }
  | { type: "tool-end"; id: string; name: string; result: ToolResult }
  | { type: "usage"; usage: Usage; contextTokens: number; contextLimit: number; tokensPerSecond?: number }
  | { type: "todos"; todos: TodoItem[] }
  | { type: "mode"; mode: PermissionMode }
  | { type: "status"; text: string }
  | { type: "compact"; before: number; after: number }
  | { type: "error"; error: string }
  | { type: "subagent"; description: string; event: AgentEvent }
  | { type: "turn-end"; reason: "done" | "aborted" | "error" | "max-turns" };

export type PermissionAnswer = { behavior: "allow"; always?: boolean } | { behavior: "deny"; feedback?: string };

export interface PermissionRequest {
  tool: Tool;
  input: any;
  label: string;
  reason?: string;
  suggestion: string;
}

export interface AgentUI {
  onEvent(e: AgentEvent): void;
  requestPermission(req: PermissionRequest): Promise<PermissionAnswer>;
  askUser(qs: Question[]): Promise<Record<string, string>>;
  approvePlan(plan: string): Promise<{ approved: boolean; feedback?: string }>;
}

export interface AgentOptions {
  cwd: string;
  settings: Settings;
  provider: OpenAICompatProvider;
  model: string;
  modelLabel?: string;
  contextLimit: number;
  ext: Extensions;
  mcp?: McpManager;
  ui: AgentUI;
  session?: SessionStore;
  depth?: number;
  /** Restrict to these tool names (subagents). */
  allowedTools?: string[];
  /** Replaces the core system prompt (custom subagents). */
  agentPrompt?: string;
  mode?: PermissionMode;
  thinking?: boolean;
  maxTurns?: number;
}

const BUILTIN_AGENTS: Record<string, { tools?: string[]; prompt: string }> = {
  Explore: {
    tools: ["Glob", "Grep", "Read", "Bash", "PowerShell", "WebFetch", "WebSearch"],
    prompt:
      "You are a fast read-only search agent. Find what the task asks for by searching and reading files. Do not modify anything. " +
      "Report concise findings with file paths and line numbers. Your final message is your report.",
  },
  Plan: {
    tools: ["Glob", "Grep", "Read", "Bash", "PowerShell", "WebFetch", "WebSearch"],
    prompt:
      "You are a software architect. Explore the codebase read-only and design a step-by-step implementation plan: files to change, the approach, risks and trade-offs. " +
      "Do not modify anything. Your final message is the plan.",
  },
};

export class Agent {
  messages: ChatMessage[] = [];
  /** Deferred MCP tools loaded through ToolSearch (or already used). */
  loadedDeferred = new Set<string>();
  mode: PermissionMode;
  todos: TodoItem[] = [];
  readFiles = new Map<string, number>();
  shells = new Map<string, BackgroundShell>();
  checkpoints?: Checkpoints;
  lastUsage?: Usage;
  thinking: boolean;
  private abort?: AbortController;
  private turnCount = 0;
  busy = false;

  constructor(public opts: AgentOptions) {
    this.mode = opts.mode ?? opts.settings.permissions.defaultMode;
    this.thinking = opts.thinking ?? true;
    if (opts.session) {
      this.messages = opts.session.load();
      this.checkpoints = new Checkpoints(opts.cwd, opts.session.id);
      this.turnCount = Math.max(0, ...this.messages.map((m) => (m.turn ?? -1) + 1));
      // deferred tools the model already used stay loaded after a resume
      for (const m of this.messages) for (const c of m.tool_calls ?? []) if (c.function.name.startsWith("mcp__") || ["Browser", "Computer"].includes(c.function.name)) this.loadedDeferred.add(c.function.name);
    }
  }

  get depth() {
    return this.opts.depth ?? 0;
  }

  tools(): Tool[] {
    let list: Tool[] = [...BUILTIN_TOOLS, makeSkillTool(this.opts.ext), ...(this.opts.mcp?.tools() ?? [])];
    if (this.depth > 0) list = list.filter((t) => !["AskUserQuestion", "ExitPlanMode"].includes(t.name));
    if (this.opts.allowedTools) list = list.filter((t) => this.opts.allowedTools!.includes(t.name));
    return list;
  }

  /** MCP tools whose schemas are held back until ToolSearch loads them. */
  deferredTools(all: Tool[]): Tool[] {
    const mode = this.opts.settings.toolSearch ?? "auto";
    if (mode === "off") return [];
    const mcp = all.filter((t) => t.name.startsWith("mcp__"));
    // large, rarely used built-ins (Browser, Computer) are always deferred; MCP tools only when there are many
    const pool = [...all.filter((t) => t.deferred), ...(mode === "on" || mcp.length > 15 ? mcp : [])];
    return pool.filter((t) => !this.loadedDeferred.has(t.name));
  }

  /** Tools the model sees this step (specs) and tools it may call (including deferred ones called by name). */
  toolSets(): { visible: Tool[]; callable: Tool[]; deferred: Tool[] } {
    const all = this.tools();
    const deferred = this.deferredTools(all);
    const searching = deferred.length > 0 || this.loadedDeferred.size > 0;
    const search = searching && (!this.opts.allowedTools || this.opts.allowedTools.some((n) => n.startsWith("mcp__") || n === "ToolSearch"))
      ? [makeToolSearchTool(() => this.deferredTools(this.tools()), (names) => names.forEach((n) => this.loadedDeferred.add(n)))]
      : [];
    const hidden = new Set(deferred.map((t) => t.name));
    return { visible: [...all.filter((t) => !hidden.has(t.name)), ...search], callable: [...all, ...search], deferred };
  }

  toolSpecs(tools: Tool[]): ToolSpec[] {
    return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  }

  setMode(m: PermissionMode) {
    this.mode = m;
    this.opts.ui.onEvent({ type: "mode", mode: m });
  }

  interrupt() {
    this.abort?.abort();
  }

  contextTokens(): number {
    return this.lastUsage?.prompt_tokens ? this.lastUsage.prompt_tokens + (this.lastUsage.completion_tokens ?? 0) : estimateTokens(this.messages);
  }

  private push(m: ChatMessage) {
    this.messages.push(m);
    this.opts.session?.appendMessage(m);
  }

  private emit(e: AgentEvent) {
    this.opts.ui.onEvent(e);
  }

  /** Send a user message and run the agent loop until the model stops calling tools. */
  async send(input: string | ContentPart[]): Promise<string> {
    if (this.busy) throw new Error("Agent is busy");
    this.busy = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.emit({ type: "turn-start" });
    let finalText = "";
    try {
      const text = typeof input === "string" ? input : textOf(input);
      const hook = await runHooks(this.opts.settings, "UserPromptSubmit", { prompt: text, cwd: this.opts.cwd, session_id: this.opts.session?.id });
      if (hook.block) {
        this.emit({ type: "error", error: `Prompt blocked by hook: ${hook.reason ?? ""}` });
        this.emit({ type: "turn-end", reason: "error" });
        return "";
      }
      const turn = this.turnCount++;
      if (this.checkpoints) this.checkpoints.currentTurn = turn;
      let content: string | ContentPart[] = input;
      if (hook.context) content = typeof input === "string" ? `${input}\n\n<system-reminder>${hook.context}</system-reminder>` : [...input, { type: "text", text: `<system-reminder>${hook.context}</system-reminder>` }];
      if (!this.opts.session?.title && this.depth === 0) this.opts.session?.setTitle(text.slice(0, 80));
      this.push({ role: "user", content, turn });

      const maxTurns = this.opts.maxTurns ?? 300;
      let stopHookContinuations = 0;
      for (let step = 0; step < maxTurns; step++) {
        if (signal.aborted) break;
        await this.maybeCompact(signal);
        const { visible, callable, deferred } = this.toolSets();
        const system = await buildSystemPrompt({
          deferredTools: deferred.map((t) => t.name),
          cwd: this.opts.cwd,
          settings: this.opts.settings,
          ext: this.opts.ext,
          mcp: this.opts.mcp,
          mode: this.mode,
          modelLabel: this.opts.modelLabel ?? this.opts.model,
          agentPrompt: this.opts.agentPrompt,
        });
        const profile = this.opts.settings.profiles[this.opts.settings.profile];
        const requestStart = Date.now();
        let firstToken = 0;
        // only Latin script in answers: Cyrillic slips are transliterated while they stream
        const textScript = new ScriptFilter();
        const reasonScript = new ScriptFilter();
        const res = await this.opts.provider.complete(
          {
            model: this.opts.model,
            messages: [{ role: "system", content: system }, ...this.messagesForModel()],
            tools: this.toolSpecs(visible),
            temperature: profile?.temperature,
            topP: profile?.topP,
            topK: profile?.topK,
            maxTokens: profile?.maxOutputTokens,
            signal,
            noThink: !this.thinking,
          },
          (ev) => {
            if (!firstToken && (ev.type === "text" || ev.type === "reasoning")) firstToken = Date.now();
            if (ev.type === "text") this.emit({ type: "text", text: textScript.push(ev.text) });
            else if (ev.type === "reasoning") this.emit({ type: "reasoning", text: reasonScript.push(ev.text) });
          },
        );
        if (res.usage) {
          recordUsage({
            ts: Date.now(),
            cwd: this.opts.cwd,
            session: this.opts.session?.id,
            prompt: res.usage.prompt_tokens,
            completion: res.usage.completion_tokens,
            ms: Date.now() - requestStart,
            // generation only (after the prompt was read), for the writing speed
            genMs: firstToken ? Date.now() - firstToken : undefined,
            tools: res.toolCalls.length,
            profile: this.opts.settings.profile,
            subagent: this.depth > 0 || undefined,
          });
          this.lastUsage = res.usage;
          const genSecs = firstToken ? (Date.now() - firstToken) / 1000 : 0;
          const tokensPerSecond = genSecs > 0.3 && res.usage.completion_tokens ? Math.round(res.usage.completion_tokens / genSecs) : undefined;
          this.emit({ type: "usage", usage: res.usage, contextTokens: this.contextTokens(), contextLimit: this.opts.contextLimit, tokensPerSecond });
        }
        if (res.content) res.content = await this.fixScript(new ScriptFilter().push(res.content), signal);
        if (res.reasoning) res.reasoning = new ScriptFilter().push(res.reasoning);
        const assistant: ChatMessage = { role: "assistant", content: res.content || null, reasoning: res.reasoning || undefined };
        if (res.toolCalls.length) assistant.tool_calls = res.toolCalls;
        this.push(assistant);
        this.emit({ type: "assistant-message", message: assistant });
        if (res.content) finalText = res.content;

        if (!res.toolCalls.length) {
          if (res.finishReason === "length" && !res.content) {
            this.push({ role: "user", content: "<system-reminder>Your previous response hit the output limit. Continue, and be more concise.</system-reminder>" });
            continue;
          }
          const stop = await runHooks(this.opts.settings, this.depth ? "SubagentStop" : "Stop", { cwd: this.opts.cwd, session_id: this.opts.session?.id, stop_hook_active: stopHookContinuations > 0 });
          // a Stop hook may send the agent back to work, but never forever
          if (stop.block && stop.reason && stopHookContinuations < 3) {
            stopHookContinuations++;
            this.push({ role: "user", content: `<system-reminder>Stop hook feedback: ${stop.reason}</system-reminder>` });
            continue;
          }
          this.emit({ type: "turn-end", reason: "done" });
          return finalText;
        }
        await this.runToolCalls(res.toolCalls, callable, signal);
      }
      if (signal.aborted) {
        this.push({ role: "user", content: "<system-reminder>The user interrupted the previous request.</system-reminder>" });
        this.emit({ type: "turn-end", reason: "aborted" });
      } else this.emit({ type: "turn-end", reason: "max-turns" });
      return finalText;
    } catch (e: any) {
      if (signal.aborted) {
        this.emit({ type: "turn-end", reason: "aborted" });
        return finalText;
      }
      this.emit({ type: "error", error: e?.message ?? String(e) });
      this.emit({ type: "turn-end", reason: "error" });
      return finalText;
    } finally {
      this.busy = false;
    }
  }

  /** Tool messages cannot carry images on most servers: move image parts into a follow-up user message. */
  private messagesForModel(): ChatMessage[] {
    const out: ChatMessage[] = [];
    let pendingImages: ContentPart[] = [];
    const flush = () => {
      if (pendingImages.length) {
        out.push({ role: "user", content: [{ type: "text", text: "Images returned by the tool calls above:" }, ...pendingImages] });
        pendingImages = [];
      }
    };
    for (const m of this.messages) {
      if (m.role !== "tool") flush();
      if (m.role === "tool" && Array.isArray(m.content)) {
        const text = m.content.filter((p) => p.type === "text").map((p: any) => p.text).join("\n");
        pendingImages.push(...m.content.filter((p) => p.type === "image_url"));
        out.push({ ...m, content: text || "(see image below)" });
      } else out.push(m);
    }
    flush();
    return out;
  }

  private async runToolCalls(calls: NonNullable<ChatMessage["tool_calls"]>, tools: Tool[], signal: AbortSignal) {
    // consecutive read-only calls run in parallel, everything else sequentially
    const batches: (typeof calls)[] = [];
    for (const c of calls) {
      const t = tools.find((x) => x.name === c.function.name);
      const parallel = t?.readOnly && t.kind !== "meta";
      const last = batches[batches.length - 1];
      if (parallel && last && (last as any).parallel) last.push(c);
      else {
        const b: any = [c];
        b.parallel = parallel;
        batches.push(b);
      }
    }
    for (const b of batches) {
      if (signal.aborted) {
        for (const c of b) this.push({ role: "tool", tool_call_id: c.id, name: c.function.name, content: "Interrupted by user" });
        continue;
      }
      // a tool that does not react to the stop signal must not hold the agent: on stop, stop waiting for it
      const stopped = new Promise<ToolResult>((r) => signal.addEventListener("abort", () => r({ content: "[Interrupted by user]", isError: true }), { once: true }));
      const results = await Promise.all(b.map((c) => (signal.aborted ? Promise.resolve({ content: "[Interrupted by user]", isError: true } as ToolResult) : Promise.race([this.runOne(c, tools, signal), stopped]))));
      b.forEach((c, i) => this.push({ role: "tool", tool_call_id: c.id, name: c.function.name, content: results[i].isError ? `<tool_use_error>${typeof results[i].content === "string" ? results[i].content : textOf(results[i].content as any)}</tool_use_error>` : results[i].content }));
    }
  }

  private async runOne(call: NonNullable<ChatMessage["tool_calls"]>[number], tools: Tool[], signal: AbortSignal): Promise<ToolResult> {
    const tool = tools.find((t) => t.name === call.function.name);
    let input: any;
    try {
      input = JSON.parse(call.function.arguments || "{}");
    } catch {
      const r = { content: `Invalid JSON in tool arguments: ${call.function.arguments.slice(0, 300)}`, isError: true };
      this.emit({ type: "tool-start", id: call.id, name: call.function.name, label: "", input: {} });
      this.emit({ type: "tool-end", id: call.id, name: call.function.name, result: r });
      return r;
    }
    const label = tool?.label?.(input) ?? "";
    this.emit({ type: "tool-start", id: call.id, name: call.function.name, label, input });
    const finish = (r: ToolResult) => {
      this.emit({ type: "tool-end", id: call.id, name: call.function.name, result: r });
      return r;
    };
    if (!tool) return finish({ content: `Unknown tool "${call.function.name}". Available tools: ${tools.map((t) => t.name).join(", ")}`, isError: true });
    const required = ((tool.parameters as any).required ?? []) as string[];
    const missing = required.filter((k) => input[k] === undefined);
    if (missing.length) return finish({ content: `Missing required parameter(s): ${missing.join(", ")}`, isError: true });

    // hooks + permissions
    const pre = await runHooks(this.opts.settings, "PreToolUse", { tool_name: tool.name, tool_input: input, cwd: this.opts.cwd, session_id: this.opts.session?.id }, tool.name);
    if (pre.block || pre.decision === "deny") return finish({ content: `Blocked by PreToolUse hook: ${pre.reason ?? ""}`, isError: true });
    let decision = pre.decision === "allow" ? ({ behavior: "allow" } as const) : decide(tool, input, this.mode, this.opts.settings, this.opts.cwd);
    if (decision.behavior === "ask" && tool.kind === "edit") {
      // writing into LocalCoder's own memory directory never needs a prompt
      const p = tool.ruleContent?.(input);
      const md = memoryDir(this.opts.cwd);
      if (p) {
        const abs = isAbsolute(p) ? p : resolve(this.opts.cwd, p);
        const rel = relative(md, abs);
        if (!rel.startsWith("..") && !isAbsolute(rel)) decision = { behavior: "allow" };
      }
    }
    if (decision.behavior === "deny") return finish({ content: decision.reason, isError: true });
    if (decision.behavior === "ask") {
      const ans = await this.opts.ui.requestPermission({ tool, input, label, reason: decision.reason, suggestion: suggestRule(tool, input) });
      if (ans.behavior === "deny") {
        return finish({
          content: `The user denied this tool call.${ans.feedback ? ` The user said: ${ans.feedback}` : " Do not retry it; ask the user how to proceed or try a different approach."}`,
          isError: true,
        });
      }
      if (ans.always) {
        const rule = suggestRule(tool, input);
        this.opts.settings.permissions.allow.push(rule);
        updateSettingsFile(localSettingsPath(this.opts.cwd), (s) => {
          s.permissions ??= {};
          s.permissions.allow = [...new Set([...(s.permissions.allow ?? []), rule])];
        });
      }
    }

    const ctx: ToolContext = {
      cwd: this.opts.cwd,
      signal,
      settings: this.opts.settings,
      provider: this.opts.provider,
      model: this.opts.model,
      readFiles: this.readFiles,
      recordCheckpoint: (p) => this.checkpoints?.record(p),
      todos: this.todos,
      setTodos: (t) => {
        this.todos = t;
        this.emit({ type: "todos", todos: t });
      },
      shells: this.shells,
      mode: this.mode,
      setMode: (m) => this.setMode(m),
      askUser: (qs) => this.opts.ui.askUser(qs),
      approvePlan: (plan) => this.opts.ui.approvePlan(plan),
      runSubagent: (o) => this.runSubagent(o, signal),
      depth: this.depth,
    };
    let result: ToolResult;
    try {
      result = await tool.run(input, ctx);
    } catch (e: any) {
      result = { content: `Tool error: ${e?.message ?? e}`, isError: true };
    }
    const post = await runHooks(this.opts.settings, "PostToolUse", { tool_name: tool.name, tool_input: input, tool_response: typeof result.content === "string" ? result.content.slice(0, 10_000) : "[content]", cwd: this.opts.cwd }, tool.name);
    if (post.block && post.reason) result = { ...result, content: `${typeof result.content === "string" ? result.content : textOf(result.content as any)}\n\n<system-reminder>PostToolUse hook: ${post.reason}</system-reminder>` };
    else if (post.context && typeof result.content === "string") result = { ...result, content: `${result.content}\n\n<system-reminder>${post.context}</system-reminder>` };
    return finish(result);
  }

  async runSubagent(o: { description: string; prompt: string; subagentType?: string; isolation?: "worktree" }, signal: AbortSignal): Promise<string> {
    const type = o.subagentType ?? "general-purpose";
    const custom: AgentDef | undefined = this.opts.ext.agents.find((a) => a.name === type);
    const builtin = BUILTIN_AGENTS[type];
    if (!custom && !builtin && type !== "general-purpose") return `Unknown subagent_type "${type}". Use general-purpose, Explore, Plan${this.opts.ext.agents.length ? ", " + this.opts.ext.agents.map((a) => a.name).join(", ") : ""}.`;
    const parentUI = this.opts.ui;
    let wt: Worktree | undefined;
    if (o.isolation === "worktree") {
      try {
        wt = await createWorktree(this.opts.cwd, o.description);
      } catch (e: any) {
        return `Could not create a worktree: ${e.message}`;
      }
    }
    const isolationNote = wt
      ? `\n\nYou work in an isolated git worktree at ${wt.path} (branch ${wt.branch}), a separate checkout of the project. Edit files there; the main checkout is not affected. Commit your work in the worktree when it is complete.`
      : "";
    const sub = new Agent({
      ...this.opts,
      cwd: wt?.path ?? this.opts.cwd,
      session: undefined,
      depth: this.depth + 1,
      allowedTools: custom?.tools ?? builtin?.tools,
      agentPrompt: custom ? `${custom.prompt}\n\nWhen you are done, reply with a concise final report; it is the only thing returned to the caller.` : builtin?.prompt,
      mode: this.mode === "plan" ? "plan" : this.mode,
      maxTurns: 100,
      ui: {
        onEvent: (e) => parentUI.onEvent({ type: "subagent", description: o.description, event: e }),
        requestPermission: (r) => parentUI.requestPermission(r),
        askUser: (q) => parentUI.askUser(q),
        approvePlan: async () => ({ approved: false, feedback: "Subagents cannot exit plan mode." }),
      },
    });
    const onAbort = () => sub.interrupt();
    signal.addEventListener("abort", onAbort);
    try {
      const out = (await sub.send(o.prompt + isolationNote)) || "(the subagent returned no text)";
      return wt ? `${out}\n\n${await finishWorktree(wt)}` : out;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Summarize the conversation when it gets close to the context limit. */
  async maybeCompact(signal?: AbortSignal, force = false, instructions?: string) {
    const used = this.lastUsage?.prompt_tokens ?? estimateTokens(this.messages);
    const limit = this.opts.contextLimit * this.opts.settings.autoCompactThreshold;
    if (!force && used < limit) return;
    if (this.messages.length < 4) return;
    await runHooks(this.opts.settings, "PreCompact", { cwd: this.opts.cwd, trigger: force ? "manual" : "auto" });
    this.emit({ type: "status", text: "Compacting conversation…" });
    const before = estimateTokens(this.messages);
    const transcript = this.messages
      .map((m) => {
        const t = textOf(m.content);
        if (m.role === "tool") return `[tool result ${m.name}]: ${t.slice(0, 3000)}`;
        const calls = m.tool_calls?.map((c) => `[call ${c.function.name} ${c.function.arguments.slice(0, 500)}]`).join("\n") ?? "";
        return `[${m.role}]: ${t}${calls ? "\n" + calls : ""}`;
      })
      .join("\n\n");
    const budget = Math.floor(this.opts.contextLimit * 3.0);
    const clipped = transcript.length > budget ? transcript.slice(-budget) : transcript;
    const r = await this.opts.provider.complete({
      model: this.opts.model,
      noThink: true,
      temperature: 0.3,
      maxTokens: 8192,
      signal,
      messages: [
        { role: "system", content: "You summarize coding sessions precisely." },
        { role: "user", content: `${clipped}\n\n---\n${COMPACT_PROMPT}${instructions ? `\n\nAdditional instructions: ${instructions}` : ""}` },
      ],
    });
    const summary: ChatMessage = {
      role: "user",
      content: `<system-reminder>This session continues from an earlier conversation that ran out of context. Summary of the earlier conversation:\n\n${r.content}\n\nContinue the work from where it left off without asking the user again.</system-reminder>`,
    };
    this.messages = [summary];
    this.lastUsage = undefined;
    this.opts.session?.reset(this.messages, "compact");
    this.readFiles.clear();
    this.emit({ type: "compact", before, after: estimateTokens(this.messages) });
  }

  /**
   * Words in another script that could not be transliterated (Chinese, Arabic, ...): ask the model once, quickly,
   * for the German or English word, and show the corrected answer. Leaves the text as it is if the fix looks wrong.
   */
  private async fixScript(text: string, signal?: AbortSignal): Promise<string> {
    const bad = foreignWords(text);
    if (!bad.length || signal?.aborted) return text;
    const lang = looksGerman(text) ? "German" : "English";
    try {
      const r = await this.opts.provider.complete(
        {
          model: this.opts.model,
          messages: [
            { role: "system", content: `You correct language slips. The text must be entirely in ${lang}, in Latin script. Replace each of these words with the right ${lang} word: ${bad.join(", ")}. Change nothing else at all: keep every other character, the Markdown and the code exactly as they are. Output only the corrected text.` },
            { role: "user", content: text },
          ],
          temperature: 0.1,
          maxTokens: Math.min(8000, Math.ceil(text.length / 2) + 200),
          signal,
          noThink: true,
        },
        () => {},
      );
      const fixed = (r.content ?? "").trim();
      if (!fixed || foreignWords(fixed).length || fixed.length < text.length * 0.7 || fixed.length > text.length * 1.3) return text;
      this.emit({ type: "text-replace", text: fixed });
      return fixed;
    } catch {
      return text;
    }
  }

  /** The user prompts that can be rewound to, newest last. */
  userTurns(): { turn: number; text: string }[] {
    return this.messages.filter((m) => m.role === "user" && m.turn !== undefined).map((m) => ({ turn: m.turn!, text: textOf(m.content) }));
  }

  /** Go back to just before user turn `turn`: drop it and everything after, and restore the files it changed. */
  rewind(turn: number, restoreFiles = true): string[] {
    const cut = this.messages.findIndex((m) => m.role === "user" && m.turn === turn);
    if (cut < 0) return [];
    const restored = restoreFiles && this.checkpoints ? this.checkpoints.restore(turn) : [];
    this.messages = this.messages.slice(0, cut);
    this.turnCount = turn;
    this.opts.session?.reset(this.messages, "rewind");
    this.readFiles.clear();
    return restored;
  }

  clear() {
    this.messages = [];
    this.todos = [];
    this.lastUsage = undefined;
    this.readFiles.clear();
    this.turnCount = 0;
  }
}
