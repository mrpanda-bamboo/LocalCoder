// Local helper services LocalCoder installs and starts on demand: SearXNG (web search) and faster-whisper (voice dictation).
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, LC_HOME } from "./config";

type Log = (msg: string) => void;

async function run(cmd: string[], log: Log, opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<void> {
  log(`$ ${cmd.join(" ")}`);
  const p = Bun.spawn(cmd, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "pipe" });
  const out = (async () => {
    for await (const chunk of p.stdout as any) process.env.LC_SETUP_VERBOSE && log(new TextDecoder().decode(chunk).trimEnd());
  })();
  const err = await new Response(p.stderr).text();
  await out;
  const code = await p.exited;
  if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}: ${err.trim().split("\n").slice(-8).join("\n")}`);
}

async function reachable(url: string, ms = 1500): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return r.status < 500;
  } catch {
    return false;
  }
}

function venvPython(dir: string) {
  return process.platform === "win32" ? join(dir, ".venv", "Scripts", "python.exe") : join(dir, ".venv", "bin", "python");
}

/** Start a detached background process with its output in a log file; it outlives the current LocalCoder process. */
function spawnDetached(cmd: string[], cwd: string, logFile: string, env: Record<string, string> = {}) {
  const fd = openSync(logFile, "a");
  const p = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", fd, fd], windowsHide: true, detached: true } as any);
  closeSync(fd);
  p.unref();
  return p.pid;
}

async function waitFor(url: string, seconds: number) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await reachable(url)) return true;
    await Bun.sleep(500);
  }
  return false;
}

// ---------------------------------------------------------------- SearXNG

export const SEARXNG_DIR = join(LC_HOME, "searxng");

/**
 * SearXNG ships most good web engines turned off, and DuckDuckGo and Qwant refuse its requests from a home
 * connection (HTTP 403, then a suspension). Turn on the engines that answer (tested: Brave, Google, Bing) and off the ones that only add errors. Older installs get the block replaced.
 */
const ENGINE_MARK = "# LocalCoder engine choices";
const ENGINE_VERSION = `${ENGINE_MARK} v3`;
export const ENGINE_OVERRIDES = [
  ENGINE_VERSION,
  "engines:",
  ...["brave", "google", "bing"].flatMap((n) => [`  - name: ${n}`, "    disabled: false"]),
  // DuckDuckGo and Qwant answer 403; Startpage and Mojeek work alone but block (CAPTCHA, 403) next to the others
  ...["duckduckgo", "qwant"].flatMap((n) => [`  - name: ${n}`, "    disabled: true"]),
  "",
].join("\n");

export function tuneEngines(settingsPath: string) {
  if (!existsSync(settingsPath)) return;
  let text = readFileSync(settingsPath, "utf8");
  if (text.includes(ENGINE_VERSION)) return;
  const at = text.indexOf(ENGINE_MARK);
  if (at >= 0) text = text.slice(0, at); // our older block, always last in the file
  else if (/^engines:/m.test(text)) return; // the user's own engine list: leave it
  writeFileSync(settingsPath, text.replace(/\n*$/, "\n") + ENGINE_OVERRIDES);
}

export class SearxngService {
  constructor(private url = "http://127.0.0.1:8888") {}

  get port() {
    return Number(new URL(this.url).port || 80);
  }
  get installed() {
    return existsSync(venvPython(SEARXNG_DIR)) && existsSync(join(SEARXNG_DIR, "src", "searx", "webapp.py"));
  }

  async install(log: Log = console.log) {
    ensureDir(SEARXNG_DIR);
    const src = join(SEARXNG_DIR, "src");
    if (!existsSync(join(src, "searx"))) {
      // the repo has server templates with ":" in their names, which Windows cannot check out: skip them
      if (existsSync(src)) rmSync(src, { recursive: true, force: true });
      await run(["git", "clone", "--depth", "1", "--no-checkout", "https://github.com/searxng/searxng.git", src], log);
      await run(["git", "-C", src, "sparse-checkout", "set", "--no-cone", "/*", "!/utils/templates/"], log);
      await run(["git", "-C", src, "-c", "core.protectNTFS=false", "checkout"], log);
    } else await run(["git", "-C", src, "pull", "--ff-only"], log).catch((e) => log(`(update skipped: ${e.message})`));
    if (!existsSync(venvPython(SEARXNG_DIR))) await run(["uv", "venv", "--python", "3.12", join(SEARXNG_DIR, ".venv")], log);
    await run(["uv", "pip", "install", "--python", venvPython(SEARXNG_DIR), "-r", join(src, "requirements.txt")], log);
    // SearXNG imports the POSIX-only "pwd" module for its (unused here) Valkey socket check: give Windows a stub
    if (process.platform === "win32")
      writeFileSync(
        join(SEARXNG_DIR, ".venv", "Lib", "site-packages", "pwd.py"),
        "import collections, getpass\n_pw = collections.namedtuple(\"struct_passwd\", \"pw_name pw_passwd pw_uid pw_gid pw_gecos pw_dir pw_shell\")\n" +
          "def getpwuid(uid):\n    return _pw(getpass.getuser(), \"x\", uid, 0, \"\", \"\", \"\")\n",
      );
    const settings = join(SEARXNG_DIR, "settings.yml");
    if (!existsSync(settings)) {
      const secret = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
      writeFileSync(
        settings,
        [
          "use_default_settings: true",
          "general:",
          "  instance_name: LocalCoder search",
          "server:",
          `  port: ${this.port}`,
          '  bind_address: "127.0.0.1"',
          `  secret_key: "${secret}"`,
          "  limiter: false",
          "  image_proxy: false",
          "search:",
          "  safe_search: 0",
          "  formats: [html, json]",
          "valkey:",
          "  url: false",
          "",
        ].join("\n"),
      );
    }
    tuneEngines(settings);
    log("SearXNG installed.");
  }

  async running() {
    return reachable(`${this.url}/healthz`);
  }

  /** Make sure SearXNG answers; starts it when installed. Returns false if it is not installed or fails to start. */
  async ensureRunning(): Promise<boolean> {
    if (await this.running()) return true;
    if (!this.installed) return false;
    tuneEngines(join(SEARXNG_DIR, "settings.yml"));
    const pid = spawnDetached([venvPython(SEARXNG_DIR), "-m", "searx.webapp"], join(SEARXNG_DIR, "src"), join(SEARXNG_DIR, "searxng.log"), {
      SEARXNG_SETTINGS_PATH: join(SEARXNG_DIR, "settings.yml"),
      PYTHONPATH: join(SEARXNG_DIR, "src"),
      PYTHONUTF8: "1",
    });
    writeFileSync(join(SEARXNG_DIR, "pid"), String(pid));
    return waitFor(`${this.url}/healthz`, 40);
  }

  stop() {
    try {
      const pid = Number(readFileSync(join(SEARXNG_DIR, "pid"), "utf8"));
      if (pid) process.kill(pid);
    } catch {}
  }
}

// ---------------------------------------------------------------- Voice (faster-whisper)

export const VOICE_DIR = join(LC_HOME, "voice");
export const VOICE_PORT = 8889;

const WHISPER_VERSION = 3;
const WHISPER_SERVER = String.raw`
# LocalCoder dictation server: faster-whisper behind a tiny HTTP endpoint (POST audio bytes to /transcribe).
import glob, json, os, sys, tempfile, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# CUDA libraries from the nvidia-* wheels
for d in glob.glob(os.path.join(sys.prefix, "Lib", "site-packages", "nvidia", "*", "bin")):
    os.add_dll_directory(d)
    os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]

import av
# faster-whisper passes metadata_errors=, which newer PyAV releases removed
_av_open = av.open
def _open_compat(*args, **kwargs):
    kwargs.pop("metadata_errors", None)
    return _av_open(*args, **kwargs)
av.open = _open_compat

from faster_whisper import WhisperModel, decode_audio
import numpy as np

VERSION = 3
PORT = int(os.environ.get("LC_VOICE_PORT", "8889"))
MODEL = os.environ.get("LC_WHISPER_MODEL", "large-v3-turbo")

def load():
    if os.environ.get("LC_WHISPER_DEVICE", "auto") != "cpu":
        try:
            m = WhisperModel(MODEL, device="cuda", compute_type="float16")
            list(m.transcribe(os.path.join(os.path.dirname(__file__), "silence.wav"))[0])
            return m, "cuda"
        except Exception as e:
            print("CUDA unavailable, using CPU:", e, flush=True)
    return WhisperModel(os.environ.get("LC_WHISPER_CPU_MODEL", "small"), device="cpu", compute_type="int8"), "cpu"

model, device = load()
print(f"whisper ready on {device}", flush=True)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.reply(200, {"ok": True, "version": VERSION, "device": device, "model": MODEL if device == "cuda" else "cpu"})

    def do_POST(self):
        # X-PCM: f32 -> raw float32 mono samples at X-Rate (live dictation); otherwise any audio file
        # X-Fast: 1  -> greedy decoding for the words shown while still speaking
        # X-Prompt   -> URL-encoded text said just before, for spelling and punctuation context
        n = int(self.headers.get("Content-Length", "0"))
        data = self.rfile.read(n)
        lang = self.headers.get("X-Language") or None
        allowed = [x.strip() for x in (self.headers.get("X-Languages") or "de,en").split(",") if x.strip()]
        fast = self.headers.get("X-Fast") == "1"
        prompt = urllib.parse.unquote(self.headers.get("X-Prompt") or "") or None
        path = None
        try:
            t = time.time()
            if self.headers.get("X-PCM") == "f32":
                audio = np.frombuffer(data, dtype=np.float32).copy()
                rate = int(self.headers.get("X-Rate") or 16000)
                if rate != 16000 and len(audio):
                    m = int(len(audio) * 16000 / rate)
                    audio = np.interp(np.linspace(0, len(audio), m, endpoint=False), np.arange(len(audio)), audio).astype(np.float32)
            else:
                fd, path = tempfile.mkstemp(suffix=".webm")
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
                audio = decode_audio(path, sampling_rate=16000)
            seconds = len(audio) / 16000
            level = float(np.sqrt(np.mean(audio ** 2))) if len(audio) else 0.0
            if seconds < 0.3 or level < 0.002:
                self.reply(200, {"text": "", "silent": True, "level": level, "duration": seconds})
                return
            if not lang:
                # only choose between the allowed languages: free detection turns noise into Chinese or Welsh
                _, _, probs = model.detect_language(audio, vad_filter=not fast)
                ranked = [(l, p) for l, p in probs if l in allowed]
                lang = max(ranked, key=lambda x: x[1])[0] if ranked else allowed[0]
            segments, info = model.transcribe(
                audio,
                language=lang,
                vad_filter=not fast,
                beam_size=1 if fast else 5,
                condition_on_previous_text=False,
                initial_prompt=prompt,
                without_timestamps=True,
            )
            text = " ".join(s.text.strip() for s in segments).strip()
            if any("\u3000" <= ch <= "\u9fff" or "\uac00" <= ch <= "\ud7af" for ch in text):
                text = ""
            self.reply(200, {"text": text, "language": lang, "level": level, "duration": seconds, "seconds": round(time.time() - t, 2)})
        except Exception as e:
            self.reply(500, {"error": str(e)})
        finally:
            if path:
                os.remove(path)

ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
`;

/** A short silent WAV used to check that the CUDA backend really works. */
function silenceWav(seconds = 1, rate = 16000): Uint8Array {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const s = (o: number, str: string) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  s(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  s(36, "data");
  v.setUint32(40, n * 2, true);
  return new Uint8Array(buf);
}

export class VoiceService {
  url = `http://127.0.0.1:${VOICE_PORT}`;

  get installed() {
    return existsSync(venvPython(VOICE_DIR)) && existsSync(join(VOICE_DIR, "whisper_server.py"));
  }

  async install(log: Log = console.log) {
    ensureDir(VOICE_DIR);
    if (!existsSync(venvPython(VOICE_DIR))) await run(["uv", "venv", "--python", "3.12", join(VOICE_DIR, ".venv")], log);
    await run(["uv", "pip", "install", "--python", venvPython(VOICE_DIR), "faster-whisper", "nvidia-cublas-cu12", "nvidia-cudnn-cu12==9.*"], log);
    writeFileSync(join(VOICE_DIR, "whisper_server.py"), WHISPER_SERVER);
    writeFileSync(join(VOICE_DIR, "silence.wav"), silenceWav());
    log("Voice (faster-whisper) installed. The speech model downloads on first use.");
  }

  async running() {
    return reachable(this.url);
  }

  /** Stops the speech server (frees its GPU memory). */
  async stop() {
    const pidFile = join(VOICE_DIR, "pid");
    if (!existsSync(pidFile)) return;
    const pid = readFileSync(pidFile, "utf8").trim();
    if (pid) Bun.spawnSync(process.platform === "win32" ? ["taskkill", "/PID", pid, "/T", "/F"] : ["kill", pid]);
    rmSync(pidFile, { force: true });
    for (let i = 0; i < 20 && (await this.running()); i++) await Bun.sleep(250);
  }

  async ensureRunning(): Promise<boolean> {
    if (!this.installed) return this.running();
    // keep the server script current; restart a server started from an older script
    if (readFileSync(join(VOICE_DIR, "whisper_server.py"), "utf8") !== WHISPER_SERVER) writeFileSync(join(VOICE_DIR, "whisper_server.py"), WHISPER_SERVER);
    if (await this.running()) {
      const v = await fetch(this.url, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => ({}) as any);
      if (v.version === WHISPER_VERSION) return true;
      await this.stop();
    }
    const pid = spawnDetached([venvPython(VOICE_DIR), join(VOICE_DIR, "whisper_server.py")], VOICE_DIR, join(VOICE_DIR, "voice.log"), {
      LC_VOICE_PORT: String(VOICE_PORT),
      PYTHONUTF8: "1",
    });
    writeFileSync(join(VOICE_DIR, "pid"), String(pid));
    // the first start downloads the speech model (~1.6 GB)
    return waitFor(this.url, 600);
  }

  /** opts.pcm: raw float32 mono samples at opts.rate; opts.fast: quick draft while the user is still speaking. */
  async transcribe(
    audio: ArrayBuffer | Uint8Array,
    language?: string,
    opts: { pcm?: boolean; rate?: number; fast?: boolean; prompt?: string } = {},
  ): Promise<{ text: string; language?: string; seconds?: number; silent?: boolean; level?: number }> {
    if (!(await this.ensureRunning())) throw new Error("Voice is not installed. Run: lc setup voice");
    const headers: Record<string, string> = { "X-Languages": "de,en" };
    if (language) headers["X-Language"] = language;
    if (opts.pcm) (headers["X-PCM"] = "f32"), (headers["X-Rate"] = String(opts.rate ?? 16000));
    if (opts.fast) headers["X-Fast"] = "1";
    if (opts.prompt) headers["X-Prompt"] = encodeURIComponent(opts.prompt.slice(-300));
    const r = await fetch(`${this.url}/transcribe`, { method: "POST", body: audio as any, headers });
    const j: any = await r.json();
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j;
  }
}

// ---------------------------------------------------------------- Read aloud (Chatterbox Multilingual)

export const SPEECH_DIR = join(LC_HOME, "tts");
export const SPEECH_PORT = 8890;

const SPEECH_VERSION = 2;
/** Piper voices (CC0/MIT, from rhasspy/piper-voices); Chatterbox is the optional expressive GPU voice. */
export const SPEECH_VOICES: Record<string, { de: string; en: string; label: string }> = {
  thorsten: { de: "de_DE-thorsten-high", en: "en_US-ryan-high", label: "Thorsten (male)" },
  kerstin: { de: "de_DE-kerstin-low", en: "en_US-lessac-high", label: "Kerstin (female)" },
  chatterbox: { de: "chatterbox", en: "chatterbox", label: "Chatterbox (expressive, GPU)" },
};
const PIPER_FILES: Record<string, string> = {
  "de_DE-thorsten-high": "de/de_DE/thorsten/high",
  "de_DE-kerstin-low": "de/de_DE/kerstin/low",
  "en_US-ryan-high": "en/en_US/ryan/high",
  "en_US-lessac-high": "en/en_US/lessac/high",
};
const SPEECH_SERVER = String.raw`
# LocalCoder read-aloud server. POST /speak {"text", "lang", "voice"} -> 16-bit WAV.
# Piper voices run on the CPU in a fraction of a second; Chatterbox (GPU) loads only when it is chosen.
import io, json, os, threading, time, wave
import numpy as np
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = 2
PORT = int(os.environ.get("LC_SPEECH_PORT", "8890"))
HERE = os.path.dirname(os.path.abspath(__file__))
lock = threading.Lock()
piper = {}
cb = None

def piper_voice(name):
    if name not in piper:
        from piper import PiperVoice
        piper[name] = PiperVoice.load(os.path.join(HERE, "voices", name + ".onnx"))
    return piper[name]

def chatterbox():
    global cb
    if cb is None:
        import perth
        if getattr(perth, "PerthImplicitWatermarker", None) is None:  # fails to load on Windows; inaudible anyway
            perth.PerthImplicitWatermarker = perth.DummyWatermarker
        import torch
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
        cb = ChatterboxMultilingualTTS.from_pretrained(device="cuda" if torch.cuda.is_available() else "cpu")
    return cb

def wav_bytes(pcm16, sr):
    b = io.BytesIO()
    with wave.open(b, "wb") as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(sr); f.writeframes(pcm16)
    return b.getvalue()

def speak(text, lang, voice):
    if voice == "chatterbox":
        m = chatterbox()
        ref = os.path.join(HERE, "voices", "de_ref.wav")
        if lang == "de" and not os.path.exists(ref) and os.path.exists(os.path.join(HERE, "voices", "de_DE-thorsten-high.onnx")):
            # a German reference voice, so Chatterbox speaks German without an English accent
            with wave.open(ref, "wb") as f:
                piper_voice("de_DE-thorsten-high").synthesize_wav("Hallo! Ich habe die drei besten Ergebnisse gefunden. Die erste Lösung ist schnell, die zweite ist günstiger. Soll ich weitermachen?", f)
        kw = {"audio_prompt_path": ref} if lang == "de" and os.path.exists(ref) else {}
        w = m.generate(text, language_id=lang, temperature=0.5, cfg_weight=0.5, exaggeration=0.4, **kw).squeeze(0).float().cpu().numpy()
        a = np.abs(w); loud = np.where(a > max(0.02, a.max() * 0.05))[0]
        if len(loud): w = w[max(0, loud[0] - int(m.sr * 0.05)): loud[-1] + int(m.sr * 0.12)]
        return wav_bytes((np.clip(w, -1, 1) * 32767).astype(np.int16).tobytes(), m.sr)
    v = piper_voice(voice)
    b = io.BytesIO()
    with wave.open(b, "wb") as f:
        v.synthesize_wav(text, f)
    return b.getvalue()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, body, ctype="application/json"):
        if isinstance(body, dict): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        self.reply(200, {"ok": True, "version": VERSION, "loaded": list(piper) + (["chatterbox"] if cb else [])})
    def do_POST(self):
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            text = (req.get("text") or "").strip()[:1200]
            if not text: return self.reply(400, {"error": "no text"})
            t = time.time()
            with lock:
                out = speak(text, req.get("lang") or "de", req.get("voice") or "de_DE-thorsten-high")
            print(f"{req.get('voice')} {len(text)} chars in {time.time()-t:.2f}s", flush=True)
            self.reply(200, out, "audio/wav")
        except Exception as e:
            self.reply(500, {"error": str(e)})

print("speech ready", flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
`;

export class SpeechService {
  url = `http://127.0.0.1:${SPEECH_PORT}`;

  get installed() {
    return existsSync(venvPython(SPEECH_DIR)) && existsSync(join(SPEECH_DIR, ".venv", process.platform === "win32" ? "Lib" : "lib", "site-packages", "piper"));
  }

  async install(log: Log = console.log) {
    ensureDir(SPEECH_DIR);
    const py = venvPython(SPEECH_DIR);
    if (!existsSync(py)) await run(["uv", "venv", "--python", "3.11", join(SPEECH_DIR, ".venv")], log);
    // chatterbox pins an old torch without RTX 50 support: allow a newer one, then take the CUDA build that fits the driver
    writeFileSync(join(SPEECH_DIR, "overrides.txt"), "torch>=2.8\ntorchaudio>=2.8\n");
    await run(["uv", "pip", "install", "--python", py, "piper-tts", "chatterbox-tts", "--override", join(SPEECH_DIR, "overrides.txt")], log);
    await run(["uv", "pip", "install", "--python", py, "--reinstall-package", "torch", "--reinstall-package", "torchaudio", "torch", "torchaudio", "--torch-backend", "auto"], log);
    writeFileSync(join(SPEECH_DIR, "speech_server.py"), SPEECH_SERVER);
    await this.downloadVoices(log);
    log("Read aloud installed (Piper voices; Chatterbox downloads ~3 GB when first chosen).");
  }

  /** The Piper voice files (about 100 MB each) from rhasspy/piper-voices. */
  async downloadVoices(log: Log = console.log) {
    const dir = join(SPEECH_DIR, "voices");
    ensureDir(dir);
    for (const [name, path] of Object.entries(PIPER_FILES)) {
      for (const ext of [".onnx", ".onnx.json"]) {
        const file = join(dir, name + ext);
        if (existsSync(file)) continue;
        log(`Downloading voice ${name}${ext}`);
        const r = await fetch(`https://huggingface.co/rhasspy/piper-voices/resolve/main/${path}/${name}${ext}`);
        if (!r.ok) throw new Error(`Voice download failed: ${name}${ext} (HTTP ${r.status})`);
        await Bun.write(file, r);
      }
    }
  }

  async running() {
    return reachable(this.url);
  }

  async stop() {
    const pidFile = join(SPEECH_DIR, "pid");
    if (!existsSync(pidFile)) return;
    const pid = readFileSync(pidFile, "utf8").trim();
    if (pid) Bun.spawnSync(process.platform === "win32" ? ["taskkill", "/PID", pid, "/T", "/F"] : ["kill", pid]);
    rmSync(pidFile, { force: true });
    for (let i = 0; i < 20 && (await this.running()); i++) await Bun.sleep(250);
  }

  async ensureRunning(): Promise<boolean> {
    if (!this.installed) return false;
    const script = join(SPEECH_DIR, "speech_server.py");
    if (!existsSync(script) || readFileSync(script, "utf8") !== SPEECH_SERVER) writeFileSync(script, SPEECH_SERVER);
    if (await this.running()) {
      const v = await fetch(this.url, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).catch(() => ({}) as any);
      if (v.version === SPEECH_VERSION) return true;
      await this.stop();
    }
    const pid = spawnDetached([venvPython(SPEECH_DIR), script], SPEECH_DIR, join(SPEECH_DIR, "speech.log"), { LC_SPEECH_PORT: String(SPEECH_PORT), PYTHONUTF8: "1" });
    writeFileSync(join(SPEECH_DIR, "pid"), String(pid));
    return waitFor(this.url, 60);
  }

  /** One piece of text as WAV audio. voice: a key of SPEECH_VOICES. */
  async speak(text: string, lang: string, voice = "thorsten"): Promise<ArrayBuffer> {
    if (!(await this.ensureRunning())) throw new Error("Read aloud is not set up. Run: lc setup speech");
    const v = SPEECH_VOICES[voice] ?? SPEECH_VOICES.thorsten;
    const model = lang === "en" ? v.en : v.de;
    if (model !== "chatterbox" && !existsSync(join(SPEECH_DIR, "voices", model + ".onnx"))) await this.downloadVoices();
    const r = await fetch(`${this.url}/speak`, { method: "POST", body: JSON.stringify({ text, lang, voice: model }), headers: { "Content-Type": "application/json" } });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as any).error ?? `HTTP ${r.status}`);
    return r.arrayBuffer();
  }
}

// ---- Seppia (github.com/sfumato-ai/seppia): fast Qwen4-35B-A3B engine, installed on request with `lc setup seppia` ----
const SEPPIA_DIR = join(LC_HOME, "seppia");
/** The DFlash2 drafter at a fixed revision, with the SHA-256 of its weights (Apache-2.0, RadixArk). */
const DFLASH2 = {
  repo: "RadixArk/Qwen4-35B-A3B-Dflash2",
  rev: "162f0a55c9d0649a91eaf7d4514df15f6c5c95c8",
  files: ["config.json", "LICENSE", "README.md", "model.safetensors"],
  weightsSha256: "50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d",
};

async function sha256File(file: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream() as any) h.update(chunk);
  return h.digest("hex");
}

async function download(url: string, file: string, log: Log) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}): ${url}`);
  const total = Number(r.headers.get("content-length")) || 0;
  log(`Downloading ${url.split("/").pop()?.split("?")[0]}${total ? ` (${Math.round(total / 1e6)} MB)` : ""}…`);
  await Bun.write(file + ".part", r);
  rmSync(file, { force: true });
  renameSync(file + ".part", file);
}

/** The CUDA version the NVIDIA driver supports (e.g. 13.5), 0 without one. */
function driverCuda(): number {
  try {
    const out = Bun.spawnSync(["nvidia-smi"], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
    return Number(out.match(/CUDA (?:UMD )?Version:\s*([\d.]+)/)?.[1] ?? 0);
  } catch {
    return 0;
  }
}

export class SeppiaService {
  /**
   * Download Seppia (a GitHub release build, checked against its SHA256SUMS) and the DFlash2 drafter (checked against
   * its known SHA-256) into ~/.localcoder/seppia. Files already there with the right checksum are not downloaded again.
   */
  async install(log: Log = console.log, opts: { version?: string; drafter?: boolean } = {}) {
    const cuda = driverCuda();
    if (!cuda) throw new Error("Seppia needs an NVIDIA GPU with a current driver (nvidia-smi not found)");
    const os = process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "";
    if (!os) throw new Error("Seppia has builds for Windows and Linux only");
    const api = `https://api.github.com/repos/sfumato-ai/seppia/releases/${opts.version ? `tags/${opts.version}` : "latest"}`;
    const rel: any = await (await fetch(api, { headers: { accept: "application/vnd.github+json" } })).json();
    if (!rel?.tag_name) throw new Error(`No Seppia release found (${rel?.message ?? api})`);
    const ext = os === "windows" ? "zip" : "tar.gz";
    // the CUDA 13.4 build is smaller and faster, the CUDA 12.8 build runs on older drivers
    const want = `seppia-${os}-x86_64-${cuda >= 13.4 ? "cu134" : "cu128"}.${ext}`;
    const asset = rel.assets.find((a: any) => a.name === want);
    const sums = rel.assets.find((a: any) => a.name === "SHA256SUMS.txt");
    if (!asset || !sums) throw new Error(`Release ${rel.tag_name} has no ${want} or SHA256SUMS.txt`);
    const expected = (await (await fetch(sums.browser_download_url, { redirect: "follow" })).text()).split("\n").find((l) => l.includes(want))?.split(/\s+/)[0];
    if (!expected) throw new Error(`SHA256SUMS.txt does not list ${want}`);
    const dl = ensureDir(join(SEPPIA_DIR, "dl"));
    const archive = join(dl, want);
    if (!existsSync(archive) || (await sha256File(archive)) !== expected) {
      await download(asset.browser_download_url, archive, log);
      if ((await sha256File(archive)) !== expected) throw new Error(`${want} does not match its SHA-256 in SHA256SUMS.txt; nothing installed`);
    } else log(`${want} is already downloaded.`);
    const dest = join(SEPPIA_DIR, rel.tag_name);
    ensureDir(dest);
    // Windows' own bsdtar (Windows 10+) reads zip files; a GNU tar from Git would take "C:" for a remote host
    const winTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    await run([os === "windows" && existsSync(winTar) ? winTar : "tar", "-xf", archive, "-C", dest], log);
    const exe = join(dest, "bin", os === "windows" ? "seppia.exe" : "seppia");
    if (!existsSync(exe)) throw new Error(`The archive did not contain bin/${os === "windows" ? "seppia.exe" : "seppia"}`);
    log(`Seppia ${rel.tag_name} installed in ${dest}. License: BUSL-1.1 (free below USD 1M revenue), see ${join(dest, "LICENSE")}.`);
    if (opts.drafter !== false) await this.installDrafter(log);
    return exe;
  }

  async installDrafter(log: Log = console.log) {
    const dir = ensureDir(join(SEPPIA_DIR, "drafters", "dflash2"));
    const weights = join(dir, "model.safetensors");
    if (existsSync(weights) && (await sha256File(weights)) === DFLASH2.weightsSha256) return log("DFlash2 drafter is already installed.");
    for (const f of DFLASH2.files) await download(`https://huggingface.co/${DFLASH2.repo}/resolve/${DFLASH2.rev}/${f}`, join(dir, f), log);
    if ((await sha256File(weights)) !== DFLASH2.weightsSha256) {
      rmSync(weights, { force: true });
      throw new Error("The DFlash2 weights do not match their SHA-256; removed. Seppia falls back to its built-in MTP drafter.");
    }
    log("DFlash2 drafter installed (Apache-2.0). Seppia uses it automatically.");
  }
}
