import { ChevronDown, Copy, FolderOpen, GitFork, LayoutPanelLeft, PanelLeft, Pencil, Smartphone, Star, Trash2, Info, ListTodo, GitCompareArrows, SquareTerminal, FolderTree, Eye, Globe } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson, native, socket } from "./api";
import { DialogCard, Transcript, WorkingLine } from "./Chat";
import { Composer } from "./Composer";
import { PaneFrame, PANES, type PaneTab } from "./Panes";
import { ProjectsPage, ProjectView } from "./Projects";
import { RemoteModal, SessionInfoModal } from "./SessionModals";
import { SettingsPage, type SettingsSection } from "./Settings";
import { SearchModal, Sidebar, type ProjectSessions } from "./Sidebar";
import { fitLayout, NARROW, PANE_SHARE_DEFAULT, RAIL_W, SIDEBAR_W } from "./layout";

/** below this chat width the panel buttons fold into one menu */
const COMPACT_TOP = 400;
import { applyEvent, fromMessages, key, type Block } from "./transcript";
import { ago, baseName, copyText, Dropdown, Logo, Modal, Tip, ToastHost, useToast } from "./ui";

export type View = { kind: "chat" } | { kind: "projects" } | { kind: "project"; cwd: string } | { kind: "settings"; section: SettingsSection };

const PANE_ICON: Record<PaneTab, any> = { tasks: ListTodo, diff: GitCompareArrows, terminal: SquareTerminal, files: FolderTree, preview: Eye, browser: Globe };

export function App() {
  const params = new URLSearchParams(location.search);
  if (params.get("pane")) return <PaneWindow tab={params.get("pane") as PaneTab} cwd={params.get("cwd") ?? ""} sessionId={params.get("session") ?? ""} />;
  return (
    <ToastHost>
      <Shell />
    </ToastHost>
  );
}

function useTheme() {
  const [pref, setPref] = useState<string>(localStorage.getItem("lc_theme") ?? "dark");
  const [sys, setSys] = useState(matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const h = () => setSys(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  const effective = pref === "system" ? (sys ? "dark" : "light") : pref;
  useEffect(() => {
    document.documentElement.dataset.theme = effective;
    localStorage.setItem("lc_theme", pref);
    native?.setTheme?.(effective);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", effective === "dark" ? "#262624" : "#faf9f5");
  }, [pref, effective]);
  return { pref, setPref, effective };
}

export function useChatFont() {
  const [font, setFont] = useState(localStorage.getItem("lc_font") ?? "default");
  useEffect(() => {
    document.documentElement.dataset.font = font;
    localStorage.setItem("lc_font", font);
  }, [font]);
  return { font, setFont };
}

function Shell() {
  const toast = useToast();
  const theme = useTheme();
  const chatFont = useChatFont();
  const [projects, setProjects] = useState<ProjectSessions[]>([]);
  const [cwd, setCwd] = useState<string>(localStorage.getItem("lc_cwd") ?? "");
  const [session, setSession] = useState<any>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [dialogs, setDialogs] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("default");
  const [todos, setTodos] = useState<any[]>([]);
  const [ctx, setCtx] = useState({ used: 0, limit: 131072 });
  const [status, setStatus] = useState("idle");
  const [turnStart, setTurnStart] = useState<number | undefined>();
  const [outTokens, setOutTokens] = useState(0);
  const [activity, setActivity] = useState<{ tool: string; label: string; since: number } | undefined>();
  const [pane, setPane] = useState<PaneTab | null>((localStorage.getItem("lc_pane") as PaneTab) || null);
  // the panel keeps its share of the space next to the sidebar, so it grows and shrinks with the window
  const [paneShare, setPaneShare] = useState(() => {
    const s = Number(localStorage.getItem("lc_pane_share"));
    return s > 0 && s < 1 ? s : PANE_SHARE_DEFAULT;
  });
  const [sidebar, setSidebar] = useState(localStorage.getItem("lc_sidebar") !== "rail" && innerWidth > NARROW);
  const [winW, setWinW] = useState(innerWidth);
  // set when the window got too tight and the sidebar folded away on its own
  const autoRail = useRef(localStorage.getItem("lc_sidebar") !== "rail" && innerWidth <= NARROW);
  const [view, setView] = useState<View>({ kind: "chat" });
  const [searchOpen, setSearchOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [isRemoteClient, setIsRemoteClient] = useState(false);
  const [connected, setConnected] = useState(socket.connected);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; title: string } | null>(null);
  const sessionRef = useRef<string | null>(null);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  const scroller = useRef<HTMLDivElement>(null);
  // follow new output only while the user is at the bottom; scrolling up (wheel, keys, scrollbar, touch) stops it at once
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const setStick = (v: boolean) => {
    stick.current = v;
    setAtBottom((x) => (x === v ? x : v));
  };
  // stream events are applied once per frame instead of once per token: far fewer renders while text streams
  const pendingEvents = useRef<any[]>([]);
  const frame = useRef(0);
  const queueEvent = (e: any) => {
    pendingEvents.current.push(e);
    if (!frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const evs = pendingEvents.current;
        pendingEvents.current = [];
        setBlocks((b) => evs.reduce(applyEvent, b));
      });
  };

  useEffect(() => {
    if (!autoRail.current) localStorage.setItem("lc_sidebar", sidebar ? "open" : "rail");
  }, [sidebar]);
  useEffect(() => {
    // the resize event is skipped in some cases (a hidden window, device emulation); the observer is not
    const onResize = () => setWinW(document.documentElement.clientWidth || innerWidth);
    addEventListener("resize", onResize);
    const ro = new ResizeObserver(onResize);
    ro.observe(document.documentElement);
    return () => (removeEventListener("resize", onResize), ro.disconnect());
  }, []);
  const paneOpen = !!(pane && view.kind === "chat" && cwd);
  const roomForPane = winW - (sidebar ? SIDEBAR_W : RAIL_W);
  const paneWidth = Math.round(paneShare * roomForPane);
  // 0 (double-click on the divider) puts the default share back
  const setPaneWidth = (px: number) => setPaneShare(px > 0 ? Math.min(0.9, px / Math.max(1, roomForPane)) : PANE_SHARE_DEFAULT);
  const layout = fitLayout(winW, sidebar, paneOpen, paneWidth);
  const visiblePanes = PANES.filter((p) => !isRemoteClient || !["terminal", "browser"].includes(p.id));
  const floats = useRef(false);
  floats.current = layout.sidebarFloats;
  // too tight for sidebar, chat and panel side by side: fold the sidebar away,
  // and bring it back once there is room again
  useEffect(() => {
    if (layout.sidebarFloats && sidebar) {
      autoRail.current = true;
      setSidebar(false);
    } else if (!layout.sidebarFloats && autoRail.current && localStorage.getItem("lc_sidebar") !== "rail") {
      setSidebar(true);
      autoRail.current = false;
    }
  }, [layout.sidebarFloats]);
  useEffect(() => (pane ? localStorage.setItem("lc_pane", pane) : localStorage.removeItem("lc_pane")), [pane]);
  useEffect(() => localStorage.setItem("lc_pane_share", String(paneShare)), [paneShare]);

  const refreshSessions = useCallback(() => {
    socket
      .request({ t: "sessions" })
      .then((r: any) => setProjects(r.projects))
      .catch(() => {});
  }, []);

  const applySnapshot = (s: any, keepNotes = false) => {
    setSession(s);
    sessionRef.current = s.sessionId;
    sessionStorage.setItem("lc_session", s.sessionId);
    const fresh = fromMessages(s.messages);
    // after an edit or retry: the new prompt is on its way to the model but not in the history yet
    if (s.pendingUser) fresh.push({ kind: "user", key: key(), text: s.pendingUser.text, images: s.pendingUser.images ?? [] });
    setBlocks((prev) => (keepNotes && !s.pendingUser ? [...fresh, ...prev.filter((b) => b.kind === "note")] : fresh));
    setDialogs(s.dialogs ?? []);
    setBusy(s.busy);
    setMode(s.mode);
    setTodos(s.todos ?? []);
    setTurnStart(s.turnStart);
    setActivity(s.activity);
    setCtx({ used: s.contextTokens, limit: s.contextLimit });
  };

  const openSession = useCallback(async (dir: string, id?: string) => {
    if (sessionRef.current) socket.send({ t: "unsubscribe", sessionId: sessionRef.current });
    setCwd(dir);
    localStorage.setItem("lc_cwd", dir);
    setView({ kind: "chat" });
    setBlocks([]);
    setSession(null);
    sessionRef.current = null;
    setStatus("Loading model…");
    try {
      const s = await socket.request({ t: "open", cwd: dir, sessionId: id });
      applySnapshot(s);
      setStatus("ready");
      if (floats.current) {
        autoRail.current = true;
        setSidebar(false);
      }
    } catch (e: any) {
      if (String(e.message).startsWith("This project folder no longer exists")) {
        // deleted or moved: forget it and go back to picking a folder
        setCwd("");
        localStorage.removeItem("lc_cwd");
        sessionStorage.removeItem("lc_session");
        setStatus("ready");
      } else setStatus(`error: ${e.message}`);
      toast(e.message, "error");
    }
    refreshSessions();
  }, []);

  const newSession = (dir = cwdRef.current) => {
    if (!dir) return pickFolder();
    void openSession(dir);
  };

  useEffect(() => {
    const off = socket.on((m) => {
      if (m.t === "connected") {
        setConnected(true);
        refreshSessions();
        if (sessionRef.current && cwdRef.current) void openSession(cwdRef.current, sessionRef.current);
      }
      if (m.t === "disconnected") setConnected(false);
      if (m.t === "status") setStatus(m.text);
      if (m.t === "hello") {
        setIsRemoteClient(!!m.remote);
        if (m.status !== "idle") setStatus(m.status);
      }
      if (m.t === "sessions-changed") refreshSessions();
      if (m.sessionId && m.sessionId !== sessionRef.current) return;
      switch (m.t) {
        case "event": {
          const e = m.event;
          if (e.type === "turn-start") {
            rateSamples.current = [];
            setBusy(true);
            setTurnStart(Date.now());
            setOutTokens(0);
          }
          if (e.type === "turn-end") {
            setBusy(false);
            setTurnStart(undefined);
            setActivity(undefined);
            if (document.hidden && localStorage.getItem("lc_notify") !== "off" && "Notification" in window && Notification.permission === "granted")
              new Notification("LocalCoder", { body: e.reason === "aborted" ? "Stopped." : "Response finished." });
          }
          if (e.type === "text" || e.type === "reasoning") {
            const n = Math.max(1, Math.round(e.text.length / 4));
            setOutTokens((x) => x + n);
            rateSamples.current.push({ t: Date.now(), n });
            if (rateSamples.current.length > 400) rateSamples.current.splice(0, 200);
          }
          if (e.type === "tool-start") setActivity({ tool: e.name, label: String(e.label ?? ""), since: Date.now() });
          // the agent works in the Browser panel: show it, so the user watches along
          if (e.type === "tool-start" && e.name === "Browser" && e.input?.action && !e.input.external && e.input.action !== "close" && native) setPane("browser");
          if (e.type === "tool-end") setActivity(undefined);
          if (e.type === "todos") setTodos(e.todos);
          if (e.type === "usage") setCtx({ used: e.contextTokens, limit: e.contextLimit });
          queueEvent(e);
          break;
        }
        case "dialog":
          setDialogs((d) => [...d.filter((x) => x.id !== m.id), m]);
          break;
        case "dialog-closed":
          setDialogs((d) => d.filter((x) => x.id !== m.id));
          break;
        case "mode":
          setMode(m.mode);
          break;
        case "note":
          setBlocks((b) => [...b, { kind: "note", key: key(), text: m.text, color: m.color }]);
          break;
        case "reload":
          applySnapshot(m, true);
          break;
        case "session-moved":
          // the open chat was dragged into another project: follow it there
          if (m.sessionId === sessionRef.current) void openSession(m.cwd, m.sessionId);
          break;
        case "session-meta":
          setSession((s: any) => (s ? { ...s, ...(m.title !== undefined ? { title: m.title } : {}), ...(m.remote !== undefined ? { remote: m.remote } : {}) } : s));
          break;
        case "client-command":
          if (["clear", "reset", "new"].includes(m.name)) newSession();
          if (["resume", "continue"].includes(m.name)) setSearchOpen(true);
          if (["remote-control", "rc"].includes(m.name)) setRemoteOpen(true);
          break;
      }
    });
    return () => {
      off();
    };
  }, []);

  useEffect(() => {
    if (socket.connected) {
      setConnected(true);
      refreshSessions();
    }
    const q = new URLSearchParams(location.search);
    const sid = q.get("session");
    if (sid) {
      // phone link from a QR code: open exactly that chat
      socket
        .request({ t: "open", sessionId: sid })
        .then((s: any) => {
          setCwd(s.cwd);
          applySnapshot(s);
          setStatus("ready");
        })
        .catch((e) => toast(e.message, "error"));
      history.replaceState(null, "", location.pathname);
    } else if (cwd && !session) void openSession(cwd, sessionStorage.getItem("lc_session") ?? undefined);
    if ("Notification" in window && Notification.permission === "default" && localStorage.getItem("lc_notify") !== "off") Notification.requestPermission().catch(() => {});
  }, []);

  // keyboard shortcuts like Claude's
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        newSession();
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        // while the sidebar floats, opening or closing it is not a lasting choice
        autoRail.current = floats.current;
        setSidebar((s) => !s);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        setView({ kind: "settings", section: "general" });
      } else if (mod && e.key === "`") {
        e.preventDefault();
        setPane((p) => (p === "terminal" ? null : "terminal"));
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current && el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight;
  }, [blocks, dialogs, busy]);

  const pickFolder = async () => {
    let dir: string | null = null;
    if (native?.pickFolder) dir = await native.pickFolder();
    else if (!isRemoteClient) dir = (await getJson("/api/pick-folder").catch(() => ({ path: null }))).path;
    if (dir) void openSession(dir);
  };

  const send = (text: string, images: string[], refs: { cwd: string; id: string; title: string }[]) => {
    if (!session) return;
    if (text.startsWith("/") && !images.length) {
      setBlocks((b) => [...b, { kind: "user", key: key(), text, images: [], command: true }]);
      socket.send({ t: "command", sessionId: session.sessionId, text });
    } else {
      const shown = refs.length ? `${text}\n\n${refs.map((r) => `↳ ${r.title}`).join("\n")}` : text;
      setBlocks((b) => [...b, { kind: "user", key: key(), text: shown, images }]);
      socket.request({ t: "send", sessionId: session.sessionId, text, images, refs: refs.map(({ cwd, id }) => ({ cwd, id })) }).catch((e) => toast(e.message, "error"));
      // the working line shows this answer's speed, not the last one's
      rateSamples.current = [];
      setBusy(true);
      setTurnStart(Date.now());
      setOutTokens(0);
    }
    setStick(true);
  };

  // edit or retry the index-th prompt of this chat (slash commands do not count)
  const resend = (index: number, text: string, images: string[] = []) => {
    if (!session || busy) return;
    setBusy(true);
    setTurnStart(Date.now());
    setOutTokens(0);
    setStick(true);
    socket.request({ t: "resend", sessionId: session.sessionId, index, text, images }).catch((e) => {
      setBusy(false);
      toast(e.message, "error");
    });
  };

  const rateSamples = useRef<{ t: number; n: number }[]>([]);
  const interrupt = () => session && socket.send({ t: "interrupt", sessionId: session.sessionId });
  // Esc stops the answer from anywhere in the window, not only from the text box (menus and dialogs keep their Esc)
  const interruptRef = useRef(interrupt);
  interruptRef.current = interrupt;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !busyRef.current) return;
      if (document.querySelector(".modal, .dropdown-menu, .popover, [role=dialog], [role=menu]")) return;
      if ((e.target as HTMLElement)?.closest?.(".composer")) return; // the composer handles its own Esc
      interruptRef.current();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const sessionActions = {
    rename: async (id: string, title: string) => {
      await socket.request({ t: "rename", sessionId: id, title }).catch((e) => toast(e.message, "error"));
      if (id === session?.sessionId) setSession((s: any) => ({ ...s, title }));
    },
    star: (id: string, on: boolean) => socket.request({ t: "star", sessionId: id, on }).catch((e) => toast(e.message, "error")),
    fork: async (id: string) => {
      try {
        const r: any = await socket.request({ t: "fork", sessionId: id });
        await openSession(r.cwd, r.sessionId);
        toast("Forked into a new session", "success");
      } catch (e: any) {
        toast(e.message, "error");
      }
    },
    remove: (id: string, title: string) => setConfirmDelete({ id, title }),
    copyId: (id: string) => {
      copyText(id);
      toast("Session ID copied", "success");
    },
    remote: async (id: string) => {
      if (id !== session?.sessionId) {
        const p = projects.find((pp) => pp.sessions.some((s) => s.id === id));
        if (p) await openSession(p.cwd, id);
      }
      setRemoteOpen(true);
    },
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    try {
      await socket.request({ t: "delete", sessionId: confirmDelete.id });
      if (confirmDelete.id === session?.sessionId) newSession();
      toast("Session moved to trash", "success");
    } catch (e: any) {
      toast(e.message, "error");
    }
    setConfirmDelete(null);
  };

  const title = session?.title || (blocks.find((b) => b.kind === "user") as any)?.text?.slice(0, 80) || "New session";
  const empty = !cwd || blocks.length === 0;
  const desktop = !!native?.desktop;
  const currentProject = projects.find((p) => p.cwd === cwd);
  const projectName = currentProject?.name || (cwd ? baseName(cwd) : "");

  const sessionMenu = () => {
    if (!session) return [];
    const id = session.sessionId;
    return [
      { label: session.starred ? "Unstar" : "Star", icon: <Star size={16} />, onClick: () => sessionActions.star(id, !session.starred).then(() => setSession((s: any) => ({ ...s, starred: !s.starred }))) },
      { label: "Rename", icon: <Pencil size={16} />, onClick: () => setRenaming(true) },
      { label: "Fork into new session", icon: <GitFork size={16} />, onClick: () => sessionActions.fork(id) },
      { label: "Remote Control", description: session.remote ? "On: reachable from your phone" : "Continue this chat on your phone", icon: <Smartphone size={16} />, onClick: () => setRemoteOpen(true) },
      { divider: true },
      { label: "Session info", icon: <Info size={16} />, onClick: () => setInfoOpen(true) },
      { label: "Copy session ID", icon: <Copy size={16} />, onClick: () => sessionActions.copyId(id) },
      ...(native ? [{ label: "Show project in Explorer", icon: <FolderOpen size={16} />, onClick: () => native.openPath(cwd) }] : []),
      { divider: true },
      { label: "Delete", icon: <Trash2 size={16} />, danger: true, onClick: () => sessionActions.remove(id, title) },
    ];
  };

  const mainContent = () => {
    if (view.kind === "settings")
      return <SettingsPage section={view.section} onSection={(s) => setView({ kind: "settings", section: s })} onClose={() => setView({ kind: "chat" })} theme={theme} chatFont={chatFont} cwd={cwd} session={session} />;
    if (view.kind === "projects") return <ProjectsPage projects={projects} onOpen={(c) => setView({ kind: "project", cwd: c })} onNew={pickFolder} />;
    if (view.kind === "project") {
      const p = projects.find((x) => x.cwd === view.cwd);
      return <ProjectView project={p} cwd={view.cwd} onBack={() => setView({ kind: "projects" })} onOpenSession={(id) => openSession(view.cwd, id)} onNewSession={() => openSession(view.cwd)} actions={sessionActions} />;
    }
    return (
      <>
        <div
          className={`scroller ${empty ? "is-empty" : ""}`}
          ref={scroller}
          onScroll={(e) => {
            // only ever re-attach here, when the user is back at the very bottom; leaving the bottom is detected
            // from the user's own input below, so our own scrolling to the bottom never fights the mouse wheel
            const el = e.currentTarget;
            if (!stick.current && el.scrollHeight - el.scrollTop - el.clientHeight < 24) setStick(true);
          }}
          onWheel={(e) => e.deltaY < 0 && setStick(false)}
          onTouchMove={() => setStick(false)}
          onKeyDown={(e) => ["ArrowUp", "PageUp", "Home"].includes(e.key) && setStick(false)}
          onPointerDown={(e) => e.target === e.currentTarget && setStick(false)}
        >
          {empty ? (
            <Welcome cwd={cwd} projectName={projectName} status={status} connected={connected} remoteClient={isRemoteClient} projects={projects} onOpen={(dir, id) => void openSession(dir, id)} />
          ) : (
            <>
              <Transcript blocks={blocks} cwd={cwd} busy={busy} onResend={resend} />
              {!atBottom && (
                <button
                  className="jump-bottom"
                  title="Jump to the latest"
                  onClick={() => {
                    setStick(true);
                    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
                  }}
                >
                  <ChevronDown size={18} />
                </button>
              )}
              {busy && !dialogs.length && <WorkingLine since={turnStart} tokens={outTokens} rate={rateSamples} activity={activity} status={/^(Loading|Unloading|Starting)/.test(status) ? status : undefined} />}
            </>
          )}
        </div>
        <div className={`composer-dock ${empty ? "centered" : ""}`}>
          {dialogs.map((d) => (
            <DialogCard key={d.id} d={d} answer={(a) => socket.send({ t: "answer", id: d.id, answer: a })} />
          ))}
          <Composer
            cwd={cwd}
            session={session}
            busy={busy}
            mode={mode}
            ctx={ctx}
            status={status}
            projects={projects}
            remoteClient={isRemoteClient}
            todos={busy ? todos : []}
            onSend={send}
            onInterrupt={interrupt}
            onMode={(m) => session && socket.send({ t: "mode", sessionId: session.sessionId, mode: m })}
            onCommand={(text) => session && socket.send({ t: "command", sessionId: session.sessionId, text })}
            onThinking={(on) => {
              if (!session) return;
              socket.send({ t: "thinking", sessionId: session.sessionId, on });
              setSession({ ...session, thinking: on });
            }}
            onPickFolder={pickFolder}
            onOpenFolder={(c) => openSession(c)}
            onOpenSettings={(s) => setView({ kind: "settings", section: s })}
          />
          {empty && cwd && <div className="composer-hint">LocalCoder runs on your own GPU. Nothing leaves this computer.</div>}
        </div>
      </>
    );
  };

  return (
    <div
      className={`app ${sidebar ? "sidebar-open" : "sidebar-rail"} ${paneOpen ? "with-pane" : ""} ${layout.sidebarFloats ? "sidebar-floats" : ""} ${layout.paneFloats ? "pane-floats" : ""} ${desktop ? "desktop" : ""} ${isRemoteClient ? "remote-client" : ""}`}
    >
      <Sidebar
        open={sidebar}
        onToggle={() => {
          autoRail.current = floats.current;
          setSidebar(!sidebar);
        }}
        projects={projects}
        cwd={cwd}
        sessionId={session?.sessionId}
        view={view}
        remoteClient={isRemoteClient}
        onNew={() => newSession()}
        onNewIn={(c) => openSession(c)}
        onOpenSession={(c, id) => openSession(c, id)}
        onOpenFolder={pickFolder}
        onView={setView}
        onSearch={() => setSearchOpen(true)}
        actions={sessionActions}
        theme={theme}
      />

      {sidebar && layout.sidebarFloats && <div className="sb-scrim" onClick={() => ((autoRail.current = true), setSidebar(false))} />}

      <main className="main">
        <header className="topbar">
          {view.kind === "chat" && cwd ? (
            <div className="title-area">
              {renaming && session ? (
                <input
                  className="title-input"
                  autoFocus
                  defaultValue={title}
                  onBlur={(e) => {
                    setRenaming(false);
                    const v = e.target.value.trim();
                    if (v && v !== title) void sessionActions.rename(session.sessionId, v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(false);
                  }}
                />
              ) : (
                <Dropdown
                  items={sessionMenu}
                  width={260}
                  button={({ toggle, ref, open }) => (
                    <button ref={ref} className={`title-btn ${open ? "open" : ""}`} onClick={toggle} disabled={!session} onDoubleClick={() => setRenaming(true)}>
                      {session?.starred && <Star size={14} className="star-on" />}
                      <span className="title-text">{String(title)}</span>
                      <ChevronDown size={14} className="muted" />
                    </button>
                  )}
                />
              )}
              <Tip text={cwd}>
                <span className="project-chip">{projectName}</span>
              </Tip>
              {session?.remote && (
                <Tip text="Remote Control is on: this chat is reachable from your phone">
                  <button className="remote-badge" aria-label="Remote Control" onClick={() => setRemoteOpen(true)}>
                    <Smartphone size={13} /> <span className="remote-text">Remote</span>
                  </button>
                </Tip>
              )}
            </div>
          ) : (
            <div className="title-area" />
          )}
          <div className="top-actions">
            {view.kind === "chat" && cwd && layout.mainWidth < COMPACT_TOP && (
              // too narrow for a row of panel buttons: one menu instead
              <Dropdown
                placement="bottom-end"
                width={220}
                items={visiblePanes.map((p) => {
                  const Icon = PANE_ICON[p.id];
                  return { label: p.label, icon: <Icon size={16} />, checked: pane === p.id, shortcut: p.shortcut, onClick: () => setPane(pane === p.id ? null : p.id) };
                })}
                button={({ toggle, ref, open }) => (
                  <button ref={ref} className={`icon-btn ${open || pane ? "on" : ""}`} onClick={toggle} aria-label="Panels">
                    <LayoutPanelLeft size={17} />
                  </button>
                )}
              />
            )}
            {view.kind === "chat" &&
              cwd &&
              layout.mainWidth >= COMPACT_TOP &&
              PANES.filter((p) => !isRemoteClient || !["terminal", "browser"].includes(p.id)).map((p) => {
                const Icon = PANE_ICON[p.id];
                return (
                  <Tip key={p.id} text={`${p.label}${p.shortcut ? `  ${p.shortcut}` : ""}`}>
                    <button className={`icon-btn ${pane === p.id ? "on" : ""}`} onClick={() => setPane(pane === p.id ? null : p.id)} aria-label={p.label}>
                      <Icon size={17} />
                    </button>
                  </Tip>
                );
              })}
          </div>
        </header>
        {!connected && <div className="offline-banner">Reconnecting to the LocalCoder server…</div>}
        {mainContent()}
      </main>

      {pane && view.kind === "chat" && cwd && (
        <PaneFrame
          tab={pane}
          onTab={setPane}
          width={layout.paneWidth}
          maxWidth={layout.paneMax}
          onWidth={setPaneWidth}
          onClose={() => setPane(null)}
          cwd={cwd}
          session={session}
          blocks={blocks}
          todos={todos}
          busy={busy}
          turnStart={turnStart}
          outTokens={outTokens}
          activity={activity}
          ctx={ctx}
          remoteClient={isRemoteClient}
        />
      )}

      {searchOpen && <SearchModal projects={projects} onClose={() => setSearchOpen(false)} onOpen={(c, id) => (setSearchOpen(false), openSession(c, id))} />}
      {remoteOpen && session && <RemoteModal session={session} onClose={() => setRemoteOpen(false)} />}
      {infoOpen && session && <SessionInfoModal session={session} cwd={cwd} ctx={ctx} onClose={() => setInfoOpen(false)} />}
      {confirmDelete && (
        <Modal
          title="Delete session?"
          onClose={() => setConfirmDelete(null)}
          width={420}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={doDelete} autoFocus>
                Delete
              </button>
            </>
          }
        >
          <p>
            “{confirmDelete.title}” moves to the project's trash folder in <code>~/.localcoder</code>. You can restore it from there by hand.
          </p>
        </Modal>
      )}
    </div>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function Welcome({
  cwd,
  projectName,
  status,
  connected,
  remoteClient,
  projects,
  onOpen,
}: {
  cwd: string;
  projectName: string;
  status: string;
  connected: boolean;
  remoteClient: boolean;
  projects: ProjectSessions[];
  onOpen: (cwd: string, id: string) => void;
}) {
  const [name, setName] = useState("");
  useEffect(() => {
    getJson("/api/settings")
      .then((s) => setName(s.userName ?? ""))
      .catch(() => {});
  }, []);
  const loading = connected && status !== "ready" && status !== "idle" && !status.startsWith("error");
  return (
    <div className="welcome">
      <h1>
        <Logo size={34} animate={loading} />
        <span>{cwd ? `${greeting()}${name ? `, ${name}` : ""}` : "What are we building?"}</span>
      </h1>
      {cwd ? (
        <p className="welcome-sub">{loading ? status : status.startsWith("error") ? status : `Working in ${projectName}`}</p>
      ) : remoteClient ? (
        <RemoteChats projects={projects} onOpen={onOpen} />
      ) : (
        <p className="welcome-sub">Pick a project folder to start. LocalCoder runs Qwen4 on your own GPU.</p>
      )}
    </div>
  );
}

/** Phone without an open chat: the chats that have Remote Control on. */
function RemoteChats({ projects, onOpen }: { projects: ProjectSessions[]; onOpen: (cwd: string, id: string) => void }) {
  const chats = projects.flatMap((p) => p.sessions.map((x) => ({ ...x, cwd: p.cwd, project: p.name || baseName(p.cwd) }))).sort((a, b) => b.updated - a.updated);
  if (!chats.length) return <p className="welcome-sub">No chat has Remote Control on. On the PC, open a chat and pick Remote Control from the menu under its title.</p>;
  return (
    <div className="remote-chats">
      <p className="welcome-sub">Chats with Remote Control on</p>
      {chats.map((c) => (
        <button key={c.id} className="remote-chat" onClick={() => onOpen(c.cwd, c.id)}>
          <span className="remote-chat-title">{c.title || "Untitled chat"}</span>
          <span className="muted small">
            {c.project} · {ago(c.updated)}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A pane popped out into its own window. */
function PaneWindow({ tab, cwd, sessionId }: { tab: PaneTab; cwd: string; sessionId: string }) {
  useTheme();
  const [session, setSession] = useState<any>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [todos, setTodos] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = `${PANES.find((p) => p.id === tab)?.label ?? "Pane"} · LocalCoder`;
    if (!sessionId) return;
    socket.request({ t: "open", cwd, sessionId }).then((s: any) => {
      setSession(s);
      setBlocks(fromMessages(s.messages));
      setTodos(s.todos ?? []);
      setBusy(s.busy);
    });
    return socket.on((m) => {
      if (m.sessionId !== sessionId || m.t !== "event") return;
      const e = m.event;
      if (e.type === "turn-start") setBusy(true);
      if (e.type === "turn-end") setBusy(false);
      if (e.type === "todos") setTodos(e.todos);
      setBlocks((b) => applyEvent(b, e));
    }) as any;
  }, []);
  return (
    <div className={`app pane-window ${native?.desktop ? "desktop" : ""}`}>
      <PaneFrame tab={tab} onTab={() => {}} width={0} onWidth={() => {}} onClose={() => window.close()} cwd={cwd} session={session} blocks={blocks} todos={todos} busy={busy} ctx={{ used: session?.contextTokens ?? 0, limit: session?.contextLimit ?? 1 }} standalone />
    </div>
  );
}
