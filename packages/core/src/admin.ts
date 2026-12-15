// Shared administrator shell for Windows.
//
// Commands that need admin rights (nmap, netsh, sc, …) would otherwise raise Windows' UAC prompt on
// every call. Instead LocalCoder starts one elevated helper (one UAC prompt) and sends those commands
// to it over 127.0.0.1 with a secret token; everything the helper starts is elevated too.
//
//   adminShell "session": the helper lives as long as the LocalCoder process that started it
//   adminShell "always":  the first elevated start also registers a Windows scheduled task with the
//                         highest privileges, and later starts run that task: no prompt ever again
//   adminShell "off":     no helper; Windows asks as usual
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureDir, LC_HOME } from "./config";

export type AdminMode = "session" | "always" | "off";
export const TASK_NAME = "LocalCoder Admin Shell";
const dir = () => ensureDir(join(LC_HOME, "admin"));
const infoFile = () => join(dir(), "helper.json");

interface HelperInfo {
  port: number;
  token: string;
  pid: number;
  mode: AdminMode;
}

/** How to start this program again with the helper argument (a compiled exe, or bun + the script in a dev run). */
function selfCommand(): string[] {
  const exe = process.execPath;
  return /^bun(\.exe)?$/i.test(basename(exe)) ? [exe, process.argv[1], "__admin-helper"] : [exe, "__admin-helper"];
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function alive(info: HelperInfo | null): Promise<boolean> {
  if (!info) return false;
  try {
    const r = await fetch(`http://127.0.0.1:${info.port}/ping`, { headers: { "x-token": info.token }, signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

function readInfo(): HelperInfo | null {
  try {
    return JSON.parse(readFileSync(infoFile(), "utf8"));
  } catch {
    return null;
  }
}

function taskExists(): boolean {
  return spawnSync("schtasks", ["/query", "/tn", TASK_NAME], { windowsHide: true }).status === 0;
}

let starting: Promise<HelperInfo> | null = null;

/** The running helper, started (with at most one UAC prompt) if needed. */
export async function adminHelper(mode: AdminMode): Promise<HelperInfo> {
  if (process.platform !== "win32") throw new Error("The admin shell is only for Windows; use sudo.");
  const cur = readInfo();
  if (await alive(cur)) return cur!;
  starting ??= (async () => {
    rmSync(infoFile(), { force: true });
    const [exe, ...args] = selfCommand();
    const helperArgs = [...args, "--mode", mode, ...(mode === "session" ? ["--parent", String(process.pid)] : [])];
    if (mode === "always" && taskExists()) {
      spawnSync("schtasks", ["/run", "/tn", TASK_NAME], { windowsHide: true });
    } else {
      // Start-Process -Verb RunAs shows the UAC prompt; declining it makes powershell exit non-zero
      const ps = `Start-Process -FilePath ${psQuote(exe)} -ArgumentList ${helperArgs.map((a) => psQuote(a.includes(" ") ? `"${a}"` : a)).join(",")} -Verb RunAs -WindowStyle Hidden`;
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, encoding: "utf8" });
      if (r.status !== 0) throw new Error(/cancel|abgebrochen/i.test(r.stderr) ? "The user declined administrator rights in the Windows prompt." : `Could not start the admin shell: ${r.stderr.trim().slice(0, 300)}`);
    }
    for (let i = 0; i < 100; i++) {
      await Bun.sleep(150);
      const info = readInfo();
      if (await alive(info)) return info!;
    }
    throw new Error("The admin shell did not start in time.");
  })().finally(() => (starting = null));
  return starting;
}

export interface AdminRunResult {
  output: string;
  code: number;
  timedOut: boolean;
}

/** Run one command line (argv) elevated, in cwd. */
export async function runElevated(argv: string[], cwd: string, timeoutMs: number, signal: AbortSignal, mode: AdminMode): Promise<AdminRunResult> {
  const info = await adminHelper(mode);
  const r = await fetch(`http://127.0.0.1:${info.port}/run`, {
    method: "POST",
    headers: { "x-token": info.token, "content-type": "application/json" },
    body: JSON.stringify({ argv, cwd, timeoutMs }),
    signal,
  });
  if (!r.ok) throw new Error(`Admin shell: ${await r.text()}`);
  return r.json();
}

/** Remove the scheduled task (switching away from "always"); needs the elevated helper itself. */
export async function removeAdminTask(): Promise<void> {
  if (process.platform !== "win32" || !taskExists()) return;
  const info = readInfo();
  if (await alive(info)) {
    await fetch(`http://127.0.0.1:${info!.port}/untask`, { method: "POST", headers: { "x-token": info!.token } }).catch(() => {});
    await fetch(`http://127.0.0.1:${info!.port}/quit`, { method: "POST", headers: { "x-token": info!.token } }).catch(() => {});
  }
}

export const adminTaskInstalled = () => process.platform === "win32" && taskExists();

/** The elevated side: a tiny command server. Started as `<exe> __admin-helper --mode m [--parent pid]`. */
export async function runAdminHelper(args: string[]): Promise<never> {
  const opt = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const mode = (opt("--mode") ?? "session") as AdminMode;
  const parent = Number(opt("--parent")) || 0;
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const running = new Set<{ kill: () => void }>();

  if (mode === "always" && !taskExists()) {
    // we are elevated now: register the task that starts us elevated without a prompt from now on
    // on demand only (no trigger), as this user, highest privileges; conhost --headless keeps the console window away
    const [exe, ...rest] = selfCommand();
    const argLine = ["--headless", exe, ...rest, "--mode", "always"].map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ");
    const ps = [
      `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${psQuote(argLine)}`,
      `$p = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest`,
      `$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -MultipleInstances IgnoreNew`,
      `Register-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Action $a -Principal $p -Settings $s -Description 'Starts the LocalCoder admin shell without a UAC prompt. Delete it to be asked again.' -Force | Out-Null`,
    ].join("; ");
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.headers.get("x-token") !== token) return new Response("forbidden", { status: 403 });
      const path = new URL(req.url).pathname;
      if (path === "/ping") return Response.json({ ok: true, pid: process.pid, mode });
      if (path === "/quit") return setTimeout(() => process.exit(0), 50), new Response("bye");
      if (path === "/untask") {
        spawnSync("schtasks", ["/delete", "/f", "/tn", TASK_NAME], { windowsHide: true });
        return new Response("removed");
      }
      if (path !== "/run" || req.method !== "POST") return new Response("not found", { status: 404 });
      const { argv, cwd, timeoutMs } = (await req.json()) as { argv: string[]; cwd: string; timeoutMs: number };
      const proc = Bun.spawn(argv, { cwd: existsSync(cwd) ? cwd : undefined, stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, LOCALCODER: "1", GIT_TERMINAL_PROMPT: "0" } });
      const handle = { kill: () => proc.kill() };
      running.add(handle);
      req.signal.addEventListener("abort", () => proc.kill());
      let timedOut = false;
      const timer = setTimeout(() => ((timedOut = true), proc.kill()), Math.min(Math.max(timeoutMs || 120_000, 1000), 600_000));
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      clearTimeout(timer);
      running.delete(handle);
      return Response.json({ output: out + err, code, timedOut });
    },
  });
  writeFileSync(infoFile(), JSON.stringify({ port: server.port!, token, pid: process.pid, mode } satisfies HelperInfo));

  const quit = () => {
    for (const r of running) r.kill();
    try {
      if (readInfo()?.pid === process.pid) rmSync(infoFile(), { force: true });
    } catch {}
    process.exit(0);
  };
  // "session": end with the LocalCoder process that started us; "always": end after 12 idle hours
  let lastUse = Date.now();
  setInterval(() => {
    if (running.size) lastUse = Date.now();
    if (parent) {
      try {
        process.kill(parent, 0);
      } catch {
        quit();
      }
    } else if (Date.now() - lastUse > 12 * 3600_000) quit();
  }, 3000);
  return new Promise<never>(() => {});
}
