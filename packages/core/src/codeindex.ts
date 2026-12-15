// Semantic codebase index: chunks project files, embeds them with the local nomic model and searches by meaning.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { projectDataDir, type Settings } from "./config";
import { EngineManager } from "./engine";
import { walkFiles } from "./tools/search";

const TEXT_EXT = new Set(
  (
    ".ts .tsx .js .jsx .mjs .cjs .py .rs .go .java .kt .kts .swift .c .h .cc .cpp .hpp .cs .fs .rb .php .lua .dart .scala .r .jl .zig .nim .ex .exs .erl .clj " +
    ".vue .svelte .astro .html .css .scss .less .sql .graphql .proto .sh .bash .ps1 .psm1 .bat .cmd .md .mdx .txt .rst .json .jsonc .yaml .yml .toml .ini .xml .gradle .cmake .dockerfile .tf"
  ).split(" "),
);
const CHUNK_LINES = 30;
const STEP = 24;
const INDEX_VERSION = 2;
const MAX_FILE_BYTES = 300_000;
const BATCH = 48;

interface Chunk {
  start: number;
  end: number;
  vec: string; // base64 Float32Array, normalized
}
interface FileEntry {
  mtime: number;
  size: number;
  chunks: Chunk[];
}
interface IndexData {
  version?: number;
  model: string;
  files: Record<string, FileEntry>;
  builtAt: string;
}

export interface SearchResult {
  path: string;
  start: number;
  end: number;
  score: number;
  snippet: string;
}

const STOP = new Set("the and for with that this from where what which how are was were does into code file files function functions".split(" "));
const indexFile = (cwd: string) => join(projectDataDir(cwd), "codeindex.json");
const building = new Map<string, Promise<IndexStats>>();

export interface IndexStats {
  files: number;
  chunks: number;
  embedded: number;
  removed: number;
  seconds: number;
}

function encode(v: number[]): string {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  const f = Float32Array.from(v, (x) => x / norm);
  return Buffer.from(f.buffer).toString("base64");
}
function decode(s: string): Float32Array {
  const b = Buffer.from(s, "base64");
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

async function embed(settings: Settings, texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const r = await fetch(`${settings.baseUrl.replace(/\/$/, "")}/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}) },
    body: JSON.stringify({ model: settings.embeddingModel, input: texts }),
    signal,
  });
  if (!r.ok) throw new Error(`Embedding request failed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return j.data.sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding);
}

function load(cwd: string, model: string): IndexData {
  try {
    const d = JSON.parse(readFileSync(indexFile(cwd), "utf8")) as IndexData;
    if (d.model === model && d.version === INDEX_VERSION) return d;
  } catch {}
  return { version: INDEX_VERSION, model, files: {}, builtAt: "" };
}

function chunkLines(lines: string[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let s = 0; s < lines.length; s += STEP) {
    out.push({ start: s + 1, end: Math.min(lines.length, s + CHUNK_LINES) });
    if (s + CHUNK_LINES >= lines.length) break;
  }
  return out;
}

function indexable(abs: string, size: number) {
  const ext = extname(abs).toLowerCase();
  const base = abs.split(/[\\/]/).pop()!.toLowerCase();
  if (!(TEXT_EXT.has(ext) || ["dockerfile", "makefile", "readme"].includes(base))) return false;
  if (size > MAX_FILE_BYTES || size === 0) return false;
  if (/\.(min|bundle)\.(js|css)$/.test(base) || /lock\.(json|yaml)$|\.lock$/.test(base)) return false;
  return true;
}

/** Build or refresh the index; only new and changed files are embedded. */
export function updateIndex(cwd: string, settings: Settings, onProgress?: (msg: string) => void, signal?: AbortSignal): Promise<IndexStats> {
  const running = building.get(cwd);
  if (running) return running;
  const job = (async () => {
    const t0 = Date.now();
    const engine = new EngineManager(settings);
    await engine.ensureEmbeddingModel();
    const data = load(cwd, settings.embeddingModel);
    const seen = new Set<string>();
    const todo: { rel: string; lines: string[]; ranges: { start: number; end: number }[]; mtime: number; size: number }[] = [];
    for (const abs of walkFiles(cwd, { maxFiles: 20_000 })) {
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (!indexable(abs, st.size)) continue;
      const rel = relative(cwd, abs).replace(/\\/g, "/");
      seen.add(rel);
      const prev = data.files[rel];
      if (prev && prev.mtime === st.mtimeMs && prev.size === st.size) continue;
      const text = readFileSync(abs, "utf8");
      if (text.includes("\u0000")) continue;
      const lines = text.split(/\r?\n/);
      if (lines.length && text.length / lines.length > 400) continue; // minified or generated
      todo.push({ rel, lines, ranges: chunkLines(lines), mtime: st.mtimeMs, size: st.size });
    }
    let removed = 0;
    for (const rel of Object.keys(data.files))
      if (!seen.has(rel)) {
        delete data.files[rel];
        removed++;
      }
    const jobs = todo.flatMap((f) => f.ranges.map((r) => ({ f, r })));
    let done = 0;
    for (const f of todo) data.files[f.rel] = { mtime: f.mtime, size: f.size, chunks: [] };
    for (let i = 0; i < jobs.length; i += BATCH) {
      if (signal?.aborted) throw new Error("Indexing interrupted");
      const batch = jobs.slice(i, i + BATCH);
      const texts = batch.map(({ f, r }) => `search_document: ${f.rel}\n${f.lines.slice(r.start - 1, r.end).join("\n")}`.slice(0, 6000));
      const vecs = await embed(settings, texts, signal);
      batch.forEach(({ f, r }, k) => data.files[f.rel].chunks.push({ start: r.start, end: r.end, vec: encode(vecs[k]) }));
      done += batch.length;
      if (jobs.length > BATCH) onProgress?.(`Indexed ${done}/${jobs.length} chunks`);
    }
    data.builtAt = new Date().toISOString();
    writeFileSync(indexFile(cwd), JSON.stringify(data));
    const chunks = Object.values(data.files).reduce((s, f) => s + f.chunks.length, 0);
    return { files: Object.keys(data.files).length, chunks, embedded: jobs.length, removed, seconds: (Date.now() - t0) / 1000 };
  })();
  building.set(cwd, job);
  job.finally(() => building.delete(cwd)).catch(() => {});
  return job;
}

export function indexExists(cwd: string) {
  return existsSync(indexFile(cwd));
}

export async function searchIndex(cwd: string, settings: Settings, query: string, k = 8, signal?: AbortSignal): Promise<SearchResult[]> {
  await updateIndex(cwd, settings, undefined, signal);
  const data = load(cwd, settings.embeddingModel);
  const [qv] = await embed(settings, [`search_query: ${query}`], signal);
  const q = decode(encode(qv));
  // hybrid ranking: embedding similarity plus a boost for query words that literally appear in the chunk or its path
  const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2 && !STOP.has(w)))];
  const scored: { path: string; start: number; end: number; score: number }[] = [];
  for (const [path, f] of Object.entries(data.files)) {
    let lines: string[] | null = null;
    if (terms.length) {
      try {
        lines = readFileSync(join(cwd, path), "utf8").toLowerCase().split(/\r?\n/);
      } catch {}
    }
    for (const c of f.chunks) {
      const v = decode(c.vec);
      let s = 0;
      for (let i = 0; i < v.length; i++) s += v[i] * q[i];
      if (lines && terms.length) {
        const text = path.toLowerCase() + "\n" + lines.slice(c.start - 1, c.end).join("\n");
        const hits = terms.filter((t) => text.includes(t)).length;
        s += 0.15 * (hits / terms.length);
      }
      scored.push({ path, start: c.start, end: c.end, score: s });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  // drop overlapping windows of the same file
  const picked: typeof scored = [];
  for (const s of scored) {
    if (picked.some((p) => p.path === s.path && s.start <= p.end && s.end >= p.start)) continue;
    picked.push(s);
    if (picked.length >= k) break;
  }
  return picked.map((p) => {
    let snippet = "";
    try {
      const lines = readFileSync(join(cwd, p.path), "utf8").split(/\r?\n/);
      snippet = lines
        .slice(p.start - 1, Math.min(p.end, p.start + 24))
        .map((l, i) => `${String(p.start + i).padStart(5)}\t${l}`)
        .join("\n");
    } catch {}
    return { ...p, snippet };
  });
}
