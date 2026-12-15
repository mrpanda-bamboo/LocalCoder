import { isAbsolute, relative, resolve } from "node:path";
import type { Settings } from "./config";
import type { Tool } from "./tools/tool";
import type { PermissionMode } from "./types";

export type Decision = { behavior: "allow" } | { behavior: "deny"; reason: string } | { behavior: "ask"; reason?: string };

export interface ParsedRule {
  tool: string;
  content?: string;
}

/** Parse Claude-style rules: "Bash", "Bash(git status:*)", "Edit(src/**)", "WebFetch(domain:x.com)", "mcp__server", "mcp__server__tool". */
export function parseRule(rule: string): ParsedRule {
  const m = rule.match(/^([^()]+)(?:\((.*)\))?$/);
  if (!m) return { tool: rule };
  return { tool: m[1].trim(), content: m[2]?.trim() };
}

function toolMatches(ruleTool: string, toolName: string) {
  if (ruleTool === toolName) return true;
  if (ruleTool.endsWith("__*")) return toolName.startsWith(ruleTool.slice(0, -1));
  // "mcp__server" matches every tool of that server
  if (ruleTool.startsWith("mcp__") && ruleTool.split("__").length === 2) return toolName.startsWith(ruleTool + "__");
  // Claude's tool aliases
  if (ruleTool === "Edit" && ["Write", "NotebookEdit", "MultiEdit"].includes(toolName)) return true;
  if (ruleTool === "Bash" && toolName === "PowerShell") return true;
  return false;
}

function contentMatches(rule: ParsedRule, toolName: string, content: string | undefined, cwd: string) {
  if (rule.content === undefined || rule.content === "" || rule.content === "*") return true;
  if (content === undefined) return false;
  const pat = rule.content;
  if (toolName === "Bash" || toolName === "PowerShell") {
    // "npm run test:*" = prefix match; otherwise exact or glob
    if (pat.endsWith(":*")) {
      const prefix = pat.slice(0, -2);
      // compound commands must match every part
      return splitCompound(content).every((c) => c === prefix || c.startsWith(prefix + " "));
    }
    if (pat.includes("*")) return new Bun.Glob(pat).match(content);
    return content.trim() === pat;
  }
  if (pat.startsWith("domain:")) return content === pat || content.endsWith("." + pat.slice(7)) || content === `domain:${pat.slice(7)}`;
  // path rules
  const abs = isAbsolute(content) ? content : resolve(cwd, content);
  const rel = relative(cwd, abs).split("\\").join("/");
  let p = pat.replace(/^\.\//, "");
  if (p.startsWith("//")) return new Bun.Glob(p.slice(1)).match(abs.split("\\").join("/"));
  if (p.startsWith("~/")) p = resolve(process.env.USERPROFILE ?? process.env.HOME ?? "~", p.slice(2)).split("\\").join("/");
  if (isAbsolute(p)) return new Bun.Glob(p.split("\\").join("/")).match(abs.split("\\").join("/"));
  return new Bun.Glob(p).match(rel) || new Bun.Glob("**/" + p).match(rel);
}

export function splitCompound(cmd: string): string[] {
  return cmd
    .split(/\s*(?:&&|\|\||;|\|)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function ruleHit(rules: string[], toolName: string, content: string | undefined, cwd: string) {
  return rules.find((r) => {
    const pr = parseRule(r);
    return toolMatches(pr.tool, toolName) && contentMatches(pr, toolName, content, cwd);
  });
}

function insideProject(p: string | undefined, cwd: string) {
  if (!p) return false;
  const abs = isAbsolute(p) ? p : resolve(cwd, p);
  const rel = relative(cwd, abs);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/** Commands considered harmless enough to run without asking (read-only inspection). */
const SAFE_COMMANDS = /^(ls|dir|pwd|echo|cat|head|tail|wc|which|where|whoami|date|git (status|diff|log|show|branch|remote -v|rev-parse)|node -v|bun -v|npm -v|python --version|Get-ChildItem|Get-Location|Get-Content|Test-Path)\b/;

export function decide(tool: Tool, input: any, mode: PermissionMode, settings: Settings, cwd: string): Decision {
  const content = tool.ruleContent?.(input);
  const deny = ruleHit(settings.permissions.deny, tool.name, content, cwd);
  if (deny) return { behavior: "deny", reason: `Denied by rule ${deny}` };
  const ask = ruleHit(settings.permissions.ask, tool.name, content, cwd);
  if (mode === "bypassPermissions") return { behavior: "allow" };
  if (ask) return { behavior: "ask", reason: `Rule ${ask} requires confirmation` };

  if (mode === "plan" && !tool.readOnly) {
    return { behavior: "deny", reason: "Plan mode is active: do not modify files or run commands that change state. Research with read-only tools, then call ExitPlanMode with your plan." };
  }
  if (ruleHit(settings.permissions.allow, tool.name, content, cwd)) return { behavior: "allow" };
  if (tool.readOnly) return { behavior: "allow" };
  if (tool.kind === "exec" && content && splitCompound(content).every((c) => SAFE_COMMANDS.test(c))) return { behavior: "allow" };
  if (mode === "acceptEdits" && tool.kind === "edit" && insideProject(content, cwd)) return { behavior: "allow" };
  return { behavior: "ask" };
}

/** The rule to add when the user picks "Yes, and don't ask again". */
export function suggestRule(tool: Tool, input: any): string {
  const content = tool.ruleContent?.(input);
  if ((tool.name === "Bash" || tool.name === "PowerShell") && content) {
    const first = splitCompound(content)[0] ?? content;
    const words = first.split(/\s+/);
    const prefix = words.slice(0, words[0] === "git" || words[0] === "npm" || words[0] === "bun" ? 2 : 1).join(" ");
    return `${tool.name}(${prefix}:*)`;
  }
  if (tool.name === "WebFetch" && content) return `WebFetch(${content})`;
  if (tool.kind === "edit") return "Edit";
  return tool.name;
}
