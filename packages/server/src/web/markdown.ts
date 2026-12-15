import hljs from "highlight.js/lib/common";
import { Marked } from "marked";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    // never render raw HTML from the model
    html(token: any) {
      return esc(token.text ?? token.raw ?? "");
    },
    code(token: any) {
      const lang = (token.lang ?? "").split(/\s/)[0];
      let body: string;
      try {
        body = lang && hljs.getLanguage(lang) ? hljs.highlight(token.text, { language: lang }).value : hljs.highlightAuto(token.text).value;
      } catch {
        body = esc(token.text);
      }
      return `<div class="codeblock"><div class="codeblock-head"><span>${esc(lang || "code")}</span><button class="copy" data-copy>Copy</button></div><pre><code class="hljs">${body}</code></pre></div>`;
    },
    link(token: any) {
      const href = String(token.href ?? "");
      const safe = /^(https?:|mailto:)/i.test(href) ? href : "#";
      return `<a href="${esc(safe)}" target="_blank" rel="noreferrer">${this.parser.parseInline(token.tokens)}</a>`;
    },
    image(token: any) {
      return `<span class="img-alt">[image: ${esc(token.text ?? "")}]</span>`;
    },
  },
});

export function md(text: string): string {
  return marked.parse(text ?? "", { async: false }) as string;
}

export function onCopyClick(e: React.MouseEvent) {
  const t = e.target as HTMLElement;
  if (t.matches("[data-copy]")) {
    const code = t.closest(".codeblock")?.querySelector("code")?.textContent ?? "";
    navigator.clipboard.writeText(code);
    t.textContent = "Copied";
    setTimeout(() => (t.textContent = "Copy"), 1200);
  }
}
