import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CLAUDE_HOME, LC_HOME, readJson, type HookMatcher, type McpServerConfig, type Settings } from "./config";

export function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  let key = "";
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      key = kv[1];
      meta[key] = kv[2].replace(/^["']|["']$/g, "");
    } else if (key && /^\s+/.test(line)) meta[key] += " " + line.trim();
  }
  return { meta, body: m[2] };
}

export interface Skill {
  name: string;
  description: string;
  dir: string;
  file: string;
  source: string;
}
export interface SlashCommandDef {
  name: string;
  description: string;
  body: string;
  argumentHint?: string;
  source: string;
}
export interface AgentDef {
  name: string;
  description: string;
  tools?: string[];
  prompt: string;
  source: string;
}
export interface Plugin {
  name: string;
  dir: string;
  description?: string;
  version?: string;
}

export interface Extensions {
  skills: Skill[];
  commands: SlashCommandDef[];
  agents: AgentDef[];
  plugins: Plugin[];
  hooks: Record<string, HookMatcher[]>;
  mcpServers: Record<string, McpServerConfig>;
}

function findFiles(root: string, fileName: string, maxDepth: number): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === ".trash" || e.name === "node_modules" || e.name === ".git") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === fileName) out.push(p);
    }
  };
  if (existsSync(root)) walk(root, 0);
  return out;
}

function loadSkillsFrom(root: string, source: string, into: Map<string, Skill>) {
  for (const file of findFiles(root, "SKILL.md", 4)) {
    try {
      const { meta } = parseFrontmatter(readFileSync(file, "utf8"));
      const name = meta.name || basename(dirname(file));
      if (!into.has(name)) into.set(name, { name, description: meta.description ?? "", dir: dirname(file), file, source });
    } catch {}
  }
}

function loadMarkdownDir(dir: string, prefix = ""): { name: string; meta: Record<string, string>; body: string }[] {
  if (!existsSync(dir)) return [];
  const out: { name: string; meta: Record<string, string>; body: string }[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...loadMarkdownDir(p, prefix + e.name + ":"));
    else if (e.name.endsWith(".md")) {
      const { meta, body } = parseFrontmatter(readFileSync(p, "utf8"));
      out.push({ name: prefix + e.name.slice(0, -3), meta, body });
    }
  }
  return out;
}

/** Expand ${CLAUDE_PLUGIN_ROOT} in plugin configs. */
function expandRoot<T>(value: T, root: string): T {
  return JSON.parse(JSON.stringify(value).replaceAll("${CLAUDE_PLUGIN_ROOT}", root.split("\\").join("/")));
}

export function discoverPlugins(settings: Settings): Plugin[] {
  const roots = [join(LC_HOME, "plugins")];
  if (settings.claudeCompat) roots.push(join(CLAUDE_HOME, "plugins", "synced"), join(CLAUDE_HOME, "plugins", "cache"));
  const out: Plugin[] = [];
  const seen = new Set<string>();
  for (const r of roots) {
    for (const manifest of findFiles(r, "plugin.json", 5)) {
      if (basename(dirname(manifest)) !== ".claude-plugin") continue;
      const dir = dirname(dirname(manifest));
      const m = readJson<any>(manifest) ?? {};
      const name = m.name ?? basename(dir).replace(/~.*$/, "");
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, dir, description: m.description, version: m.version });
    }
  }
  return out;
}

export function loadExtensions(cwd: string, settings: Settings): Extensions {
  const skills = new Map<string, Skill>();
  const commands: SlashCommandDef[] = [];
  const agents: AgentDef[] = [];
  const hooks: Record<string, HookMatcher[]> = {};
  const mcpServers: Record<string, McpServerConfig> = {};

  const lcDirs = [join(cwd, ".localcoder"), LC_HOME];
  const claudeDirs = settings.claudeCompat ? [join(cwd, ".claude"), CLAUDE_HOME] : [];
  for (const d of [...lcDirs, ...claudeDirs]) {
    loadSkillsFrom(join(d, "skills"), d.startsWith(cwd) ? "project" : d === LC_HOME ? "user" : "claude", skills);
    for (const c of loadMarkdownDir(join(d, "commands")))
      commands.push({ name: c.name, description: c.meta.description ?? c.body.split("\n")[0].slice(0, 80), body: c.body, argumentHint: c.meta["argument-hint"], source: d });
    for (const a of loadMarkdownDir(join(d, "agents")))
      agents.push({
        name: a.meta.name ?? a.name,
        description: a.meta.description ?? "",
        tools: a.meta.tools ? a.meta.tools.split(/[,\s]+/).filter(Boolean) : undefined,
        prompt: a.body,
        source: d,
      });
  }

  // MCP servers: Claude's ~/.claude.json (global + this project) and project .mcp.json
  if (settings.claudeCompat) {
    const cj = readJson<any>(join(dirname(CLAUDE_HOME), ".claude.json"));
    Object.assign(mcpServers, cj?.mcpServers ?? {});
    const proj = cj?.projects?.[cwd.split("\\").join("/")] ?? cj?.projects?.[cwd];
    Object.assign(mcpServers, proj?.mcpServers ?? {});
  }
  Object.assign(mcpServers, readJson<any>(join(cwd, ".mcp.json"))?.mcpServers ?? {});

  const plugins = discoverPlugins(settings);
  for (const p of plugins) {
    loadSkillsFrom(join(p.dir, "skills"), `plugin:${p.name}`, skills);
    // plugin skills are namespaced like "plugin:skill"
    for (const s of skills.values()) if (s.source === `plugin:${p.name}` && !s.name.includes(":")) {
      skills.delete(s.name);
      skills.set(`${p.name}:${s.name}`, { ...s, name: `${p.name}:${s.name}` });
    }
    for (const c of loadMarkdownDir(join(p.dir, "commands")))
      commands.push({ name: `${p.name}:${c.name}`, description: c.meta.description ?? "", body: c.body.replaceAll("${CLAUDE_PLUGIN_ROOT}", p.dir), argumentHint: c.meta["argument-hint"], source: `plugin:${p.name}` });
    for (const a of loadMarkdownDir(join(p.dir, "agents")))
      agents.push({ name: `${p.name}:${a.meta.name ?? a.name}`, description: a.meta.description ?? "", tools: a.meta.tools?.split(/[,\s]+/).filter(Boolean), prompt: a.body, source: `plugin:${p.name}` });
    const hj = readJson<any>(join(p.dir, "hooks", "hooks.json"));
    if (hj?.hooks) for (const [ev, list] of Object.entries(expandRoot(hj.hooks, p.dir) as Record<string, HookMatcher[]>)) hooks[ev] = [...(hooks[ev] ?? []), ...list];
    const mj = readJson<any>(join(p.dir, ".mcp.json"));
    for (const [k, v] of Object.entries(expandRoot(mj?.mcpServers ?? mj ?? {}, p.dir) as Record<string, McpServerConfig>)) mcpServers[`plugin_${p.name}_${k}`] = v;
  }
  Object.assign(mcpServers, settings.mcpServers);
  return { skills: [...skills.values()], commands, agents, plugins, hooks, mcpServers };
}

/** Memory files: user-level then project-level, walking up from cwd. */
export function loadMemoryFiles(cwd: string, settings: Settings): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  const add = (p: string) => {
    try {
      if (existsSync(p) && statSync(p).isFile() && !out.some((o) => o.path === p)) out.push({ path: p, content: readFileSync(p, "utf8") });
    } catch {}
  };
  add(join(LC_HOME, "LOCALCODER.md"));
  if (settings.claudeCompat) add(join(CLAUDE_HOME, "CLAUDE.md"));
  const chain: string[] = [];
  let d = cwd;
  while (true) {
    chain.unshift(d);
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  for (const dir of chain) {
    add(join(dir, "LOCALCODER.md"));
    add(join(dir, "LOCALCODER.local.md"));
    if (settings.claudeCompat) {
      add(join(dir, "CLAUDE.md"));
      add(join(dir, ".claude", "CLAUDE.md"));
      add(join(dir, "CLAUDE.local.md"));
    }
  }
  return out;
}
