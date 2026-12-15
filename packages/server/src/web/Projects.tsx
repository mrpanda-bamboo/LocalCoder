import { ArrowLeft, Copy, FileText, Folder, FolderOpen, GitFork, MessageSquare, MoreHorizontal, Pencil, Pin, Plus, Search, Smartphone, Star, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { apiUrl, getJson, native, socket } from "./api";
import { projectLabel, type ProjectSessions, type SessionActions } from "./Sidebar";
import { ago, Dropdown, useToast } from "./ui";

export function ProjectsPage({ projects, onOpen, onNew }: { projects: ProjectSessions[]; onOpen: (cwd: string) => void; onNew: () => void }) {
  const [q, setQ] = useState("");
  const list = projects.filter((p) => `${projectLabel(p)} ${p.cwd}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-head">
          <h1>Projects</h1>
          <button className="btn primary" onClick={onNew}>
            <Plus size={16} /> New project
          </button>
        </div>
        <p className="section-desc">A project is a folder on your PC. Its chats, instructions (LOCALCODER.md or CLAUDE.md) and codebase index belong together.</p>
        <div className="search-input boxed">
          <Search size={16} className="muted" />
          <input placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="project-grid">
          {list.map((p) => (
            <button key={p.cwd} className="project-card" onClick={() => onOpen(p.cwd)}>
              <span className="project-card-top">
                <Folder size={18} className="muted" />
                <span className="project-card-name">{projectLabel(p)}</span>
                {p.pinned && <Pin size={13} className="muted" />}
              </span>
              <span className="project-card-path mono">{p.cwd}</span>
              <span className="project-card-meta">
                {p.sessions.length} session{p.sessions.length === 1 ? "" : "s"} · {p.sessions[0] ? `updated ${ago(p.sessions[0].updated)}` : p.lastUsed ? `opened ${ago(p.lastUsed)}` : "no sessions yet"}
              </span>
            </button>
          ))}
          {list.length === 0 && <div className="sb-empty">No projects{q ? " match" : " yet"}.</div>}
        </div>
      </div>
    </div>
  );
}

export function ProjectView({
  project,
  cwd,
  onBack,
  onOpenSession,
  onNewSession,
  actions,
}: {
  project?: ProjectSessions;
  cwd: string;
  onBack: () => void;
  onOpenSession: (id: string) => void;
  onNewSession: () => void;
  actions: SessionActions;
}) {
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [instr, setInstr] = useState<{ path: string; exists: boolean; content: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => {
    getJson("/api/instructions", { cwd })
      .then((r) => {
        setInstr(r);
        setDraft(r.content);
      })
      .catch(() => {});
  }, [cwd]);
  const saveInstr = async () => {
    const r = await fetch(apiUrl("/api/instructions", { cwd }), { method: "POST", body: JSON.stringify({ content: draft }), headers: { "Content-Type": "application/json" } }).then((x) => x.json());
    setInstr(r);
    setEditing(false);
    toast("Instructions saved", "success");
  };
  const name = project ? projectLabel(project) : cwd;
  const sessions = (project?.sessions ?? []).filter((s) => s.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="page">
      <div className="page-inner">
        <button className="back-link" onClick={onBack}>
          <ArrowLeft size={16} /> All projects
        </button>
        <div className="page-head">
          {renaming ? (
            <input
              className="title-input big"
              autoFocus
              defaultValue={name}
              onBlur={(e) => {
                setRenaming(false);
                const v = e.target.value.trim();
                if (v !== name) socket.request({ t: "project", cwd, name: v });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setRenaming(false);
              }}
            />
          ) : (
            <h1 onDoubleClick={() => setRenaming(true)}>{name}</h1>
          )}
          <span className="spacer" />
          <Dropdown
            placement="bottom-end"
            width={220}
            items={[
              { label: "Rename", icon: <Pencil size={16} />, onClick: () => setRenaming(true) },
              { label: project?.pinned ? "Unpin" : "Pin to top", icon: <Pin size={16} />, onClick: () => socket.request({ t: "project", cwd, pinned: !project?.pinned }) },
              ...(native ? [{ label: "Show in Explorer", icon: <FolderOpen size={16} />, onClick: () => native.openPath(cwd) }] : []),
              { divider: true },
              {
                label: "Remove from list",
                description: "Files and sessions stay on disk",
                icon: <X size={16} />,
                onClick: () => {
                  socket.request({ t: "project", cwd, remove: true });
                  onBack();
                },
              },
            ]}
            button={({ toggle, ref }) => (
              <button ref={ref} className="icon-btn" onClick={toggle} aria-label="Project menu">
                <MoreHorizontal size={18} />
              </button>
            )}
          />
          <button className="btn primary" onClick={onNewSession}>
            <Plus size={16} /> New session
          </button>
        </div>
        <div className="mono muted small selectable">{cwd}</div>

        <div className="project-layout">
          <section className="project-sessions">
            <div className="search-input boxed">
              <Search size={15} className="muted" />
              <input placeholder="Search sessions…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {sessions.length === 0 && <div className="sb-empty">No sessions{q ? " match" : " yet"}.</div>}
            {sessions.map((s) => (
              <div key={s.id} className="project-session" onClick={() => onOpenSession(s.id)}>
                <MessageSquare size={16} className="muted" />
                <span className="ps-text">
                  <span className="ps-title">
                    {s.starred && <Star size={12} className="star-on" />} {s.title || "Untitled"}
                  </span>
                  <span className="ps-meta">
                    {ago(s.updated)} · {s.messages} messages · <span className="mono">{s.id.slice(0, 8)}</span>
                  </span>
                </span>
                {s.remote && <Smartphone size={14} className="muted" />}
                <span onClick={(e) => e.stopPropagation()}>
                  <Dropdown
                    placement="bottom-end"
                    width={220}
                    items={[
                      { label: s.starred ? "Unstar" : "Star", icon: <Star size={16} />, onClick: () => actions.star(s.id, !s.starred) },
                      { label: "Fork into new session", icon: <GitFork size={16} />, onClick: () => actions.fork(s.id) },
                      { label: "Copy session ID", icon: <Copy size={16} />, onClick: () => actions.copyId(s.id) },
                      { divider: true },
                      { label: "Delete", icon: <Trash2 size={16} />, danger: true, onClick: () => actions.remove(s.id, s.title) },
                    ]}
                    button={({ toggle, ref }) => (
                      <button ref={ref} className="icon-btn tiny" onClick={toggle} aria-label="Session menu">
                        <MoreHorizontal size={15} />
                      </button>
                    )}
                  />
                </span>
              </div>
            ))}
          </section>
          <aside className="project-side">
            <div className="side-card">
              <div className="side-card-head">
                <FileText size={16} /> Instructions
                <span className="spacer" />
                {!editing && (
                  <button className="link small" onClick={() => setEditing(true)}>
                    {instr?.exists ? "Edit" : "Add"}
                  </button>
                )}
              </div>
              <p className="muted small">Always loaded into this project's chats. Saved as {instr ? instr.path.split(/[\\/]/).pop() : "LOCALCODER.md"} in the project folder.</p>
              {editing ? (
                <>
                  <textarea className="field mono instr-edit" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={"# Project notes\n- Run tests with bun test\n- Never touch generated/"} autoFocus />
                  <div className="row-actions">
                    <button
                      className="btn small"
                      onClick={() => {
                        setDraft(instr?.content ?? "");
                        setEditing(false);
                      }}
                    >
                      Cancel
                    </button>
                    <button className="btn small primary" onClick={saveInstr}>
                      Save
                    </button>
                  </div>
                </>
              ) : instr?.exists ? (
                <pre className="instr-preview">{instr.content.slice(0, 1500)}</pre>
              ) : (
                <p className="muted small">No instructions yet. Tip: run /init in a chat to let LocalCoder write them.</p>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
