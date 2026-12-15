import type { Settings } from "../config";
import type { OpenAICompatProvider } from "../provider";
import type { ContentPart, JSONSchema, PermissionMode, Question, TodoItem } from "../types";

export type ToolKind = "read" | "edit" | "exec" | "network" | "meta";

export interface ToolDisplay {
  /** A unified diff for edit tools. */
  diff?: { path: string; before: string; after: string };
  /** Short one-line summary shown under the tool call. */
  summary?: string;
}

export interface ToolResult {
  content: string | ContentPart[];
  isError?: boolean;
  display?: ToolDisplay;
}

export interface BackgroundShell {
  id: string;
  command: string;
  output: string;
  readOffset: number;
  exitCode: number | null;
  kill: () => void;
}

export interface ToolContext {
  cwd: string;
  signal: AbortSignal;
  settings: Settings;
  provider: OpenAICompatProvider;
  model: string;
  /** Absolute paths the model has read in this session, with the mtime at read time. */
  readFiles: Map<string, number>;
  /** Called before a file is changed so /rewind can restore it. */
  recordCheckpoint: (absPath: string) => void;
  todos: TodoItem[];
  setTodos: (t: TodoItem[]) => void;
  shells: Map<string, BackgroundShell>;
  mode: PermissionMode;
  setMode: (m: PermissionMode) => void;
  /** Ask the human structured questions; resolves with answers keyed by question text. */
  askUser: (qs: Question[]) => Promise<Record<string, string>>;
  /** Ask the human to approve a plan (ExitPlanMode). */
  approvePlan: (plan: string) => Promise<{ approved: boolean; feedback?: string }>;
  /** Run a subagent and return its final report. */
  runSubagent: (opts: { description: string; prompt: string; subagentType?: string; isolation?: "worktree" }) => Promise<string>;
  /** Depth of subagent nesting (0 = main agent). */
  depth: number;
}

export interface Tool<I = any> {
  name: string;
  description: string;
  parameters: JSONSchema;
  kind: ToolKind;
  /** Read-only tools never need permission (outside deny rules). */
  readOnly: boolean;
  /** Schema is held back behind ToolSearch until the model loads it (rarely used, large tools). */
  deferred?: boolean;
  run(input: I, ctx: ToolContext): Promise<ToolResult>;
  /** Text shown in the UI next to the tool name, e.g. a file path or command. */
  label?(input: I): string;
  /** The string permission rules match against, e.g. the command for Bash. */
  ruleContent?(input: I): string | undefined;
}

export const MAX_OUTPUT_CHARS = 30_000;

export function truncate(s: string, max = MAX_OUTPUT_CHARS): string {
  if (s.length <= max) return s;
  const head = s.slice(0, Math.floor(max * 0.7));
  const tail = s.slice(-Math.floor(max * 0.25));
  return `${head}\n\n… [${s.length - head.length - tail.length} characters truncated] …\n\n${tail}`;
}

export function ok(content: string, display?: ToolDisplay): ToolResult {
  return { content, display };
}
export function fail(content: string): ToolResult {
  return { content, isError: true };
}
