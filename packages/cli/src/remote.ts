// /remote-control from the terminal: hand the chat to the LocalCoder server (desktop app + phone) and show a QR code.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { LC_HOME } from "@localcoder/core";
import qrcode from "qrcode-generator";

const PORT = Number(process.env.LOCALCODER_PORT || 7421);
const ORIGIN = `http://127.0.0.1:${PORT}`;

async function healthy() {
  try {
    return (await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
}

/** Start the server next to lc.exe (installed) or from the source tree (development) unless one is running. */
export async function ensureServer(note: (t: string) => void) {
  if (await healthy()) return;
  const exe = process.execPath;
  let cmd: string;
  let args: string[];
  if (/^lc(\.exe)?$/i.test(basename(exe))) {
    cmd = join(dirname(exe), process.platform === "win32" ? "localcoder-server.exe" : "localcoder-server");
    args = ["--port", String(PORT)];
  } else {
    cmd = exe; // bun
    args = [resolve(import.meta.dir, "../../server/src/index.ts"), "--port", String(PORT)];
  }
  if (!existsSync(cmd) && cmd !== exe) throw new Error(`LocalCoder server not found at ${cmd}`);
  note("Starting the LocalCoder server…");
  mkdirSync(LC_HOME, { recursive: true });
  const log = openSync(join(LC_HOME, "server.log"), "a");
  spawn(cmd, args, { detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  for (let i = 0; i < 120; i++) {
    if (await healthy()) return;
    await Bun.sleep(250);
  }
  throw new Error("The LocalCoder server did not start; see ~/.localcoder/server.log");
}

function request(ws: WebSocket, msg: any, timeoutMs: number): Promise<any> {
  const rid = crypto.randomUUID();
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("The server did not answer in time")), timeoutMs);
    const on = (e: MessageEvent) => {
      const m = JSON.parse(String(e.data));
      if (m.rid !== rid) return;
      clearTimeout(t);
      ws.removeEventListener("message", on);
      m.t === "error" ? rej(new Error(m.error)) : res(m);
    };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ ...msg, rid }));
  });
}

/** Give the session to the server, turn Remote Control on, return the phone links. */
export async function handOver(cwd: string, sessionId: string, note: (t: string) => void) {
  await ensureServer(note);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("Could not connect to the LocalCoder server"));
  });
  try {
    note("Handing the chat over (the server loads the model if needed)…");
    await request(ws, { t: "open", cwd, sessionId, fresh: true }, 10 * 60_000);
    const r = await request(ws, { t: "remote", sessionId, on: true }, 30_000);
    return { urls: (r.urls ?? []) as string[], error: r.error as string | undefined, desktop: `${ORIGIN}/?session=${sessionId}` };
  } finally {
    ws.close();
  }
}

/** QR code drawn with half blocks, light modules as foreground so it scans on dark terminals. */
export function terminalQr(text: string): string {
  const qr = qrcode(0, "L");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const m = 2;
  const dark = (r: number, c: number) => r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
  const lines: string[] = [];
  for (let r = -m; r < n + m; r += 2) {
    let line = "";
    for (let c = -m; c < n + m; c++) {
      const top = !dark(r, c);
      const bottom = !dark(r + 1, c) && r + 1 < n + m;
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
