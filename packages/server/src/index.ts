#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { ensureDir, indexExists, LC_HOME, readJson, runAdminHelper, SearxngService, SpeechService, usageStats, VoiceService, writeJson } from "@localcoder/core";
import type { Server } from "bun";
import index from "./web/index.html";
import { Hub, type WsData } from "./hub";
import { foreignRequest, insideFolder } from "./security";

const argv = process.argv.slice(2);
// started elevated as LocalCoder's admin shell (see core/src/admin.ts): serve commands, nothing else
if (argv[0] === "__admin-helper") await runAdminHelper(argv.slice(1));
const flag = (n: string) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const port = Number(flag("--port") ?? 7421);
/** phones connect to this port; it only listens while a chat has Remote Control on (or with --remote) */
const lanPort = Number(flag("--lan-port") ?? port + 1);
const forceRemote = argv.includes("--remote");
const hub = new Hub({ skipEngine: argv.includes("--no-engine") });

/** Access token for phones; requests from this computer need none. */
function remoteToken(): string {
  const f = join(LC_HOME, "remote.json");
  let j = readJson<{ token: string }>(f);
  if (!j?.token) {
    j = { token: crypto.randomUUID().replace(/-/g, "") };
    writeJson(f, j);
  }
  return j.token;
}
const token = remoteToken();

const isLoopback = (ip: string) => ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";

/** "local" for this computer, "remote" for a phone with the token, null otherwise. */
function clientKind(req: Request, server: Server<WsData>): "local" | "remote" | null {
  const ip = server.requestIP(req)?.address ?? "";
  if (isLoopback(ip)) return "local";
  const url = new URL(req.url);
  const cookie = req.headers.get("cookie") ?? "";
  return url.searchParams.get("token") === token || cookie.includes(`lc_token=${token}`) ? "remote" : null;
}

const voice = new VoiceService();
const speech = new SpeechService();

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

async function git(cwd: string, args: string[]) {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(p.stdout).text();
  return (await p.exited) === 0 ? out : null;
}

/** Interfaces that have a default gateway (Windows): the real home network, not VPN tunnels or host-only adapters. */
let gatewayIfaces = new Set<string>();
async function refreshGateways() {
  if (process.platform !== "win32") return;
  try {
    const p = Bun.spawn(["powershell", "-NoProfile", "-Command", "Get-NetRoute -DestinationPrefix 0.0.0.0/0 | ForEach-Object InterfaceAlias"], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(p.stdout).text();
    gatewayIfaces = new Set(out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  } catch {}
}
void refreshGateways();
setInterval(() => void refreshGateways(), 60_000).unref?.();

const VPN_TUNNEL = /mullvad|openvpn|wireguard|nordvpn|proton|surfshark|expressvpn|\bwg\d|\btun\b|\btap\b/i;
const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|bluetooth/i;

/** Addresses a phone can open, best first: home network (with a router), other private nets, then Tailscale. */
function lanAddresses() {
  const rank = (name: string, ip: string) => {
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /tailscale|zerotier/i.test(name)) return 3; // reachable with Tailscale on the phone
    if (gatewayIfaces.has(name)) return 0;
    if (/^192\.168\.56\./.test(ip)) return 5; // VirtualBox host-only default
    if (/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(ip)) return 1;
    return 4;
  };
  const out: { ip: string; name: string; rank: number }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces()))
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
      if (VPN_TUNNEL.test(name) || VIRTUAL.test(name)) continue;
      out.push({ ip: a.address, name, rank: rank(name, a.address) });
    }
  return out.sort((x, y) => x.rank - y.rank);
}

function lanUrls(session?: string) {
  return lanAddresses().map((a) => `http://${a.ip}:${lanPort}/?token=${token}${session ? `&session=${session}` : ""}`);
}

/** cwds a phone may browse: projects of chats with Remote Control on */
const remoteCwds = () => new Set(hub.listSessions(true).map((p) => p.cwd));

function instructionsFile(cwd: string) {
  for (const n of ["LOCALCODER.md", "CLAUDE.md", ".localcoder/LOCALCODER.md"]) if (existsSync(join(cwd, n))) return join(cwd, n);
  return join(cwd, "LOCALCODER.md");
}

async function gitState(cwd: string) {
  const inside = (await git(cwd, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true";
  if (!inside) return { repo: false, branch: "", files: [], diff: "" };
  const hasHead = (await git(cwd, ["rev-parse", "--verify", "HEAD"])) !== null;
  const base = hasHead ? ["HEAD"] : [];
  const [status, numstat, diff, branch] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "-uall"]),
    git(cwd, ["diff", ...base, "--numstat", "--no-color"]),
    git(cwd, ["diff", ...base, "--no-color"]),
    git(cwd, ["branch", "--show-current"]),
  ]);
  const counts = new Map<string, { add: number; del: number }>();
  for (const l of (numstat ?? "").split("\n")) {
    const [a, d, ...p] = l.split("\t");
    if (p.length) counts.set(p.join("\t"), { add: Number(a) || 0, del: Number(d) || 0 });
  }
  const files = (status ?? "")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const code = l.slice(0, 2);
      let path = l.slice(3);
      if (path.includes(" -> ")) path = path.split(" -> ")[1];
      path = path.replace(/^"|"$/g, "");
      const untracked = code === "??";
      let add = counts.get(path)?.add ?? 0;
      if (untracked) {
        try {
          const st = statSync(join(cwd, path));
          add = st.size < 1_000_000 ? readFileSync(join(cwd, path), "utf8").split("\n").length : 0;
        } catch {}
      }
      const st = untracked ? "added" : code.includes("D") ? "deleted" : code.includes("A") ? "added" : code.includes("R") ? "renamed" : "modified";
      return { path, status: st, untracked, add, del: counts.get(path)?.del ?? 0 };
    });
  return { repo: true, branch: branch?.trim() ?? "", files, diff: diff ?? "" };
}

async function handleFetch(req: Request, server: Server<WsData>): Promise<Response | undefined> {
  const url = new URL(req.url);
  const kind = clientKind(req, server);
  if (!kind) return new Response("Unauthorized. Scan the QR code from a chat's Remote Control menu in LocalCoder.", { status: 401 });
  const local = kind === "local";
  const foreign = foreignRequest(req, local);
  if (foreign) return new Response(`Refused: ${foreign}.`, { status: 403 });

  if (url.pathname === "/ws" || url.pathname === "/pty") {
    if (url.pathname === "/pty" && !local) return new Response("The terminal is only available on this computer.", { status: 403 });
    const ok = server.upgrade(req, {
      data: { id: crypto.randomUUID(), kind: url.pathname === "/ws" ? "app" : "pty", cwd: url.searchParams.get("cwd") ?? undefined, subscribed: new Set(), remote: !local },
    });
    return ok ? undefined : new Response("Upgrade failed", { status: 400 });
  }
  if (url.pathname === "/api/health") return json({ ok: true, status: hub.engineStatus, remote: !local });

  const cwd = url.searchParams.get("cwd") ?? "";
  // phones only reach the chats that have Remote Control on
  if (!local) {
    if (!["/api/files", "/api/raw", "/api/git", "/api/transcribe", "/api/voice", "/api/speak"].includes(url.pathname)) return json({ error: "Not available from a remote device" }, 403);
    const needsProject = ["/api/files", "/api/raw", "/api/git"].includes(url.pathname);
    if ((needsProject && !cwd) || (cwd && !remoteCwds().has(cwd))) return json({ error: "This project has no chat with Remote Control on" }, 403);
  }

  if (url.pathname === "/api/voice") return json({ installed: voice.installed, running: await voice.running(), speech: speech.installed });
  // read aloud with the neural voice: one sentence per request, so playback starts quickly
  if (url.pathname === "/api/speak" && req.method === "POST") {
    if (!speech.installed) return json({ error: "Read aloud is not set up. Run: lc setup speech" }, 400);
    try {
      const { text, lang, voice } = await req.json();
      return new Response(await speech.speak(String(text ?? ""), lang === "en" ? "en" : "de", String(voice ?? "thorsten")), { headers: { "Content-Type": "audio/wav" } });
    } catch (e: any) {
      return json({ error: e.message }, 500);
    }
  }
  if (url.pathname === "/api/transcribe" && req.method === "POST") {
    if (!voice.installed) return json({ error: "Voice dictation is not set up. Run: lc setup voice" }, 400);
    try {
      if (!(await voice.ensureRunning())) return json({ error: "The speech server did not start; see ~/.localcoder/voice/voice.log" }, 500);
      const q = url.searchParams;
      return json(
        await voice.transcribe(await req.arrayBuffer(), q.get("language") || undefined, {
          pcm: q.get("pcm") === "1",
          rate: Number(q.get("rate")) || 16000,
          fast: q.get("fast") === "1",
          prompt: req.headers.get("x-prompt") ? decodeURIComponent(req.headers.get("x-prompt")!) : undefined,
        }),
      );
    } catch (e: any) {
      return json({ error: e.message }, 500);
    }
  }
  if (url.pathname === "/api/services") {
    const sx = new SearxngService();
    return json({
      searxng: { installed: sx.installed, running: await sx.running() },
      voice: { installed: voice.installed, running: await voice.running() },
      index: cwd ? indexExists(cwd) : false,
    });
  }
  if (url.pathname === "/api/usage") return json(usageStats());
  if (url.pathname === "/api/settings") {
    if (req.method === "POST") {
      const patch = await req.json();
      if (patch.contextLength) {
        void hub.setContextLength(Number(patch.contextLength)).catch((e) => hub.status(`error: ${e.message}`));
        delete patch.contextLength;
      }
      if (patch.engine) {
        void hub.setEngine(String(patch.engine)).catch((e) => hub.status(`error: ${e.message}`));
        delete patch.engine;
      }
      if (Object.keys(patch).length) hub.setSettings(patch);
    }
    return json(hub.getSettings());
  }
  if (url.pathname === "/api/remote") {
    const session = url.searchParams.get("session") ?? undefined;
    const label = ["Home network", "Network", "", "Tailscale (needs Tailscale on the phone)", "Other", "Virtual adapter"];
    const vpn = [...new Set(Object.keys(networkInterfaces()).filter((n) => VPN_TUNNEL.test(n)).map((n) => n.replace(/\s*\d+$/, "")))];
    return json({
      listening: !!lanServer,
      port: lanPort,
      urls: lanServer ? lanUrls(session) : [],
      labels: lanServer ? lanAddresses().map((a) => label[a.rank] || a.name) : [],
      vpn,
    });
  }
  if (url.pathname === "/api/instructions") {
    const f = instructionsFile(cwd);
    if (req.method === "POST") writeFileSync(f, (await req.json()).content ?? "", "utf8");
    return json({ path: f, exists: existsSync(f), content: existsSync(f) ? readFileSync(f, "utf8") : "" });
  }
  if (url.pathname === "/api/files") {
    const p = resolve(cwd, url.searchParams.get("path") ?? ".");
    if (!local && !insideFolder(p, cwd)) return json({ error: "outside the project" }, 403);
    if (!existsSync(p)) return json({ error: "not found" }, 404);
    if (statSync(p).isDirectory()) {
      const entries = readdirSync(p, { withFileTypes: true })
        .filter((e) => !["node_modules", ".git"].includes(e.name))
        .map((e) => ({ name: e.name, dir: e.isDirectory() }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      return json({ path: p, entries });
    }
    if (statSync(p).size > 2_000_000) return json({ path: p, content: "(file too large to preview)" });
    return json({ path: p, content: readFileSync(p, "utf8") });
  }
  if (url.pathname === "/api/raw") {
    const p = resolve(cwd, url.searchParams.get("path") ?? "");
    if (!local && !insideFolder(p, cwd)) return new Response("outside the project", { status: 403 });
    return existsSync(p) ? new Response(Bun.file(p)) : new Response("not found", { status: 404 });
  }
  if (url.pathname === "/api/git") return json(await gitState(cwd));
  if (url.pathname === "/api/pick-folder") {
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.ShowNewFolderButton = $true; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }`;
    const p = Bun.spawn(["powershell.exe", "-NoProfile", "-STA", "-Command", ps], { stdout: "pipe" });
    const out = (await new Response(p.stdout).text()).trim();
    return json({ path: out || null });
  }
  return new Response("Not found", { status: 404 });
}

/** WebSocket requests a phone may make, and only for chats with Remote Control on. */
const REMOTE_OK = new Set(["open", "unsubscribe", "send", "interrupt", "answer", "mode", "thinking", "command", "sessions"]);

const websocket = {
  open(ws: any) {
    if (ws.data.kind === "app") {
      hub.clients.add(ws);
      ws.send(JSON.stringify({ t: "hello", status: hub.engineStatus, remote: ws.data.remote }));
      return;
    }
    // a normal PowerShell as the current user, starting in the home folder (PowerShell 7 when installed)
    const shell = process.platform === "win32" ? [Bun.which("pwsh") ?? "powershell.exe", "-NoLogo"] : [process.env.SHELL || "/bin/bash", "-l"];
    const proc = Bun.spawn(shell, {
      cwd: homedir(),
      env: { ...process.env, TERM: "xterm-256color" },
      terminal: {
        cols: 100,
        rows: 30,
        data(_t: any, d: Uint8Array) {
          ws.send(d);
        },
      },
    } as any);
    ws.data.proc = proc;
    proc.exited.then(() => ws.close());
  },
  async message(ws: any, raw: string | Buffer) {
    if (ws.data.kind === "pty") {
      const proc = ws.data.proc;
      const s = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
      if (s.startsWith("\x00resize:")) {
        const [cols, rows] = s.slice(8).split("x").map(Number);
        proc?.terminal?.resize(cols, rows);
      } else proc?.terminal?.write(s);
      return;
    }
    let m: any;
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    const reply = (x: any) => ws.send(JSON.stringify({ ...x, rid: m.rid }));
    const remote = ws.data.remote as boolean;
    try {
      if (remote) {
        if (!REMOTE_OK.has(m.t)) throw new Error("Not available from a remote device");
        const sid = m.sessionId;
        if (m.t === "open") {
          if (sid) {
            if (!hub.listSessions(true).some((p) => p.sessions.some((s) => s.id === sid))) throw new Error("This chat does not have Remote Control on");
            m.cwd = hub.findCwd(sid); // never a folder the phone picks
          } else if (!m.cwd || !remoteCwds().has(m.cwd)) throw new Error("New chats from the phone only in projects that have a chat with Remote Control on");
        }
        if (sid && m.t !== "open" && !ws.data.subscribed.has(sid)) throw new Error("Not subscribed to this chat");
      }
      switch (m.t) {
        case "open": {
          const snap = await hub.open(m.cwd ?? hub.findCwd(m.sessionId), m.sessionId, !remote && !!m.fresh);
          // a chat the phone starts stays reachable from the phone
          if (remote && !m.sessionId && !snap.remote) {
            hub.setRemote(snap.sessionId, true);
            snap.remote = true;
          }
          ws.data.subscribed.add(snap.sessionId);
          reply({ t: "opened", ...snap });
          break;
        }
        case "unsubscribe":
          ws.data.subscribed.delete(m.sessionId);
          break;
        case "send":
          await hub.send(m.sessionId, m.text, m.images, m.refs);
          reply({ t: "ok" });
          break;
        case "resend":
          await hub.resend(m.sessionId, Number(m.index), String(m.text ?? ""), m.images ?? []);
          reply({ t: "ok" });
          break;
        case "interrupt":
          hub.interrupt(m.sessionId);
          break;
        case "answer":
          hub.answer(m.id, m.answer);
          break;
        case "mode":
          hub.setMode(m.sessionId, m.mode);
          break;
        case "thinking":
          hub.setThinking(m.sessionId, m.on);
          break;
        case "command":
          await hub.command(m.sessionId, m.text);
          break;
        case "sessions":
          reply({ t: "sessions", projects: hub.listSessions(remote) });
          break;
        case "rename":
          hub.renameSession(m.sessionId, String(m.title).slice(0, 200));
          reply({ t: "ok" });
          break;
        case "star":
          hub.setStar(m.sessionId, !!m.on);
          reply({ t: "ok" });
          break;
        case "remote":
          hub.setRemote(m.sessionId, !!m.on);
          await Bun.sleep(150);
          reply({ t: "remote", listening: !!lanServer, error: lanError, urls: lanServer ? lanUrls(m.sessionId) : [] });
          break;
        case "delete":
          hub.deleteSession(m.sessionId);
          reply({ t: "ok" });
          break;
        case "fork":
          reply({ t: "forked", ...hub.forkSession(m.sessionId) });
          break;
        case "project":
          if (m.remove) hub.removeProject(m.cwd);
          else hub.updateProject(m.cwd, { ...("name" in m ? { name: String(m.name ?? "").slice(0, 80) } : {}), ...("pinned" in m ? { pinned: !!m.pinned } : {}) });
          reply({ t: "ok" });
          break;
        case "reorder":
          hub.reorder({ projects: m.projects, cwd: m.cwd, sessions: m.sessions });
          reply({ t: "ok" });
          break;
        case "move-session":
          reply({ t: "ok", ...hub.moveSession(String(m.sessionId), String(m.to), m.order) });
          break;
        case "mcp-toggle":
          reply({ t: "mcp", servers: await hub.mcpToggle(m.cwd, m.name, !!m.enabled) });
          break;
        case "mcp-login":
          reply({ t: "mcp", servers: await hub.mcpLogin(m.cwd, m.name) });
          break;
        case "mcp-add":
          reply({ t: "mcp", servers: await hub.mcpAdd(m.cwd, String(m.name), m.config) });
          break;
        case "mcp-remove":
          reply({ t: "mcp", servers: await hub.mcpRemove(m.cwd, String(m.name)) });
          break;
        case "mcp-state": {
          const rt = await hub.runtime(m.cwd);
          reply({ t: "mcp", servers: hub.mcpState(rt) });
          break;
        }
      }
    } catch (e: any) {
      reply({ t: "error", error: e.message });
    }
  },
  close(ws: any) {
    if (ws.data.kind === "app") hub.clients.delete(ws);
    else ws.data.proc?.kill();
  },
};

const serveOpts = (hostname: string, p: number) => ({
  port: p,
  hostname,
  development: process.env.NODE_ENV !== "production" ? { hmr: false, console: false } : false,
  idleTimeout: 0 as const,
  routes: { "/": index },
  fetch: handleFetch,
  websocket,
});

const server = Bun.serve<WsData>(serveOpts("127.0.0.1", port) as any);

let lanServer: Server<WsData> | null = null;
let lanError: string | undefined;
function updateLan() {
  const want = forceRemote || hub.anyRemote();
  if (want && !lanServer) {
    try {
      lanServer = Bun.serve<WsData>(serveOpts("0.0.0.0", lanPort) as any);
      lanError = undefined;
      console.log(`Remote Control listening on port ${lanPort}`);
    } catch (e: any) {
      lanError = `Could not listen on port ${lanPort}: ${e.message}`;
      console.error(lanError);
    }
  } else if (!want && lanServer) {
    lanServer.stop(true);
    lanServer = null;
    console.log("Remote Control stopped");
  }
}
hub.onRemoteChange = updateLan;
updateLan();

ensureDir(LC_HOME);
console.log(`LocalCoder server on http://${server.hostname}:${server.port}`);
