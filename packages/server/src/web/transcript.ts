// Turns stored messages + live agent events into renderable blocks.

export type Block =
  | { kind: "user"; key: string; text: string; images: string[]; command?: boolean }
  | { kind: "assistant"; key: string; text: string; reasoning?: string; streaming?: boolean; tokensPerSecond?: number }
  | { kind: "tool"; key: string; name: string; label: string; input: any; status: "running" | "done" | "error"; result?: any; sub?: string[] }
  | { kind: "note"; key: string; text: string; color?: string };

let seq = 0;
export const key = () => `b${++seq}`;

const contentText = (c: any): string => (c == null ? "" : typeof c === "string" ? c : c.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n"));
const contentImages = (c: any): string[] => (Array.isArray(c) ? c.filter((p: any) => p.type === "image_url").map((p: any) => p.image_url.url) : []);

function stripReminders(s: string) {
  return s.replace(/\n*<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}

export function labelFor(name: string, input: any): string {
  if (!input) return "";
  return input.file_path ?? input.notebook_path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.skill ?? "";
}

export function fromMessages(messages: any[]): Block[] {
  const blocks: Block[] = [];
  const toolIndex = new Map<string, Extract<Block, { kind: "tool" }>>();
  for (const m of messages) {
    if (m.role === "user") {
      if (m.turn === undefined) continue; // hidden system reminders, summaries
      blocks.push({ kind: "user", key: key(), text: stripReminders(contentText(m.content)), images: contentImages(m.content) });
    } else if (m.role === "assistant") {
      const text = contentText(m.content);
      if (text || m.reasoning) blocks.push({ kind: "assistant", key: key(), text, reasoning: m.reasoning });
      for (const tc of m.tool_calls ?? []) {
        let input: any = {};
        try {
          input = JSON.parse(tc.function.arguments);
        } catch {}
        const b: Extract<Block, { kind: "tool" }> = { kind: "tool", key: tc.id, name: tc.function.name, label: labelFor(tc.function.name, input), input, status: "done" };
        toolIndex.set(tc.id, b);
        blocks.push(b);
      }
    } else if (m.role === "tool") {
      const b = toolIndex.get(m.tool_call_id);
      if (b) {
        const text = contentText(m.content);
        b.status = text.startsWith("<tool_use_error>") ? "error" : "done";
        b.result = { content: text.replace(/<\/?tool_use_error>/g, "") };
      }
    }
  }
  return blocks;
}

/** Apply one live agent event to the block list (returns a new array). */
export function applyEvent(blocks: Block[], e: any): Block[] {
  const last = blocks[blocks.length - 1];
  switch (e.type) {
    case "text":
      if (last?.kind === "assistant" && last.streaming) return [...blocks.slice(0, -1), { ...last, text: last.text + e.text }];
      return [...blocks, { kind: "assistant", key: key(), text: e.text, streaming: true }];
    case "reasoning":
      if (last?.kind === "assistant" && last.streaming) return [...blocks.slice(0, -1), { ...last, reasoning: (last.reasoning ?? "") + e.text }];
      return [...blocks, { kind: "assistant", key: key(), text: "", reasoning: e.text, streaming: true }];
    case "usage": {
      // the exact writing speed of the answer just finished, shown under it
      if (!e.tokensPerSecond) return blocks;
      const i = blocks.map((b) => b.kind).lastIndexOf("assistant");
      if (i < 0) return blocks;
      const copy = blocks.slice();
      copy[i] = { ...(copy[i] as any), tokensPerSecond: e.tokensPerSecond };
      return copy;
    }
    case "text-replace": {
      // the answer was corrected after streaming (a word in a foreign script fixed)
      const i = blocks.map((b) => b.kind).lastIndexOf("assistant");
      if (i < 0) return blocks;
      const copy = blocks.slice();
      copy[i] = { ...(copy[i] as any), text: e.text };
      return copy;
    }
    case "assistant-message":
    case "turn-end":
      return blocks.map((b) => (b.kind === "assistant" && b.streaming ? { ...b, streaming: false } : b)).filter((b) => !(b.kind === "assistant" && !b.text && !b.reasoning));
    case "tool-start":
      return [...blocks.map((b) => (b.kind === "assistant" && b.streaming ? { ...b, streaming: false } : b)), { kind: "tool", key: e.id, name: e.name, label: e.label, input: e.input, status: "running" }];
    case "tool-end":
      return blocks.map((b) => (b.kind === "tool" && b.key === e.id ? { ...b, status: e.result.isError ? "error" : "done", result: e.result } : b));
    case "subagent": {
      const ev = e.event;
      if (ev.type !== "tool-start") return blocks;
      const idx = [...blocks].reverse().findIndex((b) => b.kind === "tool" && b.name === "Task" && b.status === "running");
      if (idx < 0) return blocks;
      const i = blocks.length - 1 - idx;
      const b = blocks[i] as Extract<Block, { kind: "tool" }>;
      const copy = [...blocks];
      copy[i] = { ...b, sub: [...(b.sub ?? []), `${ev.name}(${String(ev.label).slice(0, 80)})`].slice(-4) };
      return copy;
    }
    case "error":
      return [...blocks, { kind: "note", key: key(), text: `Error: ${e.error}`, color: "error" }];
    case "compact":
      return [...blocks, { kind: "note", key: key(), text: `Conversation compacted (${Math.round(e.before / 1000)}K → ${Math.round(e.after / 1000)}K tokens)` }];
    default:
      return blocks;
  }
}

export function resultText(r: any): string {
  if (!r) return "";
  return typeof r.content === "string" ? r.content : contentText(r.content);
}
