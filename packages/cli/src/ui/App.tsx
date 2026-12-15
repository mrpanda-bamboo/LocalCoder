import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative } from "node:path";
import { Box, Static, Text, useApp, useInput, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Agent,
  type AgentEvent,
  type AgentUI,
  type ContentPart,
  displayPath,
  PERMISSION_MODES,
  type PermissionAnswer,
  type PermissionRequest,
  type Question,
  type Runtime,
  textOf,
  type TodoItem,
  type ToolResult,
  walkFiles,
  addMemoryNote,
  allCommands,
  findCommand,
  type CommandContext,
  type NoteColor,
} from "@localcoder/core";
import { DiffView, diffStats } from "./Diff";
import { renderMarkdown } from "./markdown";
import { TextInput } from "./TextInput";
import { MODE_LABEL, SPINNER_WORDS, theme } from "./theme";

type Item =
  | { kind: "welcome"; key: string }
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "tool"; key: string; name: string; label: string; status: "running" | "done" | "error"; result?: ToolResult; input?: any }
  | { kind: "note"; key: string; text: string; color?: NoteColor }
  | { kind: "thinking"; key: string; text: string; seconds: number };

let keySeq = 0;
const k = () => `i${++keySeq}`;

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

interface Dialog {
  kind: "select";
  title: string;
  body?: React.ReactNode;
  options: { label: string; description?: string }[];
  /** index of an option that opens a free-text field */
  textOption?: number;
  resolve: (r: { index: number; text?: string } | null) => void;
}

const TOOL_TITLE: Record<string, string> = {
  Bash: "Bash command",
  PowerShell: "PowerShell command",
  Edit: "Edit file",
  Write: "Create file",
  NotebookEdit: "Edit notebook",
  WebFetch: "Fetch",
};

function colorFor(c?: NoteColor) {
  return c === "error" ? theme.error : c === "success" ? theme.success : c === "warning" ? theme.warning : c === "accent" ? theme.accent : theme.dim;
}

function toolDisplayName(name: string) {
  if (name.startsWith("mcp__")) {
    const [, server, tool] = name.split("__");
    return `${server} - ${tool} (MCP)`;
  }
  if (name === "Task") return "Task";
  return name;
}

function resultSummary(item: Extract<Item, { kind: "tool" }>, cwd: string): string {
  const r = item.result;
  if (!r) return "";
  if (r.display?.diff) {
    const s = diffStats(r.display.diff.before, r.display.diff.after);
    const p = displayPath(r.display.diff.path, cwd);
    return r.display.diff.before ? `Updated ${p} with ${s.add} addition${s.add === 1 ? "" : "s"} and ${s.del} removal${s.del === 1 ? "" : "s"}` : `Wrote ${s.add} lines to ${p}`;
  }
  if (r.display?.summary && !r.isError) return r.display.summary;
  const t = typeof r.content === "string" ? r.content : textOf(r.content as ContentPart[]);
  const firstLines = t.replace(/<\/?tool_use_error>/g, "").split("\n").filter(Boolean).slice(0, r.isError ? 3 : 2).join("\n");
  return firstLines.length > 300 ? firstLines.slice(0, 300) + "…" : firstLines;
}

/** The whole tool output, for the expanded view (Ctrl+O). */
function fullOutput(item: Extract<Item, { kind: "tool" }>): string {
  const r = item.result;
  if (!r || r.display?.diff) return "";
  const t = typeof r.content === "string" ? r.content : textOf(r.content as ContentPart[]);
  return t.replace(/<\/?tool_use_error>/g, "").replace(/\s+$/, "");
}

function ToolLine({ item, cwd, width, expanded }: { item: Extract<Item, { kind: "tool" }>; cwd: string; width: number; expanded: boolean }) {
  const dot = item.status === "running" ? theme.dim : item.status === "error" ? theme.error : theme.success;
  const label = item.label && item.name !== "TodoWrite" ? `(${item.label.length > width - 20 ? item.label.slice(0, width - 21) + "…" : item.label})` : "";
  let summary = resultSummary(item, cwd);
  const full = fullOutput(item);
  const fullLines = full ? full.split("\n") : [];
  let more = 0;
  if (expanded && full && full !== summary) {
    summary = fullLines.slice(0, 400).join("\n") + (fullLines.length > 400 ? `\n… ${fullLines.length - 400} more lines` : "");
  } else if (fullLines.length > summary.split("\n").length) more = fullLines.length - summary.split("\n").length;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        <Text color={dot}>{"⏺  "}</Text>
        <Text bold>{toolDisplayName(item.name)}</Text>
        <Text>{label}</Text>
      </Text>
      {item.status === "running" ? (
        <Text color={theme.dim}>{"  ⎿  Running…"}</Text>
      ) : (
        <>
          {summary && (
            <Text color={item.status === "error" ? theme.error : theme.dim}>
              {"  ⎿  "}
              {summary.split("\n").join("\n     ")}
            </Text>
          )}
          {more > 0 && <Text color={theme.dim}>{`     … +${more} line${more === 1 ? "" : "s"} (ctrl+o to expand)`}</Text>}
          {item.result?.display?.diff && <DiffView before={item.result.display.diff.before} after={item.result.display.diff.after} maxLines={expanded ? 2000 : item.result.display.diff.before ? 30 : 12} width={width - 4} />}
          {item.name === "TodoWrite" && item.input?.todos && <Todos todos={item.input.todos} />}
        </>
      )}
    </Box>
  );
}

function Todos({ todos }: { todos: TodoItem[] }) {
  return (
    <Box flexDirection="column" marginLeft={2}>
      {todos.map((t, i) => (
        <Text key={i} color={t.status === "completed" ? theme.dim : t.status === "in_progress" ? theme.accent : undefined} strikethrough={t.status === "completed"}>
          {i === 0 ? "⎿  " : "   "}
          {t.status === "completed" ? "☒" : "☐"} {t.status === "in_progress" ? <Text bold>{t.content}</Text> : t.content}
        </Text>
      ))}
    </Box>
  );
}

function ItemView({ item, rt, width, expanded = false }: { item: Item; rt: Runtime; width: number; expanded?: boolean }) {
  switch (item.kind) {
    case "welcome":
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} width={Math.min(width, 76)}>
          <Text>
            <Text color={theme.accent}>✻</Text> Welcome to <Text bold>LocalCoder</Text>!
          </Text>
          <Text> </Text>
          <Text color={theme.dim}>  /help for help, /status for your current setup</Text>
          <Text color={theme.dim}>  ctrl+o details · alt+v paste image · shift+tab modes</Text>
          <Text> </Text>
          <Text color={theme.dim}>  cwd: {rt.opts.cwd}</Text>
          <Text color={theme.dim}>  model: Qwen4-35B-A3B · {rt.settings.profile} profile · runs locally</Text>
        </Box>
      );
    case "user":
      return (
        <Box marginTop={1}>
          <Text color={theme.dim}>{"> "}</Text>
          <Text color={theme.dim}>{item.text}</Text>
        </Box>
      );
    case "assistant":
      return (
        <Box marginTop={1}>
          {/* Windows Terminal draws ⏺ two cells wide, so the bullet gets a fixed column with room to spare */}
          <Box width={3} flexShrink={0}><Text>⏺</Text></Box>
          <Box flexDirection="column" width={width - 4}>
            <Text>{renderMarkdown(item.text)}</Text>
          </Box>
        </Box>
      );
    case "tool":
      return <ToolLine item={item} cwd={rt.opts.cwd} width={width} expanded={expanded} />;
    case "thinking":
      return expanded ? (
        <Box marginTop={1} flexDirection="column">
          <Text color={theme.dim} italic>{`✻ Thinking (${item.seconds}s)`}</Text>
          <Box marginLeft={2} width={width - 4}>
            <Text color={theme.dim} italic>{item.text}</Text>
          </Box>
        </Box>
      ) : (
        <Box marginTop={1}>
          <Text color={theme.dim}>{`✻ Thought for ${item.seconds}s (ctrl+o to show)`}</Text>
        </Box>
      );
    case "note":
      return (
        <Box marginTop={1} marginLeft={2}>
          <Text color={colorFor(item.color)}>{item.text}</Text>
        </Box>
      );
  }
}

function SelectDialog({ dialog, onDone }: { dialog: Dialog; onDone: () => void }) {
  const [sel, setSel] = useState(0);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const finish = (r: { index: number; text?: string } | null) => {
    dialog.resolve(r);
    onDone();
  };
  useInput(
    (input, key) => {
      if (key.escape) return finish(null);
      if (key.upArrow) setSel((s) => (s - 1 + dialog.options.length) % dialog.options.length);
      if (key.downArrow || key.tab) setSel((s) => (s + 1) % dialog.options.length);
      const n = Number(input);
      if (n >= 1 && n <= dialog.options.length) {
        if (dialog.textOption === n - 1) {
          setSel(n - 1);
          setTyping(true);
        } else finish({ index: n - 1 });
        return;
      }
      if (key.return) {
        if (dialog.textOption === sel) setTyping(true);
        else finish({ index: sel });
      }
    },
    { isActive: !typing },
  );
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1} marginTop={1}>
      <Text bold color={theme.accent}>
        {dialog.title}
      </Text>
      {dialog.body && <Box marginY={1}>{dialog.body}</Box>}
      {dialog.options.map((o, i) => (
        <Box key={i} flexDirection="column">
          <Text color={i === sel ? theme.accent : undefined}>
            {i === sel ? "❯ " : "  "}
            {i + 1}. {o.label}
          </Text>
          {o.description && <Text color={theme.dim}>{"     " + o.description}</Text>}
        </Box>
      ))}
      {typing && (
        <Box marginTop={1}>
          <Text color={theme.accent}>{"> "}</Text>
          <TextInput value={text} onChange={setText} onSubmit={(v) => finish({ index: sel, text: v })} placeholder="Type your answer, enter to send" />
        </Box>
      )}
      <Text color={theme.dim}>{typing ? "enter to send · esc to cancel" : "↑↓ to select · enter to confirm · esc to cancel"}</Text>
    </Box>
  );
}

export function App({ rt, initialPrompt }: { rt: Runtime; initialPrompt?: string }) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [size, setSize] = useState({ cols: stdout?.columns ?? 100, rows: stdout?.rows ?? 30 });
  const width = size.cols;
  const [expanded, setExpanded] = useState(false);

  const [items, setItems] = useState<Item[]>([{ kind: "welcome", key: k() }]);
  const [live, setLive] = useState<Item[]>([]);
  const [stream, setStream] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [mode, setMode] = useState(rt.agent.mode);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [ctxTokens, setCtxTokens] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [outTokens, setOutTokens] = useState(0);
  const [statusText, setStatusText] = useState("");
  const [subProgress, setSubProgress] = useState<Record<string, string>>({});
  const [menuSel, setMenuSel] = useState(0);
  const [attachments, setAttachments] = useState<ContentPart[]>([]);
  const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
  const attachImageFiles = (files: string[], from: string) => {
    const imgs = files.map((f) => ({ f, mime: IMAGE_MIME[extname(f).toLowerCase()] })).filter((x) => x.mime && existsSync(x.f));
    if (!imgs.length) return 0;
    setAttachments((a) => [...a, ...imgs.map((x) => ({ type: "image_url" as const, image_url: { url: `data:${x.mime};base64,${readFileSync(x.f).toString("base64")}` } }))]);
    imgs.forEach((x, n) => note(`[Image #${attachments.length + n + 1}] ${basename(x.f)} attached ${from}`, "dim"));
    return imgs.length;
  };
  // a picture in the clipboard (screenshot, "Copy image") or image files copied in Explorer
  const pasteClipboardImage = () => {
    const file = join(tmpdir(), `localcoder-paste-${Date.now()}.png`);
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$i = [Windows.Forms.Clipboard]::GetImage()",
      `if ($i) { $i.Save('${file}', [Drawing.Imaging.ImageFormat]::Png); 'IMG ${file}'; exit }`,
      "foreach ($f in [Windows.Forms.Clipboard]::GetFileDropList()) { 'FILE ' + $f }",
    ].join("; ");
    const p = Bun.spawnSync(["powershell.exe", "-NoProfile", "-STA", "-Command", ps]);
    const lines = p.stdout.toString().split(/\r?\n/).filter(Boolean);
    const files = lines.map((l) => l.replace(/^(IMG|FILE) /, ""));
    const n = attachImageFiles(files, lines[0]?.startsWith("IMG") ? "from the clipboard" : "(copied file)");
    if (!n) note(lines.length ? "The copied files are no images (png, jpg, gif, webp)." : "No image in the clipboard. Copy a picture or a screenshot, then press Alt+V.", "dim");
  };
  // pasted or dragged-in text that is only paths to image files becomes attachments
  const onPasteText = (text: string) => {
    const parts = text.trim().match(/"[^"]+"|'[^']+'|\S+/g) ?? [];
    const paths = parts.map((x) => x.replace(/^["']|["']$/g, "").replace(/^file:\/\/\/?/, ""));
    if (!paths.length || !paths.every((x) => IMAGE_MIME[extname(x).toLowerCase()] && existsSync(x))) return false;
    return attachImageFiles(paths, "") > 0;
  };
  const [viewKey, setViewKey] = useState(0);
  // clear the screen and print everything again: on a new window size the old lines re-wrap and Ink can no
  // longer erase them (that made the doubles); empty lines first keep the prompt at the bottom of the window
  // the status lines shown while working keep their space when they go away; otherwise the prompt would
  // move up and leave empty lines under it. Reset on every full redraw.
  const gapRef = useRef(0);
  const redraw = useCallback(() => {
    gapRef.current = 0;
    process.stdout.write("\x1b[2J\x1b[3J\x1b[H" + "\n".repeat(Math.max(0, (process.stdout.rows ?? 30) - 1)));
    setViewKey((x) => x + 1);
  }, []);
  useEffect(() => {
    let t: any;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        setSize({ cols: process.stdout.columns ?? 100, rows: process.stdout.rows ?? 30 });
        redraw();
      }, 150);
    };
    process.stdout.on("resize", onResize);
    return () => {
      clearTimeout(t);
      process.stdout.off("resize", onResize);
    };
  }, [redraw]);
  const [, setMcpTick] = useState(0);
  const agentRef = useRef<Agent>(rt.agent);
  const history = useRef<string[]>([]);
  const histIdx = useRef(-1);
  const lastCtrlC = useRef(0);
  const lastEsc = useRef(0);
  const streamRef = useRef("");
  const thinkRef = useRef<{ text: string; start: number } | null>(null);
  const queue = useRef<string[]>([]);
  const spinnerWord = useMemo(() => SPINNER_WORDS[Math.floor(Math.random() * SPINNER_WORDS.length)], [busy]);
  const fileCache = useRef<string[] | null>(null);

  const addItem = useCallback((it: Item) => setItems((xs) => [...xs, it]), []);
  const note = useCallback((text: string, color?: NoteColor) => addItem({ kind: "note", key: k(), text, color }), [addItem]);

  const flushThinking = useCallback(() => {
    const t = thinkRef.current;
    thinkRef.current = null;
    if (t && t.text.trim()) addItem({ kind: "thinking", key: k(), text: t.text.trim(), seconds: Math.max(1, Math.round((Date.now() - t.start) / 1000)) });
  }, [addItem]);

  const flushStream = useCallback(() => {
    const t = streamRef.current.trim();
    if (t) addItem({ kind: "assistant", key: k(), text: t });
    streamRef.current = "";
    setStream("");
  }, [addItem]);

  const ask = useCallback(
    (d: Omit<Dialog, "resolve" | "kind">) =>
      new Promise<{ index: number; text?: string } | null>((resolve) => {
        setDialog({ ...d, kind: "select", resolve } as Dialog);
      }),
    [],
  );

  const ui: AgentUI = useMemo(
    () => ({
      onEvent(e: AgentEvent) {
        switch (e.type) {
          case "text":
            flushThinking();
            streamRef.current += e.text;
            setStream(streamRef.current);
            setOutTokens((n) => n + Math.max(1, Math.round(e.text.length / 4)));
            break;
          case "text-replace":
            // the answer was corrected after streaming: it is still the live text here, so swap it
            streamRef.current = e.text;
            setStream(e.text);
            break;
          case "reasoning":
            if (!thinkRef.current) thinkRef.current = { text: "", start: Date.now() };
            thinkRef.current.text += e.text;
            setReasoning((r) => (r + e.text).slice(-400));
            setOutTokens((n) => n + Math.max(1, Math.round(e.text.length / 4)));
            break;
          case "tool-start":
            flushThinking();
            flushStream();
            setLive((xs) => [...xs, { kind: "tool", key: e.id, name: e.name, label: e.label, status: "running", input: e.input }]);
            break;
          case "tool-end": {
            setLive((xs) => {
              const it = xs.find((x) => x.key === e.id) as Extract<Item, { kind: "tool" }> | undefined;
              if (it) addItem({ ...it, key: k(), status: e.result.isError ? "error" : "done", result: e.result });
              return xs.filter((x) => x.key !== e.id);
            });
            if (e.name === "Task") setSubProgress({});
            break;
          }
          case "assistant-message":
            flushThinking();
            setReasoning("");
            break;
          case "usage":
            setCtxTokens(e.contextTokens);
            break;
          case "todos":
            setTodos(e.todos);
            break;
          case "mode":
            setMode(e.mode);
            break;
          case "status":
            setStatusText(e.text);
            break;
          case "compact":
            note(`Conversation compacted (${Math.round(e.before / 1000)}K → ${Math.round(e.after / 1000)}K tokens).`, "dim");
            setStatusText("");
            break;
          case "error":
            flushStream();
            note(`Error: ${e.error}`, "error");
            break;
          case "subagent": {
            const ev = e.event;
            if (ev.type === "tool-start") setSubProgress((p) => ({ ...p, [e.description]: `${toolDisplayName(ev.name)}(${ev.label.slice(0, 60)})` }));
            break;
          }
          case "turn-end":
            flushStream();
            setReasoning("");
            setStatusText("");
            if (e.reason === "aborted") note("Interrupted by user", "error");
            if (e.reason === "max-turns") note("Stopped: reached the maximum number of steps.", "warning");
            break;
        }
      },
      async requestPermission(req: PermissionRequest): Promise<PermissionAnswer> {
        const t = req.tool;
        const title = TOOL_TITLE[t.name] ?? (t.name.startsWith("mcp__") ? `Tool use: ${toolDisplayName(t.name)}` : `Use ${t.name}`);
        let body: React.ReactNode;
        if (t.name === "Edit" && req.input.file_path && existsSync(req.input.file_path)) {
          const before = readFileSync(req.input.file_path, "utf8").replace(/\r\n/g, "\n");
          const after = req.input.replace_all ? before.split(req.input.old_string).join(req.input.new_string) : before.replace(req.input.old_string, () => req.input.new_string);
          body = (
            <Box flexDirection="column">
              <Text bold>{displayPath(req.input.file_path, rt.opts.cwd)}</Text>
              <DiffView before={before} after={after} maxLines={24} width={width - 8} />
            </Box>
          );
        } else if (t.name === "Write") {
          const before = existsSync(req.input.file_path) ? readFileSync(req.input.file_path, "utf8") : "";
          body = (
            <Box flexDirection="column">
              <Text bold>{displayPath(req.input.file_path, rt.opts.cwd)}</Text>
              <DiffView before={before} after={req.input.content ?? ""} maxLines={20} width={width - 8} />
            </Box>
          );
        } else if (t.kind === "exec") {
          body = (
            <Box flexDirection="column">
              <Text>{"  " + req.label}</Text>
              {req.input.description && <Text color={theme.dim}>{"  " + req.input.description}</Text>}
            </Box>
          );
        } else body = <Text>{"  " + (req.label || JSON.stringify(req.input).slice(0, 200))}</Text>;
        const options = [
          { label: "Yes" },
          { label: t.kind === "edit" ? "Yes, allow all edits during this session" : `Yes, and don't ask again for ${req.suggestion} in this project` },
          { label: "No, and tell LocalCoder what to do differently" },
        ];
        const r = await ask({ title: `${title}${req.reason ? ` — ${req.reason}` : ""}`, body, options, textOption: 2 });
        if (!r) return { behavior: "deny" };
        if (r.index === 0) return { behavior: "allow" };
        if (r.index === 1) {
          if (t.kind === "edit") {
            agentRef.current.setMode("acceptEdits");
            return { behavior: "allow" };
          }
          return { behavior: "allow", always: true };
        }
        return { behavior: "deny", feedback: r.text };
      },
      async askUser(qs: Question[]) {
        const answers: Record<string, string> = {};
        for (const q of qs) {
          const opts = [...q.options.map((o) => ({ label: o.label, description: o.description })), { label: "Other (type your own answer)" }];
          const r = await ask({ title: `${q.header}: ${q.question}`, options: opts, textOption: opts.length - 1 });
          answers[q.question] = !r ? "(no answer)" : r.text !== undefined ? r.text : q.options[r.index].label;
        }
        return answers;
      },
      async approvePlan(plan: string) {
        flushStream();
        const r = await ask({
          title: "Ready to code? Here is LocalCoder's plan:",
          body: <Text>{renderMarkdown(plan)}</Text>,
          options: [{ label: "Yes, and auto-accept edits" }, { label: "Yes, and manually approve edits" }, { label: "No, keep planning (tell LocalCoder what to change)" }],
          textOption: 2,
        });
        if (!r || r.index === 2) return { approved: false, feedback: r?.text };
        if (r.index === 0) setTimeout(() => agentRef.current.setMode("acceptEdits"), 0);
        return { approved: true };
      },
    }),
    [addItem, ask, flushStream, note, rt, width],
  );

  // connect the UI to the agent created before the UI existed
  useEffect(() => {
    rt.agent.opts.ui = ui;
    agentRef.current = rt.agent;
    // only re-render the live part: a new Static key would print the whole transcript again below the old one
    rt.mcp.onChange = () => setMcpTick((x) => x + 1);
  }, [rt, ui]);

  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    setElapsed(0);
    setOutTokens(0);
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const runPrompt = useCallback(
    async (content: string | ContentPart[], shown: string) => {
      addItem({ kind: "user", key: k(), text: shown });
      setBusy(true);
      try {
        await agentRef.current.send(content);
      } finally {
        setBusy(false);
        setCtxTokens(agentRef.current.contextTokens());
        const next = queue.current.shift();
        if (next) setTimeout(() => submitRef.current(next), 0);
      }
    },
    [addItem],
  );

  const cmdCtx = (): CommandContext => ({
    rt,
    agent: agentRef.current,
    ui,
    note,
    setAgent: (a) => {
      agentRef.current = a;
      a.opts.ui = ui;
      setMode(a.mode);
      setTodos(a.todos);
      setCtxTokens(a.contextTokens());
    },
    submit: (p) => void runPrompt(p, p.length > 200 ? p.slice(0, 200) + "…" : p),
    select: async (title, options) => (await ask({ title, options }))?.index ?? null,
    setInput,
    exit: () => void rt.shutdown().finally(() => exit()),
    remoteControl: async () => {
      if (busy) return note("Wait until the current answer is finished.", "dim");
      const id = (agentRef.current.opts.session ?? rt.session)?.id;
      if (!id) return note("This chat has no session to hand over yet.", "error");
      const { handOver, terminalQr } = await import("../remote");
      const r = await handOver(rt.opts.cwd, id, (t) => note(t, "dim"));
      if (r.error) note(`Phone access: ${r.error}`, "error");
      if (r.urls[0]) note(terminalQr(r.urls[0]));
      note(
        [
          "Remote Control is on. This chat now runs in the LocalCoder server:",
          `  Phone:   scan the code above (same Wi-Fi), or open ${r.urls[0] ?? "(no network address found)"}`,
          `  Desktop: open the LocalCoder app; the chat is in the sidebar, or go to ${r.desktop}`,
          `  Back to the terminal later: lc --resume ${id}`,
          "This terminal starts a new chat so both sides never write the same session.",
        ].join("\n"),
        "success",
      );
      cmdCtx().setAgent(rt.newSession(ui));
    },
    resetView: () => {
      setItems([{ kind: "welcome", key: k() }]);
      setLive([]);
      setTodos(agentRef.current.todos);
      redraw();
      const msgs = agentRef.current.messages;
      const replay: Item[] = [];
      for (const m of msgs) {
        if (m.role === "user" && m.turn !== undefined) replay.push({ kind: "user", key: k(), text: textOf(m.content).slice(0, 500) });
        else if (m.role === "assistant" && textOf(m.content)) replay.push({ kind: "assistant", key: k(), text: textOf(m.content) });
      }
      if (replay.length) setItems((xs) => [...xs, ...replay]);
    },
  });

  /** Expand @file mentions and image paths into attachments. */
  const buildContent = (text: string): { content: string | ContentPart[]; shown: string } => {
    const parts: ContentPart[] = [...attachments];
    const reminders: string[] = [];
    for (const m of text.matchAll(/(?:^|\s)@("[^"]+"|\S+)/g)) {
      const p = m[1].replace(/^"|"$/g, "");
      const abs = join(rt.opts.cwd, p);
      const file = existsSync(p) ? p : existsSync(abs) ? abs : null;
      if (!file || !statSync(file).isFile()) continue;
      const ext = extname(file).toLowerCase();
      if (IMAGE_EXT.has(ext)) parts.push({ type: "image_url", image_url: { url: `data:${IMAGE_MIME[ext]};base64,${readFileSync(file).toString("base64")}` } });
      else {
        const body = readFileSync(file, "utf8").split("\n").slice(0, 2000);
        reminders.push(`Contents of ${file} (attached by the user):\n${body.map((l, i) => `${String(i + 1).padStart(6)}\t${l}`).join("\n")}`);
        agentRef.current.readFiles.set(file.startsWith(rt.opts.cwd) ? file : abs, statSync(file).mtimeMs);
      }
    }
    // dragged-in image paths
    for (const m of text.matchAll(/(?:^|\s)("?)([A-Za-z]:\\[^"\n]+?\.(?:png|jpe?g|gif|webp))\1(?=\s|$)/gi)) {
      const file = m[2];
      if (existsSync(file)) parts.push({ type: "image_url", image_url: { url: `data:${IMAGE_MIME[extname(file).toLowerCase()]};base64,${readFileSync(file).toString("base64")}` } });
    }
    const fullText = reminders.length ? `${text}\n\n<system-reminder>\n${reminders.join("\n\n")}\n</system-reminder>` : text;
    const shown = text + (parts.length ? `  [${parts.length} image${parts.length > 1 ? "s" : ""}]` : "");
    setAttachments([]);
    if (!parts.length) return { content: fullText, shown };
    return { content: [{ type: "text", text: fullText }, ...parts], shown };
  };

  const submit = async (raw: string) => {
    const text = raw.trim();
    if (!text && !attachments.length) return;
    setInput("");
    histIdx.current = -1;
    if (text) history.current.unshift(text);
    if (busy) {
      queue.current.push(text);
      note(`Queued: ${text.slice(0, 60)}`, "dim");
      return;
    }
    if (text.startsWith("/")) {
      const [name, ...rest] = text.slice(1).split(" ");
      const cmd = findCommand(rt, name);
      if (!cmd) return note(`Unknown command /${name}. Type /help for the list.`, "error");
      addItem({ kind: "user", key: k(), text });
      try {
        await cmd.run(rest.join(" "), cmdCtx());
      } catch (e: any) {
        note(`/${name} failed: ${e.message}`, "error");
      }
      return;
    }
    if (text.startsWith("!")) {
      const command = text.slice(1).trim();
      addItem({ kind: "user", key: k(), text: `! ${command}` });
      const { BashTool, PowerShellTool, findGitBash } = await import("@localcoder/core");
      const tool = findGitBash() ? BashTool : PowerShellTool;
      const r = await tool.run({ command }, { cwd: rt.opts.cwd, signal: new AbortController().signal, shells: new Map() } as any);
      const out = typeof r.content === "string" ? r.content : "";
      note(out.slice(0, 4000), r.isError ? "error" : "dim");
      agentRef.current.messages.push({ role: "user", content: `<system-reminder>The user ran a shell command themselves:\n$ ${command}\n${out.slice(0, 8000)}</system-reminder>` });
      return;
    }
    if (text.startsWith("#")) {
      const f = addMemoryNote(rt.opts.cwd, text.slice(1));
      note(`Noted in ${f}`, "success");
      return;
    }
    const { content, shown } = buildContent(text);
    await runPrompt(content, shown);
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    if (initialPrompt) void submitRef.current(initialPrompt);
  }, []);

  // slash-command and @-file completion
  const slashMatches = useMemo(() => {
    if (!input.startsWith("/") || input.includes(" ")) return [];
    const q = input.slice(1).toLowerCase();
    return allCommands(rt)
      .filter((c) => c.name.toLowerCase().startsWith(q) || c.aliases?.some((a) => a.startsWith(q)))
      .slice(0, 8);
  }, [input, rt]);
  const atMatch = input.match(/(?:^|\s)@(\S*)$/);
  const fileMatches = useMemo(() => {
    if (!atMatch) return [];
    fileCache.current ??= Array.from(walkFiles(rt.opts.cwd, { maxFiles: 20000 })).map((f) => relative(rt.opts.cwd, f).split("\\").join("/"));
    const q = atMatch[1].toLowerCase();
    return fileCache.current.filter((f) => f.toLowerCase().includes(q)).slice(0, 8);
  }, [atMatch?.[1]]);
  const menu = slashMatches.length ? slashMatches.map((c) => ({ value: "/" + c.name, desc: c.description })) : fileMatches.map((f) => ({ value: f, desc: "" }));
  useEffect(() => setMenuSel(0), [input]);

  const onSpecialKey = (key: string) => {
    if (menu.length && (key === "up" || key === "down")) {
      setMenuSel((s) => (s + (key === "up" ? -1 : 1) + menu.length) % menu.length);
      return true;
    }
    if (menu.length && (key === "tab" || (key === "enter" && slashMatches.length && input !== menu[menuSel].value))) {
      const m = menu[menuSel];
      if (slashMatches.length) setInput(m.value + " ");
      else setInput(input.replace(/@(\S*)$/, "@" + m.value + " "));
      if (key === "enter" && slashMatches.length && !findCommand(rt, m.value.slice(1))?.args) {
        void submit(m.value);
      }
      return true;
    }
    if (key === "up" && !input.includes("\n")) {
      if (histIdx.current + 1 < history.current.length) {
        histIdx.current++;
        setInput(history.current[histIdx.current]);
      }
      return true;
    }
    if (key === "down" && !input.includes("\n") && histIdx.current >= 0) {
      histIdx.current--;
      setInput(histIdx.current >= 0 ? history.current[histIdx.current] : "");
      return true;
    }
    return false;
  };

  useInput(
    (ch, key) => {
      if (key.ctrl && ch === "c") {
        if (busy) return agentRef.current.interrupt();
        if (input) return setInput("");
        if (Date.now() - lastCtrlC.current < 1500) return void rt.shutdown().finally(() => exit());
        lastCtrlC.current = Date.now();
        note("Press Ctrl+C again to exit", "dim");
        return;
      }
      if (key.escape) {
        if (busy) return agentRef.current.interrupt();
        // Esc Esc: pick an earlier message to edit (like Claude Code); /rewind also undoes file changes
        if (!input && Date.now() - lastEsc.current < 600) void findCommand(rt, "edit")!.run("", cmdCtx());
        lastEsc.current = Date.now();
        return;
      }
      if (key.ctrl && ch === "o") {
        setExpanded((x) => !x);
        redraw();
        return;
      }
      if (key.tab && key.shift) {
        const order = PERMISSION_MODES.filter((m) => m !== "bypassPermissions" || rt.settings.permissions.defaultMode === "bypassPermissions");
        const next = order[(order.indexOf(agentRef.current.mode) + 1) % order.length];
        agentRef.current.setMode(next);
        return;
      }
      if ((key.meta && ch === "v") || (key.ctrl && ch === "v") || ch === "\x16") {
        // Alt+V like Claude Code. Ctrl+V only arrives where the terminal passes it on: Windows Terminal
        // keeps Ctrl+V for its own paste and sends nothing when the clipboard holds no text
        pasteClipboardImage();
      }
    },
    { isActive: !dialog },
  );

  const openTodos = todos.some((t) => t.status !== "completed") ? todos.length : 0;
  const busyLines = busy && !dialog ? 2 + (reasoning ? 1 : 0) + openTodos : 0;
  gapRef.current = Math.min(Math.max(gapRef.current, busyLines), Math.max(3, Math.floor(size.rows / 3)));
  const gap = gapRef.current;
  const ctxPct = Math.round((ctxTokens / rt.contextLimit) * 100);
  const modeLabel = MODE_LABEL[mode];
  const spinnerFrames = ["✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳"];
  const frame = spinnerFrames[elapsed % spinnerFrames.length];

  return (
    <Box flexDirection="column">
      <Static key={viewKey} items={items}>
        {(it) => (
          <Box key={it.key} flexDirection="column">
            <ItemView item={it} rt={rt} width={width} expanded={expanded} />
          </Box>
        )}
      </Static>

      {live.map((it) => (
        <Box key={it.key} flexDirection="column">
          <ItemView item={it} rt={rt} width={width} />
          {it.kind === "tool" &&
            it.name === "Task" &&
            Object.entries(subProgress).map(([d, p]) => (
              <Text key={d} color={theme.dim}>
                {"     "}
                {p}
              </Text>
            ))}
        </Box>
      ))}

      {stream && (
        <Box marginTop={1}>
          <Box width={3} flexShrink={0}><Text>⏺</Text></Box>
          <Box width={width - 4}>
            <Text>{renderMarkdown(stream)}</Text>
          </Box>
        </Box>
      )}

      {busy && !dialog && (
        <Box flexDirection="column" marginTop={1} minHeight={gap - 1}>
          <Text>
            <Text color={theme.accent}>
              {frame} {statusText || (reasoning ? "Thinking" : spinnerWord)}…{" "}
            </Text>
            <Text color={theme.dim}>
              ({elapsed}s · ↓ {outTokens >= 1000 ? `${(outTokens / 1000).toFixed(1)}k` : outTokens} tokens · esc to interrupt)
            </Text>
          </Text>
          {reasoning && <Text color={theme.dim}>{"  ∴ " + reasoning.replace(/\s+/g, " ").slice(-Math.max(40, width - 10))}</Text>}
          {todos.length > 0 && todos.some((t) => t.status !== "completed") && <Todos todos={todos} />}
        </Box>
      )}

      {!(busy && !dialog) && gap > 0 && <Box height={gap} />}

      {dialog && <SelectDialog dialog={dialog} onDone={() => setDialog(null)} />}

      {!dialog && (
        <Box flexDirection="column" marginTop={1}>
          <Box borderStyle="round" borderColor={mode === "plan" ? theme.plan : mode === "acceptEdits" ? "#B98AE0" : theme.dim} paddingX={1}>
            <Text color={theme.dim}>{"> "}</Text>
            <Box flexGrow={1}>
              <TextInput value={input} onChange={setInput} onSubmit={submit} active={!dialog} onSpecialKey={onSpecialKey} onPasteText={onPasteText} placeholder={busy ? "Type to queue a message…" : 'Try "explain this codebase" or /help'} />
            </Box>
          </Box>
          {menu.length > 0 && (
            <Box flexDirection="column" paddingX={2}>
              {menu.map((m, i) => (
                <Text key={m.value} color={i === menuSel ? theme.accent : theme.dim}>
                  {m.value.padEnd(24)} {m.desc.slice(0, width - 30)}
                </Text>
              ))}
            </Box>
          )}
          <Box paddingX={2} justifyContent="space-between">
            <Text color={modeLabel?.color ?? theme.dim}>
              {modeLabel ? `${modeLabel.text} (shift+tab to cycle)` : "? /help for shortcuts"}
              {attachments.length ? `  · ${attachments.length} image(s) attached` : ""}
            </Text>
            <Text color={ctxPct > 80 ? theme.warning : theme.dim}>
              {ctxTokens ? `${ctxPct}% context · ` : ""}
              {rt.settings.profile} · qwen4 local
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}
