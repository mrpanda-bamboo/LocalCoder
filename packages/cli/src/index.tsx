#!/usr/bin/env bun
import { render } from "ink";
import {
  type AgentUI,
  EngineManager,
  loadSettings,
  type PermissionMode,
  Runtime,
  runAdminHelper,
  SearxngService,
  SeppiaService,
  updateSettingsFile,
  SpeechService,
  VoiceService,
  userSettingsPath,
  touchProject,
} from "@localcoder/core";
import { App } from "./ui/App";

const VERSION = "0.4.0";

interface Args {
  print?: string | true;
  continue?: boolean;
  resume?: string | true;
  profile?: string;
  permissionMode?: PermissionMode;
  skipPermissions?: boolean;
  outputFormat?: "text" | "json" | "stream-json";
  allowedTools?: string[];
  noEngine?: boolean;
  noMcp?: boolean;
  cwd?: string;
  prompt: string[];
  sub?: string[];
}

function parseArgs(argv: string[]): Args {
  const a: Args = { prompt: [] };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const next = () => argv[++i];
    switch (x) {
      case "-p":
      case "--print":
        a.print = argv[i + 1] && !argv[i + 1].startsWith("-") ? next() : true;
        break;
      case "-c":
      case "--continue":
        a.continue = true;
        break;
      case "-r":
      case "--resume":
        a.resume = argv[i + 1] && !argv[i + 1].startsWith("-") ? next() : true;
        break;
      case "--model":
      case "--profile":
        a.profile = next();
        break;
      case "--permission-mode":
        a.permissionMode = next() as PermissionMode;
        break;
      case "--dangerously-skip-permissions":
        a.skipPermissions = true;
        break;
      case "--output-format":
        a.outputFormat = next() as any;
        break;
      case "--allowedTools":
      case "--allowed-tools":
        a.allowedTools = next().split(/[,\s]+/);
        break;
      case "--no-engine":
        a.noEngine = true;
        break;
      case "--no-mcp":
        a.noMcp = true;
        break;
      case "--cwd":
        a.cwd = next();
        break;
      case "-v":
      case "--version":
        console.log(`${VERSION} (LocalCoder)`);
        process.exit(0);
      case "-h":
      case "--help":
        printHelp();
        process.exit(0);
      default:
        if (a.prompt.length === 0 && ["mcp", "engine", "config", "doctor", "setup"].includes(x)) {
          a.sub = argv.slice(i);
          return a;
        }
        a.prompt.push(x);
    }
  }
  return a;
}

function printHelp() {
  console.log(`Usage: lc [options] [prompt]

LocalCoder: a local coding agent. Starts an interactive session by default; use -p for non-interactive output.

Options:
  -p, --print [prompt]              Print the response and exit (reads stdin if piped)
  -c, --continue                    Continue the most recent conversation
  -r, --resume [sessionId]          Resume a conversation (latest if no id)
  --model, --profile <name>         Model profile: speed | balanced | quality | huge-context
  --permission-mode <mode>          default | acceptEdits | plan | bypassPermissions
  --dangerously-skip-permissions    Bypass all permission checks
  --allowedTools <list>             Tools allowed without asking (print mode)
  --output-format <fmt>             text | json | stream-json (print mode)
  --no-engine                       Do not load the model (use an already running server)
  --no-mcp                          Do not connect MCP servers
  -v, --version                     Print version
  -h, --help                        Show help

Commands:
  lc mcp list | add <name> <command|url> [args...] | remove <name>
  lc engine status | load [profile] | unload
  lc config get <key> | set <key> <value>
  lc doctor`);
}

async function subcommand(sub: string[]) {
  const [cmd, action, ...rest] = sub;
  const cwd = process.cwd();
  const settings = loadSettings(cwd);
  if (cmd === "mcp") {
    if (action === "add") {
      const [name, target, ...args] = rest.filter((x) => !x.startsWith("--"));
      const transport = rest.includes("--transport") ? rest[rest.indexOf("--transport") + 1] : undefined;
      if (!name || !target) return console.error("Usage: lc mcp add <name> <command|url> [args...]");
      const isUrl = /^https?:\/\//.test(target);
      const cfg = isUrl ? { type: (transport ?? "http") as any, url: target } : { type: "stdio" as const, command: target, args };
      updateSettingsFile(userSettingsPath(), (s) => {
        s.mcpServers ??= {};
        s.mcpServers[name] = cfg;
      });
      return console.log(`Added MCP server ${name}: ${JSON.stringify(cfg)}`);
    }
    if (action === "remove") {
      updateSettingsFile(userSettingsPath(), (s) => delete s.mcpServers?.[rest[0]]);
      return console.log(`Removed ${rest[0]}`);
    }
    const rt = new Runtime({ cwd, skipEngine: true });
    await rt.mcp.connectAll(rt.ext.mcpServers);
    for (const s of rt.mcp.servers.values()) console.log(`${s.status === "connected" ? "✔" : "✘"} ${s.name}: ${s.status}${s.error ? ` (${s.error})` : ""} · ${s.tools.length} tools`);
    if (!rt.mcp.servers.size) console.log("No MCP servers configured.");
    await rt.mcp.closeAll();
    return;
  }
  if (cmd === "engine") {
    const em = new EngineManager(settings);
    if (action === "load") {
      const st = await em.ensureLoaded(rest[0] ?? settings.profile, (m) => console.log(m), true);
      return console.log(`Loaded: ${JSON.stringify(st)}`);
    }
    if (action === "unload") {
      await em.unload();
      return console.log("Unloaded.");
    }
    return console.log(JSON.stringify(await em.status(), null, 2));
  }
  if (cmd === "config") {
    if (action === "set") {
      const [key, value] = rest;
      let v: any = value;
      try {
        v = JSON.parse(value);
      } catch {}
      updateSettingsFile(userSettingsPath(), (s) => (s[key] = v));
      return console.log(`Set ${key} = ${JSON.stringify(v)}`);
    }
    if (action === "get") return console.log(JSON.stringify((settings as any)[rest[0]], null, 2));
    return console.log(JSON.stringify(settings, null, 2));
  }
  if (cmd === "setup") {
    // install local helper services: SearXNG (web search) and faster-whisper (voice dictation)
    const what = action ?? "all";
    if (!["seppia", "searxng", "voice", "speech", "all"].includes(what)) return console.error("Usage: lc setup [seppia|searxng|voice|speech|all]");
    if (what === "seppia") {
      // lc setup seppia [vX.Y.Z]: the fast engine for Qwen4-35B-A3B plus its DFlash2 drafter
      await new SeppiaService().install(console.log, { version: rest[0] });
      return console.log('Done. LocalCoder uses Seppia from the next message on (Settings > Model > "Model engine").');
    }
    if (what === "speech" || what === "all") {
      const sp = new SpeechService();
      await sp.install();
      console.log((await sp.ensureRunning()) ? "Read aloud is ready." : "Read aloud installed but did not start; see ~/.localcoder/tts/speech.log");
      if (what === "speech") return;
    }
    if (what !== "voice") {
      const sx = new SearxngService(settings.searxngUrl);
      await sx.install();
      console.log((await sx.ensureRunning()) ? `SearXNG is running on ${settings.searxngUrl}` : "SearXNG installed but did not start; see ~/.localcoder/searxng/searxng.log");
    }
    if (what !== "searxng") {
      const v = new VoiceService();
      await v.install();
      console.log((await v.ensureRunning()) ? "Voice dictation is ready." : "Voice installed but did not start; see ~/.localcoder/voice/voice.log");
    }
    return;
  }
  if (cmd === "doctor") {
    const em = new EngineManager(settings);
    console.log(JSON.stringify(await em.status(), null, 2));
  }
}

/** Read piped stdin. With a prompt on the command line, only wait briefly for data so an open-but-idle stdin never hangs. */
async function readStdin(havePrompt: boolean): Promise<string> {
  if (process.stdin.isTTY) return "";
  const reader = Bun.stdin.stream().getReader();
  const dec = new TextDecoder();
  let out = "";
  const first = await Promise.race([reader.read(), Bun.sleep(havePrompt ? 300 : 30_000).then(() => null)]);
  if (!first || first.done) {
    reader.releaseLock();
    return "";
  }
  out += dec.decode(first.value);
  while (true) {
    const r = await Promise.race([reader.read(), Bun.sleep(2000).then(() => null)]);
    if (!r || r.done) break;
    out += dec.decode(r.value);
  }
  reader.releaseLock();
  return out;
}

async function printMode(args: Args) {
  const stdin = await readStdin(typeof args.print === "string" || args.prompt.length > 0);
  const prompt = [typeof args.print === "string" ? args.print : "", ...args.prompt, stdin].filter(Boolean).join("\n\n");
  if (!prompt) {
    console.error("No prompt given.");
    process.exit(1);
  }
  const rt = new Runtime({
    cwd: args.cwd ?? process.cwd(),
    resume: args.continue ? "latest" : typeof args.resume === "string" ? args.resume : args.resume ? "latest" : undefined,
    profile: args.profile,
    skipEngine: args.noEngine,
    skipMcp: args.noMcp,
    waitForMcp: true,
    onStatus: (m) => args.outputFormat !== "json" && process.stderr.write(`\x1b[2m${m}\x1b[0m\n`),
  });
  if (args.allowedTools) rt.settings.permissions.allow.push(...args.allowedTools);
  const fmt = args.outputFormat ?? "text";
  const events: any[] = [];
  const toolNames: string[] = [];
  const ui: AgentUI = {
    onEvent(e) {
      if (fmt === "stream-json" && e.type !== "text" && e.type !== "reasoning") console.log(JSON.stringify(e.type === "tool-start" || e.type === "tool-end" ? { ...e, result: undefined } : e));
      if (e.type === "tool-start" && fmt === "text") process.stderr.write(`\x1b[2m⏺ ${e.name}(${e.label.slice(0, 100)})\x1b[0m\n`);
      if (e.type === "error") {
        process.stderr.write(`Error: ${e.error}\n`);
        process.exitCode = 1;
      }
      events.push(e.type);
      if (e.type === "tool-start") toolNames.push(e.name);
    },
    async requestPermission(req) {
      if (fmt === "text") process.stderr.write(`\x1b[33mDenied ${req.tool.name}(${req.label.slice(0, 80)}): not allowed in print mode. Use --allowedTools or --permission-mode.\x1b[0m\n`);
      return { behavior: "deny", feedback: "Permission is not available in non-interactive mode." };
    },
    async askUser(qs) {
      return Object.fromEntries(qs.map((q) => [q.question, q.options[0]?.label ?? ""]));
    },
    async approvePlan() {
      return { approved: true };
    },
  };
  const agent = await rt.start(ui);
  if (args.skipPermissions) agent.mode = "bypassPermissions";
  else if (args.permissionMode) agent.mode = args.permissionMode;
  const started = Date.now();
  const out = await agent.send(prompt);
  if (fmt === "json")
    console.log(JSON.stringify({ type: "result", result: out, session_id: rt.session.id, duration_ms: Date.now() - started, num_tool_calls: toolNames.length, tools: toolNames, usage: agent.lastUsage }));
  else if (fmt === "stream-json") console.log(JSON.stringify({ type: "result", result: out, session_id: rt.session.id }));
  else console.log(out);
  await rt.shutdown();
  process.exit(process.exitCode ?? 0);
}

async function interactive(args: Args) {
  const status = (m: string) => process.stdout.write(`\x1b[2m${m}\x1b[0m\n`);
  const rt = new Runtime({
    cwd: args.cwd ?? process.cwd(),
    resume: args.continue ? "latest" : typeof args.resume === "string" ? args.resume : args.resume ? "latest" : undefined,
    profile: args.profile,
    skipEngine: args.noEngine,
    skipMcp: args.noMcp,
    onStatus: status,
  });
  const placeholderUI: AgentUI = {
    onEvent() {},
    requestPermission: async () => ({ behavior: "deny" }),
    askUser: async () => ({}),
    approvePlan: async () => ({ approved: false }),
  };
  try {
    await rt.start(placeholderUI);
  } catch (e: any) {
    console.error(`\x1b[31mCould not start the model: ${e.message}\x1b[0m`);
    console.error("Start LM Studio or run with --no-engine against a running OpenAI-compatible server.");
    process.exit(1);
  }
  if (args.skipPermissions) rt.agent.mode = "bypassPermissions";
  else if (args.permissionMode) rt.agent.mode = args.permissionMode;
  // the folder shows up in the desktop app's sidebar with its terminal chats
  touchProject(rt.opts.cwd);
  // empty lines first, so the prompt starts at the bottom of the window like it stays there later
  process.stdout.write("\x1b[2J\x1b[3J\x1b[H" + "\n".repeat(Math.max(0, (process.stdout.rows ?? 30) - 1)));
  const { waitUntilExit } = render(<App rt={rt} initialPrompt={args.prompt.join(" ") || undefined} />, { exitOnCtrlC: false });
  await waitUntilExit();
  process.exit(0);
}

if (process.argv[2] === "__admin-helper") await runAdminHelper(process.argv.slice(3));
const args = parseArgs(process.argv.slice(2));
if (args.sub) await subcommand(args.sub);
else if (args.print) await printMode(args);
else await interactive(args);
