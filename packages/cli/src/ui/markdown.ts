import chalk from "chalk";
import { c } from "./theme";

function inline(s: string): string {
  return s
    .replace(/`([^`]+)`/g, (_m, t) => c.code(t))
    .replace(/\*\*([^*]+)\*\*/g, (_m, t) => chalk.bold(t))
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, (_m, p, t) => p + chalk.italic(t))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t, u) => `${chalk.underline(t)} ${c.dim(`(${u})`)}`);
}

/** Minimal markdown → ANSI renderer for terminal output. */
export function renderMarkdown(md: string): string {
  const out: string[] = [];
  let inCode = false;
  let lang = "";
  for (const raw of md.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const fence = line.match(/^\s*```(\w*)/);
    if (fence) {
      inCode = !inCode;
      lang = fence[1];
      if (inCode && lang) out.push(c.dim(lang));
      continue;
    }
    if (inCode) {
      out.push(chalk.hex("#C9C3B8")("  " + line));
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      out.push(chalk.bold(h[1].length <= 2 ? chalk.underline(inline(h[2])) : inline(h[2])));
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (li) {
      const bullet = /\d/.test(li[2]) ? li[2] : "•";
      out.push(`${li[1]}${bullet} ${inline(li[3])}`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      out.push(c.dim("│ ") + chalk.italic(inline(line.replace(/^\s*>\s?/, ""))));
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      out.push(c.dim("─".repeat(40)));
      continue;
    }
    out.push(inline(line));
  }
  return out.join("\n");
}
