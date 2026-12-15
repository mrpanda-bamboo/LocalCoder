import type { ChatMessage, ContentPart, JSONSchema, ToolCall, Usage } from "./types";

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: JSONSchema };
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Disable the model's thinking mode for cheap helper calls. */
  noThink?: boolean;
}

export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call_delta"; index: number; name?: string }
  | { type: "usage"; usage: Usage };

export interface CompletionResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  finishReason?: string;
}

/** Strip the local-only fields before sending messages to the server. */
function wireMessages(messages: ChatMessage[]) {
  return messages.map((m) => {
    const o: any = { role: m.role, content: m.content ?? "" };
    if (m.tool_calls?.length) o.tool_calls = m.tool_calls;
    if (m.tool_call_id) o.tool_call_id = m.tool_call_id;
    if (m.name && m.role === "tool") o.name = m.name;
    return o;
  });
}

/**
 * Splits streamed content into visible text and <think> reasoning, for servers
 * that do not separate reasoning_content themselves.
 */
class ThinkSplitter {
  private buf = "";
  private inThink = false;
  push(chunk: string, emit: (kind: "text" | "reasoning", s: string) => void) {
    this.buf += chunk;
    while (this.buf.length) {
      const tag = this.inThink ? "</think>" : "<think>";
      const i = this.buf.indexOf(tag);
      if (i >= 0) {
        if (i > 0) emit(this.inThink ? "reasoning" : "text", this.buf.slice(0, i));
        this.buf = this.buf.slice(i + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      // keep a possible partial tag at the end
      let keep = 0;
      for (let k = Math.min(tag.length - 1, this.buf.length); k > 0; k--) {
        if (tag.startsWith(this.buf.slice(-k))) {
          keep = k;
          break;
        }
      }
      const out = this.buf.slice(0, this.buf.length - keep);
      if (out) emit(this.inThink ? "reasoning" : "text", out);
      this.buf = this.buf.slice(this.buf.length - keep);
      break;
    }
  }
  flush(emit: (kind: "text" | "reasoning", s: string) => void) {
    if (this.buf) emit(this.inThink ? "reasoning" : "text", this.buf);
    this.buf = "";
  }
}

/** When the model was last used and how many requests are running: the engine unloads it after a quiet spell. */
export const modelActivity = { inFlight: 0, last: Date.now() };

export class OpenAICompatProvider {
  constructor(
    public baseUrl: string,
    private apiKey = "lm-studio",
  ) {}

  async listModels(): Promise<string[]> {
    const r = await fetch(`${this.baseUrl}/models`, { headers: this.headers() });
    if (!r.ok) throw new Error(`models: HTTP ${r.status}`);
    const j: any = await r.json();
    return (j.data ?? []).map((m: any) => m.id);
  }

  private headers() {
    return { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` };
  }

  async complete(req: CompletionRequest, onEvent?: (e: StreamEvent) => void): Promise<CompletionResult> {
    modelActivity.inFlight++;
    try {
      return await this.completeNow(req, onEvent);
    } finally {
      modelActivity.inFlight--;
      modelActivity.last = Date.now();
    }
  }

  private async completeNow(req: CompletionRequest, onEvent?: (e: StreamEvent) => void): Promise<CompletionResult> {
    const body: any = {
      model: req.model,
      messages: wireMessages(req.messages),
      stream: true,
      stream_options: { include_usage: true },
      temperature: req.temperature,
      top_p: req.topP,
      top_k: req.topK,
      max_tokens: req.maxTokens,
    };
    if (req.tools?.length) {
      body.tools = req.tools;
      body.tool_choice = "auto";
    }
    // LM Studio maps reasoning_effort "none" onto Qwen's no-thinking template switch
    if (req.noThink) {
      body.reasoning_effort = "none";
      body.chat_template_kwargs = { enable_thinking: false };
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: req.signal,
    });
    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Model server error ${res.status}: ${txt.slice(0, 500)}`);
    }

    const result: CompletionResult = { content: "", reasoning: "", toolCalls: [] };
    const calls: { id: string; name: string; args: string }[] = [];
    const splitter = new ThinkSplitter();
    const emitSplit = (kind: "text" | "reasoning", s: string) => {
      if (kind === "text") result.content += s;
      else result.reasoning += s;
      onEvent?.({ type: kind, text: s });
    };

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buffer = "";
    outer: while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") break outer;
        let j: any;
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j.error) throw new Error(`Model server error: ${j.error.message ?? JSON.stringify(j.error)}`);
        if (j.usage) {
          result.usage = j.usage;
          onEvent?.({ type: "usage", usage: j.usage });
        }
        const choice = j.choices?.[0];
        if (!choice) continue;
        const d = choice.delta ?? {};
        const rc = d.reasoning_content ?? d.reasoning;
        if (rc) {
          result.reasoning += rc;
          onEvent?.({ type: "reasoning", text: rc });
        }
        if (d.content) splitter.push(d.content, emitSplit);
        for (const tc of d.tool_calls ?? []) {
          const idx = tc.index ?? calls.length;
          calls[idx] ??= { id: tc.id ?? `call_${idx}_${Date.now().toString(36)}`, name: "", args: "" };
          if (tc.id) calls[idx].id = tc.id;
          if (tc.function?.name) calls[idx].name += tc.function.name;
          if (tc.function?.arguments) calls[idx].args += tc.function.arguments;
          onEvent?.({ type: "tool_call_delta", index: idx, name: calls[idx].name || undefined });
        }
        if (choice.finish_reason) result.finishReason = choice.finish_reason;
      }
    }
    splitter.flush(emitSplit);

    result.toolCalls = calls
      .filter(Boolean)
      .map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } }));

    // Some models print tool calls as text instead of using the API: recover them.
    if (!result.toolCalls.length && req.tools?.length) {
      const recovered = recoverTextToolCalls(result.content);
      if (recovered.calls.length) {
        result.toolCalls = recovered.calls;
        result.content = recovered.rest;
      }
    }
    result.content = result.content.trim();
    return result;
  }
}

/** Parse <tool_call>{"name":..,"arguments":{..}}</tool_call> blocks (Qwen/Hermes format) out of plain text. */
export function recoverTextToolCalls(text: string): { calls: ToolCall[]; rest: string } {
  const calls: ToolCall[] = [];
  const rest = text.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g, (_m, inner) => {
    try {
      const j = JSON.parse(inner);
      calls.push({
        id: `call_${calls.length}_${Date.now().toString(36)}`,
        type: "function",
        function: { name: j.name, arguments: JSON.stringify(j.arguments ?? j.parameters ?? {}) },
      });
      return "";
    } catch {
      return _m;
    }
  });
  return { calls, rest: rest.trim() };
}

export function textOf(content: string | ContentPart[] | null): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
}

/** Rough token estimate (≈3.5 chars per token, images count 800). */
export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  let extra = 0;
  for (const m of messages) {
    if (typeof m.content === "string") chars += m.content.length;
    else if (m.content) for (const p of m.content) p.type === "text" ? (chars += p.text.length) : (extra += 800);
    for (const tc of m.tool_calls ?? []) chars += tc.function.arguments.length + tc.function.name.length;
    extra += 6;
  }
  return Math.ceil(chars / 3.5) + extra;
}
