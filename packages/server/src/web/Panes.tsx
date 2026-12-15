import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import hljs from "highlight.js/lib/common";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  File,
  Folder,
  FolderTree,
  GitBranch,
  GitCompareArrows,
  Globe,
  ListTodo,
  Loader2,
  PictureInPicture2,
  RotateCw,
  SquareTerminal,
  X,
  Bot,
  CircleDot,
  CheckCircle2,
  Coffee,
  ArrowUp,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiUrl, getJson, native } from "./api";
import { DiffBlock, shortPath, TodoList, toolMeta } from "./Chat";
import { MAIN_MIN, PANE_MIN } from "./layout";
import type { Block } from "./transcript";
import { fmtTokens, fmtWindow, Segmented, Tip } from "./ui";

export type PaneTab = "tasks" | "diff" | "terminal" | "files" | "preview" | "browser";
export const PANES: { id: PaneTab; label: string; shortcut?: string }[] = [
  { id: "tasks", label: "Tasks" },
  { id: "diff", label: "Diff" },
  { id: "terminal", label: "Terminal", shortcut: "Ctrl `" },
  { id: "files", label: "Files" },
  { id: "preview", label: "Preview" },
  { id: "browser", label: "Browser" },
];
const ICON: Record<PaneTab, any> = { tasks: ListTodo, diff: GitCompareArrows, terminal: SquareTerminal, files: FolderTree, preview: Eye, browser: Globe };

export function PaneFrame(p: {
  tab: PaneTab;
  onTab: (t: PaneTab) => void;
  width: number;
  maxWidth?: number;
  onWidth: (w: number) => void;
  onClose: () => void;
  cwd: string;
  session: any;
  blocks: Block[];
  todos: any[];
  busy: boolean;
  turnStart?: number;
  outTokens?: number;
  activity?: { tool: string; label: string; since: number };
  ctx: { used: number; limit: number };
  remoteClient?: boolean;
  standalone?: boolean;
}) {
  const [previewTarget, setPreviewTarget] = useState("");
  const [dragging, setDragging] = useState(false);
  const Icon = ICON[p.tab];
  const label = PANES.find((x) => x.id === p.tab)?.label;

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const w = Math.round(innerWidth - ev.clientX);
      p.onWidth(Math.max(PANE_MIN, Math.min(w, p.maxWidth ?? innerWidth - MAIN_MIN)));
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const popOut = () => {
    const q = new URLSearchParams({ pane: p.tab, cwd: p.cwd, session: p.session?.sessionId ?? "" });
    if (native?.popoutPane) native.popoutPane(`/?${q}`, label);
    else window.open(apiUrl(`/?${q}`), "_blank", "width=720,height=820");
    p.onClose();
  };

  return (
    <section className={`pane ${p.standalone ? "standalone" : ""} ${dragging ? "dragging" : ""}`} style={p.standalone ? undefined : { width: p.width }}>
      {!p.standalone && <div className="pane-resizer" onPointerDown={startDrag} onDoubleClick={() => p.onWidth(0)} title="Drag to resize" />}
      <div className="pane-head">
        <span className="pane-title">
          <Icon size={16} /> {label}
        </span>
        <span className="spacer" />
        {!p.standalone && (
          <Tip text="Open in a separate window">
            <button className="icon-btn" onClick={popOut} aria-label="Pop out">
              <PictureInPicture2 size={16} />
            </button>
          </Tip>
        )}
        {!p.standalone && (
          <Tip text="Close panel">
            <button className="icon-btn" onClick={p.onClose} aria-label="Close panel">
              <X size={17} />
            </button>
          </Tip>
        )}
      </div>
      <div className="pane-body">
        {p.tab === "tasks" && <TasksPane {...p} />}
        {p.tab === "diff" && <DiffPane cwd={p.cwd} blocks={p.blocks} />}
        {p.tab === "terminal" && <TerminalPane cwd={p.cwd} />}
        {p.tab === "files" && (
          <FilesPane
            cwd={p.cwd}
            onPreview={(f) => {
              setPreviewTarget(f);
              p.onTab("preview");
            }}
          />
        )}
        {p.tab === "preview" && <PreviewPane cwd={p.cwd} target={previewTarget} />}
        {p.tab === "browser" && <BrowserPane />}
      </div>
    </section>
  );
}

/** What the agent is doing right now: activity, task list, subagents, background shells. */
function TasksPane({ session, blocks, todos, busy, turnStart, outTokens = 0, activity, ctx }: Parameters<typeof PaneFrame>[0]) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const secs = turnStart ? Math.floor((Date.now() - turnStart) / 1000) : 0;
  const agents = blocks.filter((b) => b.kind === "tool" && b.name === "Task") as Extract<Block, { kind: "tool" }>[];
  const recent = blocks.filter((b) => b.kind === "tool").slice(-8).reverse() as Extract<Block, { kind: "tool" }>[];
  const done = todos.filter((t) => t.status === "completed").length;
  const shells = session?.shells ?? [];
  const A = activity ? toolMeta(activity.tool) : null;
  return (
    <div className="tasks-pane">
      <div className={`status-card ${busy ? "busy" : ""}`}>
        {busy ? <Loader2 size={18} className="spin accent-icon" /> : <Coffee size={18} className="muted" />}
        <div>
          <div className="status-title">{busy ? (A ? `${A.running}` : outTokens ? "Writing the answer" : "Thinking") : "Idle"}</div>
          <div className="status-sub">{busy ? `${secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`} · ${fmtTokens(outTokens)} tokens written` : "Waiting for your next message"}</div>
          {busy && activity?.label && <div className="status-detail mono">{activity.label.slice(0, 160)}</div>}
        </div>
      </div>

      <h4>
        Task list {todos.length > 0 && <span className="muted">{done}/{todos.length}</span>}
      </h4>
      {todos.length ? (
        <>
          <div className="progress">
            <span style={{ width: `${(done / todos.length) * 100}%` }} />
          </div>
          <TodoList todos={todos} />
        </>
      ) : (
        <p className="pane-empty-text">No task list yet. For bigger jobs LocalCoder writes one and checks items off as it works.</p>
      )}

      {agents.length > 0 && (
        <>
          <h4>Subagents</h4>
          {agents.slice(-5).map((a) => (
            <div key={a.key} className="agent-row">
              {a.status === "running" ? <Loader2 size={14} className="spin" /> : <Bot size={14} className="muted" />}
              <span>{a.input?.description ?? a.label}</span>
              {a.status === "running" && a.sub?.length ? <span className="muted small mono">{a.sub[a.sub.length - 1]}</span> : null}
            </div>
          ))}
        </>
      )}

      {shells.length > 0 && (
        <>
          <h4>Background commands</h4>
          {shells.map((s: any) => (
            <div key={s.id} className="agent-row">
              {s.running ? <CircleDot size={14} className="accent-icon" /> : <CheckCircle2 size={14} className="muted" />}
              <span className="mono small">{s.command.slice(0, 90)}</span>
              <span className="muted small">{s.running ? "running" : `exit ${s.exitCode}`}</span>
            </div>
          ))}
        </>
      )}

      <h4>Recent steps</h4>
      {recent.length ? (
        recent.map((b) => {
          const m = toolMeta(b.name);
          const I = m.icon;
          return (
            <div key={b.key} className={`step-row ${b.status}`}>
              {b.status === "running" ? <Loader2 size={13} className="spin" /> : <I size={13} />}
              <span className="step-name">{b.status === "running" ? m.running : m.done}</span>
              <span className="muted small mono">{String(b.label ?? "").slice(0, 70)}</span>
            </div>
          );
        })
      ) : (
        <p className="pane-empty-text">Tool calls appear here as LocalCoder reads, edits and runs things.</p>
      )}

      <h4>This session</h4>
      <div className="kv">
        <span>Context</span>
        <b>
          {fmtTokens(ctx.used)} / {fmtWindow(ctx.limit)}
        </b>
        <span>Your messages</span>
        <b>{blocks.filter((b: any) => b.kind === "user").length}</b>
        <span>Session ID</span>
        <b className="mono small selectable">{session?.sessionId?.slice(0, 8) ?? "–"}</b>
      </div>
    </div>
  );
}

function splitGitDiff(diff: string) {
  const out = new Map<string, string>();
  for (const part of diff.split(/^diff --git /m).slice(1)) {
    const m = part.match(/^a\/(.+?) b\/(.+?)\n/);
    if (m) out.set(m[2], part);
  }
  return out;
}

function UnifiedDiff({ text }: { text: string }) {
  const lines = text.split("\n").filter((l) => !/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity|rename )/.test(l));
  return (
    <div className="diff">
      <pre>
        {lines.slice(1).map((l, i) => (
          <div key={i} className={`dl ${l.startsWith("@@") ? "hunk" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "ctx"}`}>
            <span className="code">{l}</span>
          </div>
        ))}
      </pre>
    </div>
  );
}

function DiffPane({ cwd, blocks }: { cwd: string; blocks: Block[] }) {
  const [view, setView] = useState<"session" | "git">("session");
  const [git, setGit] = useState<any>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [untracked, setUntracked] = useState<Record<string, string>>({});
  const edits = blocks.filter((b) => b.kind === "tool" && (b as any).result?.display?.diff) as any[];
  const perFile = useMemo(() => {
    const m = new Map<string, { before: string; after: string }>();
    for (const e of edits) {
      const d = e.result.display.diff;
      const prev = m.get(d.path);
      m.set(d.path, { before: prev?.before ?? d.before, after: d.after });
    }
    return m;
  }, [edits.length]);
  const load = () => getJson("/api/git", { cwd }).then(setGit).catch(() => setGit({ repo: false, files: [] }));
  useEffect(() => {
    if (view === "git") void load();
  }, [view, cwd, edits.length]);
  const parts = useMemo(() => splitGitDiff(git?.diff ?? ""), [git]);
  const stat = (before: string, after: string) => {
    const a = before.split("\n");
    const b = after.split("\n");
    return { add: Math.max(0, b.length - a.length), del: Math.max(0, a.length - b.length) };
  };
  return (
    <div className="diff-pane">
      <div className="pane-toolbar">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: "session", label: `This session (${perFile.size})` },
            { value: "git", label: "Working tree" },
          ]}
        />
        {view === "git" && (
          <Tip text="Refresh">
            <button className="icon-btn" onClick={load} aria-label="Refresh">
              <RotateCw size={15} />
            </button>
          </Tip>
        )}
      </div>
      {view === "session" ? (
        perFile.size ? (
          [...perFile].map(([path, d]) => {
            const s = stat(d.before, d.after);
            return (
              <div key={path} className="file-diff">
                <button className="file-row" onClick={() => setOpen({ ...open, [path]: !open[path] })}>
                  {open[path] === false ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  <span className="mono">{shortPath(path, cwd)}</span>
                  <span className="spacer" />
                  {native && (
                    <span
                      className="icon-btn tiny"
                      onClick={(e) => {
                        e.stopPropagation();
                        native.openPath(path);
                      }}
                    >
                      <ExternalLink size={13} />
                    </span>
                  )}
                </button>
                {open[path] !== false && <DiffBlock before={d.before} after={d.after} />}
                <span className="hidden">{s.add}</span>
              </div>
            );
          })
        ) : (
          <PaneEmpty icon={GitCompareArrows} title="No changes yet" text="Files LocalCoder edits in this session show up here with their diff." />
        )
      ) : !git ? (
        <div className="pane-empty">
          <Loader2 className="spin" size={18} />
        </div>
      ) : !git.repo ? (
        <PaneEmpty icon={GitBranch} title="Not a git repository" text="Run git init in the project to see a working-tree diff here." />
      ) : git.files.length === 0 ? (
        <PaneEmpty icon={GitBranch} title="Working tree clean" text={`Nothing changed on ${git.branch || "this branch"}.`} />
      ) : (
        <>
          <div className="diff-summary">
            <GitBranch size={14} /> {git.branch || "detached"} · {git.files.length} file{git.files.length > 1 ? "s" : ""} changed ·{" "}
            <span className="plus">+{git.files.reduce((s: number, f: any) => s + f.add, 0)}</span> <span className="minus">−{git.files.reduce((s: number, f: any) => s + f.del, 0)}</span>
          </div>
          {git.files.map((f: any) => (
            <div key={f.path} className="file-diff">
              <button
                className="file-row"
                onClick={() => {
                  setOpen({ ...open, [f.path]: !open[f.path] });
                  if (f.untracked && untracked[f.path] === undefined)
                    getJson("/api/files", { cwd, path: f.path })
                      .then((r) => setUntracked((u) => ({ ...u, [f.path]: r.content ?? "" })))
                      .catch(() => {});
                }}
              >
                {open[f.path] ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className={`file-status ${f.status}`}>{f.status[0].toUpperCase()}</span>
                <span className="mono">{f.path}</span>
                <span className="spacer" />
                <span className="plus">+{f.add}</span>
                <span className="minus">−{f.del}</span>
              </button>
              {open[f.path] && (f.untracked ? untracked[f.path] !== undefined && <DiffBlock before="" after={untracked[f.path]} /> : parts.get(f.path) ? <UnifiedDiff text={parts.get(f.path)!} /> : <div className="muted small pad">Binary or unchanged content.</div>)}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function PaneEmpty({ icon: I, title, text }: { icon: any; title: string; text: string }) {
  return (
    <div className="pane-empty">
      <I size={28} strokeWidth={1.5} />
      <b>{title}</b>
      <span>{text}</span>
    </div>
  );
}

function TerminalPane({ cwd }: { cwd: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({
      fontFamily: "Cascadia Mono, Cascadia Code, Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      // ConPTY repaints the screen itself; xterm must not reflow old lines on top of that
      windowsPty: { backend: "conpty" } as any,
      theme: { background: css.getPropertyValue("--bg-100").trim() || "#262624", foreground: css.getPropertyValue("--text-100").trim() || "#faf9f5", cursor: "#d97757", selectionBackground: "#d9775755" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current!);
    fit.fit();
    const u = new URL(apiUrl("/pty", { cwd }));
    u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(u);
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => term.write(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
    let sent = "";
    const sendSize = () => {
      const size = `${term.cols}x${term.rows}`;
      if (ws.readyState === 1 && size !== sent) ws.send(`\x00resize:${(sent = size)}`);
    };
    ws.onopen = sendSize;
    term.onData((d) => ws.readyState === 1 && ws.send(d));
    // a picture has no text, so xterm would paste nothing: pass Ctrl+V on instead, and programs
    // that read images from the clipboard themselves (lc, Claude Code) pick it up
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt || dt.getData("text/plain")) return;
      if ([...dt.items].some((i) => i.kind === "file" || i.type.startsWith("image/"))) {
        e.preventDefault();
        e.stopPropagation();
        if (ws.readyState === 1) ws.send("\x16");
      }
    };
    const host = ref.current!;
    host.addEventListener("paste", onPaste, true);
    // resize only once the panel has settled, and only when the size in characters changed:
    // every resize makes the shell repaint, which made the text jump and scroll
    let t: any;
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(() => {
        const el = ref.current;
        if (!el || !el.clientWidth || !el.clientHeight) return;
        try {
          const dims = fit.proposeDimensions();
          if (dims && (dims.cols !== term.cols || dims.rows !== term.rows)) fit.fit();
        } catch {}
        sendSize();
      }, 120);
    });
    ro.observe(ref.current!);
    term.focus();
    return () => {
      clearTimeout(t);
      ro.disconnect();
      host.removeEventListener("paste", onPaste, true);
      ws.close();
      term.dispose();
    };
  }, [cwd]);
  return <div className="terminal" ref={ref} />;
}

function FilesPane({ cwd, onPreview }: { cwd: string; onPreview: (path: string) => void }) {
  const [path, setPath] = useState(cwd);
  const [entries, setEntries] = useState<{ name: string; dir: boolean }[]>([]);
  const [file, setFile] = useState<{ path: string; content: string } | null>(null);
  useEffect(() => setPath(cwd), [cwd]);
  useEffect(() => {
    getJson("/api/files", { cwd, path })
      .then((r) => {
        if (r.entries) {
          setEntries(r.entries);
          setFile(null);
        } else setFile(r);
      })
      .catch(() => {});
  }, [path, cwd]);
  const rel = path.slice(cwd.length).replace(/^[\\/]/, "");
  const crumbs = rel ? rel.split(/[\\/]/) : [];
  const highlighted = useMemo(() => {
    if (!file || file.content.length > 300_000) return null;
    try {
      const ext = file.path.split(".").pop() ?? "";
      return hljs.getLanguage(ext) ? hljs.highlight(file.content, { language: ext }).value : hljs.highlightAuto(file.content).value;
    } catch {
      return null;
    }
  }, [file]);
  return (
    <div className="files-pane">
      <div className="crumbs">
        <button className="crumb" onClick={() => setPath(cwd)}>
          {cwd.split(/[\\/]/).pop()}
        </button>
        {crumbs.map((c, i) => (
          <span key={i}>
            <ChevronRight size={12} className="muted" />
            <button className="crumb" onClick={() => setPath([cwd, ...crumbs.slice(0, i + 1)].join("\\"))}>
              {c}
            </button>
          </span>
        ))}
      </div>
      {file ? (
        <>
          <div className="file-actions">
            <button className="btn small" onClick={() => setPath(path.replace(/[\\/][^\\/]+$/, ""))}>
              <ArrowLeft size={14} /> Back
            </button>
            {/\.(html?|svg|png|jpe?g|gif|webp|md)$/i.test(file.path) && (
              <button className="btn small" onClick={() => onPreview(file.path)}>
                <Eye size={14} /> Preview
              </button>
            )}
            {native && (
              <button className="btn small" onClick={() => native.openPath(file.path)}>
                <ExternalLink size={14} /> Open in editor
              </button>
            )}
          </div>
          {highlighted ? <pre className="file-view hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <pre className="file-view">{file.content}</pre>}
        </>
      ) : (
        <ul className="tree">
          {path !== cwd && (
            <li className="dir" onClick={() => setPath(path.replace(/[\\/][^\\/]+$/, ""))}>
              <ArrowUp size={15} /> ..
            </li>
          )}
          {entries.map((e) => (
            <li key={e.name} onClick={() => setPath(`${path}\\${e.name}`)} className={e.dir ? "dir" : "file"}>
              {e.dir ? <Folder size={15} /> : <File size={15} />} {e.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PreviewPane({ cwd, target }: { cwd: string; target: string }) {
  const [url, setUrl] = useState(target);
  const [src, setSrc] = useState("");
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    setUrl(target);
    if (target) setSrc(target);
  }, [target]);
  const resolved = !src ? "" : /^https?:/.test(src) ? src : apiUrl("/api/raw", { cwd, path: src });
  return (
    <div className="preview-pane">
      <div className="urlbar">
        <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && setSrc(url)} placeholder="http://localhost:3000 or a file path" />
        <Tip text="Reload">
          <button className="icon-btn" onClick={() => setNonce(nonce + 1)} aria-label="Reload">
            <RotateCw size={15} />
          </button>
        </Tip>
        {resolved && native && (
          <Tip text="Open in browser">
            <button className="icon-btn" onClick={() => native.openExternal(resolved)} aria-label="Open externally">
              <ExternalLink size={15} />
            </button>
          </Tip>
        )}
      </div>
      {resolved ? <iframe key={nonce} src={resolved} sandbox="allow-scripts allow-forms allow-same-origin" /> : <PaneEmpty icon={Eye} title="Nothing to preview" text="Enter a dev server URL such as http://localhost:5173, or open an HTML file from the Files panel." />}
    </div>
  );
}

function BrowserPane() {
  const [url, setUrl] = useState("https://duckduckgo.com");
  const [current, setCurrent] = useState(url);
  const wv = useRef<any>(null);
  useEffect(() => {
    const el = wv.current;
    if (!el?.addEventListener) return;
    const nav = (e: any) => setUrl(e.url);
    // thin, quiet scrollbars instead of the bright default bars on every site
    const css = () =>
      el.insertCSS?.("::-webkit-scrollbar{width:10px;height:10px;background:transparent}::-webkit-scrollbar-thumb{background:rgba(128,128,128,.45);border-radius:6px;border:2px solid transparent;background-clip:padding-box}::-webkit-scrollbar-thumb:hover{background-color:rgba(128,128,128,.7)}::-webkit-scrollbar-corner,::-webkit-scrollbar-track{background:transparent}").catch?.(() => {});
    el.addEventListener("did-navigate", nav);
    el.addEventListener("did-navigate-in-page", nav);
    el.addEventListener("dom-ready", css);
    return () => {
      el.removeEventListener("did-navigate", nav);
      el.removeEventListener("did-navigate-in-page", nav);
      el.removeEventListener("dom-ready", css);
    };
  }, []);
  const go = () => setCurrent(/^https?:/.test(url) ? url : /^[\w-]+(\.[\w-]+)+/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`);
  return (
    <div className="preview-pane">
      <div className="urlbar">
        <button className="icon-btn" onClick={() => wv.current?.goBack?.()} aria-label="Back">
          <ArrowLeft size={15} />
        </button>
        <button className="icon-btn" onClick={() => wv.current?.goForward?.()} aria-label="Forward">
          <ArrowRight size={15} />
        </button>
        <button className="icon-btn" onClick={() => wv.current?.reload?.()} aria-label="Reload">
          <RotateCw size={15} />
        </button>
        <input
          value={url}
          aria-label="Address"
          placeholder="Search or enter an address"
          onFocus={(e) => e.target.select()}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
        />
      </div>
      {native ? <webview ref={wv} src={current} style={{ flex: 1 }} partition="persist:browser" {...({} as any)} /> : <iframe src={current} />}
    </div>
  );
}
