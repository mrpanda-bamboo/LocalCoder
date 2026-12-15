import { existsSync, mkdirSync, openSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LC_HOME, readJson, writeJson, type Profile, type Settings } from "./config";
import { modelActivity } from "./provider";

/** The API name the model is loaded under, so profiles can be swapped without changing requests. */
export const MODEL_ID = "localcoder";

export interface EngineStatus {
  serverUp: boolean;
  loaded: boolean;
  profile?: string;
  contextLength?: number;
  detail?: string;
}

async function run(cmd: string[], timeoutMs = 600_000): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  return { code, out: (out + "\n" + err).replace(/\x1b\[[0-9;]*m/g, "").trim() };
}

const statePath = () => join(LC_HOME, "engine-state.json");

/** Controls the local inference engine (LM Studio by default). */
let engineLock: Promise<void> = Promise.resolve();

/** What decides how a model is placed when loaded; a change means it must be loaded again. */
const loadSignature = (p: Profile) => JSON.stringify([p.model, p.gpu, p.parallel ?? 0, !!p.mtp, p.engineConfigFile ?? ""]);

// ---- Seppia: bare-metal C++/CUDA server made for Qwen4-35B-A3B (github.com/sfumato-ai/seppia) ----
// About 3x faster than LM Studio with the same GGUF file (numbers in docs/benchmarks.md). Seppia keeps the model's 11 GB
// per-layer n-gram table in system RAM, so every compute layer fits on the GPU (LM Studio puts the table on the
// GPU and pushes layers to the CPU instead).
const SEPPIA_HOME = () => join(LC_HOME, "seppia");
const seppiaStatePath = () => join(SEPPIA_HOME(), "state.json");
/** Set when Seppia failed to start in this process: LM Studio takes over until the app restarts. */
let seppiaBroken: string | undefined;
let watchdog: ReturnType<typeof setInterval> | undefined;
/** The Seppia server this process started. The desktop app ends it with its process tree; the CLI stops it on exit. */
let startedPid: number | undefined;
const modelPathCache = new Map<string, string>();

const versionKey = (v: string) => v.replace(/^v/, "").split(".").map((x) => x.padStart(5, "0")).join(".");

let gpuCache: string | null | undefined;
/** The graphics card's name from nvidia-smi (e.g. "NVIDIA GeForce RTX 4090"), null without an NVIDIA GPU. */
export function gpuName(): string | null {
  if (gpuCache !== undefined) return gpuCache;
  try {
    const r = Bun.spawnSync(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], { stdout: "pipe", stderr: "ignore" });
    gpuCache = r.exitCode === 0 ? r.stdout.toString().split("\n")[0].trim() || null : null;
  } catch {
    gpuCache = null;
  }
  return gpuCache;
}

/** Try Seppia again (after the user picked it again in Settings). */
export function resetSeppiaFailure() {
  seppiaBroken = undefined;
}

export function findSeppiaExe(s: Settings): string | undefined {
  if (s.seppia?.exe) return existsSync(s.seppia.exe) ? s.seppia.exe : undefined;
  const home = SEPPIA_HOME();
  if (!existsSync(home)) return;
  const exeName = process.platform === "win32" ? "seppia.exe" : "seppia";
  for (const v of readdirSync(home).filter((d) => /^v\d/.test(d)).sort((a, b) => versionKey(b).localeCompare(versionKey(a)))) {
    const exe = join(home, v, "bin", exeName);
    if (existsSync(exe)) return exe;
  }
}

/** LM Studio's model folder, where the GGUF files live. */
function lmStudioModelsDir() {
  const s = readJson<{ downloadsFolder?: string }>(join(homedir(), ".lmstudio", "settings.json"));
  return s?.downloadsFolder || join(homedir(), ".lmstudio", "models");
}

/** The context Seppia serves, 0 if it does not say, undefined when it is not running. */
async function seppiaContext(port: number): Promise<number | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return;
    const j: any = await r.json();
    return j.data?.[0]?.max_model_len ?? 0;
  } catch {}
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class EngineManager {
  constructor(private settings: Settings) {}

  /** Seppia is the engine right now (chosen, installed, and it has not failed in this process). */
  get usingSeppia() {
    return this.settings.engine === "seppia" && !seppiaBroken;
  }

  /** LM Studio is managed by us (on its own, or as Seppia's fallback). */
  private get lmsManaged() {
    return this.settings.engine === "lmstudio" || this.settings.engine === "seppia";
  }

  get seppiaPort() {
    return this.settings.seppia?.port ?? 8003;
  }

  /** Where chat requests go. */
  get baseUrl() {
    return this.usingSeppia ? `http://127.0.0.1:${this.seppiaPort}/v1` : this.settings.baseUrl;
  }

  get engineName() {
    return this.usingSeppia ? "Seppia" : this.settings.engine === "openai" ? "OpenAI-compatible server" : "LM Studio";
  }

  /** Why Seppia is not used although it was chosen. */
  get seppiaProblem() {
    return seppiaBroken;
  }

  /** The GGUF file of a profile's model, from LM Studio's model list (Seppia reads the same files). */
  async resolveModelPath(model: string): Promise<string | undefined> {
    // asked once per model: `lms ls` takes about 0.25 s, and this runs before every message
    const cached = modelPathCache.get(model);
    if (cached && existsSync(cached)) return cached;
    const found = await this.findModelPath(model);
    if (found) modelPathCache.set(model, found);
    return found;
  }

  private async findModelPath(model: string): Promise<string | undefined> {
    const r = await run(["lms", "ls", "--json"], 30_000);
    try {
      const list: any[] = JSON.parse(r.out.slice(r.out.indexOf("[")));
      const want = model.toLowerCase();
      const hit =
        list.find((m) => (m.modelKey ?? "").toLowerCase() === want) ??
        list.find((m) => (m.path ?? "").toLowerCase().includes(want)) ??
        list.find((m) => (m.modelKey ?? "").toLowerCase().includes(want.split("/").pop()!.replace(/-gguf$/, "")));
      if (!hit?.path) return;
      const p = join(lmStudioModelsDir(), hit.path);
      if (existsSync(p) && p.toLowerCase().endsWith(".gguf")) return p;
      // a folder: the first GGUF shard that is not the vision projector
      if (existsSync(p)) {
        const f = readdirSync(p).filter((x) => x.toLowerCase().endsWith(".gguf") && !/mmproj/i.test(x)).sort()[0];
        if (f) return join(p, f);
      }
    } catch {}
  }

  private async ensureSeppia(profileName: string, profile: Profile, onStatus?: (msg: string) => void, force = false): Promise<EngineStatus> {
    const s = this.settings;
    const exe = findSeppiaExe(s);
    if (!exe) throw new Error("Seppia is not installed (run: lc setup seppia)");
    const model = s.seppia?.modelPath ?? (await this.resolveModelPath(profile.model));
    if (!model || !existsSync(model)) throw new Error(`model file for ${profile.model} not found`);
    const drafterDir = join(SEPPIA_HOME(), "drafters", "dflash2");
    const pick = s.seppia?.drafter ?? "auto";
    const drafter = pick !== "auto" ? pick : existsSync(join(drafterDir, "model.safetensors")) ? "dflash2" : "mtp";
    const port = this.seppiaPort;
    const args = [exe, "serve", model, "--drafter", drafter, ...(drafter === "dflash2" ? ["--drafter-path", drafterDir] : [])];
    args.push("--ctx", String(profile.contextLength), "--host", "127.0.0.1", "--port", String(port));
    // defaults for requests that leave sampling out (helper calls): Qwen's recommended values, not Seppia's 1.0
    args.push("--temperature", String(profile.temperature ?? 0.6), "--top-p", String(profile.topP ?? 0.95), "--top-k", String(profile.topK ?? 20));
    const sig = JSON.stringify(args);
    const st = readJson<{ sig?: string; pid?: number; profile?: string }>(seppiaStatePath());
    if (!force && st?.sig === sig && (await seppiaContext(port)) !== undefined) {
      if (st.profile !== profileName) writeJson(seppiaStatePath(), { ...st, profile: profileName });
      this.startWatchdog();
      return { serverUp: true, loaded: true, profile: profileName, contextLength: profile.contextLength, detail: "Seppia" };
    }
    await this.stopSeppia();
    // a Seppia server started by hand: use it as it is
    const foreign = await seppiaContext(port);
    if (foreign !== undefined) {
      this.startWatchdog();
      return { serverUp: true, loaded: true, profile: profileName, contextLength: foreign || profile.contextLength, detail: "Seppia" };
    }
    onStatus?.(`Starting Seppia (${Math.round(profile.contextLength / 1024)}K context, ${drafter === "none" ? "no drafter" : drafter})…`);
    // the GPU holds one copy of the model: free LM Studio's
    if (await this.serverUp()) await run(["lms", "unload", MODEL_ID], 60_000);
    mkdirSync(SEPPIA_HOME(), { recursive: true });
    const log = join(SEPPIA_HOME(), "server.log");
    const fd = openSync(log, "w");
    const proc = Bun.spawn(args, { stdout: fd, stderr: fd, stdin: "ignore", windowsHide: true } as any);
    proc.unref();
    startedPid = proc.pid;
    writeJson(seppiaStatePath(), { sig, pid: proc.pid, profile: profileName, contextLength: profile.contextLength, at: new Date().toISOString() });
    for (let i = 0; i < 360; i++) {
      if ((await seppiaContext(port)) !== undefined) {
        modelActivity.last = Date.now();
        this.startWatchdog();
        return { serverUp: true, loaded: true, profile: profileName, contextLength: profile.contextLength, detail: "Seppia" };
      }
      if (proc.exitCode !== null) break;
      await Bun.sleep(500);
    }
    const tail = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).slice(-4).join(" | ").slice(-400) : "";
    proc.kill();
    writeJson(seppiaStatePath(), {});
    throw new Error(`Seppia did not start: ${tail || "no output"}`);
  }

  /** Stop Seppia if this process started it (a CLI run should not leave 28 GB of graphics memory taken). */
  async stopOwnSeppia() {
    if (startedPid && readJson<{ pid?: number }>(seppiaStatePath())?.pid === startedPid) await this.stopSeppia();
  }

  /** Stops the Seppia server LocalCoder started (it holds about 28 GB of graphics memory). */
  async stopSeppia() {
    const st = readJson<{ pid?: number }>(seppiaStatePath());
    if (!st?.pid || !pidAlive(st.pid)) return;
    if (process.platform === "win32") await run(["taskkill", "/PID", String(st.pid), "/T", "/F"], 15_000);
    else process.kill(st.pid);
    for (let i = 0; i < 40 && (await seppiaContext(this.seppiaPort)) !== undefined; i++) await Bun.sleep(250);
    writeJson(seppiaStatePath(), {});
  }

  /** Stop after the idle time, like LM Studio's TTL: free the GPU when LocalCoder is not used. */
  private startWatchdog() {
    if (watchdog || !(this.settings.idleUnloadSeconds > 0)) return;
    const idleMs = this.settings.idleUnloadSeconds * 1000;
    watchdog = setInterval(() => {
      if (modelActivity.inFlight > 0 || Date.now() - modelActivity.last < idleMs) return;
      clearInterval(watchdog);
      watchdog = undefined;
      void this.stopSeppia();
    }, 30_000);
    (watchdog as any).unref?.();
  }

  get serverRoot() {
    return this.settings.baseUrl.replace(/\/v1\/?$/, "");
  }

  async serverUp(): Promise<boolean> {
    try {
      const r = await fetch(`${this.settings.baseUrl}/models`, { signal: AbortSignal.timeout(2500) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async loadedModels(): Promise<{ id: string; state: string; max_context_length?: number; loaded_context_length?: number }[]> {
    try {
      const r = await fetch(`${this.serverRoot}/api/v0/models`, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) return [];
      const j: any = await r.json();
      return (j.data ?? []).filter((m: any) => m.state === "loaded");
    } catch {
      return [];
    }
  }

  async status(): Promise<EngineStatus> {
    if (this.usingSeppia) {
      const ctx = await seppiaContext(this.seppiaPort);
      const st = readJson<{ profile?: string }>(seppiaStatePath());
      return { serverUp: true, loaded: ctx !== undefined, profile: ctx !== undefined ? st?.profile : undefined, contextLength: ctx || undefined, detail: "Seppia" };
    }
    const up = await this.serverUp();
    if (!up) return { serverUp: false, loaded: false };
    const loaded = await this.loadedModels();
    const mine = loaded.find((m) => m.id === MODEL_ID);
    const st = readJson<{ profile: string; contextLength: number }>(statePath());
    return {
      serverUp: true,
      loaded: !!mine,
      profile: mine ? st?.profile : undefined,
      contextLength: mine ? (mine.loaded_context_length ?? st?.contextLength) : undefined,
    };
  }

  async ensureServer(): Promise<void> {
    if (await this.serverUp()) return;
    if (!this.lmsManaged) throw new Error(`Model server not reachable at ${this.settings.baseUrl}`);
    const r = await run(["lms", "server", "start"], 60_000);
    for (let i = 0; i < 30; i++) {
      if (await this.serverUp()) return;
      await Bun.sleep(500);
    }
    throw new Error(`Could not start LM Studio server: ${r.out}`);
  }

  /** Resolve the LM Studio model key for a profile's model (repo name or key). */
  async resolveModelKey(model: string): Promise<string> {
    const r = await run(["lms", "ls", "--json"], 30_000);
    try {
      const list: any[] = JSON.parse(r.out.slice(r.out.indexOf("[")));
      const want = model.toLowerCase();
      const hit =
        list.find((m) => (m.modelKey ?? "").toLowerCase() === want) ??
        list.find((m) => (m.path ?? "").toLowerCase().includes(want)) ??
        list.find((m) => (m.modelKey ?? "").toLowerCase().includes(want.split("/").pop()!.replace(/-gguf$/, "")));
      if (hit) return hit.modelKey ?? hit.path;
    } catch {}
    return model;
  }

  /** Load the model for `profileName` unless it is already loaded with that profile. */
  async ensureLoaded(profileName: string, onStatus?: (msg: string) => void, force = false): Promise<EngineStatus> {
    // one load at a time across all runtimes: several chats share the one GPU model
    const prev = engineLock;
    let release!: () => void;
    engineLock = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await this.ensureLoadedNow(profileName, onStatus, force);
    } finally {
      release();
    }
  }

  private async ensureLoadedNow(profileName: string, onStatus?: (msg: string) => void, force = false): Promise<EngineStatus> {
    if (!this.lmsManaged) {
      return { serverUp: await this.serverUp(), loaded: true, profile: profileName };
    }
    const profile: Profile | undefined = this.settings.profiles[profileName];
    if (!profile) throw new Error(`Unknown profile "${profileName}"`);
    if (this.usingSeppia) {
      try {
        return await this.ensureSeppia(profileName, profile, onStatus, force);
      } catch (e: any) {
        // never leave the user without a model: LM Studio takes over
        seppiaBroken = e?.message ?? String(e);
        onStatus?.(`Seppia unavailable (${seppiaBroken}); using LM Studio…`);
      }
    }
    // LM Studio needs the graphics memory a Seppia server may still hold
    await this.stopSeppia();
    await this.ensureServer();
    const st = await this.status();
    const sameContext = !st.contextLength || st.contextLength === profile.contextLength;
    // a model loaded with older placement settings (GPU share, slots, MTP) is loaded again with the current ones
    const sig = loadSignature(profile);
    const sameSetup = readJson<{ sig?: string }>(statePath())?.sig === sig;
    if (st.loaded && st.profile === profileName && sameContext && sameSetup && !force) return st;
    if (st.loaded) {
      onStatus?.("Unloading previous model…");
      await run(["lms", "unload", MODEL_ID], 60_000);
    }
    onStatus?.(`Loading ${profileName} profile (${Math.round(profile.contextLength / 1024)}K context)…`);
    const key = await this.resolveModelKey(profile.model);
    const args = ["lms", "load", key, "-y", "--identifier", MODEL_ID, "-c", String(profile.contextLength), "--gpu", profile.gpu];
    if (this.settings.idleUnloadSeconds > 0) args.push("--ttl", String(this.settings.idleUnloadSeconds));
    if (profile.parallel) args.push("--parallel", String(profile.parallel));
    if (profile.mtp) args.push("--speculative-draft-mtp");
    if (profile.engineConfigFile) args.push("--engine-config-file", profile.engineConfigFile);
    let r = await run(args);
    if (r.code !== 0 && profile.mtp) {
      // model may not support MTP drafting
      r = await run(args.filter((a) => a !== "--speculative-draft-mtp"));
    }
    if (r.code !== 0) throw new Error(`Model load failed: ${r.out.slice(-800)}`);
    writeJson(statePath(), { profile: profileName, contextLength: profile.contextLength, sig, at: new Date().toISOString() });
    return this.status();
  }

  async unload(): Promise<void> {
    await this.stopSeppia();
    await run(["lms", "unload", MODEL_ID], 60_000);
  }

  /** Load the embedding model (small, ~0.3 GB) for the codebase index; it unloads after 30 minutes idle. */
  async ensureEmbeddingModel(): Promise<string> {
    const model = this.settings.embeddingModel;
    if (!(await this.serverUp())) await this.ensureServer();
    if ((await this.loadedModels()).some((m) => m.id === model)) return model;
    const r = await run(["lms", "load", model, "-y", "--identifier", model, "--ttl", "1800", "--gpu", "max"], 180_000);
    if (r.code !== 0) throw new Error(`Could not load embedding model ${model}: ${r.out.slice(-300)}`);
    return model;
  }
}
