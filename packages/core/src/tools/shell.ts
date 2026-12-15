import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { runElevated } from "../admin";
import { fail, ok, truncate, type BackgroundShell, type Tool, type ToolContext } from "./tool";

const isWin = process.platform === "win32";

let gitBashPath: string | null | undefined;
export function findGitBash(): string | null {
  if (gitBashPath !== undefined) return gitBashPath;
  const candidates = [
    process.env.LOCALCODER_GIT_BASH,
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ].filter(Boolean) as string[];
  const git = Bun.which("git");
  if (git) candidates.push(join(dirname(dirname(git)), "bin", "bash.exe"));
  gitBashPath = isWin ? (candidates.find((c) => existsSync(c)) ?? null) : "/bin/bash";
  return gitBashPath;
}

interface ShellInput {
  command: string;
  description?: string;
  timeout?: number;
  run_in_background?: boolean;
  admin?: boolean;
}

/** Windows refuses to start a program that needs elevation (error 740); PowerShell then pops a UAC prompt and loses the output. */
const NEEDS_ADMIN = /requires elevation|erfordert erh.hte rechte|Access is denied|Zugriff verweigert|requested operation requires elevation|run as administrator|740\b/i;

let shellCounter = 0;

async function execShell(argv: string[], input: ShellInput, ctx: ToolContext, label: string) {
  const timeout = Math.min(Math.max(input.timeout ?? 120_000, 1000), 600_000);
  if (input.admin && isWin && ctx.settings.adminShell !== "off") {
    if (input.run_in_background) return fail("admin: true cannot run in the background; run it in the foreground with a timeout.");
    try {
      const r = await runElevated(argv, ctx.cwd, timeout, ctx.signal, ctx.settings.adminShell);
      let out = r.output.replace(/\r\n/g, "\n").trimEnd();
      if (r.timedOut) out += `\n[${label} timed out after ${timeout / 1000}s]`;
      const body = truncate(out || "(no output)");
      return r.code === 0 && !r.timedOut ? ok(body, { summary: `admin · ${out ? out.split("\n").length : 0} lines` }) : { content: `${body}\n[exit code ${r.code}]`, isError: true, display: { summary: `admin · exit ${r.code}` } };
    } catch (e: any) {
      if (ctx.signal.aborted) return fail("[Interrupted by user]");
      return fail(e.message);
    }
  }
  const proc = Bun.spawn(argv, {
    cwd: ctx.cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    env: { ...process.env, LOCALCODER: "1", CLAUDECODE: "1", GIT_TERMINAL_PROMPT: "0" },
  });

  const collect = (stream: ReadableStream<Uint8Array>, sink: (s: string) => void) =>
    (async () => {
      const dec = new TextDecoder();
      for await (const chunk of stream as any) sink(dec.decode(chunk, { stream: true }));
    })();

  if (input.run_in_background) {
    const id = `shell_${++shellCounter}`;
    const sh: BackgroundShell = { id, command: input.command, output: "", readOffset: 0, exitCode: null, kill: () => proc.kill() };
    ctx.shells.set(id, sh);
    collect(proc.stdout, (s) => (sh.output += s));
    collect(proc.stderr, (s) => (sh.output += s));
    proc.exited.then((c) => (sh.exitCode = c));
    return ok(`Command running in background with ID: ${id}. Use BashOutput to read its output and KillShell to stop it.`, { summary: `Background ${id}` });
  }

  let out = "";
  // stop means stop: on Windows the shell's children (python, node, ...) keep running and keep the output
  // open unless the whole process tree is ended
  const killTree = () => {
    if (process.platform === "win32" && proc.pid) Bun.spawn(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdout: "ignore", stderr: "ignore" });
    proc.kill();
  };
  const onAbort = killTree;
  ctx.signal.addEventListener("abort", onAbort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree();
  }, timeout);
  await Promise.all([collect(proc.stdout, (s) => (out += s)), collect(proc.stderr, (s) => (out += s))]);
  const code = await proc.exited;
  clearTimeout(timer);
  ctx.signal.removeEventListener("abort", onAbort);
  out = out.replace(/\r\n/g, "\n").trimEnd();
  if (timedOut) out += `\n[${label} timed out after ${timeout / 1000}s]`;
  if (ctx.signal.aborted) out += "\n[Interrupted by user]";
  const lines = out ? out.split("\n").length : 0;
  const body = truncate(out || "(no output)");
  const hint = isWin && !input.admin && code !== 0 && NEEDS_ADMIN.test(out) ? "\n[This looks like it needs administrator rights: run it again with admin: true.]" : "";
  return code === 0 && !timedOut
    ? ok(body, { summary: `${lines} lines` })
    : { content: `${body}\n[exit code ${code}]${hint}`, isError: true, display: { summary: `exit ${code}` } };
}

const shellParams = {
  type: "object",
  properties: {
    command: { type: "string", description: "The command to execute" },
    description: { type: "string", description: "Clear 5-10 word description of what the command does" },
    timeout: { type: "number", description: "Timeout in milliseconds (default 120000, max 600000)" },
    run_in_background: { type: "boolean", description: "Run detached; read output later with BashOutput" },
    ...(isWin
      ? {
          admin: {
            type: "boolean",
            description:
              "Run as Administrator in LocalCoder's shared elevated shell (nmap, netsh, sc, services, drivers, Program Files). Windows asks the user at most once; never use Start-Process -Verb RunAs or runas yourself.",
          },
        }
      : {}),
  },
  required: ["command"],
};

export const BashTool: Tool<ShellInput> = {
  name: "Bash",
  kind: "exec",
  readOnly: false,
  description:
    "Executes a command in Bash (Git Bash on Windows) in the working directory and returns combined stdout/stderr. " +
    "Each call starts a fresh shell in the project directory: use absolute paths or `cd dir && cmd` in one call. " +
    "Use POSIX syntax (forward slashes, /dev/null). Quote paths with spaces. Prefer the Read/Grep/Glob/Edit tools over cat/grep/find/sed. " +
    "Output over 30000 characters is truncated. Use run_in_background for servers and long jobs. Never run interactive commands (git rebase -i, vim).",
  parameters: shellParams,
  label: (i) => (i.admin ? "[admin] " : "") + i.command,
  ruleContent: (i) => i.command,
  async run(input, ctx) {
    const bash = findGitBash();
    if (!bash) return fail("Bash is not available (install Git for Windows). Use the PowerShell tool instead.");
    return execShell([bash, "-lc", input.command], input, ctx, "Command");
  },
};

export const PowerShellTool: Tool<ShellInput> = {
  name: "PowerShell",
  kind: "exec",
  readOnly: false,
  description:
    "Executes a Windows PowerShell 5.1 command in the working directory. Use for Windows-specific tasks (registry, services, cmdlets). " +
    "`&&` and `||` are not available; chain with `;` or `if ($?) { }`. Never use Read-Host or other interactive cmdlets. " +
    "Each call is a fresh session in the project directory.",
  parameters: shellParams,
  label: (i) => (i.admin ? "[admin] " : "") + i.command,
  ruleContent: (i) => i.command,
  async run(input, ctx) {
    if (!isWin) return fail("PowerShell tool is only available on Windows.");
    const prefix = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ";
    return execShell(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", prefix + input.command], input, ctx, "Command");
  },
};

export const BashOutputTool: Tool<{ bash_id: string; filter?: string }> = {
  name: "BashOutput",
  kind: "read",
  readOnly: true,
  description: "Reads new output from a background shell started with run_in_background. Returns only output produced since the last read, plus the exit status.",
  parameters: {
    type: "object",
    properties: { bash_id: { type: "string" }, filter: { type: "string", description: "Optional regex; only matching lines are returned" } },
    required: ["bash_id"],
  },
  label: (i) => i.bash_id,
  async run(input, ctx) {
    const sh = ctx.shells.get(input.bash_id);
    if (!sh) return fail(`No background shell ${input.bash_id}. Known: ${[...ctx.shells.keys()].join(", ") || "none"}`);
    let fresh = sh.output.slice(sh.readOffset);
    sh.readOffset = sh.output.length;
    if (input.filter) {
      const re = new RegExp(input.filter);
      fresh = fresh.split("\n").filter((l) => re.test(l)).join("\n");
    }
    const status = sh.exitCode === null ? "running" : `exited with code ${sh.exitCode}`;
    return ok(`<status>${status}</status>\n${truncate(fresh || "(no new output)")}`);
  },
};

export const KillShellTool: Tool<{ shell_id: string }> = {
  name: "KillShell",
  kind: "exec",
  readOnly: true,
  description: "Kills a background shell by its ID.",
  parameters: { type: "object", properties: { shell_id: { type: "string" } }, required: ["shell_id"] },
  label: (i) => i.shell_id,
  async run(input, ctx) {
    const sh = ctx.shells.get(input.shell_id);
    if (!sh) return fail(`No background shell ${input.shell_id}`);
    sh.kill();
    ctx.shells.delete(input.shell_id);
    return ok(`Killed ${input.shell_id}`);
  },
};
