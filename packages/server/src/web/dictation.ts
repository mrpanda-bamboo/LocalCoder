// Live dictation inside an editable prompt.
//
// The prompt stays a normal textarea the user can edit at any time. Dictated phrases are inserted at an
// anchor (where the last phrase ended) and shown grey until dictation ends. A phrase stays "open" while
// better guesses may still replace it (drafts while it is spoken, then one careful pass); finished
// phrases are never touched again. Every user edit is mapped through these positions, so typing never
// moves the caret and dictation never overwrites what the user changed: a phrase the user edits is
// frozen as it is.

export type Range = [number, number];

export interface Phrase {
  id: number;
  range: Range;
  /** The user edited this phrase while it was being spoken: its first words are theirs, not inserted again. */
  keptWords: number;
  /** The user edited it: later guesses for it only add words at the end. */
  frozen: boolean;
}

export interface DictState {
  /** Finished, grey text of this dictation. */
  grey: Range[];
  /** Phrases that may still be replaced by a better guess. */
  open: Phrase[];
  /** Where the next phrase goes. */
  anchor: number;
}

export interface Change {
  at: number;
  removed: number;
  inserted: number;
}

export function newDict(value: string): DictState {
  return { grey: [], open: [], anchor: value.length };
}

/** The region where two strings differ (common prefix and suffix removed). */
export function diff(before: string, after: string): Change {
  let a = 0;
  const max = Math.min(before.length, after.length);
  while (a < max && before[a] === after[a]) a++;
  let b = 0;
  while (b < max - a && before[before.length - 1 - b] === after[after.length - 1 - b]) b++;
  return { at: a, removed: before.length - a - b, inserted: after.length - a - b };
}

/** Where position x ends up after a change. sticky "after": text inserted exactly at x goes before it. */
export function mapPos(x: number, c: Change, sticky: "before" | "after" = "before"): number {
  const end = c.at + c.removed;
  if (x < c.at) return x;
  if (x > end) return x + c.inserted - c.removed;
  if (c.removed === 0) return sticky === "after" ? x + c.inserted : x; // pure insertion at x
  if (x === c.at) return x;
  if (x === end) return c.at + c.inserted;
  return sticky === "after" ? c.at + c.inserted : c.at;
}

function mapRange(r: Range, c: Change): Range {
  const s = mapPos(r[0], c, "after");
  return [s, Math.max(s, mapPos(r[1], c, "before"))];
}

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean);

/** The user typed or deleted: move every position along; an edited phrase becomes theirs. */
export function userEdit(d: DictState, before: string, after: string): DictState {
  const c = diff(before, after);
  if (!c.removed && !c.inserted) return d;
  const grey = d.grey.map((r) => mapRange(r, c)).filter((r) => r[1] > r[0]);
  const open: Phrase[] = [];
  for (const p of d.open) {
    const [s, e] = p.range;
    const touches = c.removed ? c.at < e && c.at + c.removed > s : c.at > s && c.at < e;
    const range = mapRange(p.range, c);
    if (touches && !p.frozen) open.push({ ...p, range, frozen: true, keptWords: words(before.slice(s, e)).length });
    else open.push({ ...p, range });
  }
  return { grey, open, anchor: mapPos(d.anchor, c, "after") };
}

export interface Applied {
  value: string;
  dict: DictState;
  change: Change;
}

/** Put a guess for phrase id in: replaces its earlier guess, or opens it at the anchor. final closes it. */
export function dictate(value: string, d: DictState, id: number, phrase: string, final: boolean): Applied {
  const cur = d.open.find((p) => p.id === id);
  let start: number, end: number, text: string;
  if (cur?.frozen) {
    // only words beyond what the user already has go in, after their version
    text = words(phrase).slice(cur.keptWords).join(" ");
    start = end = cur.range[1];
  } else {
    text = words(phrase).join(" ");
    [start, end] = cur ? cur.range : [d.anchor, d.anchor];
  }
  const before = value.slice(0, start);
  const sep = text && before && !/\s$/.test(before) ? " " : "";
  const insert = sep + text;
  const value2 = value.slice(0, start) + insert + value.slice(end);
  const change: Change = { at: start, removed: end - start, inserted: insert.length };
  const grey = d.grey.map((r) => mapRange(r, change)).filter((r) => r[1] > r[0]);
  const range: Range = cur?.frozen ? [cur.range[0], start + insert.length] : [start, start + insert.length];
  const mine: Phrase = cur ? { ...cur, range, keptWords: cur.frozen ? cur.keptWords + words(text).length : 0 } : { id, range, keptWords: 0, frozen: false };
  const open = d.open.filter((p) => p.id !== id).map((p) => ({ ...p, range: mapRange(p.range, change) }));
  // the anchor follows the newest phrase; replacing an older one only shifts it
  const newest = !cur || d.open.every((p) => p.id <= id);
  const anchor = newest ? range[1] : mapPos(d.anchor, change, "after");
  if (final) {
    if (range[1] > range[0]) grey.push(range);
    return { value: value2, dict: { grey, open, anchor }, change };
  }
  return { value: value2, dict: { grey, open: [...open, mine], anchor }, change };
}

/** Text split into normal and grey pieces, for the highlight layer behind the textarea. */
export function pieces(value: string, d: DictState | null): { text: string; grey: boolean }[] {
  if (!d) return [{ text: value, grey: false }];
  const rs = [...d.grey, ...d.open.map((p) => p.range)].filter((r) => r[1] > r[0]).sort((a, b) => a[0] - b[0]);
  const out: { text: string; grey: boolean }[] = [];
  let pos = 0;
  for (const [s, e] of rs) {
    const a = Math.max(s, pos);
    if (a > pos) out.push({ text: value.slice(pos, a), grey: false });
    if (e > a) out.push({ text: value.slice(a, e), grey: true });
    pos = Math.max(pos, e);
  }
  if (pos < value.length) out.push({ text: value.slice(pos), grey: false });
  return out;
}
