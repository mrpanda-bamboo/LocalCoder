import {
  ArrowLeft,
  BarChart3,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  ExternalLink,
  Info,
  KeyRound,
  Loader2,
  LogIn,
  Plug,
  Plus,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { apiUrl, getJson, native, socket } from "./api";
import { MODES, profileLabel } from "./Composer";
import { baseName, fmtTokens, fmtWindow, Modal, Segmented, Select, Switch, Tip, useToast } from "./ui";

export type SettingsSection = "general" | "model" | "usage" | "capabilities" | "connectors" | "permissions" | "skills" | "remote" | "about";

const NAV: { group: string; items: { id: SettingsSection; label: string; icon: any }[] }[] = [
  {
    group: "Settings",
    items: [
      { id: "general", label: "General", icon: User },
      { id: "model", label: "Model", icon: Cpu },
      { id: "usage", label: "Usage", icon: BarChart3 },
      { id: "capabilities", label: "Capabilities", icon: Sparkles },
      { id: "connectors", label: "Connectors", icon: Plug },
    ],
  },
  {
    group: "Coding",
    items: [
      { id: "permissions", label: "Permissions", icon: ShieldCheck },
      { id: "skills", label: "Skills & commands", icon: Blocks },
    ],
  },
  {
    group: "Desktop app",
    items: [
      { id: "remote", label: "Remote Control", icon: Smartphone },
      { id: "about", label: "About & shortcuts", icon: Info },
    ],
  },
];

async function saveSettings(patch: Record<string, any>) {
  const r = await fetch(apiUrl("/api/settings"), { method: "POST", body: JSON.stringify(patch), headers: { "Content-Type": "application/json" } });
  const j = await r.json();
  window.dispatchEvent(new Event("lc-settings-changed"));
  return j;
}

export function SettingsPage(p: {
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  onClose: () => void;
  theme: { pref: string; setPref: (v: string) => void };
  chatFont: { font: string; setFont: (v: string) => void };
  cwd: string;
  session: any;
}) {
  const [s, setS] = useState<any>(null);
  const toast = useToast();
  useEffect(() => {
    getJson("/api/settings")
      .then(setS)
      .catch((e) => toast(e.message, "error"));
  }, []);
  const save = async (patch: Record<string, any>, quiet = false) => {
    setS((cur: any) => ({ ...cur, ...patch }));
    try {
      const fresh = await saveSettings(patch);
      setS(fresh);
      if (!quiet) toast("Saved", "success");
    } catch (e: any) {
      toast(e.message, "error");
    }
  };
  const title = NAV.flatMap((g) => g.items).find((i) => i.id === p.section)?.label;
  return (
    <div className="settings">
      <nav className="settings-nav">
        <button className="back-link" onClick={p.onClose}>
          <ArrowLeft size={16} /> Back to chat
        </button>
        {NAV.map((g) => (
          <div key={g.group} className="settings-nav-group">
            <div className="settings-nav-title">{g.group}</div>
            {g.items.map((it) => (
              <button key={it.id} className={`settings-nav-item ${p.section === it.id ? "on" : ""}`} onClick={() => p.onSection(it.id)}>
                <it.icon size={16} /> {it.label}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="settings-content">
        <div className="settings-inner">
          <h1>{title}</h1>
          {!s ? (
            <Loader2 className="spin" />
          ) : (
            <>
              {p.section === "general" && <General s={s} save={save} theme={p.theme} chatFont={p.chatFont} />}
              {p.section === "model" && <ModelSection s={s} save={save} session={p.session} />}
              {p.section === "usage" && <UsageSection />}
              {p.section === "capabilities" && <Capabilities s={s} save={save} cwd={p.cwd} />}
              {p.section === "connectors" && <Connectors cwd={p.cwd} />}
              {p.section === "permissions" && <Permissions s={s} save={save} />}
              {p.section === "skills" && <Skills session={p.session} />}
              {p.section === "remote" && <RemoteSection s={s} save={save} />}
              {p.section === "about" && <About s={s} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, desc, children, stack }: { label: ReactNode; desc?: ReactNode; children?: ReactNode; stack?: boolean }) {
  return (
    <div className={`setting-row ${stack ? "stack" : ""}`}>
      <div className="setting-text">
        <div className="setting-label">{label}</div>
        {desc && <div className="setting-desc">{desc}</div>}
      </div>
      {children && <div className="setting-control">{children}</div>}
    </div>
  );
}

function Section({ title, children, desc }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h2>{title}</h2>
      {desc && <p className="section-desc">{desc}</p>}
      <div className="settings-card">{children}</div>
    </section>
  );
}

/** Text field that saves when it loses focus. */
function LazyInput({ value, onSave, placeholder, multiline, mono }: { value: string; onSave: (v: string) => void; placeholder?: string; multiline?: boolean; mono?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const props = { value: v, placeholder, className: `field ${mono ? "mono" : ""}`, onChange: (e: any) => setV(e.target.value), onBlur: () => v !== value && onSave(v) };
  return multiline ? <textarea rows={4} {...props} /> : <input {...props} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

function ThemeCard({ id, label, on, onClick }: { id: string; label: string; on: boolean; onClick: () => void }) {
  return (
    <button className={`theme-card ${on ? "on" : ""}`} onClick={onClick}>
      <span className={`theme-preview ${id}`}>
        <span className="tp-side" />
        <span className="tp-main">
          <span className="tp-line" />
          <span className="tp-line short" />
          <span className="tp-box" />
        </span>
      </span>
      <span className="theme-label">{label}</span>
    </button>
  );
}

function General({ s, save, theme, chatFont }: { s: any; save: (p: any, q?: boolean) => void; theme: any; chatFont: any }) {
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState(localStorage.getItem("lc_mic") ?? "");
  const [voice, setVoice] = useState(localStorage.getItem("lc_voice") || "thorsten");
  const [trying, setTrying] = useState(false);
  const tryVoice = async (v: string) => {
    setTrying(true);
    try {
      if (v === "system") {
        const u = new SpeechSynthesisUtterance("Hallo! So klinge ich, wenn ich dir eine Antwort vorlese.");
        u.lang = "de-DE";
        u.onend = u.onerror = () => setTrying(false);
        return speechSynthesis.speak(u);
      }
      const r = await fetch(apiUrl("/api/speak"), { method: "POST", body: JSON.stringify({ text: "Hallo! So klinge ich, wenn ich dir eine Antwort vorlese. Die RTX 4090 kostet rund siebzehnhundert Franken.", lang: "de", voice: v }), headers: { "Content-Type": "application/json" } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "failed");
      const a = new Audio(URL.createObjectURL(await r.blob()));
      a.onended = a.onerror = () => setTrying(false);
      await a.play();
    } catch {
      setTrying(false);
    }
  };
  const [notify, setNotify] = useState(localStorage.getItem("lc_notify") !== "off");
  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((d) => setMics(d.filter((x) => x.kind === "audioinput")))
      .catch(() => {});
  }, []);
  return (
    <>
      <Section title="Profile">
        <Row label="What should LocalCoder call you?">
          <LazyInput value={s.userName} placeholder="Your name" onSave={(v) => save({ userName: v })} />
        </Row>
        <Row label="Personal preferences" desc="Things LocalCoder should always keep in mind, for example your stack, code style or how detailed answers should be." stack>
          <LazyInput multiline value={s.personalPreferences} placeholder="e.g. I use TypeScript and Bun. Keep explanations short." onSave={(v) => save({ personalPreferences: v })} />
        </Row>
        <Row label="Response language" desc="Chinese characters are never used. Auto answers in German when you write German.">
          <Select
            value={s.responseLanguage ?? "auto"}
            width={240}
            onChange={(v) => save({ responseLanguage: v })}
            options={[
              { value: "auto", label: "Auto (German or English)" },
              { value: "english", label: "Always English" },
              { value: "german", label: "Always German" },
            ]}
          />
        </Row>
      </Section>
      <Section title="Appearance">
        <Row label="Color mode" stack>
          <div className="theme-cards">
            <ThemeCard id="light" label="Light" on={theme.pref === "light"} onClick={() => theme.setPref("light")} />
            <ThemeCard id="system" label="Match system" on={theme.pref === "system"} onClick={() => theme.setPref("system")} />
            <ThemeCard id="dark" label="Dark" on={theme.pref === "dark"} onClick={() => theme.setPref("dark")} />
          </div>
        </Row>
        <Row label="Chat font" desc="The font of LocalCoder's answers.">
          <Segmented
            value={chatFont.font}
            onChange={chatFont.setFont}
            options={[
              { value: "default", label: <span className="font-sample serif">Default</span> },
              { value: "sans", label: <span className="font-sample sans">Sans</span> },
              { value: "system", label: <span className="font-sample system">System</span> },
              { value: "dyslexic", label: <span className="font-sample dyslexic">Dyslexic friendly</span> },
            ]}
          />
        </Row>
      </Section>
      <Section title="Notifications and voice">
        <Row label="Desktop notifications" desc="Notify when a response finishes while the window is in the background.">
          <Switch
            checked={notify}
            onChange={(v) => {
              setNotify(v);
              localStorage.setItem("lc_notify", v ? "on" : "off");
              if (v && "Notification" in window) Notification.requestPermission();
            }}
          />
        </Row>
        <Row label="Read-aloud voice" desc="Voice for reading answers aloud. Runs on this PC; Chatterbox uses the GPU and loads slower.">
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button className="btn" disabled={trying} onClick={() => tryVoice(voice)}>
              {trying ? "Playing…" : "Try"}
            </button>
            <Select
              value={voice}
              width={240}
              placement="bottom-end"
              onChange={(v) => {
                setVoice(v);
                localStorage.setItem("lc_voice", v);
              }}
              options={[
                { value: "thorsten", label: "Thorsten (male)" },
                { value: "kerstin", label: "Kerstin (female)" },
                { value: "chatterbox", label: "Chatterbox (expressive, GPU)" },
                { value: "system", label: "Windows system voice" },
              ]}
            />
          </div>
        </Row>
        <Row label="Microphone" desc="Used for dictation. Speech is transcribed by Whisper on this PC.">
          <Select
            value={mic}
            width={280}
            placement="bottom-end"
            onChange={(v) => {
              setMic(v);
              v ? localStorage.setItem("lc_mic", v) : localStorage.removeItem("lc_mic");
            }}
            options={[{ value: "", label: "System default" }, ...mics.filter((m) => m.deviceId && m.deviceId !== "default").map((m) => ({ value: m.deviceId, label: m.label || "Microphone" }))]}
          />
        </Row>
      </Section>
      <Updates s={s} save={save} />
    </>
  );
}

type UpdateStatus = { state: string; current?: string; latest?: string; progress?: number; error?: string; packaged?: boolean };

function updateText(u: UpdateStatus | null): string {
  if (!u) return "";
  switch (u.state) {
    case "dev":
      return "This is a development build: it runs from source and does not update itself.";
    case "off":
      return "Add an update address to check for new versions.";
    case "checking":
      return "Checking for updates…";
    case "current":
      return `You have the latest version${u.latest ? ` (${u.latest})` : ""}.`;
    case "downloading":
      return `Downloading version ${u.latest}… ${Math.round((u.progress ?? 0) * 100)}%`;
    case "ready":
      return `Version ${u.latest} is downloaded and ready to install.`;
    case "error":
      return `Update check failed: ${u.error}`;
    default:
      return "LocalCoder checks a minute after it starts and every six hours.";
  }
}

function Updates({ s, save }: { s: any; save: (p: any, q?: boolean) => void }) {
  const bridge = (window as any).localcoder?.update;
  const [u, setU] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    if (!bridge) return;
    bridge.status().then(setU);
    return bridge.onStatus(setU);
  }, []);
  if (!bridge) return null; // phones and plain browsers: the desktop app updates itself
  const busy = u?.state === "checking" || u?.state === "downloading";
  return (
    <Section title="Updates">
      <Row label="Version" desc={updateText(u)}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="muted">{u?.current ?? ""}</span>
          {u?.state === "ready" ? (
            <button className="btn primary" onClick={() => bridge.install()}>
              Restart and update
            </button>
          ) : (
            <button className="btn" disabled={busy} onClick={() => bridge.check().then(setU)}>
              Check now
            </button>
          )}
        </div>
      </Row>
      <Row
        label="Update address"
        desc="A folder on a web server or a GitHub release that holds latest.yml and the installer from bun run dist, e.g. https://github.com/<owner>/<repo>/releases/latest/download/ (the default is this project's releases). Plain http only on your own network."
        stack
      >
        <LazyInput value={s.updateUrl ?? ""} placeholder="https://…" onSave={(v) => save({ updateUrl: v.trim() })} />
      </Row>
    </Section>
  );
}

const CONTEXT_OPTIONS = [16384, 32768, 65536, 131072, 196608, 262144];

function ModelSection({ s, save, session }: { s: any; save: (p: any, q?: boolean) => void; session: any }) {
  const toast = useToast();
  const prof = s.profiles[s.profile] ?? {};
  return (
    <>
      <Section title="Engine" desc="The program that runs the model on your graphics card.">
        <Row
          label="Model engine"
          desc={
            s.engineInfo?.seppiaProblem
              ? `Seppia could not start, LM Studio is used: ${s.engineInfo.seppiaProblem}`
              : s.engine === "seppia"
                ? "Seppia: made for this model, about 3x faster than LM Studio. LM Studio takes over if it fails."
                : "LM Studio: runs any GGUF model, slower with this one."
          }
        >
          <Select
            value={s.engine === "seppia" ? "seppia" : "lmstudio"}
            width={200}
            placement="bottom-end"
            onChange={(v) => {
              if (v === s.engine) return;
              save({ engine: v }, true);
              toast(`Moving the model to ${v === "seppia" ? "Seppia" : "LM Studio"}…`, "info");
            }}
            options={[
              { value: "seppia", label: s.engineInfo?.seppiaInstalled ? "Seppia (fast)" : "Seppia (not installed)" },
              { value: "lmstudio", label: "LM Studio" },
            ]}
          />
        </Row>
      </Section>
      <Section title="Model" desc={`Qwen4-35B-A3B served by ${s.engineInfo?.active ?? "LM Studio"}${s.engineInfo?.gpu ? ` on your ${s.engineInfo.gpu.replace(/^NVIDIA (GeForce )?/, "")}` : ""}. Profiles trade speed against quality and context size.`}>
        <div className="profile-cards">
          {Object.entries(s.profiles).map(([k, v]: [string, any]) => (
            <button
              key={k}
              className={`profile-card ${k === s.profile ? "on" : ""}`}
              onClick={() => {
                if (k === s.profile) return;
                save({ profile: k }, true);
                if (session) socket.send({ t: "command", sessionId: session.sessionId, text: `/model ${k}` });
                toast(`Switching to ${profileLabel(k)}; the model reloads…`, "info");
              }}
            >
              <span className="profile-name">
                {profileLabel(k)} {k === s.profile && <Check size={15} className="accent-icon" />}
              </span>
              <span className="profile-desc">{v.description}</span>
              <span className="profile-meta">
                {fmtWindow(v.contextLength)} context · temp {v.temperature ?? 0.7}
              </span>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Context">
        <Row label="Context window" desc={`How much conversation the model keeps in memory for ${profileLabel(s.profile)}. Bigger needs more video memory and reloads the model.`}>
          <Select
            value={prof.contextLength}
            width={200}
            placement="bottom-end"
            onChange={(v) => {
              save({ contextLength: v }, true);
              toast(`Reloading with ${fmtWindow(v)} context…`, "info");
            }}
            options={CONTEXT_OPTIONS.map((n) => ({ value: n, label: `${fmtWindow(n)} tokens` }))}
          />
        </Row>
        <Row label="Auto-compact" desc={`Summarize the conversation when it reaches ${Math.round((s.autoCompactThreshold ?? 0.8) * 100)}% of the window.`}>
          <input type="range" min={0.5} max={0.95} step={0.05} value={s.autoCompactThreshold ?? 0.8} onChange={(e) => save({ autoCompactThreshold: Number(e.target.value) }, true)} className="range" />
        </Row>
        <Row label="Unload when idle" desc="Free the GPU when LocalCoder has not been used for a while.">
          <Select
            value={s.idleUnloadSeconds ?? 0}
            width={180}
            placement="bottom-end"
            onChange={(v) => save({ idleUnloadSeconds: v })}
            options={[
              { value: 0, label: "Never" },
              { value: 900, label: "After 15 minutes" },
              { value: 1800, label: "After 30 minutes" },
              { value: 3600, label: "After 1 hour" },
              { value: 14400, label: "After 4 hours" },
            ]}
          />
        </Row>
      </Section>
      <Section title="Extended thinking">
        <Row label="What it does" desc="With extended thinking on, Qwen4 reasons step by step before answering. Hard bugs and design questions get better answers; simple edits just get slower. Turn it on or off per chat in the model menu next to the send button, or with /think." />
      </Section>
    </>
  );
}

function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-tile">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

function UsageSection() {
  const [u, setU] = useState<any>(null);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    getJson("/api/usage").then(setU);
  }, []);
  if (!u) return <Loader2 className="spin" />;
  const t = u.totals;
  const max = Math.max(1, ...u.days.map((d: any) => d.prompt + d.completion));
  const W = 640;
  const H = 150;
  const bw = W / u.days.length;
  const fmtDay = (d: string) => new Date(d + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const hd = hover !== null ? u.days[hover] : null;
  return (
    <>
      <p className="section-desc">Everything runs locally, so there is no limit and no bill. These numbers show how much work the model has done{t.since ? ` since ${new Date(t.since).toLocaleDateString()}` : ""}.</p>
      <div className="stat-grid">
        <StatTile label="Tokens, lifetime" value={fmtTokens(t.prompt + t.completion)} sub={`${fmtTokens(t.prompt)} read · ${fmtTokens(t.completion)} written`} />
        <StatTile label="Model requests" value={t.requests.toLocaleString()} sub={`${t.tools.toLocaleString()} tool calls`} />
        <StatTile label="Sessions" value={t.sessions.toLocaleString()} sub={`in ${t.projects} project${t.projects === 1 ? "" : "s"}`} />
        <StatTile label="Average speed" value={u.speed ? `${Math.round(u.speed)} tok/s` : "–"} sub="writing speed" />
      </div>
      <div className="stat-grid two">
        <StatTile label="Today" value={fmtTokens(u.today.prompt + u.today.completion)} sub={`${u.today.requests} requests`} />
        <StatTile label="Last 7 days" value={fmtTokens(u.week.prompt + u.week.completion)} sub={`${u.week.requests} requests`} />
      </div>
      <section className="settings-section">
        <h2>Tokens per day</h2>
        <div className="chart-card">
          <div className="chart-readout">{hd ? `${fmtDay(hd.day)}: ${fmtTokens(hd.prompt + hd.completion)} tokens (${fmtTokens(hd.prompt)} read, ${fmtTokens(hd.completion)} written) · ${hd.requests} requests` : "Last 30 days · hover a bar for details"}</div>
          <svg viewBox={`0 0 ${W} ${H + 22}`} className="chart" role="img" aria-label="Tokens per day, last 30 days" onMouseLeave={() => setHover(null)}>
            <line x1="0" x2={W} y1={H} y2={H} className="chart-axis" />
            <line x1="0" x2={W} y1={H / 2} y2={H / 2} className="chart-grid" />
            <text x={2} y={H / 2 - 5} textAnchor="start" className="chart-tick">
              {fmtTokens(max / 2)}
            </text>
            {u.days.map((d: any, i: number) => {
              const v = d.prompt + d.completion;
              const h = v ? Math.max(3, (v / max) * (H - 8)) : 0;
              const x = i * bw + 1;
              const w = bw - 2;
              return (
                <g key={d.day} onMouseEnter={() => setHover(i)}>
                  <rect x={i * bw} y={0} width={bw} height={H} fill="transparent" />
                  {h > 0 && <path d={`M${x},${H} V${H - h + 4} q0,-4 4,-4 h${w - 8} q4,0 4,4 V${H} Z`} className={`chart-bar ${hover === i ? "hot" : ""}`} />}
                </g>
              );
            })}
            {[0, 10, 20, 29].map((i) => (
              <text key={i} x={i * bw + bw / 2} y={H + 16} textAnchor={i === 29 ? "end" : i === 0 ? "start" : "middle"} className="chart-tick">
                {i === 29 ? "Today" : fmtDay(u.days[i].day)}
              </text>
            ))}
          </svg>
        </div>
      </section>
      {u.projects.length > 0 && (
        <section className="settings-section">
          <h2>By project</h2>
          <div className="settings-card table">
            {u.projects.map((p: any) => (
              <div key={p.cwd} className="table-row" title={p.cwd}>
                <span>{baseName(p.cwd)}</span>
                <span className="bar-cell">
                  <i style={{ width: `${((p.prompt + p.completion) / (u.projects[0].prompt + u.projects[0].completion)) * 100}%` }} />
                </span>
                <span className="num">{fmtTokens(p.prompt + p.completion)}</span>
                <span className="num muted">{p.requests} req</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {u.profiles.length > 0 && (
        <section className="settings-section">
          <h2>By profile</h2>
          <div className="settings-card table">
            {u.profiles.map((p: any) => (
              <div key={p.profile} className="table-row">
                <span>{profileLabel(p.profile)}</span>
                <span />
                <span className="num">{fmtTokens(p.completion)} written</span>
                <span className="num muted">{p.requests} req</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Capabilities({ s, save, cwd }: { s: any; save: (p: any, q?: boolean) => void; cwd: string }) {
  const [svc, setSvc] = useState<any>(null);
  useEffect(() => {
    getJson("/api/services", cwd ? { cwd } : {})
      .then(setSvc)
      .catch(() => {});
  }, [cwd]);
  const status = (ok?: boolean, installed?: boolean) => (svc === null ? <Loader2 size={14} className="spin" /> : <span className={`status-pill ${ok ? "ok" : installed ? "warn" : ""}`}>{ok ? "Running" : installed ? "Installed, starts on demand" : "Not set up"}</span>);
  return (
    <>
      <Section title="Tools">
        <Row label="Web search" desc={<>Private search with a local SearXNG instance. Set up with <code>lc setup searxng</code>.</>}>
          {status(svc?.searxng?.running, svc?.searxng?.installed)}
        </Row>
        <Row label="Voice dictation" desc={<>Local Whisper (large-v3-turbo on the GPU), German and English. Set up with <code>lc setup voice</code>.</>}>
          {status(svc?.voice?.running, svc?.voice?.installed)}
        </Row>
        <Row label="Codebase search" desc={<>Semantic search over the current project. Build or refresh it with <code>/index</code> in a chat.</>}>
          {cwd ? svc === null ? <Loader2 size={14} className="spin" /> : <span className={`status-pill ${svc.index ? "ok" : ""}`}>{svc.index ? "Indexed" : "Not indexed"}</span> : <span className="muted small">Open a project</span>}
        </Row>
        <Row label="Load tools on demand" desc="Keep rarely used tools (browser, computer control, large MCP servers) out of the prompt until the model asks for them. Saves context and speeds up answers.">
          <Switch checked={!!s.toolSearch} onChange={(v) => save({ toolSearch: v })} />
        </Row>
      </Section>
      <Section title="Claude compatibility" desc="LocalCoder reads your Claude Code setup in ~/.claude without changing it.">
        <Row label="Use Claude skills, commands, agents and MCP servers">
          <Switch checked={!!s.claudeCompat} onChange={(v) => save({ claudeCompat: v })} />
        </Row>
        <Row label="Run Claude hooks" desc="Hooks are scripts from your Claude settings that run on tool calls. Leave off unless you trust them for LocalCoder too.">
          <Switch checked={!!s.claudeCompatHooks} onChange={(v) => save({ claudeCompatHooks: v })} />
        </Row>
      </Section>
    </>
  );
}

type Mcp = { name: string; status: string; error?: string; tools: number; toolNames: string[]; transport: string; target: string; off: boolean };

function Connectors({ cwd }: { cwd: string }) {
  const toast = useToast();
  const [list, setList] = useState<Mcp[] | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ connected: true, auth: true });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = () =>
    socket
      .request({ t: "mcp-state", cwd })
      .then((r: any) => setList(r.servers))
      .catch((e) => toast(e.message, "error"));
  useEffect(() => {
    if (!cwd) return;
    void load();
    return socket.on((m) => m.t === "mcp" && m.cwd === cwd && setList(m.servers)) as any;
  }, [cwd]);
  if (!cwd) return <p className="section-desc">Open a project first: connectors are loaded per project, because a project can bring its own .mcp.json.</p>;
  if (!list) return <Loader2 className="spin" />;
  const act = async (name: string, msg: any) => {
    setBusy(name);
    try {
      const r: any = await socket.request({ ...msg, cwd, name });
      setList(r.servers);
    } catch (e: any) {
      toast(e.message, "error");
    }
    setBusy(null);
  };
  const filtered = list.filter((m) => m.name.toLowerCase().includes(q.toLowerCase()));
  const groups: { id: string; title: string; desc: string; items: Mcp[] }[] = [
    { id: "connected", title: "Connected", desc: "Tools from these servers are available in every chat.", items: filtered.filter((m) => m.status === "connected") },
    { id: "auth", title: "Needs sign-in", desc: "Sign in once in your browser to use these.", items: filtered.filter((m) => m.status === "needs-auth") },
    { id: "connecting", title: "Connecting", desc: "", items: filtered.filter((m) => m.status === "connecting") },
    { id: "off", title: "Turned off", desc: "Not started. Turn one on to use it.", items: filtered.filter((m) => m.status === "disabled") },
    { id: "failed", title: "Could not start", desc: "Usually a missing program or an expired login. They stay out of your chats; turn the ones you do not need off.", items: filtered.filter((m) => m.status === "failed") },
  ].filter((g) => g.items.length);
  return (
    <>
      <p className="section-desc">
        MCP servers give LocalCoder extra tools. {list.filter((m) => m.status === "connected").length} of {list.length} are connected.
      </p>
      <div className="toolbar-row">
        <div className="search-input boxed grow">
          <Search size={15} className="muted" />
          <input placeholder="Filter connectors…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className="btn" onClick={() => setAdding(true)}>
          <Plus size={15} /> Add custom connector
        </button>
      </div>
      {groups.map((g) => {
        const open = openGroups[g.id] ?? false;
        return (
          <section key={g.id} className="settings-section">
            <button className="group-head" onClick={() => setOpenGroups({ ...openGroups, [g.id]: !open })}>
              {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <span>{g.title}</span>
              <span className="count">{g.items.length}</span>
              {g.id === "failed" && open && (
                <span
                  className="link small push"
                  onClick={async (e) => {
                    e.stopPropagation();
                    for (const m of g.items) await socket.request({ t: "mcp-toggle", cwd, name: m.name, enabled: false }).catch(() => {});
                    void load();
                    toast(`Turned off ${g.items.length} servers`, "success");
                  }}
                >
                  Turn all off
                </span>
              )}
            </button>
            {open && (
              <>
                {g.desc && <p className="section-desc small">{g.desc}</p>}
                <div className="settings-card">
                  {g.items.map((m) => (
                    <div key={m.name} className="mcp-row">
                      <div className="mcp-main" onClick={() => setExpanded(expanded === m.name ? null : m.name)}>
                        <span className={`dot ${m.status}`} />
                        <span className="mcp-name">{m.name.replace(/^plugin_/, "")}</span>
                        {m.status === "connected" && <span className="muted small">{m.tools} tools</span>}
                        {m.status === "failed" && <span className="muted small ellipsis">{m.error}</span>}
                        <span className="spacer" />
                        {busy === m.name && <Loader2 size={14} className="spin" />}
                        {m.status === "needs-auth" && (
                          <button
                            className="btn small"
                            onClick={(e) => {
                              e.stopPropagation();
                              void act(m.name, { t: "mcp-login" });
                            }}
                          >
                            <LogIn size={14} /> Sign in
                          </button>
                        )}
                        <span onClick={(e) => e.stopPropagation()}>
                          <Switch checked={!m.off && m.status !== "disabled"} onChange={(v) => act(m.name, { t: "mcp-toggle", enabled: v })} label={`Turn ${m.name} on or off`} />
                        </span>
                      </div>
                      {expanded === m.name && (
                        <div className="mcp-detail">
                          <div className="mono small">
                            {m.transport}: {m.target || "–"}
                          </div>
                          {m.error && <div className="error-text small">{m.error}</div>}
                          {m.toolNames.length > 0 && (
                            <div className="tool-chips">
                              {m.toolNames.map((t) => (
                                <span key={t} className="chip small">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                          <button className="link small danger-text" onClick={() => act(m.name, { t: "mcp-remove" })}>
                            <Trash2 size={13} /> Remove (only for connectors added here)
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        );
      })}
      {adding && (
        <AddConnector
          onClose={() => setAdding(false)}
          onAdd={async (name, config) => {
            try {
              const r: any = await socket.request({ t: "mcp-add", cwd, name, config });
              setList(r.servers);
              setAdding(false);
              toast(`Added ${name}`, "success");
            } catch (e: any) {
              toast(e.message, "error");
            }
          }}
        />
      )}
    </>
  );
}

function AddConnector({ onClose, onAdd }: { onClose: () => void; onAdd: (name: string, config: any) => void }) {
  const [kind, setKind] = useState<"http" | "stdio">("http");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [cmd, setCmd] = useState("");
  const submit = () => {
    if (!name.trim()) return;
    if (kind === "http") onAdd(name.trim(), { type: "http", url: url.trim() });
    else {
      const parts = cmd.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((x) => x.replace(/^"|"$/g, "")) ?? [];
      onAdd(name.trim(), { command: parts[0], args: parts.slice(1) });
    }
  };
  return (
    <Modal
      title="Add custom connector"
      onClose={onClose}
      width={500}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={!name.trim() || (kind === "http" ? !url.trim() : !cmd.trim())}>
            Add
          </button>
        </>
      }
    >
      <div className="form">
        <label>Name</label>
        <input className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. github" />
        <label>Type</label>
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "http", label: "Remote URL" },
            { value: "stdio", label: "Local command" },
          ]}
        />
        {kind === "http" ? (
          <>
            <label>Server URL</label>
            <input className="field mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" />
          </>
        ) : (
          <>
            <label>Command</label>
            <input className="field mono" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-filesystem C:\\Projects" />
          </>
        )}
        <p className="muted small">Saved in ~/.localcoder/settings.json. Only add servers you trust: they run with your user rights.</p>
      </div>
    </Modal>
  );
}

function RuleList({ title, desc, rules, onChange, placeholder }: { title: string; desc: string; rules: string[]; onChange: (r: string[]) => void; placeholder: string }) {
  const [v, setV] = useState("");
  return (
    <Row label={title} desc={desc} stack>
      <div className="rules">
        {rules.map((r) => (
          <span key={r} className="chip mono" title={r}>
            <span className="chip-text">{r}</span>
            <button className="chip-x" onClick={() => onChange(rules.filter((x) => x !== r))} aria-label="Remove rule">
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          className="field mono rule-input"
          value={v}
          placeholder={placeholder}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && v.trim()) {
              onChange([...rules, v.trim()]);
              setV("");
            }
          }}
        />
      </div>
    </Row>
  );
}

function Permissions({ s, save }: { s: any; save: (p: any, q?: boolean) => void }) {
  const perm = s.permissions ?? {};
  const set = (k: string, v: any) => save({ permissions: { ...perm, [k]: v } }, true);
  return (
    <>
      <Section title="Default mode" desc="What new chats start with. Switch per chat in the composer, or with Shift+Tab.">
        <Row label="Permission mode">
          <Select value={perm.defaultMode ?? "default"} width={300} placement="bottom-end" onChange={(v) => set("defaultMode", v)} options={MODES.map((m) => ({ value: m.id, label: m.label, description: m.desc }))} />
        </Row>
      </Section>
      {navigator.userAgent.includes("Windows") && (
        <Section title="Administrator rights" desc="Commands that need admin rights (nmap, netsh, services) run in one shared elevated shell instead of a new Windows prompt for every command.">
          <Row label="Admin shell" desc={s.adminTask ? "A scheduled task named “LocalCoder Admin Shell” starts it without a prompt." : undefined}>
            <Select
              value={s.adminShell ?? "session"}
              width={320}
              placement="bottom-end"
              onChange={(v) => save({ adminShell: v })}
              options={[
                { value: "session", label: "Ask once per app start", description: "One Windows prompt the first time it is needed; it stays open until LocalCoder closes." },
                { value: "always", label: "Ask only the very first time", description: "Registers a Windows task with the highest rights, so later starts need no prompt." },
                { value: "off", label: "Off", description: "Windows asks for every command that needs admin rights." },
              ]}
            />
          </Row>
        </Section>
      )}
      <Section title="Rules" desc={<>Rules use the Claude Code syntax, for example <code>Bash(npm run test:*)</code>, <code>Edit(src/**)</code> or <code>WebFetch(domain:github.com)</code>. Press Enter to add.</>}>
        <RuleList title="Always allow" desc="Runs without asking." rules={perm.allow ?? []} onChange={(r) => set("allow", r)} placeholder="Bash(git status)" />
        <RuleList title="Always ask" desc="Asks even in Accept edits mode." rules={perm.ask ?? []} onChange={(r) => set("ask", r)} placeholder="Bash(git push:*)" />
        <RuleList title="Never allow" desc="Blocked, even in Bypass mode." rules={perm.deny ?? []} onChange={(r) => set("deny", r)} placeholder="Read(.env)" />
      </Section>
      {Object.keys(s.hooks ?? {}).length > 0 && (
        <Section title="Hooks">
          {Object.entries(s.hooks).map(([k, n]: [string, any]) => (
            <Row key={k} label={k} desc={`${n} hook${n === 1 ? "" : "s"} configured`} />
          ))}
        </Section>
      )}
    </>
  );
}

function Skills({ session }: { session: any }) {
  const [q, setQ] = useState("");
  if (!session) return <p className="section-desc">Open a project to see its skills and commands.</p>;
  const skills = (session.skills ?? []).filter((x: any) => `${x.name} ${x.description}`.toLowerCase().includes(q.toLowerCase()));
  const cmds = (session.commands ?? []).filter((x: any) => `${x.name} ${x.description}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <p className="section-desc">Skills are instructions LocalCoder loads when a task needs them. They come from ~/.localcoder/skills, ~/.claude/skills, plugins and the project's .claude folder.</p>
      <div className="search-input boxed">
        <Search size={15} className="muted" />
        <input placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Section title={`Skills (${skills.length})`}>
        {skills.length ? skills.map((x: any) => <Row key={x.name} label={x.name} desc={x.description} />) : <Row label="No skills found" />}
      </Section>
      <Section title={`Slash commands (${cmds.length})`}>
        {cmds.map((x: any) => (
          <Row key={x.name} label={<span className="mono">/{x.name}</span>} desc={x.description} />
        ))}
      </Section>
    </>
  );
}

function RemoteSection({ s, save }: { s: any; save: (p: any, q?: boolean) => void }) {
  return (
    <>
      <Section title="Remote Control" desc="Continue a chat on your phone while the model keeps running on this PC. Remote Control is turned on per chat, like in Claude.">
        <Row label="Turn on for new chats" desc="Every new chat is reachable from your phone right away.">
          <Switch checked={!!s.remoteDefault} onChange={(v) => save({ remoteDefault: v })} />
        </Row>
      </Section>
      <Section title="Set up your phone">
        <div className="guide">
          <ol>
            <li>Open a chat and pick <b>Remote Control</b> from the menu under the chat title (or type <code>/remote-control</code>).</li>
            <li>Turn it on. A QR code appears.</li>
            <li>Connect the phone to the same Wi-Fi and scan the code with the camera. The chat opens in the phone browser.</li>
            <li>The first time, Windows asks whether LocalCoder may use the network. Allow it for <b>private networks</b> only.</li>
            <li>Tip: in the phone browser choose <i>Add to Home screen</i> to get an app icon.</li>
          </ol>
          <p className="muted small">From the terminal: run <code>/remote-control</code> inside <code>lc</code> to hand the chat over to the desktop app and get the same QR code there.</p>
        </div>
      </Section>
    </>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Ctrl K", "Search sessions"],
  ["Ctrl Shift O", "New session"],
  ["Ctrl B", "Toggle sidebar"],
  ["Ctrl ,", "Settings"],
  ["Ctrl `", "Toggle terminal"],
  ["Shift Tab", "Cycle permission mode"],
  ["Esc", "Stop the current answer"],
  ["Enter / Shift Enter", "Send / new line"],
  ["/", "Slash commands"],
];

function About({ s }: { s: any }) {
  return (
    <>
      <Section title="LocalCoder">
        <Row label="Version" desc="0.4.0 · Qwen4-35B-A3B" />
        <Row label="Data folder" desc={<span className="mono">{s.paths.home}</span>}>
          {native && (
            <button className="btn small" onClick={() => native.openPath(s.paths.home)}>
              <ExternalLink size={14} /> Open
            </button>
          )}
        </Row>
        <Row label="Settings file" desc={<span className="mono">{s.paths.settings}</span>}>
          {native && (
            <button className="btn small" onClick={() => native.openPath(s.paths.settings)}>
              <ExternalLink size={14} /> Open
            </button>
          )}
        </Row>
      </Section>
      <Section title="Keyboard shortcuts">
        {SHORTCUTS.map(([k, d]) => (
          <Row key={k} label={d}>
            <kbd>{k}</kbd>
          </Row>
        ))}
      </Section>
    </>
  );
}
