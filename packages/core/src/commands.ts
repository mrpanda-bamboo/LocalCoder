import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, AgentUI } from "./agent";
import { localSettingsPath, LC_HOME, updateSettingsFile, userSettingsPath } from "./config";
import { updateIndex } from "./codeindex";
import { loadMemoryFiles } from "./extensions";
import { memoryDir } from "./prompt";
import { textOf } from "./provider";
import type { Runtime } from "./runtime";
import { SessionStore } from "./session";
import { findGitBash } from "./tools/shell";

export type NoteColor = "dim" | "accent" | "error" | "success" | "warning";

export interface CommandContext {
  rt: Runtime;
  agent: Agent;
  ui: AgentUI;
  note: (text: string, color?: NoteColor) => void;
  setAgent: (a: Agent) => void;
  /** Send a prompt to the model as if the user typed it. */
  submit: (prompt: string) => void;
  select: (title: string, options: { label: string; description?: string }[]) => Promise<number | null>;
  exit: () => void;
  resetView: () => void;
  /** Terminal only: put text into the prompt box (to edit an earlier message). */
  setInput?: (text: string) => void;
  /** Terminal only: hand the chat to the desktop server for Remote Control. */
  remoteControl?: () => Promise<void>;
}

export interface SlashCommand {
  name: string;
  description: string;
  args?: string;
  aliases?: string[];
  run: (args: string, ctx: CommandContext) => Promise<void> | void;
}

/** The session the command runs in: the agent's own store (desktop hub) or the runtime's (CLI). */
const sessionId = (ctx: CommandContext) => (ctx.agent.opts.session ?? ctx.rt.session)?.id ?? "none";

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));
/** Context windows are powers of two: 131072 reads as 128K, the way LM Studio and the loading message show it. */
const fmtWin = (n: number) => (n && n % 1024 === 0 ? `${n / 1024}K` : fmtK(n));

const INIT_PROMPT = `Please analyze this codebase and create a LOCALCODER.md file in the project root. It is loaded into every future session as instructions.

Include:
1. Commands to build, lint, test (including how to run a single test), and run the project.
2. High-level architecture: the big picture that needs several files to understand. No exhaustive file listings.
3. Important conventions that are not obvious.

If a LOCALCODER.md, CLAUDE.md, README.md, .cursorrules or .github/copilot-instructions.md exists, use the useful parts. If LOCALCODER.md exists, suggest improvements instead of rewriting it. Keep it concise. Start the file with:

# LOCALCODER.md

This file provides guidance to LocalCoder when working with code in this repository.`;

const REVIEW_PROMPT = `Review the current changes in this repository (run git status and git diff, including staged changes). Look for bugs, security problems, missing error handling and unclear code. Report findings ranked by severity with file:line references and a concrete fix for each. Do not change any files.`;

export const BUILTIN_COMMANDS: SlashCommand[] = [
  {
    name: "help",
    description: "Show help and available commands",
    run(_a, ctx) {
      const lines = allCommands(ctx.rt).map((c) => `  /${c.name}${c.args ? " " + c.args : ""}  —  ${c.description}`);
      ctx.note(
        [
          "LocalCoder: a local coding agent powered by Qwen4 on your GPU.",
          "",
          "Shortcuts:",
          "  ! command      run a shell command directly",
          "  # note         add a note to LOCALCODER.md memory",
          "  @path          attach a file",
          "  /              commands",
          "  shift+tab      cycle permission mode (default → accept edits → plan)",
          "  esc            interrupt · esc esc: edit an earlier message",
          "  \\ + enter      new line",
          "  alt+v          paste image from clipboard",
          "  ctrl+c twice   exit",
          "",
          "Commands:",
          ...lines,
        ].join("\n"),
      );
    },
  },
  {
    name: "clear",
    aliases: ["reset", "new"],
    description: "Start a new conversation (the old one stays available via /resume)",
    run(_a, ctx) {
      ctx.setAgent(ctx.rt.newSession(ctx.ui));
      ctx.resetView();
    },
  },
  {
    name: "index",
    description: "Build or refresh the semantic codebase index (CodebaseSearch)",
    async run(_args, ctx) {
      ctx.note("Indexing the project with local embeddings…", "dim");
      try {
        const st = await updateIndex(ctx.agent.opts.cwd, ctx.rt.settings, (m) => ctx.note(m, "dim"));
        ctx.note(`Index ready: ${st.files} files, ${st.chunks} chunks (${st.embedded} embedded now, ${st.removed} removed) in ${st.seconds.toFixed(1)}s.`, "success");
      } catch (e: any) {
        ctx.note(`Indexing failed: ${e.message}`, "error");
      }
    },
  },
  {
    name: "compact",
    args: "[instructions]",
    description: "Summarize the conversation to free context",
    async run(args, ctx) {
      if (ctx.agent.messages.length < 4) return ctx.note("Not enough conversation to compact yet.", "dim");
      ctx.note("Compacting conversation…", "dim");
      await ctx.agent.maybeCompact(undefined, true, args || undefined);
      ctx.note("Conversation compacted. The summary is kept in context.", "success");
    },
  },
  {
    name: "model",
    args: "[profile]",
    description: "Switch the model profile (speed, balanced, quality, huge-context)",
    async run(args, ctx) {
      const names = Object.keys(ctx.rt.settings.profiles);
      let name = args.trim();
      if (!name) {
        const i = await ctx.select(
          "Select model profile",
          names.map((n) => ({
            label: n + (n === ctx.rt.settings.profile ? " ✔" : ""),
            description: `${ctx.rt.settings.profiles[n].description} · ${fmtWin(ctx.rt.settings.profiles[n].contextLength)} ctx`,
          })),
        );
        if (i === null) return;
        name = names[i];
      }
      if (!names.includes(name)) return ctx.note(`Unknown profile "${name}". Available: ${names.join(", ")}`, "error");
      ctx.note(`Switching to ${name}…`, "dim");
      await ctx.rt.switchProfile(name, (m) => ctx.note(m, "dim"));
      updateSettingsFile(userSettingsPath(), (s) => (s.profile = name));
      ctx.note(`Model profile set to ${name} (${fmtWin(ctx.rt.contextLimit)} context).`, "success");
    },
  },
  {
    name: "resume",
    args: "[session id]",
    aliases: ["continue"],
    description: "Resume a previous conversation",
    async run(args, ctx) {
      const list = SessionStore.list(ctx.rt.opts.cwd).filter((s) => s.id !== sessionId(ctx));
      let id = args.trim();
      if (!id) {
        if (!list.length) return ctx.note("No previous conversations in this project.", "dim");
        const i = await ctx.select(
          "Resume conversation",
          list.slice(0, 20).map((s) => ({ label: s.title || "(untitled)", description: `${new Date(s.updated).toLocaleString()} · ${s.messages} messages` })),
        );
        if (i === null) return;
        id = list[i].id;
      }
      ctx.setAgent(ctx.rt.resumeSession(id, ctx.ui));
      ctx.resetView();
      ctx.note(`Resumed conversation ${id.slice(0, 8)} (${ctx.rt.agent.messages.length} messages).`, "success");
    },
  },
  {
    name: "remote-control",
    aliases: ["rc"],
    description: "Continue this chat on your phone or in the desktop app",
    async run(_a, ctx) {
      if (!ctx.remoteControl) return ctx.note("Open the chat menu (under the title) and choose Remote Control.", "dim");
      await ctx.remoteControl();
    },
  },
  {
    name: "rewind",
    aliases: ["checkpoint", "undo"],
    description: "Go back to an earlier prompt and undo the file changes made since",
    async run(_a, ctx) {
      const turns = ctx.agent.userTurns();
      if (!turns.length) return ctx.note("Nothing to rewind.", "dim");
      const opts = turns
        .slice()
        .reverse()
        .map((t) => {
          const files = ctx.agent.checkpoints?.changedFiles(t.turn).length ?? 0;
          return { label: t.text.replace(/\s+/g, " ").slice(0, 70), description: files ? `restores ${files} file(s)` : "no file changes" };
        });
      const i = await ctx.select("Rewind to before which prompt?", opts);
      if (i === null) return;
      const target = turns[turns.length - 1 - i];
      const restored = ctx.agent.rewind(target.turn);
      ctx.resetView();
      ctx.note(`Rewound to before: "${target.text.slice(0, 60)}"${restored.length ? `\nRestored ${restored.length} file(s): ${restored.join(", ")}` : ""}`, "success");
    },
  },
  {
    name: "edit",
    description: "Edit an earlier message and send it again (Esc Esc)",
    async run(_a, ctx) {
      if (!ctx.setInput) return ctx.note("Use the pencil under your message to edit it.", "dim");
      const turns = ctx.agent.userTurns();
      if (!turns.length) return ctx.note("No message to edit yet.", "dim");
      const opts = turns
        .slice()
        .reverse()
        .map((t, i) => ({ label: t.text.replace(/\s+/g, " ").slice(0, 70), description: i === 0 ? "last message" : undefined }));
      const i = await ctx.select("Edit which message? Everything after it is dropped from the chat.", opts);
      if (i === null) return;
      const target = turns[turns.length - 1 - i];
      // like editing in Claude: files stay as they are, unless the user wants the changes undone too
      let restoreFiles = false;
      const files = ctx.agent.checkpoints?.changedFiles(target.turn).length ?? 0;
      if (files) {
        const r = await ctx.select(`Since then ${files} file(s) were changed.`, [
          { label: "Keep the files as they are" },
          { label: "Undo the file changes too", description: `restores ${files} file(s)` },
        ]);
        if (r === null) return;
        restoreFiles = r === 1;
      }
      const restored = ctx.agent.rewind(target.turn, restoreFiles);
      ctx.resetView();
      ctx.setInput(target.text);
      ctx.note(`Edit the message and press Enter to send it.${restored.length ? ` Restored ${restored.length} file(s).` : ""}`, "dim");
    },
  },
  {
    name: "retry",
    aliases: ["regenerate"],
    description: "Send your last message again for a new answer",
    async run(_a, ctx) {
      const last = ctx.agent.userTurns().pop();
      if (!last) return ctx.note("No message to retry yet.", "dim");
      ctx.agent.rewind(last.turn, false);
      ctx.resetView();
      ctx.submit(last.text);
    },
  },
  {
    name: "context",
    aliases: ["cost", "usage"],
    description: "Show context window usage",
    run(_a, ctx) {
      const used = ctx.agent.contextTokens();
      const lim = ctx.rt.contextLimit;
      const pct = Math.round((used / lim) * 100);
      const bar = "█".repeat(Math.round(pct / 5)).padEnd(20, "░");
      ctx.note(`Context  ${bar}  ${pct}%  (${fmtK(used)} / ${fmtWin(lim)} tokens)\nMessages: ${ctx.agent.messages.length} · Auto-compact at ${Math.round(ctx.rt.settings.autoCompactThreshold * 100)}% · Local model: no cost.`);
    },
  },
  {
    name: "status",
    description: "Show engine, model, session and connection status",
    async run(_a, ctx) {
      const st = await ctx.rt.engine.status();
      const mcp = [...ctx.rt.mcp.servers.values()];
      ctx.note(
        [
          `Working directory: ${ctx.rt.opts.cwd}`,
          `Session: ${sessionId(ctx)}`,
          `Engine: ${ctx.rt.engine.engineName} at ${ctx.rt.engine.baseUrl}${ctx.rt.engine.seppiaProblem ? ` (Seppia failed: ${ctx.rt.engine.seppiaProblem})` : ""} · server ${st.serverUp ? "up" : "down"} · model ${st.loaded ? "loaded" : "not loaded"}`,
          `Profile: ${ctx.rt.settings.profile} · context ${fmtWin(ctx.rt.contextLimit)} · thinking ${ctx.agent.thinking ? "on" : "off"}`,
          `Permission mode: ${ctx.agent.mode}`,
          `MCP servers: ${mcp.length ? mcp.map((s) => `${s.name} (${s.status})`).join(", ") : "none"}`,
          `Skills: ${ctx.rt.ext.skills.length} · Plugins: ${ctx.rt.ext.plugins.length} · Agents: ${ctx.rt.ext.agents.length} · Custom commands: ${ctx.rt.ext.commands.length}`,
        ].join("\n"),
      );
    },
  },
  {
    name: "mcp",
    args: "[login|logout|reconnect <server>]",
    description: "Manage MCP servers and connectors",
    async run(args, ctx) {
      const [sub, name] = args.trim().split(/\s+/);
      if (sub && name) {
        if (sub === "login" || sub === "reconnect") {
          ctx.note(`${sub === "login" ? "Opening browser to log in to" : "Reconnecting"} ${name}…`, "dim");
          const st = sub === "login" ? await ctx.rt.mcp.login(name) : await ctx.rt.mcp.connect(name, ctx.rt.mcp.servers.get(name)!.config);
          return ctx.note(`${name}: ${st.status}${st.error ? ` — ${st.error}` : ""} (${st.tools.length} tools)`, st.status === "connected" ? "success" : "error");
        }
        if (sub === "logout") {
          ctx.rt.mcp.logout(name);
          return ctx.note(`Logged out of ${name}.`, "success");
        }
      }
      const servers = [...ctx.rt.mcp.servers.values()];
      if (!servers.length) return ctx.note("No MCP servers configured. Add one with: lc mcp add <name> <command or url>", "dim");
      const icon = (s: string) => (s === "connected" ? "✔" : s === "connecting" ? "…" : s === "needs-auth" ? "⚠" : "✘");
      ctx.note(servers.map((s) => `${icon(s.status)} ${s.name}  ${s.status}${s.tools.length ? ` · ${s.tools.length} tools` : ""}${s.error ? `  — ${s.error}` : ""}`).join("\n"));
    },
  },
  {
    name: "permissions",
    aliases: ["allowed-tools"],
    args: "[allow|deny|remove <rule>]",
    description: "Show or change permission rules",
    run(args, ctx) {
      const [sub, ...rest] = args.trim().split(/\s+/);
      const rule = rest.join(" ");
      const p = ctx.rt.settings.permissions;
      if ((sub === "allow" || sub === "deny") && rule) {
        p[sub].push(rule);
        updateSettingsFile(localSettingsPath(ctx.rt.opts.cwd), (s) => {
          s.permissions ??= {};
          s.permissions[sub] = [...new Set([...(s.permissions[sub] ?? []), rule])];
        });
        return ctx.note(`Added ${sub} rule: ${rule}`, "success");
      }
      if (sub === "remove" && rule) {
        p.allow = p.allow.filter((r) => r !== rule);
        p.deny = p.deny.filter((r) => r !== rule);
        updateSettingsFile(localSettingsPath(ctx.rt.opts.cwd), (s) => {
          if (!s.permissions) return;
          s.permissions.allow = (s.permissions.allow ?? []).filter((r: string) => r !== rule);
          s.permissions.deny = (s.permissions.deny ?? []).filter((r: string) => r !== rule);
        });
        return ctx.note(`Removed rule: ${rule}`, "success");
      }
      ctx.note(`Mode: ${ctx.agent.mode}\nAllow:\n${p.allow.map((r) => "  " + r).join("\n") || "  (none)"}\nDeny:\n${p.deny.map((r) => "  " + r).join("\n") || "  (none)"}\nAsk:\n${p.ask.map((r) => "  " + r).join("\n") || "  (none)"}`);
    },
  },
  {
    name: "memory",
    description: "Show loaded instruction files and the memory directory",
    run(_a, ctx) {
      const files = loadMemoryFiles(ctx.rt.opts.cwd, ctx.rt.settings);
      ctx.note(`Instruction files:\n${files.map((f) => "  " + f.path).join("\n") || "  (none)"}\nMemory directory: ${memoryDir(ctx.rt.opts.cwd)}\nTip: start a message with # to add a note to ./LOCALCODER.md`);
    },
  },
  { name: "init", description: "Create a LOCALCODER.md with codebase documentation", run: (_a, ctx) => ctx.submit(INIT_PROMPT) },
  { name: "review", description: "Review the current git changes", run: (_a, ctx) => ctx.submit(REVIEW_PROMPT) },
  {
    name: "plan",
    description: "Switch to plan mode (research and plan, no changes)",
    run(_a, ctx) {
      ctx.agent.setMode(ctx.agent.mode === "plan" ? "default" : "plan");
      ctx.note(`Plan mode ${ctx.agent.mode === "plan" ? "on" : "off"}.`, "dim");
    },
  },
  {
    name: "think",
    description: "Toggle the model's thinking (reasoning) mode",
    run(_a, ctx) {
      ctx.agent.thinking = !ctx.agent.thinking;
      ctx.note(`Thinking ${ctx.agent.thinking ? "on (better quality)" : "off (faster)"}.`, "dim");
    },
  },
  {
    name: "todos",
    description: "Show the current task list",
    run(_a, ctx) {
      const t = ctx.agent.todos;
      ctx.note(t.length ? t.map((x) => `${x.status === "completed" ? "☒" : x.status === "in_progress" ? "◐" : "☐"} ${x.content}`).join("\n") : "No todos.");
    },
  },
  {
    name: "skills",
    description: "List available skills",
    run(_a, ctx) {
      ctx.note(ctx.rt.ext.skills.map((s) => `  ${s.name}  ${s.source === "claude" ? "(from ~/.claude)" : `(${s.source})`}\n    ${s.description.slice(0, 140)}`).join("\n") || "No skills found.");
    },
  },
  {
    name: "agents",
    description: "List subagent types",
    run(_a, ctx) {
      const custom = ctx.rt.ext.agents.map((a) => `  ${a.name}  ${a.description.slice(0, 100)}`);
      ctx.note(["Built-in: general-purpose, Explore, Plan", ...(custom.length ? ["Custom:", ...custom] : [])].join("\n"));
    },
  },
  {
    name: "plugins",
    description: "List installed plugins",
    run(_a, ctx) {
      ctx.note(ctx.rt.ext.plugins.map((p) => `  ${p.name}${p.version ? ` v${p.version}` : ""}  ${p.description ?? ""}`).join("\n") || `No plugins. Put plugins into ${join(LC_HOME, "plugins")}.`);
    },
  },
  {
    name: "hooks",
    description: "Show configured hooks",
    run(_a, ctx) {
      const h = ctx.rt.settings.hooks;
      const lines = Object.entries(h).flatMap(([ev, groups]) => groups.flatMap((g) => g.hooks.map((x) => `  ${ev}${g.matcher ? ` [${g.matcher}]` : ""}: ${x.command}`)));
      ctx.note(lines.join("\n") || "No hooks configured.");
    },
  },
  {
    name: "export",
    args: "[file]",
    description: "Export the conversation as markdown",
    run(args, ctx) {
      const file = args.trim() || join(ctx.rt.opts.cwd, `localcoder-${sessionId(ctx).slice(0, 8)}.md`);
      const md = ctx.agent.messages
        .map((m) => {
          if (m.role === "user") return `## User\n\n${textOf(m.content)}`;
          if (m.role === "assistant") return `## LocalCoder\n\n${textOf(m.content)}${m.tool_calls?.map((t) => `\n\n> ${t.function.name} ${t.function.arguments.slice(0, 200)}`).join("") ?? ""}`;
          if (m.role === "tool") return `<details><summary>${m.name} result</summary>\n\n\`\`\`\n${textOf(m.content).slice(0, 3000)}\n\`\`\`\n</details>`;
          return "";
        })
        .join("\n\n");
      writeFileSync(file, md, "utf8");
      ctx.note(`Exported to ${file}`, "success");
    },
  },
  {
    name: "doctor",
    description: "Check the installation",
    async run(_a, ctx) {
      const st = await ctx.rt.engine.status();
      let searx = false;
      try {
        searx = (await fetch(`${ctx.rt.settings.searxngUrl}/healthz`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch {}
      const ck = (b: boolean) => (b ? "✔" : "✘");
      ctx.note(
        [
          `${ck(st.serverUp)} ${ctx.rt.engine.engineName} at ${ctx.rt.engine.baseUrl}`,
          `${ck(st.loaded)} Model loaded (${st.profile ?? "?"})`,
          `${ck(!!findGitBash())} Git Bash ${findGitBash() ?? "(not found)"}`,
          `${ck(searx)} SearXNG at ${ctx.rt.settings.searxngUrl}${searx ? "" : " (falls back to DuckDuckGo)"}`,
          `${ck(existsSync(userSettingsPath()))} Settings ${userSettingsPath()}`,
        ].join("\n"),
      );
    },
  },
  { name: "exit", aliases: ["quit"], description: "Exit LocalCoder", run: (_a, ctx) => ctx.exit() },
];

export function allCommands(rt: Runtime): SlashCommand[] {
  const custom: SlashCommand[] = rt.ext.commands.map((c) => ({
    name: c.name,
    description: `${c.description} (${c.source.startsWith("plugin:") ? c.source : "custom"})`,
    args: c.argumentHint,
    run: (args, ctx) => {
      const parts = args.split(/\s+/).filter(Boolean);
      let body = c.body.replaceAll("$ARGUMENTS", args);
      parts.forEach((p, i) => (body = body.replaceAll(`$${i + 1}`, p)));
      ctx.submit(body);
    },
  }));
  const names = new Set(BUILTIN_COMMANDS.map((b) => b.name));
  return [...BUILTIN_COMMANDS, ...custom.filter((c) => !names.has(c.name))];
}

export function findCommand(rt: Runtime, name: string) {
  return allCommands(rt).find((c) => c.name === name || c.aliases?.includes(name));
}

export function addMemoryNote(cwd: string, note: string) {
  const f = join(cwd, "LOCALCODER.md");
  const prefix = existsSync(f) ? "\n" : "# LOCALCODER.md\n\n";
  appendFileSync(f, `${prefix}- ${note.trim()}\n`, "utf8");
  return f;
}
