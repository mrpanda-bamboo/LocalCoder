import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { PermissionMode } from "./types";

export const HOME = homedir();
export const LC_HOME = process.env.LOCALCODER_HOME ?? join(HOME, ".localcoder");
export const CLAUDE_HOME = join(HOME, ".claude");

export interface Profile {
  /** Human readable description. */
  description: string;
  /** Model key as LM Studio knows it (or a path for llama.cpp). */
  model: string;
  contextLength: number;
  /** "max", "off" or a ratio 0..1 */
  gpu: string;
  /**
   * Answers the model works on at once. LM Studio's default (4) keeps room for 4 and costs about 4 GB of
   * graphics memory, which then pushes model layers into slow system RAM; 1 keeps the whole GPU for speed.
   */
  parallel?: number;
  /** Enable multi-token-prediction speculative decoding when the model supports it. */
  mtp?: boolean;
  /** Optional LM Studio engine config file (llama.cpp flags such as n-cpu-moe or KV cache type). */
  engineConfigFile?: string;
  temperature?: number;
  /** Only sample from the k most likely tokens; 20 (Qwen's recommendation) keeps out stray foreign-script tokens. */
  topK?: number;
  topP?: number;
  maxOutputTokens?: number;
}

export interface HookCommand {
  type: "command";
  command: string;
  timeout?: number;
}
export interface HookMatcher {
  matcher?: string;
  hooks: HookCommand[];
}

export interface McpServerConfig {
  type?: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface Settings {
  /**
   * "seppia": the bare-metal Qwen4 server (about 3x faster than LM Studio, see docs/benchmarks.md), LM Studio as fallback.
   * "lmstudio": LM Studio only. "openai": any OpenAI-compatible server at baseUrl.
   */
  engine: "seppia" | "lmstudio" | "llamacpp" | "openai";
  /** Seppia server options; everything is found automatically when left out. */
  seppia?: { exe?: string; modelPath?: string; port?: number; drafter?: "auto" | "dflash2" | "mtp" | "none" };
  baseUrl: string;
  apiKey?: string;
  profile: string;
  profiles: Record<string, Profile>;
  /** Seconds of inactivity after which the model is unloaded from the GPU. */
  idleUnloadSeconds: number;
  permissions: { allow: string[]; deny: string[]; ask: string[]; defaultMode: PermissionMode };
  hooks: Record<string, HookMatcher[]>;
  mcpServers: Record<string, McpServerConfig>;
  searxngUrl: string;
  /** Read skills, plugins, MCP servers and CLAUDE.md files from ~/.claude (read-only). */
  claudeCompat: boolean;
  /** Also run hooks from Claude Code settings (off: they are written for Claude Code sessions, e.g. keep-alive Stop hooks). */
  claudeCompatHooks: boolean;
  /** Defer MCP tool schemas behind ToolSearch: auto (when there are many), on, off. */
  toolSearch: "auto" | "on" | "off";
  /** Compact the conversation when this fraction of the context window is used. */
  autoCompactThreshold: number;
  embeddingModel: string;
  theme: "light" | "dark";
  /** What LocalCoder calls the user. */
  userName?: string;
  /** Language of answers: auto follows the user (English or German only), or fixed. */
  responseLanguage: "auto" | "english" | "german";
  /** MCP servers the user switched off (by name). */
  disabledMcpServers: string[];
  /** New sessions are reachable from the phone (Remote Control) by default. */
  remoteDefault: boolean;
  /** Personal preferences added to every system prompt. */
  personalPreferences?: string;
  /** Folder (web server or GitHub release) with latest.yml and the installer; empty: no update checks. */
  updateUrl: string;
  /** Windows: commands with admin: true run in one shared elevated shell (session: one UAC prompt per app start; always: a scheduled task, no prompt after the first; off: Windows asks every time). */
  adminShell: "session" | "always" | "off";
}

/** Matched against LM Studio's model list: any installed Qwen4-35B-A3B GGUF (set profiles.<name>.model to pick one). */
const MODEL_KEY = "qwen4-35b-a3b";

export const DEFAULT_SETTINGS: Settings = {
  engine: "seppia",
  baseUrl: "http://127.0.0.1:1234/v1",
  profile: "balanced",
  profiles: {
    balanced: {
      // GPU shares are tuned for a 32 GB card (docs/benchmarks.md): one slot + MTP is ~2.6x faster than LM Studio's 4 slots
      description: "128K context, the everyday default",
      model: MODEL_KEY,
      contextLength: 131072,
      gpu: "0.92",
      parallel: 1,
      mtp: true,
      temperature: 0.6,
      topP: 0.95,
      topK: 20,
      maxOutputTokens: 16384,
    },
    speed: {
      description: "64K context, the whole model on the GPU for the fastest answers",
      model: MODEL_KEY,
      contextLength: 65536,
      gpu: "max",
      parallel: 1,
      mtp: true,
      temperature: 0.6,
      topP: 0.95,
      topK: 20,
      maxOutputTokens: 12288,
    },
    quality: {
      description: "128K context, careful sampling",
      model: MODEL_KEY,
      contextLength: 131072,
      gpu: "0.92",
      parallel: 1,
      // speculative decoding only drafts ahead; the model checks every token, so answers stay the same
      mtp: true,
      temperature: 0.4,
      topP: 0.9,
      topK: 20,
      maxOutputTokens: 16384,
    },
    "huge-context": {
      // with LM Studio on 32 GB, 0.9 overflows the graphics memory and gets very slow; 0.82 keeps a margin
      description: "256K context for big repositories (slower)",
      model: MODEL_KEY,
      contextLength: 262144,
      gpu: "0.82",
      parallel: 1,
      mtp: true,
      temperature: 0.6,
      topP: 0.95,
      topK: 20,
      maxOutputTokens: 16384,
    },
  },
  idleUnloadSeconds: 1800,
  permissions: { allow: [], deny: [], ask: [], defaultMode: "default" },
  hooks: {},
  mcpServers: {},
  searxngUrl: "http://127.0.0.1:8888",
  claudeCompat: true,
  claudeCompatHooks: false,
  toolSearch: "auto",
  autoCompactThreshold: 0.8,
  embeddingModel: "text-embedding-nomic-embed-text-v1.5",
  theme: "dark",
  responseLanguage: "auto",
  disabledMcpServers: [],
  remoteDefault: false,
  // releases of the public repository
  updateUrl: "https://github.com/mrpanda-bamboo/LocalCoder/releases/latest/download/",
  adminShell: "session",
};

export function ensureDir(p: string) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
  return p;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** undefined: no file. null: a file that cannot be read as JSON (even after a few tries). */
export function tryReadJson<T>(path: string): T | undefined | null {
  for (let i = 0; i < 5; i++) {
    if (!existsSync(path)) return undefined;
    try {
      const txt = readFileSync(path, "utf8");
      if (txt.trim()) return JSON.parse(txt) as T;
    } catch {}
    // another LocalCoder process (app, CLI, phone server) may be replacing it right now
    sleepSync(25);
  }
  return null;
}

export function readJson<T>(path: string): T | undefined {
  return tryReadJson<T>(path) ?? undefined;
}

/**
 * Write atomically (temporary file, then rename): a reader in another process never sees a half-written or empty
 * file. Non-atomic writes once let a read-modify-write in a second process save an empty project list.
 */
export function writeJson(path: string, data: unknown) {
  ensureDir(dirname(path));
  const text = JSON.stringify(data, null, 2) + "\n";
  const tmp = `${path}.${process.pid}-${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, text, "utf8");
  for (let i = 0; i < 20; i++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (e: any) {
      // Windows refuses while another process has the file open for a moment
      if (!["EPERM", "EBUSY", "EACCES"].includes(e?.code)) break;
      sleepSync(15);
    }
  }
  writeFileSync(path, text, "utf8");
  try {
    rmSync(tmp, { force: true });
  } catch {}
}

export const userSettingsPath = () => join(LC_HOME, "settings.json");
export const projectSettingsPath = (cwd: string) => join(cwd, ".localcoder", "settings.json");
export const localSettingsPath = (cwd: string) => join(cwd, ".localcoder", "settings.local.json");

function mergeSettings(base: Settings, over: Partial<Settings> | undefined): Settings {
  if (!over) return base;
  const out: Settings = { ...base, ...over } as Settings;
  // per-profile merge, so a file can override a single field such as contextLength
  out.profiles = { ...base.profiles };
  for (const [k, v] of Object.entries(over.profiles ?? {})) out.profiles[k] = { ...(base.profiles[k] ?? {}), ...v } as Profile;
  out.permissions = {
    allow: [...new Set([...base.permissions.allow, ...(over.permissions?.allow ?? [])])],
    deny: [...new Set([...base.permissions.deny, ...(over.permissions?.deny ?? [])])],
    ask: [...new Set([...base.permissions.ask, ...(over.permissions?.ask ?? [])])],
    defaultMode: over.permissions?.defaultMode ?? base.permissions.defaultMode,
  };
  out.hooks = { ...base.hooks };
  for (const [ev, list] of Object.entries(over.hooks ?? {})) out.hooks[ev] = [...(out.hooks[ev] ?? []), ...list];
  out.mcpServers = { ...base.mcpServers, ...(over.mcpServers ?? {}) };
  return out;
}

/** Claude Code settings we honour read-only: permissions and hooks. */
function claudeSettings(cwd: string, includeHooks: boolean): Partial<Settings>[] {
  const files = [join(CLAUDE_HOME, "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")];
  const out: Partial<Settings>[] = [];
  for (const f of files) {
    const s = readJson<any>(f);
    if (!s) continue;
    out.push({
      permissions: { allow: s.permissions?.allow ?? [], deny: s.permissions?.deny ?? [], ask: s.permissions?.ask ?? [], defaultMode: undefined as any },
      hooks: includeHooks ? (s.hooks ?? {}) : {},
    });
  }
  return out;
}

export function loadSettings(cwd: string): Settings {
  ensureDir(LC_HOME);
  if (!existsSync(userSettingsPath())) {
    writeJson(userSettingsPath(), { profile: DEFAULT_SETTINGS.profile, permissions: { allow: [], deny: [] } });
  }
  let s = mergeSettings(structuredClone(DEFAULT_SETTINGS), readJson<Partial<Settings>>(userSettingsPath()));
  if (s.claudeCompat) for (const c of claudeSettings(cwd, s.claudeCompatHooks)) s = mergeSettings(s, c);
  // in the home folder the "project" file is ~/.localcoder/settings.json, the user file (or, with LOCALCODER_HOME
  // set elsewhere, another profile's): never read it as project settings
  const inHome = resolve(cwd) === resolve(HOME) || resolve(projectSettingsPath(cwd)) === resolve(userSettingsPath());
  if (!inHome) s = mergeSettings(s, readJson<Partial<Settings>>(projectSettingsPath(cwd)));
  s = mergeSettings(s, readJson<Partial<Settings>>(localSettingsPath(cwd)));
  if (!s.permissions.defaultMode) s.permissions.defaultMode = "default";
  return s;
}

/** Persist a change into one settings file (user or project-local). */
export function updateSettingsFile(path: string, fn: (s: any) => void) {
  const cur = tryReadJson<any>(path);
  // never replace a file we could not read with an almost empty one: the user's settings would be gone
  if (cur === null) throw new Error(`Could not read ${path}; nothing was changed`);
  const s = cur ?? {};
  fn(s);
  writeJson(path, s);
}

export function projectSlug(cwd: string) {
  return cwd.replace(/[:\\/.]+/g, "-").replace(/^-+/, "");
}

export const projectDataDir = (cwd: string) => ensureDir(join(LC_HOME, "projects", projectSlug(cwd)));
