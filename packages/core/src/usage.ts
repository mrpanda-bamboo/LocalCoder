// Lifetime usage statistics: one JSON line per model request in ~/.localcoder/usage.jsonl.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, LC_HOME } from "./config";

export interface UsageEntry {
  ts: number;
  cwd: string;
  session?: string;
  prompt: number;
  completion: number;
  ms?: number;
  genMs?: number;
  tools?: number;
  profile?: string;
  subagent?: boolean;
}

const file = () => join(LC_HOME, "usage.jsonl");

export function recordUsage(e: UsageEntry) {
  try {
    ensureDir(LC_HOME);
    appendFileSync(file(), JSON.stringify(e) + "\n", "utf8");
  } catch {}
}

export function readUsage(): UsageEntry[] {
  if (!existsSync(file())) return [];
  const out: UsageEntry[] = [];
  for (const line of readFileSync(file(), "utf8").split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

const day = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface UsageStats {
  totals: { requests: number; prompt: number; completion: number; tools: number; sessions: number; projects: number; since?: number };
  today: { requests: number; prompt: number; completion: number };
  week: { requests: number; prompt: number; completion: number };
  /** completion tokens per second, averaged over requests with timing */
  speed?: number;
  days: { day: string; prompt: number; completion: number; requests: number }[];
  projects: { cwd: string; prompt: number; completion: number; requests: number; last: number }[];
  profiles: { profile: string; requests: number; completion: number }[];
  /** hour of day (0-23) -> requests */
  hours: number[];
}

export function usageStats(entries = readUsage(), now = Date.now()): UsageStats {
  const sum = (xs: UsageEntry[]) => ({ requests: xs.length, prompt: xs.reduce((s, e) => s + e.prompt, 0), completion: xs.reduce((s, e) => s + e.completion, 0) });
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const days: UsageStats["days"] = [];
  const byDay = new Map<string, UsageEntry[]>();
  for (const e of entries) {
    const k = day(e.ts);
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  for (let i = 29; i >= 0; i--) {
    const k = day(startToday.getTime() - i * 86_400_000);
    days.push({ day: k, ...sum(byDay.get(k) ?? []) });
  }
  const proj = new Map<string, UsageStats["projects"][number]>();
  const prof = new Map<string, UsageStats["profiles"][number]>();
  const hours = new Array(24).fill(0);
  let timedTokens = 0;
  let timedMs = 0;
  for (const e of entries) {
    const p = proj.get(e.cwd) ?? { cwd: e.cwd, prompt: 0, completion: 0, requests: 0, last: 0 };
    p.prompt += e.prompt;
    p.completion += e.completion;
    p.requests++;
    p.last = Math.max(p.last, e.ts);
    proj.set(e.cwd, p);
    const name = e.profile ?? "unknown";
    const q = prof.get(name) ?? { profile: name, requests: 0, completion: 0 };
    q.requests++;
    q.completion += e.completion;
    prof.set(name, q);
    hours[new Date(e.ts).getHours()]++;
    if (e.genMs && e.genMs > 200 && e.completion > 20) {
      timedTokens += e.completion;
      timedMs += e.genMs;
    }
  }
  return {
    totals: {
      ...sum(entries),
      tools: entries.reduce((s, e) => s + (e.tools ?? 0), 0),
      sessions: new Set(entries.map((e) => e.session).filter(Boolean)).size,
      projects: proj.size,
      since: entries[0]?.ts,
    },
    today: sum(entries.filter((e) => e.ts >= startToday.getTime())),
    week: sum(entries.filter((e) => e.ts >= now - 7 * 86_400_000)),
    speed: timedMs ? (timedTokens / timedMs) * 1000 : undefined,
    days,
    projects: [...proj.values()].sort((a, b) => b.prompt + b.completion - (a.prompt + a.completion)).slice(0, 10),
    profiles: [...prof.values()].sort((a, b) => b.requests - a.requests),
    hours,
  };
}
