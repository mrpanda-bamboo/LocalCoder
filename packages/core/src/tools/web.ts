import TurndownService from "turndown";
import { SearxngService } from "../services";
import { fail, ok, truncate, type Tool } from "./tool";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) LocalCoder/0.1";
const cache = new Map<string, { at: number; text: string; finalUrl: string }>();

export function htmlToMarkdown(html: string): string {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "")
    .replace(/<svg[\s\S]*?<\/svg>/gi, "");
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  td.remove(["nav", "footer", "iframe", "form"] as any);
  try {
    return td.turndown(cleaned).replace(/\n{3,}/g, "\n\n");
  } catch {
    return cleaned.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  }
}

export async function fetchAsText(url: string, signal?: AbortSignal) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit;
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,text/plain,*/*" }, redirect: "follow", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const type = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  const text = type.includes("html") ? htmlToMarkdown(raw) : raw;
  const entry = { at: Date.now(), text, finalUrl: res.url };
  cache.set(url, entry);
  return entry;
}

export const WebFetchTool: Tool<{ url: string; prompt: string }> = {
  name: "WebFetch",
  kind: "network",
  readOnly: true,
  description:
    "Fetches a URL, converts the page to markdown and answers `prompt` about it using the model. Results are cached for 15 minutes. " +
    "HTTP is upgraded to HTTPS. Will fail for pages that need a login.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Fully qualified URL" },
      prompt: { type: "string", description: "What to extract or answer from the page" },
    },
    required: ["url", "prompt"],
  },
  label: (i) => i.url,
  ruleContent: (i) => {
    try {
      return `domain:${new URL(i.url).hostname}`;
    } catch {
      return i.url;
    }
  },
  async run(input, ctx) {
    let url = input.url.trim();
    if (url.startsWith("http://") && !/^http:\/\/(localhost|127\.|\[::1\])/.test(url)) url = "https://" + url.slice(7);
    let page;
    try {
      page = await fetchAsText(url, ctx.signal);
    } catch (e: any) {
      const blocked = /\b(403|401|429|503)\b/.test(e.message);
      return fail(`Failed to fetch ${url}: ${e.message}${blocked ? "\nThe site refuses plain downloads (bot protection). Do not try caches, archives or curl tricks: open it with the Browser tool (load it with ToolSearch first), which is a real browser." : ""}`);
    }
    if (new URL(page.finalUrl).host !== new URL(url).host)
      return ok(`The URL redirected to a different host: ${page.finalUrl}\nFetch that URL instead if appropriate.`);
    const content = page.text.slice(0, 80_000);
    if (content.length < 4000) return ok(`Content of ${page.finalUrl}:\n\n${content}`, { summary: `${content.length} chars` });
    try {
      const r = await ctx.provider.complete({
        model: ctx.model,
        noThink: true,
        temperature: 0.2,
        maxTokens: 2048,
        signal: ctx.signal,
        messages: [
          { role: "system", content: "You extract information from web pages. Answer only from the page content. Be concise. Quote at most short phrases." },
          { role: "user", content: `Web page content from ${page.finalUrl}:\n---\n${content}\n---\n\n${input.prompt}` },
        ],
      });
      return ok(r.content || "(no answer)", { summary: `Fetched ${Math.round(content.length / 1000)}K chars` });
    } catch (e: any) {
      return ok(truncate(content, 20_000));
    }
  },
};

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

async function searxng(base: string, q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const r = await fetch(`${base.replace(/\/$/, "")}/search?format=json&q=${encodeURIComponent(q)}`, { signal, headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error(`SearXNG HTTP ${r.status}`);
  const j: any = await r.json();
  return (j.results ?? []).map((x: any) => ({ title: x.title, url: x.url, snippet: x.content ?? "" }));
}

async function duckduckgo(q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const r = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
    body: `q=${encodeURIComponent(q)}`,
    signal,
  });
  const html = await r.text();
  const hits: SearchHit[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(re)) {
    let url = m[1];
    const u = url.match(/uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').trim();
    hits.push({ title: strip(m[2]), url, snippet: strip(m[3]) });
  }
  return hits;
}

export const WebSearchTool: Tool<{ query: string; allowed_domains?: string[]; blocked_domains?: string[] }> = {
  name: "WebSearch",
  kind: "network",
  readOnly: true,
  description:
    "Searches the web (local SearXNG, falling back to DuckDuckGo) and returns titles, URLs and snippets. Use for current information. " +
    "Follow up with WebFetch to read a page. Cite the URLs you use as markdown links in your answer.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string" },
      allowed_domains: { type: "array", items: { type: "string" } },
      blocked_domains: { type: "array", items: { type: "string" } },
    },
    required: ["query"],
  },
  label: (i) => i.query,
  async run(input, ctx) {
    let hits: SearchHit[] = [];
    let source = "SearXNG";
    try {
      // local SearXNG starts on demand when it is installed (lc setup searxng)
      if (!(await new SearxngService(ctx.settings.searxngUrl).ensureRunning())) throw new Error("SearXNG not available");
      hits = await searxng(ctx.settings.searxngUrl, input.query, AbortSignal.any([ctx.signal, AbortSignal.timeout(15000)]));
      if (!hits.length) throw new Error("no SearXNG results");
    } catch {
      source = "DuckDuckGo";
      try {
        hits = await duckduckgo(input.query, ctx.signal);
      } catch (e: any) {
        return fail(`Web search failed: ${e.message}`);
      }
    }
    const host = (u: string) => {
      try {
        return new URL(u).hostname;
      } catch {
        return "";
      }
    };
    if (input.allowed_domains?.length) hits = hits.filter((h) => input.allowed_domains!.some((d) => host(h.url).endsWith(d)));
    if (input.blocked_domains?.length) hits = hits.filter((h) => !input.blocked_domains!.some((d) => host(h.url).endsWith(d)));
    hits = hits.slice(0, 10);
    if (!hits.length) return ok(`No results for "${input.query}".`, { summary: "0 results" });
    const body = hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`).join("\n\n");
    return ok(`Web search results for "${input.query}" (${source}):\n\n${body}\n\nCite the sources you use as markdown links.`, { summary: `${hits.length} results` });
  },
};
