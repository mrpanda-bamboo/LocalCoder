// Session and project metadata kept next to the transcripts: stars, remote control, project names.
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { LC_HOME, projectDataDir, readJson, tryReadJson, writeJson } from "./config";
import { textOf } from "./provider";
import { SessionStore } from "./session";

export interface SessionMeta {
  starred?: boolean;
  /** reachable from phones on the local network */
  remote?: boolean;
}

const metaFile = () => join(LC_HOME, "sessions-meta.json");

export function allSessionMeta(): Record<string, SessionMeta> {
  return readJson<Record<string, SessionMeta>>(metaFile()) ?? {};
}
export function getSessionMeta(id: string): SessionMeta {
  return allSessionMeta()[id] ?? {};
}
export function setSessionMeta(id: string, patch: Partial<SessionMeta>): SessionMeta {
  const all = allSessionMeta();
  const next = { ...(all[id] ?? {}), ...patch };
  for (const k of Object.keys(next) as (keyof SessionMeta)[]) if (next[k] === false || next[k] === undefined) delete next[k];
  if (Object.keys(next).length) all[id] = next;
  else delete all[id];
  writeJson(metaFile(), all);
  return next;
}

/** Moves a transcript into the project's trash folder (recoverable by hand). */
export function trashSession(cwd: string, id: string) {
  const dir = projectDataDir(cwd);
  const src = join(dir, `${id}.jsonl`);
  if (!existsSync(src)) return false;
  const trash = join(dir, "trash");
  mkdirSync(trash, { recursive: true });
  renameSync(src, join(trash, `${id}.jsonl`));
  setSessionMeta(id, { starred: false, remote: false });
  return true;
}

/** Copies a session into a new one with the same history. */
export function forkSession(cwd: string, id: string): string {
  const src = new SessionStore(cwd, id);
  const msgs = src.load();
  const dst = new SessionStore(cwd);
  dst.reset(msgs, `fork of ${id}`);
  dst.setTitle(`${src.title ?? "Session"} (fork)`);
  return dst.id;
}

/** Readable transcript of a session (user and assistant text, newest kept), for referencing it from another session. */
export function sessionExcerpt(cwd: string, id: string, maxChars = 24_000): { title: string; text: string } {
  const s = new SessionStore(cwd, id);
  const msgs = s.load();
  const lines: string[] = [];
  for (const m of msgs) {
    if (m.role === "user" && m.turn !== undefined) lines.push(`User: ${textOf(m.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim()}`);
    else if (m.role === "assistant") {
      const t = textOf(m.content ?? "").trim();
      const tools = (m.tool_calls ?? []).map((c) => c.function.name);
      if (t) lines.push(`Assistant: ${t}`);
      if (tools.length) lines.push(`(used tools: ${tools.join(", ")})`);
    }
  }
  let text = lines.join("\n\n");
  if (text.length > maxChars) text = "…" + text.slice(-maxChars);
  return { title: s.title ?? "Untitled session", text };
}

export interface ProjectInfo {
  path: string;
  name?: string;
  pinned?: boolean;
  lastUsed: number;
  /** Place in the sidebar (smaller is higher). Fixed, so projects stay where the user put them. */
  order?: number;
  /** Chats the user arranged by dragging, top first. Chats not listed (new ones) go above them, newest first. */
  sessionOrder?: string[];
}

const projectsFile = () => join(LC_HOME, "projects.json");

/** Every remembered project, also folders that are not there right now (a drive that is not plugged in). */
function allProjects(): ProjectInfo[] {
  const raw = tryReadJson<(string | ProjectInfo)[]>(projectsFile());
  // a list we cannot read must not be replaced by a shorter one
  if (raw === null) throw new Error("Could not read projects.json; nothing was changed");
  const now = Date.now();
  return (raw ?? []).map((p, i) => (typeof p === "string" ? { path: p, lastUsed: now - i * 1000 } : p));
}

/** The projects whose folders exist. */
export function loadProjects(): ProjectInfo[] {
  try {
    return allProjects().filter((p) => existsSync(p.path));
  } catch {
    return [];
  }
}

/** Save the shown projects; remembered folders that are missing right now stay in the file, unless removed. */
function saveProjects(list: ProjectInfo[], removed?: string) {
  const shown = new Set(list.map((p) => p.path));
  let all: ProjectInfo[];
  try {
    all = allProjects();
  } catch (e: any) {
    console.error(e.message);
    return;
  }
  const away = all.filter((p) => !shown.has(p.path) && p.path !== removed && !existsSync(p.path));
  writeJson(projectsFile(), [...list, ...away]);
}
export function touchProject(path: string) {
  const list = loadProjects();
  const p = list.find((x) => x.path === path);
  if (p) p.lastUsed = Date.now();
  else list.push({ path, lastUsed: Date.now() });
  saveProjects(list);
}

/**
 * Projects in their fixed sidebar order: pinned first, then by `order`. Projects without a place yet (older
 * lists, newly opened folders) get one once: above the others, the most recently used highest.
 */
export function orderedProjects(): ProjectInfo[] {
  const list = loadProjects();
  const fresh = list.filter((p) => p.order === undefined).sort((a, b) => a.lastUsed - b.lastUsed);
  if (fresh.length) {
    let top = Math.min(0, ...list.filter((p) => p.order !== undefined).map((p) => p.order!));
    for (const p of fresh) p.order = --top;
    saveProjects(list);
  }
  return list.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.order! - b.order!);
}

/** The user dragged projects into a new order (paths top first). */
export function reorderProjects(paths: string[]) {
  const list = loadProjects();
  for (const p of list) {
    const i = paths.indexOf(p.path);
    if (i >= 0) p.order = i;
  }
  saveProjects(list);
}

/** The user dragged chats of a project into a new order (ids top first). */
export function reorderSessions(path: string, ids: string[]) {
  updateProject(path, { sessionOrder: ids });
}

/** Sorts a project's chats: new (unarranged) ones on top by start time, then the user's arrangement. */
export function sortSessions<T extends { id: string; created: number }>(sessions: T[], order: string[] = []): T[] {
  const pos = new Map(order.map((id, i) => [id, i]));
  return [...sessions].sort((a, b) => {
    const pa = pos.get(a.id);
    const pb = pos.get(b.id);
    if (pa === undefined && pb === undefined) return b.created - a.created;
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    return pa - pb;
  });
}

/** Moves a chat (its transcript and file checkpoints) to another project. The project must be in the list. */
export function moveSessionFiles(from: string, to: string, id: string) {
  if (!loadProjects().some((p) => p.path === to)) throw new Error("Unknown project");
  const src = projectDataDir(from);
  const dst = projectDataDir(to);
  if (!existsSync(join(src, `${id}.jsonl`))) throw new Error("Unknown session");
  if (existsSync(join(dst, `${id}.jsonl`))) throw new Error("The chat is already there");
  renameSync(join(src, `${id}.jsonl`), join(dst, `${id}.jsonl`));
  const cp = join(src, "checkpoints", `${id}.json`);
  if (existsSync(cp)) {
    mkdirSync(join(dst, "checkpoints"), { recursive: true });
    renameSync(cp, join(dst, "checkpoints", `${id}.json`));
  }
  const list = loadProjects();
  const p = list.find((x) => x.path === from);
  if (p?.sessionOrder) p.sessionOrder = p.sessionOrder.filter((x) => x !== id);
  saveProjects(list);
}
export function updateProject(path: string, patch: Partial<Omit<ProjectInfo, "path">>) {
  const list = loadProjects();
  const p = list.find((x) => x.path === path);
  if (!p) return;
  Object.assign(p, patch);
  if (!p.name) delete p.name;
  saveProjects(list);
}
export function removeProject(path: string) {
  saveProjects(loadProjects().filter((p) => p.path !== path), path);
}
