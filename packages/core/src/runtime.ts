import { Agent, type AgentUI } from "./agent";
import { loadSettings, type Settings } from "./config";
import { EngineManager, MODEL_ID } from "./engine";
import { loadExtensions, type Extensions } from "./extensions";
import { runHooks } from "./hooks";
import { McpManager } from "./mcp";
import { OpenAICompatProvider } from "./provider";
import { SessionStore } from "./session";

export interface RuntimeOptions {
  cwd: string;
  /** Resume this session id, or "latest". */
  resume?: string;
  /** Skip loading the model (for tests against a running server). */
  skipEngine?: boolean;
  /** Load the model on the first turn (ensureEngine) instead of in init(). */
  lazyEngine?: boolean;
  /** Skip connecting MCP servers. */
  skipMcp?: boolean;
  /** Wait (up to 20s) for MCP servers to connect before the first prompt. */
  waitForMcp?: boolean;
  profile?: string;
  onStatus?: (msg: string) => void;
}

/** Everything a front-end (CLI, desktop app, phone remote) needs: settings, engine, extensions, MCP and the agent. */
export class Runtime {
  settings: Settings;
  engine: EngineManager;
  provider: OpenAICompatProvider;
  ext: Extensions;
  mcp: McpManager;
  session!: SessionStore;
  agent!: Agent;
  contextLimit = 131072;

  constructor(public opts: RuntimeOptions) {
    this.settings = loadSettings(opts.cwd);
    if (opts.profile) this.settings.profile = opts.profile;
    this.engine = new EngineManager(this.settings);
    this.provider = new OpenAICompatProvider(this.engine.baseUrl, this.settings.apiKey);
    this.ext = loadExtensions(opts.cwd, this.settings);
    // plugin hooks join the configured hooks
    for (const [ev, list] of Object.entries(this.ext.hooks)) this.settings.hooks[ev] = [...(this.settings.hooks[ev] ?? []), ...list];
    this.mcp = new McpManager();
  }

  get profile() {
    return this.settings.profiles[this.settings.profile];
  }

  get modelName() {
    return this.settings.engine === "lmstudio" || this.settings.engine === "seppia" ? MODEL_ID : this.profile.model;
  }

  private initialized?: Promise<void>;

  /** Load the model and connect MCP servers (once). */
  init(): Promise<void> {
    this.initialized ??= (async () => {
      const status = this.opts.onStatus;
      if (!this.opts.skipEngine && !this.opts.lazyEngine) {
        status?.("Starting model engine…");
        const st = await this.engine.ensureLoaded(this.settings.profile, status);
        this.contextLimit = st.contextLength ?? this.profile.contextLength;
        this.provider.baseUrl = this.engine.baseUrl;
      } else this.contextLimit = this.profile.contextLength;
      if (!this.opts.skipMcp && Object.keys(this.ext.mcpServers).length) {
        status?.(`Connecting ${Object.keys(this.ext.mcpServers).length} MCP server(s)…`);
        const off = new Set(this.settings.disabledMcpServers ?? []);
        const configs = Object.fromEntries(Object.entries(this.ext.mcpServers).map(([n, c]) => [n, off.has(n) ? { ...c, disabled: true } : c]));
        const connecting = this.mcp.connectAll(configs);
        // interactive front-ends don't block startup on slow servers; print mode needs the tools from step one
        if (this.opts.waitForMcp) await Promise.race([connecting, Bun.sleep(20_000)]);
      }
    })();
    return this.initialized;
  }

  /** Make sure the model is loaded with the current profile (lazy front-ends call this before each turn). */
  async ensureEngine(onStatus?: (m: string) => void) {
    if (this.opts.skipEngine) return;
    const st = await this.engine.ensureLoaded(this.settings.profile, onStatus ?? this.opts.onStatus);
    this.contextLimit = st.contextLength ?? this.profile.contextLength;
    // Seppia, or LM Studio when Seppia could not start
    this.provider.baseUrl = this.engine.baseUrl;
    if (this.agent) this.agent.opts.contextLimit = this.contextLimit;
  }

  async start(ui: AgentUI): Promise<Agent> {
    await this.init();
    let sessionId: string | undefined;
    if (this.opts.resume === "latest") sessionId = SessionStore.latest(this.opts.cwd)?.id;
    else if (this.opts.resume) sessionId = this.opts.resume;
    this.session = new SessionStore(this.opts.cwd, sessionId);
    this.agent = this.makeAgent(ui);
    const ss = await runHooks(this.settings, "SessionStart", { cwd: this.opts.cwd, session_id: this.session.id, source: sessionId ? "resume" : "startup" });
    if (ss.context) this.agent.messages.push({ role: "user", content: `<system-reminder>${ss.context}</system-reminder>` });
    return this.agent;
  }

  makeAgent(ui: AgentUI, session = this.session) {
    return new Agent({
      cwd: this.opts.cwd,
      settings: this.settings,
      provider: this.provider,
      model: this.modelName,
      modelLabel: `Qwen4-35B-A3B (${this.settings.profile} profile)`,
      contextLimit: this.contextLimit,
      ext: this.ext,
      mcp: this.mcp,
      ui,
      session,
    });
  }

  /** Start a fresh session (/clear). */
  newSession(ui: AgentUI) {
    this.session = new SessionStore(this.opts.cwd);
    const mode = this.agent?.mode;
    this.agent = this.makeAgent(ui);
    if (mode) this.agent.mode = mode;
    return this.agent;
  }

  resumeSession(id: string, ui: AgentUI) {
    this.session = new SessionStore(this.opts.cwd, id);
    this.agent = this.makeAgent(ui);
    return this.agent;
  }

  async switchProfile(name: string, onStatus?: (m: string) => void) {
    if (!this.settings.profiles[name]) throw new Error(`Unknown profile ${name}. Known: ${Object.keys(this.settings.profiles).join(", ")}`);
    this.settings.profile = name;
    const st = await this.engine.ensureLoaded(name, onStatus);
    this.contextLimit = st.contextLength ?? this.profile.contextLength;
    this.provider.baseUrl = this.engine.baseUrl;
    if (this.agent) {
      this.agent.opts.contextLimit = this.contextLimit;
      this.agent.opts.modelLabel = `Qwen4-35B-A3B (${name} profile)`;
    }
  }

  async shutdown() {
    await runHooks(this.settings, "SessionEnd", { cwd: this.opts.cwd, session_id: this.session?.id });
    for (const sh of this.agent?.shells.values() ?? []) sh.kill();
    await this.mcp.closeAll();
    await this.engine.stopOwnSeppia();
  }
}
