import { searchIndex } from "../codeindex";
import { fail, ok, type Tool } from "./tool";

/** Semantic search over the project (local nomic embeddings). Complements Grep: finds code by meaning, not exact text. */
export const CodebaseSearchTool: Tool<{ query: string; limit?: number }> = {
  name: "CodebaseSearch",
  kind: "read",
  readOnly: true,
  description:
    "Semantic search over this project's files: finds code and docs by meaning (\"where are permissions checked\", \"retry logic for HTTP calls\"), " +
    "even when you don't know the exact names. Returns file paths, line ranges and snippets. Use Grep for exact strings or symbols, " +
    "and this tool when you only know what the code does. The index builds on first use and updates changed files automatically.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "What you are looking for, in natural language" },
      limit: { type: "number", description: "Number of results (default 8)" },
    },
    required: ["query"],
  },
  label: (i) => i.query,
  async run(input, ctx) {
    try {
      const hits = await searchIndex(ctx.cwd, ctx.settings, input.query, Math.min(20, input.limit ?? 8), ctx.signal);
      if (!hits.length) return ok("The index is empty (no text files found).");
      const body = hits.map((h) => `${h.path}:${h.start}-${h.end} (score ${h.score.toFixed(3)})\n${h.snippet}`).join("\n\n");
      return ok(body, { summary: `${hits.length} results` });
    } catch (e: any) {
      return fail(`Codebase search failed: ${e.message}`);
    }
  },
};
