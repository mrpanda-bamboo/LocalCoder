// Keeps answers in Latin script (German or English). Qwen models now and then slip a word into another script,
// e.g. "локал" for "lokal". Cyrillic is transliterated as it streams; other scripts are found afterwards so the
// agent can have the words fixed. Code (``` fences and `inline code`) is never touched.

const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "sch", з: "s", и: "i", й: "j", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "ch", ц: "z", ч: "tsch", ш: "sch", щ: "schtsch", ъ: "", ы: "y",
  ь: "", э: "e", ю: "ju", я: "ja", і: "i", ї: "i", є: "e", ґ: "g", ў: "u", ј: "j", љ: "lj", њ: "nj", ћ: "c", ђ: "dj", џ: "dz",
};

function translit(ch: string): string {
  const lower = ch.toLowerCase();
  const t = CYR[lower];
  if (t === undefined) return ch;
  return ch !== lower && t ? t[0].toUpperCase() + t.slice(1) : t;
}

/** Streaming filter: feed chunks in order, get them back with Cyrillic letters outside code turned into Latin ones. */
export class ScriptFilter {
  private fence = false;
  private tick = false;
  private run = 0;

  push(chunk: string): string {
    let out = "";
    for (const ch of chunk) {
      if (ch === "`") {
        this.run++;
        out += ch;
        continue;
      }
      if (this.run >= 3) this.fence = !this.fence;
      else if (this.run > 0 && !this.fence) this.tick = !this.tick;
      this.run = 0;
      if (ch === "\n" && this.tick) this.tick = false; // inline code never spans lines
      out += this.fence || this.tick ? ch : translit(ch);
    }
    return out;
  }
}

export const cleanScript = (text: string) => new ScriptFilter().push(text);

/** Letters outside code that are neither Latin nor Greek (Greek stays: π, Δ, µ in technical text). */
export function foreignWords(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ");
  return [...new Set(prose.match(/[^\s\p{P}\p{S}\p{N}]*(?:(?=\p{L})[^\p{Script=Latin}\p{Script=Greek}])+[^\s\p{P}\p{S}\p{N}]*/gu) ?? [])];
}

/** Rough guess of the answer's language, for the fix-up request. */
export function looksGerman(text: string): boolean {
  const de = text.match(/\b(und|nicht|ist|der|die|das|ich|du|wir|mit|für|auf|ein|eine|sie|es)\b/gi)?.length ?? 0;
  const en = text.match(/\b(and|not|is|the|you|we|with|for|on|a|an|it|this|that)\b/gi)?.length ?? 0;
  return de >= en;
}
