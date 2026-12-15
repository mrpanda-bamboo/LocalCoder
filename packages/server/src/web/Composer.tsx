import { ArrowUp, Brain, ChevronDown, Folder, FolderOpen, Hand, History, ImagePlus, ListChecks, Mic, Plus, ShieldOff, Square, X, FilePenLine, Settings2, Loader2, BarChart3, Minimize2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { dictate, type DictState, mapPos, newDict, pieces, userEdit } from "./dictation";
import { apiUrl, native } from "./api";
import type { SettingsSection } from "./Settings";
import { projectLabel, SessionPicker, type ProjectSessions } from "./Sidebar";
import { baseName, Dropdown, fmtTokens, fmtWindow, Popover, Switch, Tip, useToast, type MenuEntry } from "./ui";

export const MODES = [
  { id: "default", label: "Ask permissions", short: "Ask permissions", desc: "Asks before editing files or running commands", icon: Hand },
  { id: "acceptEdits", label: "Accept edits", short: "Accept edits", desc: "Edits files without asking; still asks before commands", icon: FilePenLine },
  { id: "plan", label: "Plan mode", short: "Plan mode", desc: "Explores and plans; changes nothing until you approve", icon: ListChecks },
  { id: "bypassPermissions", label: "Bypass permissions", short: "Bypass", desc: "Never asks. Only for trusted, isolated work", icon: ShieldOff },
];

const PROFILE_LABEL: Record<string, string> = { balanced: "Balanced", speed: "Speed", quality: "Quality", "huge-context": "Huge context" };
export const profileLabel = (k: string) => PROFILE_LABEL[k] ?? k;

type Ref = { cwd: string; id: string; title: string };

export function Composer(p: {
  cwd: string;
  session: any;
  busy: boolean;
  mode: string;
  ctx: { used: number; limit: number };
  status: string;
  projects: ProjectSessions[];
  remoteClient: boolean;
  todos: any[];
  onSend: (text: string, images: string[], refs: Ref[]) => void;
  onInterrupt: () => void;
  onMode: (m: string) => void;
  onCommand: (text: string) => void;
  onThinking: (on: boolean) => void;
  onPickFolder: () => void;
  onOpenFolder: (cwd: string) => void;
  onOpenSettings: (s: SettingsSection) => void;
}) {
  const toast = useToast();
  const [input, setInputState] = useState("");
  // the newest text, also for dictation results that arrive between renders
  const inputRef = useRef("");
  const setInput = (v: string) => {
    inputRef.current = v;
    setInputState(v);
  };
  const dict = useRef<DictState | null>(null);
  const [, setDictTick] = useState(0);
  const mic = useRef<MicControl | null>(null);
  const caret = useRef<[number, number] | null>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  // a dictation result changed the text: put the caret back where the user had it
  useLayoutEffect(() => {
    const el = ta.current;
    if (el && caret.current) {
      el.setSelectionRange(caret.current[0], caret.current[1]);
      caret.current = null;
    }
    if (backdrop.current && el) backdrop.current.scrollTop = el.scrollTop;
  });
  const onDictation = (phase: LivePhase, id: number, text: string) => {
    if (phase === "start") {
      dict.current = newDict(inputRef.current);
      return setDictTick((t) => t + 1);
    }
    if (!dict.current) return;
    if (phase === "draft" || phase === "final") {
      const el = ta.current;
      const r = dictate(inputRef.current, dict.current, id, text, phase === "final");
      if (el) caret.current = [mapPos(el.selectionStart, r.change), mapPos(el.selectionEnd, r.change)];
      dict.current = r.dict;
      setInput(r.value);
      return;
    }
    if (phase === "cancel") {
      // Esc: take out the dictated words the user did not touch
      const d = dict.current;
      const ranges = [...d.grey, ...d.open.filter((x) => !x.frozen).map((x) => x.range)].sort((a, b) => b[0] - a[0]);
      let v = inputRef.current;
      for (const [a, b] of ranges) v = v.slice(0, a) + v.slice(b);
      setInput(v);
    }
    // end or cancel: everything is normal text again
    dict.current = null;
    setDictTick((t) => t + 1);
  };
  const [images, setImages] = useState<string[]>([]);
  const [refs, setRefs] = useState<Ref[]>([]);
  const [queue, setQueue] = useState<{ text: string; images: string[]; refs: Ref[] }[]>([]);
  const [menuSel, setMenuSel] = useState(0);
  const [picker, setPicker] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const session = p.session;

  // send queued follow-ups once the current turn ends
  useEffect(() => {
    if (!p.busy && queue.length && session) {
      const [next, ...rest] = queue;
      setQueue(rest);
      p.onSend(next.text, next.images, next.refs);
    }
  }, [p.busy, queue.length, session?.sessionId]);

  useEffect(() => {
    ta.current?.focus();
  }, [session?.sessionId]);

  const resize = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 320) + "px";
  };
  useEffect(resize, [input]);

  const slash = useMemo(() => {
    if (!input.startsWith("/") || input.includes(" ") || !session) return [];
    const q = input.slice(1).toLowerCase();
    return (session.commands as any[]).filter((c) => c.name.toLowerCase().startsWith(q)).slice(0, 9);
  }, [input, session]);
  useEffect(() => setMenuSel(0), [input]);

  const addImageFile = (f: File) => {
    if (!f.type.startsWith("image/")) return toast(`${f.name}: only images can be attached here. Mention files with @path instead.`, "info");
    const r = new FileReader();
    r.onload = () => setImages((xs) => [...xs, String(r.result)]);
    r.readAsDataURL(f);
  };

  const submit = () => {
    const text = input.trim();
    if (!text && !images.length) return;
    if (!session) return;
    // sending ends dictation at once: nothing heard afterwards may land in the next prompt
    if (mic.current?.recording()) mic.current.stop("abort");
    dict.current = null;
    if (p.busy) {
      if (text.startsWith("/")) return toast("Wait for the current answer before running a command.", "info");
      setQueue((q) => [...q, { text, images, refs }]);
    } else p.onSend(text, images, refs);
    setInput("");
    setImages([]);
    setRefs([]);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (slash.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setMenuSel((s) => (s + (e.key === "ArrowDown" ? 1 : -1) + slash.length) % slash.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && input.slice(1) !== slash[menuSel].name)) {
        e.preventDefault();
        const c = slash[menuSel];
        if (e.key === "Enter" && !c.args) {
          setInput("");
          p.onSend("/" + c.name, [], []);
        } else setInput("/" + c.name + " ");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
    if (e.key === "Escape" && p.busy) p.onInterrupt();
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      const order = ["default", "acceptEdits", "plan"];
      p.onMode(order[(order.indexOf(p.mode) + 1) % order.length]);
    }
  };

  // no project yet: the composer itself offers to open one
  if (!p.cwd)
    return (
      <div className="composer no-folder">
        <div className="no-folder-row">
          <FolderOpen size={18} className="muted" />
          <span>
            {p.remoteClient ? "Or start a new chat in a project:" : "Choose a project folder to start."}{" "}
            {!p.remoteClient && (
              <button className="link" onClick={p.onPickFolder}>
                Open a folder…
              </button>
            )}
          </span>
        </div>
        {p.projects.length > 0 && (
          <div className="recent-folders">
            {p.projects.slice(0, 6).map((pr) => (
              <button key={pr.cwd} className="chip" onClick={() => p.onOpenFolder(pr.cwd)} title={pr.cwd}>
                <Folder size={13} /> {projectLabel(pr)}
              </button>
            ))}
          </div>
        )}
      </div>
    );

  const mode = MODES.find((m) => m.id === p.mode) ?? MODES[0];
  const ModeIcon = mode.icon;
  const empty = !input.trim() && !images.length;
  const projectName = projectLabel(p.projects.find((x) => x.cwd === p.cwd) ?? { cwd: p.cwd });
  const openTodos = p.todos.filter((t) => t.status !== "completed");
  const current = p.todos.find((t) => t.status === "in_progress");

  return (
    <>
      {openTodos.length > 0 && (
        <div className="todo-strip">
          <ListChecks size={14} />
          <span>
            {p.todos.length - openTodos.length}/{p.todos.length} tasks
          </span>
          {current && <span className="todo-current">· {current.activeForm || current.content}</span>}
        </div>
      )}
      {queue.length > 0 && (
        <div className="queue">
          {queue.map((q, i) => (
            <span key={i} className="chip">
              Queued: {q.text.slice(0, 60) || "(image)"}
              <button className="chip-x" onClick={() => setQueue(queue.filter((_, j) => j !== i))} aria-label="Remove">
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div
        className={`composer mode-${p.mode} ${dragOver ? "drag" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          for (const f of e.dataTransfer.files) addImageFile(f);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) ta.current?.focus();
        }}
      >
        {slash.length > 0 && (
          <div className="slash-menu">
            {slash.map((c: any, i: number) => (
              <button
                key={c.name}
                className={i === menuSel ? "sel" : ""}
                onMouseEnter={() => setMenuSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setInput("/" + c.name + " ");
                  ta.current?.focus();
                }}
              >
                <span className="slash-name">/{c.name}</span>
                {c.args && <span className="slash-args">{c.args}</span>}
                <span className="slash-desc">{c.description}</span>
              </button>
            ))}
          </div>
        )}
        {(images.length > 0 || refs.length > 0) && (
          <div className="attachments">
            {images.map((src, i) => (
              <span key={i} className="att">
                <img src={src} alt="" />
                <button onClick={() => setImages(images.filter((_, j) => j !== i))} aria-label="Remove image">
                  <X size={12} />
                </button>
              </span>
            ))}
            {refs.map((r) => (
              <span key={r.id} className="chip ref-chip">
                <History size={13} /> {r.title}
                <button className="chip-x" onClick={() => setRefs(refs.filter((x) => x.id !== r.id))} aria-label="Remove reference">
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className={`ta-wrap ${dict.current ? "dictating" : ""}`}>
          {dict.current && (
            <div ref={backdrop} className="ta-backdrop" aria-hidden="true">
              {pieces(input, dict.current).map((x, i) => (x.grey ? <span key={i} className="dictated">{x.text}</span> : <span key={i}>{x.text}</span>))}
              {"\u200b"}
            </div>
          )}
        <textarea
          ref={ta}
          value={input}
          rows={1}
          placeholder={p.busy ? "Queue a follow-up… (Esc to stop)" : session?.messages?.length ? "Reply to LocalCoder…" : "How can I help you today?"}
          onScroll={(e) => backdrop.current && (backdrop.current.scrollTop = e.currentTarget.scrollTop)}
          onChange={(e) => {
            if (dict.current) dict.current = userEdit(dict.current, inputRef.current, e.target.value);
            setInput(e.target.value);
          }}
          onKeyDown={onKey}
          onPaste={(e) => {
            for (const it of e.clipboardData.items)
              if (it.type.startsWith("image/")) {
                e.preventDefault();
                addImageFile(it.getAsFile()!);
              }
          }}
        />
        </div>
        <div className="composer-bar">
          <Dropdown
            placement="top-start"
            width={260}
            items={[
              { label: "Add photos", description: "PNG, JPG, GIF or WebP; also paste or drop", icon: <ImagePlus size={16} />, onClick: () => fileInput.current?.click() },
              { label: "Reference a session", description: "Send an earlier chat along as context", icon: <History size={16} />, onClick: () => setPicker(true) },
            ]}
            button={({ toggle, ref }) => (
              <Tip text="Add photos or context">
                <button ref={ref} className="cbtn" onClick={toggle} aria-label="Add">
                  <Plus size={18} />
                </button>
              </Tip>
            )}
          />
          <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => [...(e.target.files ?? [])].forEach(addImageFile)} />
          {!p.remoteClient && (
            <Dropdown
              placement="top-start"
              width={280}
              items={(): MenuEntry[] => [
                { header: "Project folder" },
                ...p.projects.slice(0, 8).map((pr) => ({ label: projectLabel(pr), description: pr.cwd, icon: <Folder size={16} />, checked: pr.cwd === p.cwd, onClick: () => pr.cwd !== p.cwd && p.onOpenFolder(pr.cwd) })),
                { divider: true },
                { label: "Open folder…", icon: <FolderOpen size={16} />, onClick: p.onPickFolder },
              ]}
              button={({ toggle, ref }) => (
                <Tip text={`${p.cwd}\nSwitching starts a new session`}>
                  <button ref={ref} className="cpill" onClick={toggle}>
                    <Folder size={14} />
                    <span className="cpill-text">{projectName}</span>
                  </button>
                </Tip>
              )}
            />
          )}
          <Dropdown
            placement="top-start"
            width={320}
            items={MODES.map((m) => ({
              label: m.label,
              description: m.desc,
              icon: <m.icon size={16} />,
              checked: m.id === p.mode,
              danger: m.id === "bypassPermissions",
              onClick: () => p.onMode(m.id),
            }))}
            button={({ toggle, ref }) => (
              <Tip text="Permission mode  Shift+Tab">
                <button ref={ref} className={`cpill mode-pill ${p.mode}`} onClick={toggle}>
                  <ModeIcon size={14} />
                  <span className="cpill-text">{mode.short}</span>
                </button>
              </Tip>
            )}
          />
          <span className="spacer" />
          {!!navigator.mediaDevices && <MicButton onLive={onDictation} control={mic} />}
          <ContextRing ctx={p.ctx} session={session} onCompact={() => p.onCommand("/compact")} onOpenSettings={p.onOpenSettings} />
          {session && <ModelMenu session={session} onCommand={p.onCommand} onThinking={p.onThinking} onOpenSettings={p.onOpenSettings} />}
          {p.busy && !empty && (
            <Tip text="Queue message  Enter">
              <button className="send queue" onClick={submit} disabled={!session} aria-label="Queue message">
                <ArrowUp size={18} strokeWidth={2.4} />
              </button>
            </Tip>
          )}
          {p.busy ? (
            <Tip text="Stop  Esc">
              <button className="send stop" onClick={p.onInterrupt} aria-label="Stop">
                <Square size={13} fill="currentColor" />
              </button>
            </Tip>
          ) : (
            <Tip text="Send  Enter">
              <button className="send" onClick={submit} disabled={empty || !session} aria-label="Send">
                <ArrowUp size={18} strokeWidth={2.4} />
              </button>
            </Tip>
          )}
        </div>
      </div>
      {picker && (
        <SessionPicker
          projects={p.projects}
          exclude={session?.sessionId}
          onClose={() => setPicker(false)}
          onPick={(r) => {
            setPicker(false);
            if (!refs.some((x) => x.id === r.id)) setRefs([...refs, r]);
          }}
        />
      )}
    </>
  );
}

function ModelMenu({ session, onCommand, onThinking, onOpenSettings }: { session: any; onCommand: (t: string) => void; onThinking: (on: boolean) => void; onOpenSettings: (s: SettingsSection) => void }) {
  const profiles = Object.entries(session.profiles ?? {}) as [string, any][];
  return (
    <Dropdown
      placement="top-end"
      width={320}
      items={(): MenuEntry[] => [
        { header: "Qwen4-35B-A3B · local" },
        ...profiles.map(([k, v]) => ({
          label: profileLabel(k),
          description: `${v.description}`,
          checked: k === session.profile,
          onClick: () => k !== session.profile && onCommand(`/model ${k}`),
        })),
        { divider: true },
        {
          label: "Extended thinking",
          description: "Reasons step by step before it answers. Better for hard problems, slower to start.",
          icon: <Brain size={16} />,
          keepOpen: true,
          onClick: () => onThinking(!session.thinking),
          trailing: <Switch checked={!!session.thinking} onChange={onThinking} label="Extended thinking" />,
        },
        { divider: true },
        { label: "Model settings…", icon: <Settings2 size={16} />, onClick: () => onOpenSettings("model") },
      ]}
      button={({ toggle, ref, open }) => (
        <button ref={ref} className={`model-btn ${open ? "open" : ""}`} onClick={toggle}>
          <span className="model-label">
            <span className="model-family">Qwen4 </span>
            {profileLabel(session.profile)}
          </span>
          {session.thinking && (
            <Tip text="Extended thinking is on">
              <Brain size={13} className="accent-icon" />
            </Tip>
          )}
          <ChevronDown size={14} />
        </button>
      )}
    />
  );
}

const CONTEXT_SIZES = [32768, 65536, 131072, 196608, 262144];

/** Round context gauge like Claude's usage ring, for tokens in the context window. */
function ContextRing({ ctx, session, onCompact, onOpenSettings }: { ctx: { used: number; limit: number }; session: any; onCompact: () => void; onOpenSettings: (s: SettingsSection) => void }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const [changing, setChanging] = useState<number | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const toast = useToast();
  const pct = ctx.limit ? Math.min(1, ctx.used / ctx.limit) : 0;
  const r = 7;
  const c = 2 * Math.PI * r;
  const level = pct > 0.8 ? "high" : pct > 0.6 ? "mid" : "";
  const setSize = async (n: number) => {
    setChanging(n);
    try {
      await fetch(apiUrl("/api/settings"), { method: "POST", body: JSON.stringify({ contextLength: n }), headers: { "Content-Type": "application/json" } });
      toast(`Reloading the model with ${fmtWindow(n)} context…`, "info");
    } catch (e: any) {
      toast(e.message, "error");
    }
    setTimeout(() => setChanging(null), 1500);
  };
  return (
    <>
      <button ref={ref} className={`ring-btn ${level}`} onClick={() => setOpen(!open)} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} aria-label="Context window">
        <svg width="20" height="20" viewBox="0 0 20 20">
          <circle cx="10" cy="10" r={r} className="ring-track" />
          <circle cx="10" cy="10" r={r} className="ring-fill" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} transform="rotate(-90 10 10)" />
        </svg>
      </button>
      <Popover anchor={ref.current} open={hover && !open} onClose={() => setHover(false)} placement="top-end" className="ring-tip">
        <div className="ring-tip-body">
          <b>
            {fmtTokens(ctx.used)} / {fmtWindow(ctx.limit)} tokens
          </b>
          <span>{Math.round(pct * 100)}% of the context window · click for details</span>
        </div>
      </Popover>
      <Popover anchor={ref.current} open={open} onClose={() => setOpen(false)} placement="top-end" width={330}>
        <div className="ctx-pop">
          <div className="ctx-pop-head">
            <span>Context window</span>
            <span className="muted">{Math.round(pct * 100)}%</span>
          </div>
          <div className="ctx-bar">
            <span className={level} style={{ width: `${pct * 100}%` }} />
            <i style={{ left: "80%" }} title="Auto-compact" />
          </div>
          <div className="ctx-rows">
            <div>
              <span>In context now</span>
              <b>{ctx.used.toLocaleString()} tokens</b>
            </div>
            <div>
              <span>Window size</span>
              <b>{fmtWindow(ctx.limit)} ({ctx.limit.toLocaleString()} tokens)</b>
            </div>
            {session?.lastUsage && (
              <div>
                <span>Last reply</span>
                <b>{session.lastUsage.completion_tokens?.toLocaleString()} tokens out</b>
              </div>
            )}
            <div className="muted small">At 80% the conversation is summarized automatically so it keeps fitting.</div>
          </div>
          <div className="ctx-pop-section">Window size</div>
          <div className="ctx-sizes">
            {CONTEXT_SIZES.map((n) => (
              <button key={n} className={`chip ${n === ctx.limit ? "on" : ""}`} onClick={() => n !== ctx.limit && setSize(n)} disabled={changing !== null}>
                {changing === n ? <Loader2 size={12} className="spin" /> : null}
                {fmtWindow(n)}
              </button>
            ))}
          </div>
          <div className="muted small">Changing it reloads the model (about 20 s). Bigger windows use more video memory and get slower when full.</div>
          <div className="ctx-actions">
            <button
              className="btn"
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
            >
              <Minimize2 size={14} /> Compact now
            </button>
            <button
              className="btn"
              onClick={() => {
                setOpen(false);
                onOpenSettings("usage");
              }}
            >
              <BarChart3 size={14} /> Usage
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}

/** Dictation with the local Whisper server, with a live input level so you can see the microphone works. */
type LivePhase = "start" | "draft" | "final" | "end" | "cancel";
export type MicControl = { stop: (how: "finish" | "cancel" | "abort") => void; recording: () => boolean };

/**
 * Live dictation, like the Claude app: the words show up in the prompt while you speak.
 * Audio is cut into phrases at short pauses. While a phrase is still being spoken it is
 * re-transcribed about once a second with quick greedy decoding (a draft); when the pause
 * comes, the phrase is transcribed once more, carefully, and that text replaces the draft.
 */
function MicButton({ onLive, control }: { onLive: (phase: LivePhase, id: number, text: string) => void; control?: React.MutableRefObject<MicControl | null> }) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "recording" | "working">("idle");
  const [level, setLevel] = useState(0);
  const live = useRef(onLive);
  live.current = onLive;
  const stopRef = useRef<(how: "finish" | "cancel" | "abort") => void>(() => {});
  const stateRef = useRef(state);
  stateRef.current = state;
  if (control) control.current = { stop: (how) => stopRef.current(how), recording: () => stateRef.current !== "idle" };

  const start = async () => {
    let stream: MediaStream;
    try {
      const deviceId = localStorage.getItem("lc_mic") || undefined;
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true } });
    } catch (e: any) {
      const msg = e?.name === "NotAllowedError" ? "Microphone access was blocked. Allow it in Windows Settings › Privacy › Microphone." : e?.name === "NotFoundError" ? "No microphone found." : e.message || "Microphone not available";
      return toast(msg, "error");
    }
    const ctx = new AudioContext({ sampleRate: 16000 });
    const rate = ctx.sampleRate;
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    src.connect(proc);
    proc.connect(ctx.destination); // the processor only runs while connected; it outputs silence

    // the phrase being spoken (seg, number segId); finished phrases are transcribed carefully in order
    const finalText: string[] = [];
    let seg: Float32Array[] = [];
    let segLen = 0;
    let speech = false;
    let quietMs = 0;
    let segId = 0;
    let draft = "";
    let draftBusy = false;
    let language: string | undefined;
    let peak = 0;
    let finals: Promise<void> = Promise.resolve();
    let aborted = false;
    const failures: string[] = [];

    const emit = (phase: LivePhase, id: number, text: string) => !aborted && live.current(phase, id, text);
    const context = () => finalText.join(" ").slice(-300);
    const samples = () => {
      const out = new Float32Array(segLen);
      let o = 0;
      for (const c of seg) out.set(c, o), (o += c.length);
      return out;
    };
    const ask = async (audio: Float32Array, fast: boolean) => {
      // drafts reuse the language of the last phrase; each finished phrase detects its own (German and English may mix)
      const q = new URLSearchParams({ pcm: "1", rate: String(rate), ...(fast ? { fast: "1" } : {}), ...(fast && language ? { language } : {}) });
      const res = await fetch(apiUrl(`/api/transcribe?${q}`), { method: "POST", body: audio.buffer as ArrayBuffer, headers: context() ? { "X-Prompt": encodeURIComponent(context()) } : {} });
      const j = await res.json();
      if (j.error) throw new Error(j.error);
      return j as { text: string; language?: string; silent?: boolean };
    };
    const closePhrase = () => {
      if (!speech) return;
      const audio = samples();
      const id = segId;
      const draftText = draft;
      segId++;
      seg = [];
      segLen = 0;
      speech = false;
      quietMs = 0;
      draft = "";
      finals = finals.then(async () => {
        let text = draftText;
        try {
          const r = await ask(audio, false);
          if (r.language) language = r.language;
          text = r.silent ? "" : r.text.trim();
        } catch (e: any) {
          failures.push(e.message);
        }
        if (text) finalText.push(text);
        emit("final", id, text);
      });
    };
    const draftTick = async () => {
      if (!speech || draftBusy || segLen < rate * 0.6) return;
      draftBusy = true;
      const id = segId;
      try {
        const r = await ask(samples(), true);
        if (id === segId && !r.silent) (draft = r.text.trim()), emit("draft", id, draft);
      } catch (e: any) {
        failures.push(e.message);
      }
      draftBusy = false;
    };

    proc.onaudioprocess = (e) => {
      const d = new Float32Array(e.inputBuffer.getChannelData(0));
      let sum = 0;
      for (const v of d) sum += v * v;
      const rms = Math.sqrt(sum / d.length);
      peak = Math.max(peak, rms);
      setLevel(Math.min(1, rms * 8));
      seg.push(d);
      segLen += d.length;
      if (rms > 0.012) (speech = true), (quietMs = 0);
      else quietMs += (d.length / rate) * 1000;
      if (!speech && segLen > rate * 0.5) {
        // nothing said yet: keep only the last half second, so a phrase starts just before the speech
        while (segLen - seg[0].length > rate * 0.5) segLen -= seg.shift()!.length;
      }
      if (speech && (quietMs >= 650 || segLen >= rate * 20)) closePhrase();
    };
    const drafts = setInterval(draftTick, 900);
    let ended = false;

    stopRef.current = async (how) => {
      if (ended) return;
      ended = true;
      clearInterval(drafts);
      proc.onaudioprocess = null;
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
      setLevel(0);
      if (how !== "finish") {
        // abort: the prompt was sent, nothing may follow it; cancel: Esc, the dictated words go away
        if (how === "cancel") live.current("cancel", 0, "");
        aborted = true;
        setState("idle");
        return;
      }
      setState("working");
      closePhrase();
      await finals;
      const final = finalText.join(" ");
      if (!aborted) live.current("end", 0, final);
      aborted = true;
      setState("idle");
      if (failures.length && !final) toast(`Dictation failed: ${failures[0]}`, "error");
      else if (!final && peak < 0.01) toast("The microphone delivered silence. Pick the right input in Settings › General › Microphone, or check Windows sound settings.", "error");
      else if (!final) toast("No speech recognized. Speak a little louder or closer to the microphone.", "info");
    };
    live.current("start", 0, "");
    setState("recording");
  };
  const stop = (cancel = false) => stopRef.current(cancel ? "cancel" : "finish");
  useEffect(() => {
    if (state !== "recording") return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && stop(true);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [state]);
  useEffect(() => () => stopRef.current("abort"), []);

  if (state === "recording")
    return (
      <div className="rec-pill">
        <span className="rec-dot" />
        <span className="rec-bars">
          {[0.5, 0.8, 1, 0.8, 0.5].map((m, i) => (
            <i key={i} style={{ height: `${4 + Math.min(14, level * 14 * m * (0.7 + Math.random() * 0.6))}px` }} />
          ))}
        </span>
        <Tip text="Cancel  Esc">
          <button className="icon-btn tiny" onClick={() => stop(true)} aria-label="Cancel dictation">
            <X size={14} />
          </button>
        </Tip>
        <Tip text="Done: the words become normal text">
          <button className="rec-stop" onClick={() => stop(false)} aria-label="Stop dictation">
            <Mic size={14} />
          </button>
        </Tip>
      </div>
    );
  return (
    <Tip text={state === "working" ? "Finishing the last words…" : "Dictate: words appear as you speak (local Whisper, German or English)"}>
      <button className="cbtn" onClick={start} disabled={state === "working"} aria-label="Dictate">
        {state === "working" ? <Loader2 size={17} className="spin" /> : <Mic size={17} />}
      </button>
    </Tip>
  );
}
