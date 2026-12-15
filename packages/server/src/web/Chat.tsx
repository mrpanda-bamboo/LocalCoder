import { diffLines, structuredPatch } from "diff";
import {
  AppWindow,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  FilePlus2,
  FilePenLine,
  FolderSearch,
  Globe,
  ListChecks,
  ListTodo,
  MessageCircleQuestion,
  Monitor,
  Plug,
  ScanSearch,
  Search,
  ShieldAlert,
  Sparkles,
  SquareTerminal,
  Volume2,
  Wrench,
  Square,
  CircleAlert,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { apiUrl } from "./api";
import { md, onCopyClick } from "./markdown";
import { resultText, type Block } from "./transcript";
import { copyText, Logo } from "./ui";

/** Added and removed line counts, for the header of a collapsed edit. */
function diffCounts(before: string, after: string) {
  let add = 0;
  let del = 0;
  for (const part of diffLines(before ?? "", after ?? "")) {
    if (part.added) add += part.count ?? 0;
    else if (part.removed) del += part.count ?? 0;
  }
  return { add, del };
}

export function DiffBlock({ before, after, path, compact }: { before: string; after: string; path?: string; compact?: boolean }) {
  const p = structuredPatch(path ?? "a", path ?? "b", before, after, "", "", { context: 3 });
  let add = 0;
  let del = 0;
  const rows: { k: string; n: string; t: string }[] = [];
  for (const h of p.hunks) {
    if (rows.length) rows.push({ k: "gap", n: "", t: "" });
    let o = h.oldStart;
    let n = h.newStart;
    for (const l of h.lines) {
      const k = l[0];
      if (k === "\\") continue;
      if (k === "+") add++;
      if (k === "-") del++;
      rows.push({ k: k === "+" ? "add" : k === "-" ? "del" : "ctx", n: String(k === "-" ? o++ : k === "+" ? n++ : (o++, n++)), t: l.slice(1) });
    }
  }
  return (
    <div className={`diff ${compact ? "compact" : ""}`}>
      {path && (
        <div className="diff-head">
          <span className="mono">{path}</span>
          <span className="diff-stat">
            <span className="plus">+{add}</span> <span className="minus">−{del}</span>
          </span>
        </div>
      )}
      <pre>
        {rows.map((r, i) =>
          r.k === "gap" ? (
            <div key={i} className="dl gap">
              ⋯
            </div>
          ) : (
            <div key={i} className={`dl ${r.k}`}>
              <span className="ln">{r.n}</span>
              <span className="sign">{r.k === "add" ? "+" : r.k === "del" ? "−" : " "}</span>
              <span className="code">{r.t}</span>
            </div>
          ),
        )}
      </pre>
    </div>
  );
}

const TOOL: Record<string, { icon: any; done: string; running: string }> = {
  Read: { icon: FileText, done: "Read", running: "Reading" },
  Write: { icon: FilePlus2, done: "Wrote", running: "Writing" },
  Edit: { icon: FilePenLine, done: "Edited", running: "Editing" },
  NotebookEdit: { icon: FilePenLine, done: "Edited notebook", running: "Editing notebook" },
  Bash: { icon: SquareTerminal, done: "Ran", running: "Running" },
  PowerShell: { icon: SquareTerminal, done: "Ran", running: "Running" },
  BashOutput: { icon: SquareTerminal, done: "Checked output", running: "Checking output" },
  KillShell: { icon: Square, done: "Stopped shell", running: "Stopping shell" },
  Grep: { icon: Search, done: "Searched", running: "Searching" },
  Glob: { icon: FolderSearch, done: "Found files", running: "Finding files" },
  CodebaseSearch: { icon: ScanSearch, done: "Searched codebase", running: "Searching codebase" },
  WebFetch: { icon: Globe, done: "Fetched", running: "Fetching" },
  WebSearch: { icon: Globe, done: "Searched the web", running: "Searching the web" },
  TodoWrite: { icon: ListTodo, done: "Updated tasks", running: "Updating tasks" },
  Task: { icon: Bot, done: "Agent", running: "Agent working" },
  Skill: { icon: Sparkles, done: "Loaded skill", running: "Loading skill" },
  AskUserQuestion: { icon: MessageCircleQuestion, done: "Asked", running: "Asking" },
  ExitPlanMode: { icon: ListChecks, done: "Proposed a plan", running: "Planning" },
  ToolSearch: { icon: Wrench, done: "Loaded tools", running: "Loading tools" },
  Browser: { icon: AppWindow, done: "Browser", running: "Browsing" },
  Computer: { icon: Monitor, done: "Computer", running: "Using the computer" },
};

export function toolMeta(name: string) {
  if (name.startsWith("mcp__")) {
    const [, server, tool] = name.split("__");
    return { icon: Plug, done: `${server} · ${tool}`, running: `${server} · ${tool}` };
  }
  return TOOL[name] ?? { icon: Wrench, done: name, running: name };
}

export function shortPath(p: string, cwd?: string) {
  let s = String(p ?? "");
  if (cwd && s.toLowerCase().startsWith(cwd.toLowerCase())) s = s.slice(cwd.length).replace(/^[\\/]/, "");
  const parts = s.split(/[\\/]/);
  return parts.length > 4 ? "…/" + parts.slice(-3).join("/") : parts.join("/");
}

const ToolBlock = memo(function ToolBlock({ b, cwd }: { b: Extract<Block, { kind: "tool" }>; cwd: string }) {
  const [open, setOpen] = useState(false);
  const diff = b.result?.display?.diff;
  const text = resultText(b.result);
  const meta = toolMeta(b.name);
  const Icon = meta.icon;
  const summary = b.result?.display?.summary ?? (b.status === "error" ? text.split("\n")[0].slice(0, 160) : "");
  const isPath = ["Read", "Write", "Edit", "NotebookEdit"].includes(b.name);
  const label = isPath ? shortPath(b.label, cwd) : b.name === "TodoWrite" ? "" : b.label;
  // file edits start folded like the other tools: the header shows +/- lines, a click shows the code
  const counts = useMemo(() => (diff ? diffCounts(diff.before, diff.after) : null), [diff]);
  return (
    <div className={`tool ${b.status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{b.status === "running" ? <span className="tool-spin" /> : b.status === "error" ? <CircleAlert size={15} /> : <Icon size={15} />}</span>
        <span className="tool-name">{b.status === "running" ? meta.running : meta.done}</span>
        {label && <span className={`tool-label ${isPath || b.name === "Bash" || b.name === "PowerShell" ? "mono" : ""}`}>{label}</span>}
        {counts && (
          <span className="diff-stat tool-diff-stat">
            <span className="plus">+{counts.add}</span> <span className="minus">−{counts.del}</span>
          </span>
        )}
        {summary && <span className="tool-summary">{summary}</span>}
        <span className="chev">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
      </button>
      {b.sub && b.status === "running" && (
        <div className="tool-sub">
          {b.sub.map((s, i) => (
            <div key={i}>{s}</div>
          ))}
        </div>
      )}
      {b.name === "TodoWrite" && b.input?.todos && <TodoList todos={b.input.todos} />}
      {open && diff && <DiffBlock before={diff.before} after={diff.after} path={shortPath(diff.path, cwd)} />}
      {open && !diff && (
        <div className="tool-body">
          {b.name === "Bash" || b.name === "PowerShell" ? <pre className="cmd">{b.input?.command}</pre> : <pre className="input">{JSON.stringify(b.input, null, 2)}</pre>}
          {text && <pre className="output">{text.slice(0, 20000)}</pre>}
        </div>
      )}
    </div>
  );
});

export function TodoList({ todos }: { todos: any[] }) {
  return (
    <ul className="todos">
      {todos.map((t: any, i: number) => (
        <li key={i} className={t.status}>
          <span className="box">{t.status === "completed" ? <Check size={11} strokeWidth={3} /> : t.status === "in_progress" ? <span className="half" /> : null}</span>
          <span>{t.status === "in_progress" ? t.activeForm || t.content : t.content}</span>
        </li>
      ))}
    </ul>
  );
}

function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`thinking ${open ? "open" : ""}`}>
      <button onClick={() => setOpen(!open)}>
        <Brain size={14} className={streaming ? "pulse" : ""} />
        <span>{streaming ? "Thinking…" : "Thought process"}</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  );
}

/** Markdown is the costly part of a render: only redo it when this answer's text changed. */
const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <div className="md response" dangerouslySetInnerHTML={{ __html: md(text) }} />;
});

/** Your own message: copy it, edit it, or send it again (everything after it is replaced, like in Claude). */
function UserMessage({ b, canResend, onResend }: { b: Extract<Block, { kind: "user" }>; canResend: boolean; onResend?: (text: string, images: string[]) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(b.text);
  const [copied, setCopied] = useState(false);
  const submit = () => {
    if (!draft.trim()) return;
    setEditing(false);
    onResend?.(draft.trim(), b.images);
  };
  if (editing)
    return (
      <div className="msg user editing">
        <div className="bubble edit-bubble">
          <textarea
            autoFocus
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            value={draft}
            rows={Math.min(12, Math.max(2, draft.split("\n").length))}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="edit-actions">
            <button className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="btn primary" disabled={!draft.trim() || !canResend} onClick={submit}>
              Send
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <div className="msg user">
      <div className="bubble">
        {b.images.length > 0 && (
          <div className="bubble-images">
            {b.images.map((src, i) => (
              <img key={i} src={src} className="thumb" alt="" />
            ))}
          </div>
        )}
        {b.text && <div className="user-text">{b.text}</div>}
      </div>
      <div className="msg-actions user-actions">
        <button
          className="icon-btn small"
          title={copied ? "Copied" : "Copy"}
          onClick={() => {
            copyText(b.text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
        {onResend && !b.command && (
          <>
            <button
              className="icon-btn small"
              title="Edit"
              disabled={!canResend}
              onClick={() => {
                setDraft(b.text);
                setEditing(true);
              }}
            >
              <Pencil size={14} />
            </button>
            <button className="icon-btn small" title="Send again" disabled={!canResend} onClick={() => onResend(b.text, b.images)}>
              <RotateCcw size={14} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function Transcript({ blocks, cwd, busy = false, onResend }: { blocks: Block[]; cwd: string; busy?: boolean; onResend?: (index: number, text: string, images: string[]) => void }) {
  // the n-th prompt of the chat (slash commands are not prompts); the server goes back to just before it
  const promptIndex = new Map<string, number>();
  let n = 0;
  for (const b of blocks) if (b.kind === "user" && !b.command) promptIndex.set(b.key, n++);
  const lastPrompt = [...blocks].reverse().find((b) => b.kind === "user" && !b.command) as Extract<Block, { kind: "user" }> | undefined;
  return (
    <div className="transcript" onClick={onCopyClick}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "user":
            return <UserMessage key={b.key} b={b} canResend={!busy} onResend={onResend ? (text, images) => onResend(promptIndex.get(b.key) ?? 0, text, images) : undefined} />;
          case "assistant":
            return (
              <div key={b.key} className="msg assistant">
                {b.reasoning && <Thinking text={b.reasoning} streaming={b.streaming && !b.text} />}
                {b.text && <Markdown text={b.text} />}
                {b.text && !b.streaming && <MessageActions text={b.text} speed={b.tokensPerSecond} />}
              </div>
            );
          case "tool":
            return <ToolBlock key={b.key} b={b} cwd={cwd} />;
          case "note":
            return (
              <div key={b.key} className={`note ${b.color ?? ""}`}>
                <pre>{b.text}</pre>
                {/* after an error at the end of the chat: send the last prompt again */}
                {b.color === "error" && onResend && lastPrompt && !busy && !blocks.slice(i + 1).some((x) => x.kind === "user" || x.kind === "assistant") && (
                  <button className="btn retry-btn" onClick={() => onResend(promptIndex.get(lastPrompt.key) ?? 0, lastPrompt.text, lastPrompt.images)}>
                    <RotateCcw size={14} /> Retry
                  </button>
                )}
              </div>
            );
        }
      })}
    </div>
  );
}

/** "Working…" line under the transcript, like Claude Code's spinner row. */
export function WorkingLine({ since, tokens, activity, status, rate }: { since?: number; tokens: number; activity?: { tool: string; label: string }; status?: string; rate?: { current: { t: number; n: number }[] } }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 500);
    return () => clearInterval(t);
  }, []);
  // current writing speed: tokens streamed in the last two seconds
  const now = Date.now();
  const recent = rate?.current.filter((x) => now - x.t < 2000) ?? [];
  const span = recent.length > 1 ? (now - recent[0].t) / 1000 : 0;
  const tps = span > 0.4 ? Math.round(recent.reduce((a, x) => a + x.n, 0) / span) : 0;
  const secs = since ? Math.floor((Date.now() - since) / 1000) : 0;
  const what = status ? status.replace(/…$/, "") : activity ? `${toolMeta(activity.tool).running}` : tokens ? "Writing" : "Thinking";
  return (
    <div className="working">
      <Logo size={16} animate />
      <span className="working-what">{what}…</span>
      <span className="muted">
        {secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`}
        {tokens > 0 && ` · ${tokens >= 1000 ? (tokens / 1000).toFixed(1) + "K" : tokens} tokens`}
        {tps > 0 && <span className="tps"> · {tps} tok/s</span>} · Esc to stop
      </span>
    </div>
  );
}

/** Inline permission / question / plan / select cards above the composer. */
export function DialogCard({ d, answer }: { d: any; answer: (a: any) => void }) {
  const [feedback, setFeedback] = useState("");
  const [qi, setQi] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [other, setOther] = useState("");

  if (d.kind === "permission") {
    const isEdit = d.toolKind === "edit";
    const meta = toolMeta(d.tool);
    const title = d.tool === "Bash" || d.tool === "PowerShell" ? `Allow LocalCoder to run this command?` : isEdit ? `Allow LocalCoder to ${d.tool === "Write" ? "create" : "edit"} this file?` : `Allow LocalCoder to use ${meta.done}?`;
    return (
      <div className="dialog permission">
        <div className="dialog-title">
          <ShieldAlert size={16} className="accent-icon" /> {title}
        </div>
        {d.reason && <div className="dialog-reason">{d.reason}</div>}
        {d.tool === "Edit" ? (
          <div className="dialog-preview">
            <DiffBlock before={d.input.old_string} after={d.input.new_string} path={d.input.file_path} compact />
          </div>
        ) : d.tool === "Write" ? (
          <div className="dialog-preview">
            <div className="mono small">{d.input.file_path}</div>
            <pre className="output">{String(d.input.content).slice(0, 3000)}</pre>
          </div>
        ) : (
          <pre className="dialog-preview cmd">{d.label || JSON.stringify(d.input, null, 2)}</pre>
        )}
        {d.input?.description && <div className="dialog-reason">{d.input.description}</div>}
        <div className="dialog-actions">
          <button className="btn primary" onClick={() => answer({ behavior: "allow" })} autoFocus>
            Allow once
          </button>
          <button className="btn" onClick={() => answer(isEdit ? { behavior: "allow-edits" } : { behavior: "allow", always: true })}>
            {isEdit ? "Allow all edits this session" : `Always allow ${d.suggestion ?? ""}`.trim()}
          </button>
          <button className="btn" onClick={() => answer({ behavior: "deny", feedback: feedback || undefined })}>
            Deny
          </button>
        </div>
        <input className="dialog-feedback" placeholder="Or tell LocalCoder what to do instead, then press Enter…" value={feedback} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === "Enter" && feedback && answer({ behavior: "deny", feedback })} />
      </div>
    );
  }
  if (d.kind === "plan") {
    return (
      <div className="dialog plan">
        <div className="dialog-title">
          <ListChecks size={16} className="accent-icon" /> Ready to start? Here is the plan:
        </div>
        <div className="md plan-body" dangerouslySetInnerHTML={{ __html: md(d.plan) }} />
        <div className="dialog-actions">
          <button className="btn primary" onClick={() => answer({ approved: true, autoAccept: true })}>
            Yes, and accept edits
          </button>
          <button className="btn" onClick={() => answer({ approved: true })}>
            Yes, ask before each edit
          </button>
          <button className="btn" onClick={() => answer({ approved: false, feedback })}>
            Keep planning
          </button>
        </div>
        <input className="dialog-feedback" placeholder="What should change in the plan?" value={feedback} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === "Enter" && answer({ approved: false, feedback })} />
      </div>
    );
  }
  if (d.kind === "questions") {
    const q = d.questions[qi];
    const pick = (label: string) => {
      const next = { ...answers, [q.question]: label };
      setAnswers(next);
      setOther("");
      if (qi + 1 < d.questions.length) setQi(qi + 1);
      else answer(next);
    };
    return (
      <div className="dialog question">
        {q.header && <div className="dialog-chip">{q.header}</div>}
        <div className="dialog-title">{q.question}</div>
        <div className="options">
          {q.options.map((o: any, i: number) => (
            <button key={i} className="option" onClick={() => pick(o.label)}>
              <span className="num">{i + 1}</span>
              <span className="option-text">
                <b>{o.label}</b>
                {o.description && <small>{o.description}</small>}
              </span>
            </button>
          ))}
          <div className="option other">
            <span className="num">{q.options.length + 1}</span>
            <input placeholder="Something else…" value={other} onChange={(e) => setOther(e.target.value)} onKeyDown={(e) => e.key === "Enter" && other && pick(other)} />
          </div>
        </div>
        {d.questions.length > 1 && (
          <div className="dialog-reason">
            Question {qi + 1} of {d.questions.length}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="dialog question">
      <div className="dialog-title">{d.title}</div>
      <div className="options">
        {d.options.map((o: any, i: number) => (
          <button key={i} className="option" onClick={() => answer({ index: i })}>
            <span className="num">{i + 1}</span>
            <span className="option-text">
              <b>{o.label}</b>
              {o.description && <small>{o.description}</small>}
            </span>
          </button>
        ))}
        <button className="option" onClick={() => answer(null)}>
          <span className="num">Esc</span>
          <span className="option-text">Cancel</span>
        </button>
      </div>
    </div>
  );
}

function speakable(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, " (code block) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[#*_>|~]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

/** Sentences of about one breath each: the voice server renders one at a time, so playback starts quickly. */
function speechChunks(text: string): string[] {
  const parts = speakable(text)
    .split(/\n+|(?<=[.!?…:;])\s+/)
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter((x) => /[\p{L}\p{N}]/u.test(x));
  const out: string[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && last.length + p.length < 120) out[out.length - 1] = `${last} ${p}`;
    else for (let i = 0; i < p.length; i += 380) out.push(p.slice(i, i + 380));
  }
  return out;
}

const isGerman = (text: string) => /\b(und|nicht|ist|der|die|das|ich|du|wir|mit|für)\b/i.test(text) && (text.match(/\b(und|nicht|ist|der|die|das)\b/gi)?.length ?? 0) > 3;

// only one answer is read at a time
let reading: { stop: () => void } | null = null;

function MessageActions({ text, speed }: { text: string; speed?: number }) {
  const [speaking, setSpeaking] = useState(false);
  const [copied, setCopied] = useState(false);
  const browserVoice = (german: boolean, done: () => void) => {
    const u = new SpeechSynthesisUtterance(speakable(text));
    u.lang = german ? "de-DE" : "en-US";
    const voice = speechSynthesis.getVoices().find((v) => v.lang.startsWith(german ? "de" : "en"));
    if (voice) u.voice = voice;
    u.onend = u.onerror = done;
    speechSynthesis.speak(u);
  };
  const speak = async () => {
    if (speaking) return reading?.stop();
    reading?.stop();
    speechSynthesis.cancel();
    const german = isGerman(text);
    const chunks = speechChunks(text);
    const ctl = new AbortController();
    let audio: HTMLAudioElement | null = null;
    const done = () => {
      setSpeaking(false);
      if (reading === me) reading = null;
    };
    const me = {
      stop: () => {
        ctl.abort();
        audio?.pause();
        speechSynthesis.cancel();
        done();
      },
    };
    reading = me;
    setSpeaking(true);
    // the natural voice (Chatterbox on this PC); the next sentence is rendered while one plays
    const render = (t: string) =>
      fetch(apiUrl("/api/speak"), { method: "POST", body: JSON.stringify({ text: t, lang: german ? "de" : "en", voice: localStorage.getItem("lc_voice") || "thorsten" }), headers: { "Content-Type": "application/json" }, signal: ctl.signal }).then((r) =>
        r.ok ? r.blob() : Promise.reject(new Error("speech")),
      );
    const voice = localStorage.getItem("lc_voice") || "thorsten";
    if (voice === "system") return browserVoice(german, done);
    let next: Promise<Blob> | null = chunks.length ? render(chunks[0]) : null;
    for (let i = 0; i < chunks.length && next; i++) {
      let blob: Blob;
      try {
        blob = await next;
      } catch {
        if (ctl.signal.aborted) return;
        // no voice server: fall back to the system voice
        if (i === 0) return browserVoice(german, done);
        break;
      }
      next = i + 1 < chunks.length ? render(chunks[i + 1]) : null;
      next?.catch(() => {});
      if (ctl.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      audio = new Audio(url);
      await new Promise<void>((res) => {
        audio!.onended = audio!.onerror = audio!.onpause = () => res();
        audio!.play().catch(() => res());
      });
      URL.revokeObjectURL(url);
      if (ctl.signal.aborted) return;
    }
    done();
  };
  return (
    <div className="msg-actions">
      <button
        className="icon-btn small"
        title={copied ? "Copied" : "Copy"}
        onClick={() => {
          copyText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </button>
      {"speechSynthesis" in window && (
        <button className={`icon-btn small ${speaking ? "on" : ""}`} title={speaking ? "Stop reading" : "Read aloud"} onClick={speak}>
          {speaking ? <Square size={13} fill="currentColor" /> : <Volume2 size={15} />}
        </button>
      )}
      {!!speed && (
        <span className="tps" title="Writing speed of this answer">
          {speed} tok/s
        </span>
      )}
    </div>
  );
}
