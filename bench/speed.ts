// Generation speed of the running model server, the way LocalCoder uses it (streamed chat completions).
//   bun bench/speed.ts                                   LocalCoder's engine (Seppia on :8003, else LM Studio on :1234)
//   bun bench/speed.ts --url http://127.0.0.1:1234/v1    any OpenAI-compatible server
//   bun bench/speed.ts --runs 3 --label "Seppia DFlash2" --json bench/results/speed.json
// Speed = completion tokens / time after the first token (prompt reading is reported separately).
import { writeFileSync } from "node:fs";

const arg = (name: string, def?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const up = async (url: string) => fetch(`${url}/models`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
const url = arg("url") ?? ((await up("http://127.0.0.1:8003/v1")) ? "http://127.0.0.1:8003/v1" : "http://127.0.0.1:1234/v1");
if (!(await up(url))) throw new Error(`No model server at ${url}. Start LocalCoder once (or LM Studio / Seppia) and try again.`);
const runs = Number(arg("runs", "3"));
const model = arg("model", "localcoder")!;

// a long, varied prompt so prompt caching cannot shortcut it (about 45K tokens)
const filler = (seed: number) =>
  Array.from({ length: 1450 }, (_, i) => `Line ${i}: function f${i}(x) returns x * ${(i * 37 + seed) % 1000} and logs sensor ${(i + seed) % 97}.`).join("\n");

const cases = [
  { id: "short-text", label: "Short answer (prose)", prompt: () => "Explain in about 400 words how a combustion engine works.", max: 600 },
  { id: "code", label: "Code generation", prompt: () => "Write a complete Python LRU cache class with unit tests. Code only.", max: 1200 },
  { id: "long-context", label: "Answer after a ~45K-token prompt", prompt: (r: number) => filler(r * 101 + Date.now() % 997) + "\n\nSummarize in 300 words what this code does.", max: 500 },
];

async function once(prompt: string, max: number) {
  const t0 = performance.now();
  let first = 0, usage: any, chunks = 0;
  const res = await fetch(`${url}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true, stream_options: { include_usage: true }, max_tokens: max, temperature: 0.6, top_p: 0.95, top_k: 20, messages: [{ role: "user", content: prompt }], chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "none" }),
  });
  if (!res.ok || !res.body) throw new Error(`Server error ${res.status}: ${await res.text()}`);
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
      const j = JSON.parse(line.slice(5));
      if (j.usage) usage = j.usage;
      const d = j.choices?.[0]?.delta;
      if (d?.content || d?.reasoning_content) {
        if (!first) first = performance.now();
        chunks++;
      }
    }
  }
  const end = performance.now();
  const tokens = usage?.completion_tokens ?? chunks;
  return { promptTokens: usage?.prompt_tokens ?? 0, tokens, firstTokenS: (first - t0) / 1000, tokPerSec: tokens / ((end - first) / 1000) };
}

const gpu = Bun.spawnSync(["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader"], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim();
console.log(`Server ${url}  ·  GPU ${gpu || "unknown"}  ·  ${runs} runs each\n`);
await once("Say hi.", 8); // warm-up
const results: any[] = [];
for (const c of cases) {
  const rs = [];
  for (let r = 0; r < runs; r++) rs.push(await once(c.prompt(r), c.max));
  const med = (k: "tokPerSec" | "firstTokenS") => rs.map((x) => x[k]).sort((a, b) => a - b)[Math.floor(rs.length / 2)];
  const row = { id: c.id, label: c.label, promptTokens: rs[0].promptTokens, tokPerSec: Math.round(med("tokPerSec")), firstTokenS: +med("firstTokenS").toFixed(2), runs: rs.map((x) => Math.round(x.tokPerSec)) };
  results.push(row);
  console.log(`${c.label.padEnd(34)} ${String(row.tokPerSec).padStart(5)} tok/s   first token ${row.firstTokenS}s   (runs: ${row.runs.join(", ")}; prompt ${row.promptTokens} tokens)`);
}
const out = arg("json");
if (out) writeFileSync(out, JSON.stringify({ label: arg("label", url), url, gpu, date: new Date().toISOString(), results }, null, 2));
