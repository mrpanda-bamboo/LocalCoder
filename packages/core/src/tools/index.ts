import { readFileSync } from "node:fs";
import type { Extensions } from "../extensions";
import { parseFrontmatter } from "../extensions";
import { EditTool, NotebookEditTool, ReadTool, WriteTool } from "./files";
import { AskUserQuestionTool, ExitPlanModeTool, TaskTool, TodoWriteTool } from "./meta";
import { GlobTool, GrepTool } from "./search";
import { BashOutputTool, BashTool, KillShellTool, PowerShellTool } from "./shell";
import { fail, ok, type Tool } from "./tool";
import { WebFetchTool, WebSearchTool } from "./web";
import { BrowserTool } from "./browser";
import { CodebaseSearchTool } from "./codesearch";
import { ComputerTool } from "./computer";

export * from "./tool";
export { findGitBash } from "./shell";
export { absPath, displayPath } from "./files";
export { walkFiles } from "./search";
export { htmlToMarkdown, fetchAsText } from "./web";

export function makeSkillTool(ext: Extensions): Tool<{ skill: string; args?: string }> {
  return {
    name: "Skill",
    kind: "meta",
    readOnly: true,
    description:
      "Load a skill: packaged instructions for a specific kind of task. Call it with the exact skill name from the Skills list in the system prompt, " +
      "before starting the task the skill covers, then follow its instructions.",
    parameters: {
      type: "object",
      properties: { skill: { type: "string", description: "Exact skill name" }, args: { type: "string", description: "Optional arguments" } },
      required: ["skill"],
    },
    label: (i) => i.skill,
    async run(input) {
      const s = ext.skills.find((x) => x.name === input.skill) ?? ext.skills.find((x) => x.name.endsWith(":" + input.skill));
      if (!s) return fail(`Unknown skill "${input.skill}". Available: ${ext.skills.map((x) => x.name).join(", ")}`);
      const { body } = parseFrontmatter(readFileSync(s.file, "utf8"));
      return ok(`Base directory for this skill: ${s.dir}\n\n${body.trim()}${input.args ? `\n\nARGUMENTS: ${input.args}` : ""}`, { summary: `Loaded ${s.name}` });
    },
  };
}

export const BUILTIN_TOOLS: Tool[] = [
  TaskTool,
  BashTool,
  ...(process.platform === "win32" ? [PowerShellTool] : []),
  BashOutputTool,
  KillShellTool,
  GlobTool,
  GrepTool,
  CodebaseSearchTool,
  ReadTool,
  EditTool,
  WriteTool,
  NotebookEditTool,
  WebFetchTool,
  WebSearchTool,
  TodoWriteTool,
  AskUserQuestionTool,
  ExitPlanModeTool,
  BrowserTool,
  ...(process.platform === "win32" ? [ComputerTool] : []),
];

export const READ_ONLY_TOOL_NAMES = ["Glob", "Grep", "CodebaseSearch", "Read", "WebFetch", "WebSearch", "BashOutput", "Bash", "PowerShell", "TodoWrite"];

export { ReadTool, WriteTool, EditTool, GlobTool, GrepTool, BashTool, PowerShellTool, WebFetchTool, WebSearchTool, TodoWriteTool, TaskTool };
