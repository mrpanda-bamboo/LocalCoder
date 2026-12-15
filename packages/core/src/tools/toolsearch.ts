import { ok, type Tool } from "./tool";

/**
 * ToolSearch: loads the schemas of deferred (MCP) tools on demand, like Claude Code's tool search.
 * Large MCP servers would otherwise put dozens of schemas into every request and eat the context window.
 */
export function makeToolSearchTool(getDeferred: () => Tool[], onLoad: (names: string[]) => void): Tool<{ query: string; max_results?: number }> {
  return {
    name: "ToolSearch",
    kind: "meta",
    readOnly: true,
    description:
      "Fetches full schema definitions for deferred tools (Browser, Computer and MCP tools) so they can be called. Deferred tools are listed by name in the system prompt; until loaded, " +
      'their parameters are unknown. Query forms: "select:Name1,Name2" loads exact tools; "keywords" searches names and descriptions; ' +
      '"+server keywords" requires the server name. Loaded tools are callable from the next step on.',
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: 'Query: "select:<tool_name>[,<tool_name>...]" or keywords.' },
        max_results: { type: "number", description: "Maximum number of results for keyword search (default 5)." },
      },
      required: ["query"],
    },
    label: (i) => i.query,
    async run({ query, max_results = 5 }) {
      const deferred = getDeferred();
      let found: Tool[];
      if (query.startsWith("select:")) {
        const wanted = query.slice(7).split(",").map((s) => s.trim()).filter(Boolean);
        found = deferred.filter((t) => wanted.includes(t.name));
        const missing = wanted.filter((w) => !found.some((t) => t.name === w));
        if (missing.length && !found.length) return ok(`No deferred tools named ${missing.join(", ")}. They may already be loaded, or the name is wrong.`);
      } else {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const required = words.filter((w) => w.startsWith("+")).map((w) => w.slice(1));
        const terms = words.filter((w) => !w.startsWith("+"));
        found = deferred
          .filter((t) => required.every((r) => t.name.toLowerCase().includes(r)))
          .map((t) => {
            const name = t.name.toLowerCase();
            const desc = t.description.toLowerCase();
            const score = terms.reduce((s, w) => s + (name.includes(w) ? 3 : 0) + (desc.includes(w) ? 1 : 0), 0);
            return { t, score };
          })
          .filter((x) => x.score > 0 || terms.length === 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, max_results)
          .map((x) => x.t);
      }
      if (!found.length) return ok(`No deferred tools match "${query}".`);
      onLoad(found.map((t) => t.name));
      const defs = found.map((t) => JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }));
      return ok(`Loaded ${found.length} tool(s); they are callable now.\n<functions>\n${defs.join("\n")}\n</functions>`);
    },
  };
}
