import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectDataDir } from "./config";
import { textOf } from "./provider";
import type { ChatMessage } from "./types";

export type SessionEntry =
  | { type: "message"; message: ChatMessage; ts: number }
  | { type: "reset"; messages: ChatMessage[]; ts: number; reason: string }
  | { type: "meta"; title?: string; ts: number };

export interface SessionInfo {
  id: string;
  file: string;
  title: string;
  updated: number;
  /** When the chat was started: the sidebar keeps chats in this order, so they don't jump around when used. */
  created: number;
  messages: number;
}

export function newSessionId() {
  return crypto.randomUUID();
}

/** Append-only JSONL transcript per session, stored under ~/.localcoder/projects/<project>/. */
export class SessionStore {
  readonly file: string;
  title?: string;
  constructor(
    readonly cwd: string,
    readonly id: string = newSessionId(),
  ) {
    this.file = join(projectDataDir(cwd), `${id}.jsonl`);
  }

  private write(e: SessionEntry) {
    appendFileSync(this.file, JSON.stringify(e) + "\n", "utf8");
  }
  appendMessage(message: ChatMessage) {
    this.write({ type: "message", message, ts: Date.now() });
  }
  reset(messages: ChatMessage[], reason: string) {
    this.write({ type: "reset", messages, ts: Date.now(), reason });
  }
  setTitle(title: string) {
    this.title = title;
    this.write({ type: "meta", title, ts: Date.now() });
  }

  load(): ChatMessage[] {
    if (!existsSync(this.file)) return [];
    let msgs: ChatMessage[] = [];
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as SessionEntry;
        if (e.type === "message") msgs.push(e.message);
        else if (e.type === "reset") msgs = [...e.messages];
        else if (e.type === "meta" && e.title) this.title = e.title;
      } catch {}
    }
    return msgs;
  }

  static list(cwd: string): SessionInfo[] {
    const dir = projectDataDir(cwd);
    const out: SessionInfo[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const file = join(dir, f);
      const s = new SessionStore(cwd, f.slice(0, -6));
      const msgs = s.load();
      const firstUser = msgs.find((m) => m.role === "user" && !textOf(m.content).startsWith("<"));
      const st = statSync(file);
      out.push({
        id: s.id,
        file,
        title: s.title ?? textOf(firstUser?.content ?? "").slice(0, 80) ?? "(empty)",
        updated: st.mtimeMs,
        created: st.birthtimeMs || st.ctimeMs,
        messages: msgs.length,
      });
    }
    return out.filter((s) => s.messages > 0).sort((a, b) => b.updated - a.updated);
  }

  static latest(cwd: string): SessionInfo | undefined {
    return SessionStore.list(cwd)[0];
  }
}

/**
 * File checkpoints for /rewind: before a file is first changed in a turn, its previous content is kept.
 */
export class Checkpoints {
  /** turn index -> (path -> content before the turn, or null if the file did not exist) */
  private turns = new Map<number, Map<string, string | null>>();
  private file: string;
  currentTurn = 0;

  constructor(cwd: string, sessionId: string) {
    this.file = join(projectDataDir(cwd), "checkpoints", `${sessionId}.json`);
    try {
      if (existsSync(this.file)) {
        const j = JSON.parse(readFileSync(this.file, "utf8"));
        for (const [t, files] of Object.entries(j)) this.turns.set(Number(t), new Map(Object.entries(files as any)));
      }
    } catch {}
  }

  record(path: string) {
    let m = this.turns.get(this.currentTurn);
    if (!m) this.turns.set(this.currentTurn, (m = new Map()));
    if (m.has(path)) return;
    m.set(path, existsSync(path) ? readFileSync(path, "utf8") : null);
    this.persist();
  }

  private persist() {
    const o: any = {};
    for (const [t, m] of this.turns) o[t] = Object.fromEntries(m);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(o), "utf8");
  }

  changedFiles(fromTurn: number): string[] {
    const s = new Set<string>();
    for (const [t, m] of this.turns) if (t >= fromTurn) for (const p of m.keys()) s.add(p);
    return [...s];
  }

  /** Restore every file changed in turns >= fromTurn to its state before that turn. Returns restored paths. */
  restore(fromTurn: number): string[] {
    const original = new Map<string, string | null>();
    for (const t of [...this.turns.keys()].sort((a, b) => a - b)) {
      if (t < fromTurn) continue;
      for (const [p, c] of this.turns.get(t)!) if (!original.has(p)) original.set(p, c);
    }
    for (const [p, c] of original) {
      try {
        if (c === null) existsSync(p) && unlinkSync(p);
        else {
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, c, "utf8");
        }
      } catch {}
    }
    for (const t of [...this.turns.keys()]) if (t >= fromTurn) this.turns.delete(t);
    this.persist();
    return [...original.keys()];
  }
}
