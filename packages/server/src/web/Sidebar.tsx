import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderKanban,
  FolderInput,
  FolderOpen,
  GitFork,
  Keyboard,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Smartphone,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getJson, native, socket } from "./api";
import type { View } from "./App";
import { ago, baseName, Dropdown, Logo, MenuList, Modal, Popover, Tip, useToast, type MenuEntry } from "./ui";

export interface SessionInfo {
  id: string;
  title: string;
  updated: number;
  messages: number;
  live?: boolean;
  starred?: boolean;
  remote?: boolean;
}
export interface ProjectSessions {
  cwd: string;
  name?: string;
  pinned?: boolean;
  lastUsed?: number;
  sessions: SessionInfo[];
}

export interface SessionActions {
  rename: (id: string, title: string) => Promise<void>;
  star: (id: string, on: boolean) => Promise<any>;
  fork: (id: string) => Promise<void>;
  remove: (id: string, title: string) => void;
  copyId: (id: string) => void;
  remote: (id: string) => void;
}

export const projectLabel = (p: { cwd: string; name?: string }) => p.name || baseName(p.cwd);

function dateGroup(ts: number) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const t0 = d.getTime();
  if (ts >= t0) return "Today";
  if (ts >= t0 - 86_400_000) return "Yesterday";
  if (ts >= t0 - 7 * 86_400_000) return "Previous 7 days";
  if (ts >= t0 - 30 * 86_400_000) return "Previous 30 days";
  return "Older";
}

export function useUserName() {
  const [name, setName] = useState("");
  useEffect(() => {
    const load = () =>
      getJson("/api/settings")
        .then((s) => setName(s.userName ?? ""))
        .catch(() => {});
    load();
    window.addEventListener("lc-settings-changed", load);
    return () => window.removeEventListener("lc-settings-changed", load);
  }, []);
  return name;
}

export function Sidebar(p: {
  open: boolean;
  onToggle: () => void;
  projects: ProjectSessions[];
  cwd: string;
  sessionId?: string;
  view: View;
  remoteClient: boolean;
  onNew: () => void;
  onNewIn: (cwd: string) => void;
  onOpenSession: (cwd: string, id: string) => void;
  onOpenFolder: () => void;
  onView: (v: View) => void;
  onSearch: () => void;
  actions: SessionActions;
  theme: { pref: string; setPref: (v: string) => void };
}) {
  const [grouping, setGrouping] = useState<"date" | "project">((localStorage.getItem("lc_grouping") as any) ?? "project");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("lc_collapsed") ?? "{}"));
  const [renaming, setRenaming] = useState<string | null>(null);
  const userName = useUserName();
  useEffect(() => localStorage.setItem("lc_grouping", grouping), [grouping]);
  useEffect(() => localStorage.setItem("lc_collapsed", JSON.stringify(collapsed)), [collapsed]);

  // drag and drop like in Claude: grab a chat or a project, it lifts and follows the mouse, the others slide
  // out of the way, and on release it settles into its place at once (the server is told afterwards).
  // A chat dropped into another project moves there (from one folder to another and back).
  type Drag = { kind: "session" | "project"; id: string; cwd: string; label: string; x: number; y: number; w: number; h: number };
  const toast = useToast();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [settle, setSettle] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreviewState] = useState<ProjectSessions[] | null>(null);
  const previewRef = useRef<ProjectSessions[] | null>(null);
  const [override, setOverride] = useState<ProjectSessions[] | null>(null);
  const flipMode = useRef<"session" | "project">("session");
  const snap = useRef<Map<string, number> | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => setOverride(null), [p.projects]);
  const projects = preview ?? override ?? p.projects;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  const flipSel = () => (flipMode.current === "project" ? "[data-proj]" : "[data-flip]:not([data-proj])");
  // FLIP: remember where everything is on screen before the order changes ...
  const setPreview = (next: ProjectSessions[] | null) => {
    const root = scrollRef.current;
    if (root) {
      const m = new Map<string, number>();
      root.querySelectorAll<HTMLElement>(flipSel()).forEach((el) => m.set(el.dataset.flip!, el.getBoundingClientRect().top));
      snap.current = m;
    }
    previewRef.current = next;
    setPreviewState(next);
  };
  // ... and let it glide from there to its new place
  useLayoutEffect(() => {
    const root = scrollRef.current;
    const before = snap.current;
    snap.current = null;
    if (!root || !before) return;
    const els = [...root.querySelectorAll<HTMLElement>(flipSel())];
    for (const el of els) {
      el.style.transition = "none";
      el.style.transform = "";
    }
    const moves = els.map((el) => {
      const was = before.get(el.dataset.flip!);
      return was === undefined ? 0 : was - el.getBoundingClientRect().top;
    });
    els.forEach((el, i) => {
      if (Math.abs(moves[i]) > 0.5) el.style.transform = `translateY(${moves[i]}px)`;
    });
    void root.offsetHeight;
    els.forEach((el, i) => {
      if (Math.abs(moves[i]) <= 0.5) return;
      el.style.transition = "transform 220ms cubic-bezier(0.2, 0, 0, 1)";
      el.style.transform = "";
    });
  });

  // where the element sits without the slide animation that may be running on it
  const layoutRect = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const t = getComputedStyle(el).transform;
    const dy = t && t !== "none" ? new DOMMatrixReadOnly(t).m42 : 0;
    return { top: r.top - dy, bottom: r.bottom - dy };
  };

  // the order the lists would have if the dragged item were dropped at height y
  const orderAt = (y: number, d: Drag): ProjectSessions[] | null => {
    const root = scrollRef.current;
    if (!root) return null;
    const base = projectsRef.current;
    if (d.kind === "project") {
      for (const el of root.querySelectorAll<HTMLElement>("[data-proj]")) {
        const r = layoutRect(el);
        if (y < r.top || y > r.bottom) continue;
        const cwd = el.dataset.proj!;
        if (cwd === d.cwd) return null;
        const rest = base.filter((x) => x.cwd !== d.cwd);
        const i = rest.findIndex((x) => x.cwd === cwd);
        rest.splice(y < (r.top + r.bottom) / 2 ? i : i + 1, 0, base.find((x) => x.cwd === d.cwd)!);
        return rest.map((x) => x.cwd).join("\n") === base.map((x) => x.cwd).join("\n") ? null : rest;
      }
      return null;
    }
    const item = base.flatMap((x) => x.sessions).find((x) => x.id === d.id);
    if (!item) return null;
    for (const el of root.querySelectorAll<HTMLElement>("[data-row],[data-head]")) {
      const r = layoutRect(el);
      if (y < r.top || y > r.bottom) continue;
      if (el.dataset.row === d.id) return null;
      const cwd = (el.dataset.head ?? el.dataset.cwd)!;
      const into = base.find((x) => x.cwd === cwd);
      if (!into) return null;
      const ids = into.sessions.filter((x) => x.id !== d.id);
      let at = 0;
      if (el.dataset.row) {
        at = ids.findIndex((x) => x.id === el.dataset.row);
        if (y >= (r.top + r.bottom) / 2) at++;
      }
      const from = base.find((x) => x.sessions.some((z) => z.id === d.id));
      if (from?.cwd === cwd && from.sessions.findIndex((x) => x.id === d.id) === at) return null;
      ids.splice(at, 0, item);
      return base.map((x) => (x.cwd === cwd ? { ...x, sessions: ids } : { ...x, sessions: x.sessions.filter((z) => z.id !== d.id) }));
    }
    return null;
  };

  // press, move a few pixels and it is picked up; a plain click still opens the chat or folds the project
  const press = (e: React.PointerEvent, kind: Drag["kind"], id: string, cwd: string, label: string) => {
    if (e.button !== 0 || p.remoteClient || grouping !== "project") return;
    if ((e.target as HTMLElement).closest("input, button, .sb-project-actions")) return;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    let d: Drag | null = null;
    let lastY = sy;
    let raf = 0;
    const step = () => {
      raf = 0;
      if (!d) return;
      const next = orderAt(lastY, d);
      if (next) setPreview(next);
    };
    const move = (ev: PointerEvent) => {
      if (!d) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        flipMode.current = kind;
        document.body.classList.add("sb-dragging");
        previewRef.current = null;
      }
      d = { kind, id, cwd, label, x: r.left + (ev.clientX - sx), y: r.top + (ev.clientY - sy), w: r.width, h: r.height };
      setDrag(d);
      lastY = ev.clientY;
      // keep the list scrolling when the mouse is held near its edge
      const root = scrollRef.current;
      if (root) {
        const b = root.getBoundingClientRect();
        if (ev.clientY < b.top + 28) root.scrollTop -= 10;
        else if (ev.clientY > b.bottom - 28) root.scrollTop += 10;
      }
      if (!raf) raf = requestAnimationFrame(step);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (raf) cancelAnimationFrame(raf);
      if (!d) return;
      document.body.classList.remove("sb-dragging");
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 50);
      const final = previewRef.current;
      previewRef.current = null;
      if (final) setOverride(final);
      setPreviewState(null);
      // the lifted item glides into the gap it leaves behind
      const slot = scrollRef.current?.querySelector<HTMLElement>(kind === "project" ? `[data-proj="${CSS.escape(cwd)}"]` : `[data-row="${CSS.escape(id)}"]`);
      const sr = slot?.getBoundingClientRect();
      setSettle(sr ? { x: sr.left, y: sr.top } : { x: r.left, y: r.top });
      setTimeout(() => {
        setDrag(null);
        setSettle(null);
      }, 190);
      if (!final) return;
      const fail = (err: any) => {
        setOverride(null);
        toast(String(err?.message ?? err), "error");
      };
      if (kind === "project") socket.request({ t: "reorder", projects: final.map((x) => x.cwd) }).catch(fail);
      else {
        const into = final.find((x) => x.sessions.some((z) => z.id === id))!;
        const ids = into.sessions.map((z) => z.id);
        socket.request(into.cwd === cwd ? { t: "reorder", cwd, sessions: ids } : { t: "move-session", sessionId: id, to: into.cwd, order: ids }).catch(fail);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const eatClick = (e: React.MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  const all = useMemo(() => p.projects.flatMap((pr) => pr.sessions.map((s) => ({ ...s, cwd: pr.cwd, project: projectLabel(pr) }))), [p.projects]);
  const starred = all.filter((s) => s.starred).sort((a, b) => b.updated - a.updated);
  const byDate = useMemo(() => {
    const groups = new Map<string, typeof all>();
    for (const s of [...all].sort((a, b) => b.updated - a.updated).slice(0, 150)) {
      const g = dateGroup(s.updated);
      groups.set(g, [...(groups.get(g) ?? []), s]);
    }
    return [...groups];
  }, [all]);

  const item = (s: (typeof all)[number], showProject: boolean, draggable = false) => {
    const row = sessionRow(s, showProject);
    if (!draggable) return row;
    const lifted = drag?.kind === "session" && drag.id === s.id;
    return (
      <div
        key={s.id}
        className={`sb-drag ${lifted ? "placeholder" : ""}`}
        data-flip={`r:${s.id}`}
        data-row={s.id}
        data-cwd={s.cwd}
        onPointerDown={(e) => renaming !== s.id && press(e, "session", s.id, s.cwd, s.title)}
        onClickCapture={eatClick}
      >
        {row}
      </div>
    );
  };
  const sessionRow = (s: (typeof all)[number], showProject: boolean) => (
    <SessionRow
      key={s.id}
      s={s}
      showProject={showProject}
      active={s.id === p.sessionId && p.view.kind === "chat"}
      renaming={renaming === s.id}
      onRenameDone={(t) => {
        setRenaming(null);
        if (t && t !== s.title) void p.actions.rename(s.id, t);
      }}
      onOpen={() => p.onOpenSession(s.cwd, s.id)}
      menu={() => [
        { label: s.starred ? "Unstar" : "Star", icon: <Star size={16} />, onClick: () => p.actions.star(s.id, !s.starred) },
        { label: "Rename", icon: <Pencil size={16} />, onClick: () => setRenaming(s.id) },
        { label: "Fork into new session", icon: <GitFork size={16} />, onClick: () => p.actions.fork(s.id) },
        ...(!p.remoteClient ? [{ label: "Remote Control", icon: <Smartphone size={16} />, onClick: () => p.actions.remote(s.id) }] : []),
        { label: "Copy session ID", icon: <Copy size={16} />, onClick: () => p.actions.copyId(s.id) },
        // moving works in every view, also "By date" where there are no project groups to drag into
        ...(!p.remoteClient && p.projects.some((pr) => pr.cwd !== s.cwd)
          ? [
              { divider: true },
              { header: "Move to project" },
              ...p.projects
                .filter((pr) => pr.cwd !== s.cwd)
                .map((pr) => ({
                  label: projectLabel(pr),
                  description: pr.cwd,
                  icon: <FolderInput size={16} />,
                  onClick: () =>
                    socket
                      .request({ t: "move-session", sessionId: s.id, to: pr.cwd })
                      .then(() => toast(`Moved to ${projectLabel(pr)}`, "success"))
                      .catch((e: any) => toast(String(e?.message ?? e), "error")),
                })),
            ]
          : []),
        ...(!p.remoteClient ? [{ divider: true }, { label: "Delete", icon: <Trash2 size={16} />, danger: true, onClick: () => p.actions.remove(s.id, s.title) }] : []),
      ]}
    />
  );

  const accountMenu = (): MenuEntry[] => [
    { header: userName || "LocalCoder" },
    { label: "Settings", icon: <Settings size={16} />, shortcut: "Ctrl ,", onClick: () => p.onView({ kind: "settings", section: "general" }) },
    { label: "Usage", icon: <BarChart3 size={16} />, onClick: () => p.onView({ kind: "settings", section: "usage" }) },
    { divider: true },
    { label: "Light", icon: <Sun size={16} />, checked: p.theme.pref === "light", onClick: () => p.theme.setPref("light"), keepOpen: true },
    { label: "Dark", icon: <Moon size={16} />, checked: p.theme.pref === "dark", onClick: () => p.theme.setPref("dark"), keepOpen: true },
    { label: "Match system", icon: <Monitor size={16} />, checked: p.theme.pref === "system", onClick: () => p.theme.setPref("system"), keepOpen: true },
    { divider: true },
    { label: "Keyboard shortcuts", icon: <Keyboard size={16} />, onClick: () => p.onView({ kind: "settings", section: "about" }) },
  ];

  const initials = (userName || "You")
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  if (!p.open)
    return (
      <aside className="sidebar rail">
        <Tip text="Open sidebar  Ctrl B" side="right">
          <button className="icon-btn" onClick={p.onToggle} aria-label="Open sidebar">
            <PanelLeft size={18} />
          </button>
        </Tip>
        <Tip text="New session  Ctrl Shift O" side="right">
          <button className="rail-new" onClick={p.onNew} aria-label="New session">
            <Plus size={16} />
          </button>
        </Tip>
        <Tip text="Search  Ctrl K" side="right">
          <button className="icon-btn" onClick={p.onSearch} aria-label="Search">
            <Search size={18} />
          </button>
        </Tip>
        {!p.remoteClient && (
          <Tip text="Projects" side="right">
            <button className={`icon-btn ${p.view.kind.startsWith("project") ? "on" : ""}`} onClick={() => p.onView({ kind: "projects" })} aria-label="Projects">
              <FolderKanban size={18} />
            </button>
          </Tip>
        )}
        <span className="spacer" />
        {!p.remoteClient && (
          <Dropdown
            placement="right-start"
            width={240}
            items={accountMenu}
            button={({ toggle, ref }) => (
              <button ref={ref} className="avatar" onClick={toggle} aria-label="Account">
                {initials}
              </button>
            )}
          />
        )}
      </aside>
    );

  return (
    <aside className="sidebar">
      <div className="sb-top">
        <div className="brand">
          <Logo size={20} />
          <span>LocalCoder</span>
        </div>
        <Tip text="Close sidebar  Ctrl B">
          <button className="icon-btn" onClick={p.onToggle} aria-label="Close sidebar">
            <PanelLeft size={18} />
          </button>
        </Tip>
      </div>

      <button className="sb-new" onClick={p.onNew}>
        <span className="plus-circle">
          <Plus size={14} strokeWidth={2.5} />
        </span>
        New session
      </button>
      <nav className="sb-nav">
        <button className="sb-link" onClick={p.onSearch}>
          <Search size={17} /> <span>Search</span> <kbd>Ctrl K</kbd>
        </button>
        {!p.remoteClient && (
          <button className={`sb-link ${p.view.kind.startsWith("project") ? "on" : ""}`} onClick={() => p.onView({ kind: "projects" })}>
            <FolderKanban size={17} /> <span>Projects</span>
          </button>
        )}
      </nav>

      <div className="sb-scroll" ref={scrollRef}>
        {starred.length > 0 && (
          <section>
            <div className="sb-section">Starred</div>
            {starred.map((s) => item(s, true))}
          </section>
        )}
        <section>
          <div className="sb-section">
            <span>Recents</span>
            <Dropdown
              placement="bottom-end"
              width={200}
              items={[
                { header: "Group sessions" },
                { label: "By project", icon: <Folder size={16} />, checked: grouping === "project", onClick: () => setGrouping("project") },
                { label: "By date", icon: <ChevronDown size={16} />, checked: grouping === "date", onClick: () => setGrouping("date") },
              ]}
              button={({ toggle, ref }) => (
                <button ref={ref} className="icon-btn tiny" onClick={toggle} aria-label="Group sessions">
                  <MoreHorizontal size={15} />
                </button>
              )}
            />
          </div>
          {p.projects.length === 0 && (
            <div className="sb-empty">
              No sessions yet.
              {!p.remoteClient && (
                <button className="link" onClick={p.onOpenFolder}>
                  Open a folder
                </button>
              )}
            </div>
          )}
          {grouping === "date"
            ? byDate.map(([g, list]) => (
                <div key={g} className="sb-group">
                  <div className="sb-group-title">{g}</div>
                  {list.map((s) => item(s, true))}
                </div>
              ))
            : projects.map((pr) => {
                const isCollapsed = collapsed[pr.cwd] ?? false;
                // the chat being dragged stays visible even past the first six
                const di = drag?.kind === "session" ? pr.sessions.findIndex((x) => x.id === drag.id) : -1;
                const shown = pr.sessions.slice(0, Math.max(6, di + 1));
                return (
                  <div key={pr.cwd} className={`sb-project ${drag?.kind === "project" && drag.cwd === pr.cwd ? "placeholder" : ""}`} data-proj={pr.cwd} data-flip={`p:${pr.cwd}`}>
                    <div
                      className={`sb-project-head ${pr.cwd === p.cwd ? "current" : ""}`}
                      data-head={pr.cwd}
                      data-flip={`h:${pr.cwd}`}
                      onPointerDown={(e) => press(e, "project", pr.cwd, pr.cwd, projectLabel(pr))}
                      onClickCapture={eatClick}
                      onClick={() => setCollapsed({ ...collapsed, [pr.cwd]: !isCollapsed })} title={pr.cwd}>
                      {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      <span className="sb-project-name">{projectLabel(pr)}</span>
                      {pr.pinned && <Pin size={12} className="muted" />}
                      <span className="sb-project-actions" onClick={(e) => e.stopPropagation()}>
                        <Tip text={`New session in ${projectLabel(pr)}`}>
                          <button className="icon-btn tiny" onClick={() => p.onNewIn(pr.cwd)} aria-label="New session in project">
                            <Plus size={14} />
                          </button>
                        </Tip>
                        {!p.remoteClient && (
                          <Dropdown
                            placement="bottom-end"
                            width={220}
                            items={[
                              { label: "Open project", icon: <FolderKanban size={16} />, onClick: () => p.onView({ kind: "project", cwd: pr.cwd }) },
                              { label: pr.pinned ? "Unpin" : "Pin to top", icon: <Pin size={16} />, onClick: () => socket.request({ t: "project", cwd: pr.cwd, pinned: !pr.pinned }) },
                              ...(native ? [{ label: "Show in Explorer", icon: <FolderOpen size={16} />, onClick: () => native.openPath(pr.cwd) }] : []),
                              { divider: true },
                              { label: "Remove from list", description: "Files and sessions stay on disk", icon: <X size={16} />, onClick: () => socket.request({ t: "project", cwd: pr.cwd, remove: true }) },
                            ]}
                            button={({ toggle, ref }) => (
                              <button ref={ref} className="icon-btn tiny" onClick={toggle} aria-label="Project menu">
                                <MoreHorizontal size={14} />
                              </button>
                            )}
                          />
                        )}
                      </span>
                    </div>
                    {!isCollapsed && (
                      <>
                        {shown.map((s) => item({ ...s, cwd: pr.cwd, project: projectLabel(pr) }, false, true))}
                        {pr.sessions.length === 0 && (
                          <div className="sb-empty small" data-flip={`e:${pr.cwd}`}>
                            No sessions yet
                          </div>
                        )}
                        {pr.sessions.length > shown.length && (
                          <button className="sb-more" data-flip={`m:${pr.cwd}`} onClick={() => p.onView({ kind: "project", cwd: pr.cwd })}>
                            Show all {pr.sessions.length}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
        </section>
      </div>

      {drag &&
        createPortal(
          <div className={`sb-ghost ${drag.kind} ${settle ? "settling" : ""}`} style={{ left: settle?.x ?? drag.x, top: settle?.y ?? drag.y, width: drag.w, height: drag.h }}>
            {drag.kind === "project" && <ChevronDown size={14} />}
            <span>{drag.label}</span>
          </div>,
          document.body,
        )}
      {!p.remoteClient && (
        <div className="sb-foot">
          <Dropdown
            placement="top-start"
            width={256}
            items={accountMenu}
            button={({ toggle, ref, open }) => (
              <button ref={ref} className={`account ${open ? "open" : ""}`} onClick={toggle}>
                <span className="avatar">{initials}</span>
                <span className="account-text">
                  <span className="account-name">{userName || "You"}</span>
                  <span className="account-plan">Local · Qwen4</span>
                </span>
                <ChevronDown size={14} className="muted" />
              </button>
            )}
          />
        </div>
      )}
    </aside>
  );
}

function SessionRow({
  s,
  showProject,
  active,
  renaming,
  onRenameDone,
  onOpen,
  menu,
}: {
  s: SessionInfo & { project: string };
  showProject: boolean;
  active: boolean;
  renaming: boolean;
  onRenameDone: (t: string) => void;
  onOpen: () => void;
  menu: () => MenuEntry[];
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  if (renaming)
    return (
      <div className="session-row renaming">
        <input
          autoFocus
          defaultValue={s.title}
          onBlur={(e) => onRenameDone(e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") onRenameDone("");
          }}
        />
      </div>
    );
  return (
    <div
      ref={ref}
      className={`session-row ${active ? "active" : ""} ${menuOpen ? "menu-open" : ""}`}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      title={s.title}
    >
      {s.live ? <span className="live-dot" title="Working" /> : null}
      <span className="session-title">{s.title || "Untitled"}</span>
      {showProject && <span className="session-project">{s.project}</span>}
      {s.remote && <Smartphone size={12} className="muted session-flag" />}
      <span className="session-time">{ago(s.updated).replace(" ago", "")}</span>
      <button
        className="icon-btn tiny row-menu"
        onClick={(e) => {
          e.stopPropagation();
          setMenuOpen(true);
        }}
        aria-label="Session menu"
      >
        <MoreHorizontal size={14} />
      </button>
      <Popover anchor={ref.current} open={menuOpen} onClose={() => setMenuOpen(false)} placement="bottom-end" width={230}>
        <MenuList items={menu()} onClose={() => setMenuOpen(false)} />
      </Popover>
    </div>
  );
}

/** Ctrl+K: find and resume any session. */
export function SearchModal({ projects, onClose, onOpen }: { projects: ProjectSessions[]; onClose: () => void; onOpen: (cwd: string, id: string) => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const all = projects.flatMap((p) => p.sessions.map((s) => ({ ...s, cwd: p.cwd, project: projectLabel(p) })));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all
    .filter((s) => words.every((w) => `${s.title} ${s.project} ${s.id}`.toLowerCase().includes(w)))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 50);
  useEffect(() => setSel(0), [q]);
  return createPortal(
    <div className="modal-back" onMouseDown={onClose}>
      <div className="search-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-input">
          <Search size={18} className="muted" />
          <input
            autoFocus
            placeholder="Search sessions by title, project or ID…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(s + 1, hits.length - 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
              if (e.key === "Enter" && hits[sel]) onOpen(hits[sel].cwd, hits[sel].id);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="search-results">
          {hits.length === 0 && <div className="sb-empty">No sessions match.</div>}
          {hits.map((s, i) => (
            <button key={s.id} className={`search-hit ${i === sel ? "sel" : ""}`} onMouseEnter={() => setSel(i)} onClick={() => onOpen(s.cwd, s.id)}>
              <span className="search-title">
                {s.starred && <Star size={13} className="star-on" />} {s.title || "Untitled"}
              </span>
              <span className="search-meta">
                {s.project} · {ago(s.updated)} · {s.messages} messages
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Pick an earlier session to reference in the next message. */
export function SessionPicker({ projects, onClose, onPick, exclude }: { projects: ProjectSessions[]; onClose: () => void; onPick: (s: { cwd: string; id: string; title: string }) => void; exclude?: string }) {
  const [q, setQ] = useState("");
  const all = projects
    .flatMap((p) => p.sessions.map((s) => ({ ...s, cwd: p.cwd, project: projectLabel(p) })))
    .filter((s) => s.id !== exclude && `${s.title} ${s.project}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 40);
  return (
    <Modal title="Reference a session" onClose={onClose} width={560}>
      <p className="muted small">The transcript of the session you pick is sent along with your next message, so LocalCoder can build on it.</p>
      <div className="search-input boxed">
        <Search size={16} className="muted" />
        <input autoFocus placeholder="Search sessions…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="search-results short">
        {all.map((s) => (
          <button key={s.id} className="search-hit" onClick={() => onPick({ cwd: s.cwd, id: s.id, title: s.title })}>
            <span className="search-title">{s.title || "Untitled"}</span>
            <span className="search-meta">
              {s.project} · {ago(s.updated)}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
