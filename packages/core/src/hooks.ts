import type { Settings } from "./config";
import { findGitBash } from "./tools/shell";

export type HookEvent = "PreToolUse" | "PostToolUse" | "UserPromptSubmit" | "Stop" | "SubagentStop" | "SessionStart" | "SessionEnd" | "PreCompact" | "Notification";

export interface HookOutcome {
  /** Block the action (PreToolUse / UserPromptSubmit / Stop). */
  block?: boolean;
  reason?: string;
  /** Extra context to add for the model. */
  context?: string;
  /** Force a permission decision (PreToolUse). */
  decision?: "allow" | "deny" | "ask";
}

function matcherHits(matcher: string | undefined, target: string | undefined) {
  if (!matcher || matcher === "*" || !target) return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(target);
  } catch {
    return matcher === target;
  }
}

/**
 * Runs Claude-Code-compatible command hooks. The hook gets JSON on stdin; exit code 2 blocks with stderr as reason,
 * JSON on stdout may carry {decision, reason, hookSpecificOutput:{permissionDecision, additionalContext}}.
 */
export async function runHooks(settings: Settings, event: HookEvent, payload: Record<string, unknown>, matchTarget?: string): Promise<HookOutcome> {
  const groups = settings.hooks[event] ?? [];
  const outcome: HookOutcome = {};
  const contexts: string[] = [];
  for (const g of groups) {
    if (!matcherHits(g.matcher, matchTarget)) continue;
    for (const h of g.hooks) {
      if (h.type !== "command") continue;
      const bash = findGitBash();
      const argv = bash ? [bash, "-c", h.command] : ["powershell.exe", "-NoProfile", "-Command", h.command];
      const proc = Bun.spawn(argv, {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        cwd: (payload.cwd as string) ?? process.cwd(),
        env: { ...process.env, CLAUDE_PROJECT_DIR: (payload.cwd as string) ?? process.cwd(), LOCALCODER: "1" },
      });
      proc.stdin.write(JSON.stringify({ hook_event_name: event, ...payload }));
      proc.stdin.end();
      const timer = setTimeout(() => proc.kill(), (h.timeout ?? 60) * 1000);
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      clearTimeout(timer);
      if (code === 2) {
        outcome.block = true;
        outcome.reason = err.trim() || `Blocked by ${event} hook`;
        outcome.decision = "deny";
        return outcome;
      }
      const trimmed = out.trim();
      if (trimmed.startsWith("{")) {
        try {
          const j = JSON.parse(trimmed);
          const hso = j.hookSpecificOutput ?? {};
          if (j.decision === "block" || j.continue === false) {
            outcome.block = true;
            outcome.reason = j.reason ?? j.stopReason;
          }
          if (hso.permissionDecision) outcome.decision = hso.permissionDecision;
          if (hso.permissionDecisionReason) outcome.reason = hso.permissionDecisionReason;
          if (hso.additionalContext) contexts.push(hso.additionalContext);
        } catch {}
      } else if (trimmed && (event === "UserPromptSubmit" || event === "SessionStart")) contexts.push(trimmed);
    }
  }
  if (contexts.length) outcome.context = contexts.join("\n");
  return outcome;
}
