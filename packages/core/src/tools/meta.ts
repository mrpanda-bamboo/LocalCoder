import type { Question, TodoItem } from "../types";
import { fail, ok, type Tool } from "./tool";

export const TodoWriteTool: Tool<{ todos: TodoItem[] }> = {
  name: "TodoWrite",
  kind: "meta",
  readOnly: true,
  description:
    "Create and update the task list for the current work. Use it for tasks with 3+ steps or when the user gives several tasks. " +
    "Send the whole list each time. Keep exactly one item in_progress while working; mark items completed as soon as they are done. " +
    "content is imperative (\"Run tests\"), activeForm is present continuous (\"Running tests\").",
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            content: { type: "string" },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] },
            activeForm: { type: "string" },
          },
          required: ["content", "status", "activeForm"],
        },
      },
    },
    required: ["todos"],
  },
  label: (i) => `${i.todos?.length ?? 0} items`,
  async run(input, ctx) {
    if (!Array.isArray(input.todos)) return fail("todos must be an array");
    ctx.setTodos(input.todos);
    const done = input.todos.filter((t) => t.status === "completed").length;
    return ok("Todos have been updated. Keep working on the current task, and keep the list up to date.", {
      summary: `${done}/${input.todos.length} done`,
    });
  },
};

export const AskUserQuestionTool: Tool<{ questions: Question[] }> = {
  name: "AskUserQuestion",
  kind: "meta",
  readOnly: true,
  description:
    "Ask the user 1-4 multiple-choice questions when you are blocked on a decision that is genuinely theirs. " +
    "Each question has a short header (max 12 chars) and 2-4 options with label and description. The user can always answer with free text. " +
    "Put a recommended option first and add \"(Recommended)\" to its label.",
  parameters: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            question: { type: "string" },
            header: { type: "string" },
            multiSelect: { type: "boolean" },
            options: {
              type: "array",
              items: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label", "description"] },
            },
          },
          required: ["question", "header", "options", "multiSelect"],
        },
      },
    },
    required: ["questions"],
  },
  label: (i) => i.questions?.map((q) => q.header).join(", ") ?? "",
  async run(input, ctx) {
    if (!input.questions?.length) return fail("No questions given");
    const answers = await ctx.askUser(input.questions);
    const lines = Object.entries(answers).map(([q, a]) => `"${q}"="${a}"`);
    return ok(`User has answered your questions: ${lines.join(", ")}. Continue with these answers in mind.`);
  },
};

export const ExitPlanModeTool: Tool<{ plan: string }> = {
  name: "ExitPlanMode",
  kind: "meta",
  readOnly: true,
  description:
    "Use in plan mode when you have finished researching and have a concrete implementation plan. Presents the plan (markdown) to the user for approval. " +
    "Only for tasks that require writing code, not for research questions.",
  parameters: { type: "object", properties: { plan: { type: "string", description: "The plan in markdown" } }, required: ["plan"] },
  label: () => "Plan ready",
  async run(input, ctx) {
    if (ctx.mode !== "plan") return fail("Not in plan mode.");
    const r = await ctx.approvePlan(input.plan);
    if (r.approved) {
      ctx.setMode("default");
      return ok("User has approved your plan. You can now start coding. Start by updating your todo list if applicable.");
    }
    return ok(`User rejected the plan and stays in plan mode.${r.feedback ? ` Feedback: ${r.feedback}` : ""} Revise the plan.`);
  },
};

export const TaskTool: Tool<{ description: string; prompt: string; subagent_type?: string; isolation?: "worktree" }> = {
  name: "Task",
  kind: "meta",
  readOnly: true,
  description:
    "Launch a subagent with a fresh context to handle a self-contained task (broad codebase searches, research, multi-step investigations) " +
    "and return a concise report. The subagent cannot see this conversation: give it a complete, self-contained prompt and say what to report back. " +
    "Available subagent_type values: general-purpose (default, all tools), Explore (read-only search), Plan (read-only, designs an implementation plan). " +
    "Launch several in one message to run them in parallel. " +
    "isolation: \"worktree\" runs the subagent in its own git worktree (a separate checkout on a new branch), so parallel subagents that edit files never collide; " +
    "a worktree with changes is kept and its path and branch are returned.",
  parameters: {
    type: "object",
    properties: {
      description: { type: "string", description: "Short 3-5 word description" },
      prompt: { type: "string", description: "The full task for the subagent" },
      subagent_type: { type: "string", description: "general-purpose, Explore, Plan, or a custom agent name" },
      isolation: { type: "string", enum: ["worktree"], description: "Run the subagent in an isolated git worktree" },
    },
    required: ["description", "prompt"],
  },
  label: (i) => `${i.subagent_type ?? "general-purpose"}: ${i.description}`,
  async run(input, ctx) {
    if (ctx.depth >= 2) return fail("Subagents cannot nest more than two levels deep.");
    const report = await ctx.runSubagent({ description: input.description, prompt: input.prompt, subagentType: input.subagent_type, isolation: input.isolation });
    return ok(report, { summary: "Subagent finished" });
  },
};
