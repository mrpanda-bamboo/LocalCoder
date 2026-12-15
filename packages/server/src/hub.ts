import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { ServerWebSocket } from "bun";
import {
  type Agent,
  type AgentEvent,
  type AgentUI,
  allCommands,
  allSessionMeta,
  EngineManager,
  findSeppiaExe,
  gpuName,
  resetSeppiaFailure,
  findCommand,
  forkSession,
  getSessionMeta,
  LC_HOME,
  loadProjects,
  moveSessionFiles,
  orderedProjects,
  reorderProjects,
  reorderSessions,
  sortSessions,
  loadSettings,
  removeProject,
  Runtime,
  SessionStore,
  sessionExcerpt,
  adminTaskInstalled,
  removeAdminTask,
  setSessionMeta,
  textOf,
  touchProject,
  trashSession,
  updateProject,
  updateSettingsFile,
  userSettingsPath,
  type CommandContext,
  type PermissionMode,
} from "@localcoder/core";

export interface WsData {
  id: string;
  kind: "app" | "pty";
  cwd?: string;
  subscribed: Set<string>;
  /** connected from another device on the network (phone) */
  remote: boolean;
}
type WS = ServerWebSocket<WsData>;

interface PendingDialog {
  id: string;
  sessionId: string;
  payload: any;
  resolve: (answer: any) => void;
}

interface LiveSession {
  id: string;
  cwd: string;
  rt: Runtime;
  agent: Agent;
  busy: boolean;
  /** Stop was pressed before the agent started (while the model was still loading). */
  stopRequested?: boolean;
  turnStart?: number;
  activity?: { tool: string; label: string; since: number };
}

/** Settings the app may change; everything else stays file-only. */
const EDITABLE = ["engine", "userName", "personalPreferences", "responseLanguage", "remoteDefault", "toolSearch", "autoCompactThreshold", "idleUnloadSeconds", "claudeCompat", "claudeCompatHooks", "profile", "disabledMcpServers", "searxngUrl", "updateUrl", "adminShell"];

export const FOLDER_GONE = "This project folder no longer exists";

export class Hub {
  runtimes = new Map<string, Runtime>();
  sessions = new Map<string, LiveSession>();
  clients = new Set<WS>();
  dialogs = new Map<string, PendingDialog>();
  engineStatus = "idle";
  /** called when the set of remote-enabled sessions changes (starts or stops the network listener) */
  onRemoteChange?: () => void;

  constructor(private opts: { skipEngine?: boolean }) {}

  broadcast(msg: any, sessionId?: string) {
    const s = JSON.stringify(msg);
    for (const c of this.clients) {
      if (sessionId && !c.data.subscribed.has(sessionId)) continue;
      if (!sessionId && c.data.remote && msg.t !== "sessions-changed" && msg.t !== "status") continue;
      c.send(s);
    }
  }

  status(text: string) {
    this.engineStatus = text;
    this.broadcast({ t: "status", text });
  }

  async runtime(cwd: string): Promise<Runtime> {
    let rt = this.runtimes.get(cwd);
    if (!rt) {
      rt = new Runtime({ cwd, skipEngine: this.opts.skipEngine, lazyEngine: true, onStatus: (m) => this.status(m) });
      rt.mcp.onChange = () => this.broadcast({ t: "mcp", cwd, servers: this.mcpState(rt!) });
      this.runtimes.set(cwd, rt);
    }
    try {
      await rt.init();
      this.status("ready");
    } catch (e: any) {
      this.runtimes.delete(cwd);
      this.status(`error: ${e.message}`);
      throw e;
    }
    return rt;
  }

  mcpState(rt: Runtime) {
    return [...rt.mcp.servers.values()].map((s) => ({
      name: s.name,
      status: s.status,
      error: s.error,
      tools: s.tools.length,
      toolNames: s.tools.map((t) => t.name.split("__").pop()).slice(0, 80),
      transport: s.config.url ? "http" : s.config.command ? "stdio" : "none",
      target: s.config.url || [s.config.command, ...(s.config.args ?? [])].filter(Boolean).join(" "),
      off: (rt.settings.disabledMcpServers ?? []).includes(s.name),
    }));
  }

  private dialog(sessionId: string, payload: any): Promise<any> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      this.dialogs.set(id, { id, sessionId, payload, resolve });
      this.broadcast({ t: "dialog", id, sessionId, ...payload }, sessionId);
    });
  }

  answer(id: string, answer: any) {
    const d = this.dialogs.get(id);
    if (!d) return;
    this.dialogs.delete(id);
    this.broadcast({ t: "dialog-closed", id, sessionId: d.sessionId }, d.sessionId);
    d.resolve(answer);
  }

  private makeUI(sessionId: string): AgentUI {
    return {
      onEvent: (event) => {
        const live = this.sessions.get(sessionId);
        if (live) {
          if (event.type === "turn-start") {
            live.busy = true;
            live.turnStart = Date.now();
          }
          if (event.type === "turn-end") {
            live.busy = false;
            live.activity = undefined;
            live.turnStart = undefined;
          }
          if (event.type === "tool-start") live.activity = { tool: event.name, label: String(event.label ?? ""), since: Date.now() };
          if (event.type === "tool-end") live.activity = undefined;
        }
        if (event.type === "mode") this.broadcast({ t: "mode", sessionId, mode: event.mode }, sessionId);
        this.broadcast({ t: "event", sessionId, event }, sessionId);
        if (event.type === "turn-start" || event.type === "turn-end") this.broadcast({ t: "sessions-changed" });
      },
      requestPermission: async (req) => {
        const a = await this.dialog(sessionId, {
          kind: "permission",
          tool: req.tool.name,
          toolKind: req.tool.kind,
          label: req.label,
          input: req.input,
          reason: req.reason,
          suggestion: req.suggestion,
        });
        if (a?.behavior === "allow-edits") {
          this.sessions.get(sessionId)?.agent.setMode("acceptEdits");
          return { behavior: "allow" };
        }
        return a ?? { behavior: "deny" };
      },
      askUser: async (questions) => (await this.dialog(sessionId, { kind: "questions", questions })) ?? {},
      approvePlan: async (plan) => {
        const a = await this.dialog(sessionId, { kind: "plan", plan });
        if (a?.approved && a.autoAccept) setTimeout(() => this.sessions.get(sessionId)?.agent.setMode("acceptEdits"), 0);
        return a ?? { approved: false };
      },
    };
  }

  /** Open (or create) a session and return its state for the client. */
  async open(cwd: string, sessionId?: string, fresh = false) {
    // fresh: the terminal just handed this session over, so drop a stale in-memory copy
    if (fresh && sessionId && this.sessions.has(sessionId) && !this.sessions.get(sessionId)!.busy) this.sessions.delete(sessionId);
    if (sessionId && this.sessions.has(sessionId)) return this.snapshot(this.sessions.get(sessionId)!);
    if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`${FOLDER_GONE}: ${cwd}`);
    touchProject(cwd);
    const rt = await this.runtime(cwd);
    const store = new SessionStore(cwd, sessionId);
    store.load();
    const ui = this.makeUI(store.id);
    const agent = rt.makeAgent(ui, store);
    agent.opts.contextLimit = rt.contextLimit;
    const live: LiveSession = { id: store.id, cwd, rt, agent, busy: false };
    this.sessions.set(store.id, live);
    if (!sessionId && rt.settings.remoteDefault) this.setRemote(store.id, true);
    return this.snapshot(live);
  }

  snapshot(s: LiveSession) {
    const meta = getSessionMeta(s.id);
    return {
      sessionId: s.id,
      cwd: s.cwd,
      title: s.agent.opts.session?.title,
      messages: s.agent.messages,
      mode: s.agent.mode,
      todos: s.agent.todos,
      busy: s.busy,
      turnStart: s.turnStart,
      activity: s.activity,
      thinking: s.agent.thinking,
      starred: !!meta.starred,
      remote: !!meta.remote,
      profile: s.rt.settings.profile,
      profiles: Object.fromEntries(Object.entries(s.rt.settings.profiles).map(([k, v]) => [k, { description: v.description, contextLength: v.contextLength }])),
      contextLimit: s.rt.contextLimit,
      contextTokens: s.agent.contextTokens(),
      lastUsage: s.agent.lastUsage,
      dialogs: [...this.dialogs.values()].filter((d) => d.sessionId === s.id).map((d) => ({ id: d.id, sessionId: d.sessionId, ...d.payload })),
      commands: allCommands(s.rt).map((c) => ({ name: c.name, description: c.description, args: c.args })),
      mcp: this.mcpState(s.rt),
      skills: s.rt.ext.skills.map((x) => ({ name: x.name, description: x.description })),
      shells: [...s.agent.shells.values()].map((sh) => ({ id: sh.id, command: sh.command, running: sh.exitCode === null, exitCode: sh.exitCode })),
    };
  }

  async send(sessionId: string, text: string, images: string[] = [], refs: { cwd: string; id: string }[] = []) {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error("Unknown session");
    if (s.busy) throw new Error("Session is busy");
    // referenced earlier sessions travel along as context
    let full = text;
    for (const r of refs) {
      const ex = sessionExcerpt(r.cwd, r.id);
      full += `\n\n<system-reminder>The user referenced an earlier session "${ex.title}" (id ${r.id}). Its transcript:\n${ex.text}\n</system-reminder>`;
    }
    const content = images.length ? [{ type: "text" as const, text: full }, ...images.map((url) => ({ type: "image_url" as const, image_url: { url } }))] : full;
    s.busy = true;
    s.stopRequested = false;
    void (async () => {
      try {
        // the model loads on the first message, not when the app opens (keeps the GPU free until it is needed)
        await s.rt.ensureEngine((m) => this.status(m));
        s.agent.opts.contextLimit = s.rt.contextLimit;
        this.status("ready");
      } catch (e: any) {
        this.status(`error: ${e.message}`);
        this.broadcast({ t: "note", sessionId, text: `The model could not be loaded: ${e.message}`, color: "error" }, sessionId);
        s.busy = false;
        this.broadcast({ t: "event", sessionId, event: { type: "turn-end", reason: "error" } }, sessionId);
        return;
      }
      if (s.stopRequested) {
        this.broadcast({ t: "event", sessionId, event: { type: "turn-end", reason: "aborted" } }, sessionId);
        return;
      }
      await s.agent.send(content);
    })().finally(() => {
      s.busy = false;
    });
  }

  /**
   * Edit or retry an earlier message: go back to just before the index-th prompt of the chat (files stay as they
   * are, like editing a message in Claude), then send text in its place. An index past the end (a prompt that never
   * reached the model, e.g. the model failed to load) just sends again.
   */
  async resend(sessionId: string, index: number, text: string, images: string[] = []) {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error("Unknown session");
    if (s.busy) throw new Error("Session is busy");
    const turns = s.agent.userTurns();
    if (index >= 0 && index < turns.length) s.agent.rewind(turns[index].turn, false);
    await this.send(sessionId, text, images);
    // every window shows the shortened chat with the new prompt at its end
    this.broadcast({ t: "reload", ...this.snapshot(s), pendingUser: { text, images } }, sessionId);
  }

  interrupt(sessionId: string) {
    const s = this.sessions.get(sessionId);
    // pressed before the agent began (model still starting): the turn is dropped once the model is ready
    if (s?.busy && !s.agent.busy) s.stopRequested = true;
    s?.agent.interrupt();
    for (const d of this.dialogs.values()) if (d.sessionId === sessionId) this.answer(d.id, null);
  }

  setMode(sessionId: string, mode: PermissionMode) {
    this.sessions.get(sessionId)?.agent.setMode(mode);
  }

  setThinking(sessionId: string, on: boolean) {
    const s = this.sessions.get(sessionId);
    if (s) s.agent.thinking = on;
  }

  async command(sessionId: string, text: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const [name, ...rest] = text.replace(/^\//, "").split(" ");
    const cmd = findCommand(s.rt, name);
    const note = (t: string, color?: string) => this.broadcast({ t: "note", sessionId, text: t, color }, sessionId);
    if (!cmd) return note(`Unknown command /${name}`, "error");
    const ctx: CommandContext = {
      rt: s.rt,
      agent: s.agent,
      ui: s.agent.opts.ui,
      note,
      setAgent: (a) => {
        s.agent = a;
      },
      submit: (p) => void this.send(sessionId, p),
      select: async (title, options) => {
        const r = await this.dialog(sessionId, { kind: "select", title, options });
        return r?.index ?? null;
      },
      exit: () => {},
      resetView: () => this.broadcast({ t: "reload", ...this.snapshot(s) }, sessionId),
    };
    // these are handled by the app itself (sidebar, new session)
    if (["clear", "reset", "new", "resume", "continue", "exit", "quit", "remote-control", "rc"].includes(cmd.name)) return this.broadcast({ t: "client-command", sessionId, name: cmd.name }, sessionId);
    try {
      await cmd.run(rest.join(" "), ctx);
      if (["model"].includes(cmd.name)) for (const live of this.sessions.values()) live.agent.opts.contextLimit = live.rt.contextLimit;
      if (["model", "compact", "rewind", "checkpoint", "undo", "plan", "think", "permissions", "mcp"].includes(cmd.name)) this.broadcast({ t: "reload", ...this.snapshot(s) }, sessionId);
    } catch (e: any) {
      note(`/${name} failed: ${e.message}`, "error");
    }
  }

  listSessions(remoteOnly = false) {
    const meta = allSessionMeta();
    const projects = orderedProjects().map((p) => ({
        cwd: p.path,
        name: p.name,
        pinned: !!p.pinned,
        lastUsed: p.lastUsed,
        sessions: sortSessions(SessionStore.list(p.path), p.sessionOrder)
          .slice(0, 200)
          .map((s) => ({ id: s.id, title: s.title, updated: s.updated, messages: s.messages, live: this.sessions.get(s.id)?.busy ?? false, starred: !!meta[s.id]?.starred, remote: !!meta[s.id]?.remote }))
          .filter((s) => !remoteOnly || s.remote),
      }));
    return remoteOnly ? projects.filter((p) => p.sessions.length) : projects;
  }

  findCwd(id: string): string | undefined {
    const live = this.sessions.get(id);
    if (live) return live.cwd;
    for (const p of loadProjects()) if (existsSync(new SessionStore(p.path, id).file)) return p.path;
  }

  renameSession(id: string, title: string) {
    const live = this.sessions.get(id);
    const cwd = this.findCwd(id);
    if (!cwd) throw new Error("Unknown session");
    if (live?.agent.opts.session) live.agent.opts.session.setTitle(title);
    else new SessionStore(cwd, id).setTitle(title);
    this.broadcast({ t: "sessions-changed" });
    this.broadcast({ t: "session-meta", sessionId: id, title }, id);
  }

  setStar(id: string, on: boolean) {
    setSessionMeta(id, { starred: on });
    this.broadcast({ t: "sessions-changed" });
  }

  setRemote(id: string, on: boolean) {
    setSessionMeta(id, { remote: on });
    this.broadcast({ t: "sessions-changed" });
    this.broadcast({ t: "session-meta", sessionId: id, remote: on }, id);
    this.onRemoteChange?.();
  }

  anyRemote() {
    return Object.values(allSessionMeta()).some((m) => m.remote);
  }

  deleteSession(id: string) {
    const live = this.sessions.get(id);
    if (live?.busy) throw new Error("The session is still working; stop it first.");
    const cwd = this.findCwd(id);
    if (!cwd) throw new Error("Unknown session");
    this.sessions.delete(id);
    trashSession(cwd, id);
    this.broadcast({ t: "sessions-changed" });
    this.onRemoteChange?.();
  }

  forkSession(id: string) {
    const cwd = this.findCwd(id);
    if (!cwd) throw new Error("Unknown session");
    const newId = forkSession(cwd, id);
    this.broadcast({ t: "sessions-changed" });
    return { cwd, sessionId: newId };
  }

  /** Drag and drop in the sidebar: new order of projects, or of the chats in one project. */
  reorder(m: { projects?: string[]; cwd?: string; sessions?: string[] }) {
    if (m.projects) reorderProjects(m.projects);
    if (m.cwd && m.sessions) reorderSessions(m.cwd, m.sessions);
    this.broadcast({ t: "sessions-changed" });
  }

  /** Moves a chat into another project; `order` is the target project's chats afterwards, top first. */
  moveSession(id: string, to: string, order?: string[]) {
    const live = this.sessions.get(id);
    if (live?.busy) throw new Error("The chat is still working; stop it first.");
    const from = this.findCwd(id);
    if (!from) throw new Error("Unknown session");
    if (from === to) return { cwd: to };
    moveSessionFiles(from, to, id);
    // a loaded chat still points at the old folder: drop it, the next open loads it in the new project
    this.sessions.delete(id);
    if (order) reorderSessions(to, order);
    this.broadcast({ t: "session-moved", sessionId: id, cwd: to });
    this.broadcast({ t: "sessions-changed" });
    return { cwd: to };
  }

  updateProject(path: string, patch: { name?: string; pinned?: boolean }) {
    updateProject(path, patch);
    this.broadcast({ t: "sessions-changed" });
  }

  removeProject(path: string) {
    removeProject(path);
    this.broadcast({ t: "sessions-changed" });
  }

  /** Effective user-level settings plus what the settings page shows. */
  getSettings() {
    const s = loadSettings(homedir());
    const raw = existsSync(userSettingsPath()) ? readFileSync(userSettingsPath(), "utf8") : "{}";
    return {
      userName: s.userName ?? "",
      personalPreferences: s.personalPreferences ?? "",
      responseLanguage: s.responseLanguage,
      remoteDefault: s.remoteDefault,
      updateUrl: s.updateUrl ?? "",
      adminShell: s.adminShell ?? "session",
      adminTask: adminTaskInstalled(),
      toolSearch: s.toolSearch,
      autoCompactThreshold: s.autoCompactThreshold,
      idleUnloadSeconds: s.idleUnloadSeconds,
      claudeCompat: s.claudeCompat,
      claudeCompatHooks: s.claudeCompatHooks,
      engine: s.engine,
      engineInfo: (() => {
        const em = new EngineManager(s);
        return { active: em.engineName, seppiaInstalled: !!findSeppiaExe(s), seppiaProblem: em.seppiaProblem ?? "", gpu: gpuName() ?? "" };
      })(),
      profile: s.profile,
      profiles: Object.fromEntries(Object.entries(s.profiles).map(([k, v]) => [k, { description: v.description, contextLength: v.contextLength, gpu: v.gpu, temperature: v.temperature, maxOutputTokens: v.maxOutputTokens }])),
      // the rules editor shows and saves only LocalCoder's own user file, never merged Claude/project rules
      permissions: (() => {
        let own: any = {};
        try {
          own = JSON.parse(raw).permissions ?? {};
        } catch {}
        return { allow: [...new Set<string>(own.allow ?? [])], deny: [...new Set<string>(own.deny ?? [])], ask: [...new Set<string>(own.ask ?? [])], defaultMode: own.defaultMode ?? "default" };
      })(),
      disabledMcpServers: s.disabledMcpServers ?? [],
      searxngUrl: s.searxngUrl,
      embeddingModel: s.embeddingModel,
      hooks: Object.fromEntries(Object.entries(s.hooks).map(([k, v]) => [k, v.length])),
      paths: { home: LC_HOME, settings: userSettingsPath() },
      raw,
    };
  }

  setSettings(patch: Record<string, any>) {
    updateSettingsFile(userSettingsPath(), (f) => {
      for (const [k, v] of Object.entries(patch)) {
        if (k === "permissions") {
          f.permissions ??= {};
          for (const pk of ["allow", "deny", "ask", "defaultMode"]) if (v[pk] !== undefined) f.permissions[pk] = v[pk];
        } else if (k === "contextLength") {
          const prof = patch.profile ?? loadSettings(homedir()).profile;
          f.profiles ??= {};
          f.profiles[prof] = { ...(f.profiles[prof] ?? {}), contextLength: v };
        } else if (EDITABLE.includes(k)) f[k] = v;
      }
    });
    // leaving "always": take the no-prompt task away again
    if (patch.adminShell && patch.adminShell !== "always") removeAdminTask().catch(() => {});
    for (const rt of this.runtimes.values()) {
      const fresh = loadSettings(rt.opts.cwd);
      Object.assign(rt.settings, fresh);
    }
  }

  /** Switch between Seppia and LM Studio; the model moves to the other engine. */
  async setEngine(engine: string) {
    if (engine === "seppia") resetSeppiaFailure();
    this.setSettings({ engine });
    await this.reloadModel();
  }

  /** Change the context window of the current profile; reloads the model. */
  async setContextLength(tokens: number) {
    this.setSettings({ contextLength: tokens });
    await this.reloadModel();
  }

  private async reloadModel() {
    const done = new Set<Runtime>();
    for (const rt of this.runtimes.values()) {
      if (done.has(rt)) continue;
      done.add(rt);
      await rt.switchProfile(rt.settings.profile, (m) => this.status(m));
    }
    this.status("ready");
    for (const live of this.sessions.values()) {
      live.agent.opts.contextLimit = live.rt.contextLimit;
      this.broadcast({ t: "reload", ...this.snapshot(live) }, live.id);
    }
  }

  async mcpToggle(cwd: string, name: string, enabled: boolean) {
    const off = new Set(loadSettings(homedir()).disabledMcpServers ?? []);
    enabled ? off.delete(name) : off.add(name);
    this.setSettings({ disabledMcpServers: [...off] });
    for (const rt of this.runtimes.values()) if (rt.mcp.servers.has(name)) await rt.mcp.setEnabled(name, enabled);
    const rt = this.runtimes.get(cwd);
    return rt ? this.mcpState(rt) : [];
  }

  async mcpLogin(cwd: string, name: string) {
    const rt = await this.runtime(cwd);
    await rt.mcp.login(name);
    return this.mcpState(rt);
  }

  /** Add a custom MCP server to ~/.localcoder/settings.json and connect it everywhere. */
  async mcpAdd(cwd: string, name: string, config: any) {
    if (!/^[\w.-]{1,64}$/.test(name)) throw new Error("Use letters, digits, dot, dash or underscore for the name");
    if (!config?.url && !config?.command) throw new Error("Give a URL or a command");
    updateSettingsFile(userSettingsPath(), (f) => {
      f.mcpServers ??= {};
      f.mcpServers[name] = config;
    });
    for (const rt of this.runtimes.values()) {
      rt.settings.mcpServers = { ...rt.settings.mcpServers, [name]: config };
      rt.ext.mcpServers[name] = config;
      await rt.mcp.connect(name, config).catch(() => {});
    }
    const rt = this.runtimes.get(cwd);
    return rt ? this.mcpState(rt) : [];
  }

  /** Remove a server added in LocalCoder's own settings (servers from Claude config stay; turn them off instead). */
  async mcpRemove(cwd: string, name: string) {
    let removed = false;
    updateSettingsFile(userSettingsPath(), (f) => {
      if (f.mcpServers?.[name]) {
        delete f.mcpServers[name];
        removed = true;
      }
    });
    if (!removed) throw new Error("Only servers added in LocalCoder can be removed here. Turn this one off instead.");
    for (const rt of this.runtimes.values()) {
      await rt.mcp.setEnabled(name, false).catch(() => {});
      rt.mcp.servers.delete(name);
      delete rt.ext.mcpServers[name];
      delete rt.settings.mcpServers[name];
    }
    const rt = this.runtimes.get(cwd);
    return rt ? this.mcpState(rt) : [];
  }
}

export function firstText(m: any) {
  return textOf(m?.content ?? "");
}
