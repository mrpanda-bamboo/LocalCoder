import { Box, Text } from "ink";
import { structuredPatch } from "diff";
import { theme } from "./theme";

export function diffStats(before: string, after: string) {
  const p = structuredPatch("a", "b", before, after, "", "", { context: 3 });
  let add = 0;
  let del = 0;
  for (const h of p.hunks) for (const l of h.lines) l.startsWith("+") ? add++ : l.startsWith("-") ? del++ : 0;
  return { add, del, hunks: p.hunks };
}

export function DiffView({ before, after, maxLines = 40, width = 100 }: { before: string; after: string; maxLines?: number; width?: number }) {
  const { hunks } = diffStats(before, after);
  const rows: { kind: " " | "+" | "-" | "…"; num: string; text: string }[] = [];
  for (const h of hunks) {
    if (rows.length) rows.push({ kind: "…", num: "", text: "" });
    let o = h.oldStart;
    let n = h.newStart;
    for (const l of h.lines) {
      const k = l[0] as " " | "+" | "-";
      if (k === "\\" as any) continue;
      const num = k === "-" ? String(o++) : k === "+" ? String(n++) : (o++, String(n++));
      rows.push({ kind: k, num, text: l.slice(1) });
    }
  }
  const shown = rows.slice(0, maxLines);
  const w = Math.max(...shown.map((r) => r.num.length), 3);
  return (
    <Box flexDirection="column" marginLeft={2}>
      {shown.map((r, i) =>
        r.kind === "…" ? (
          <Text key={i} color={theme.dim}>
            {"  ..."}
          </Text>
        ) : (
          <Text
            key={i}
            backgroundColor={r.kind === "+" ? theme.diffAdd : r.kind === "-" ? theme.diffDel : undefined}
            color={r.kind === "+" ? theme.diffAddText : r.kind === "-" ? theme.diffDelText : theme.dim}
          >
            {`${r.num.padStart(w)} ${r.kind} ${r.text}`.slice(0, width).padEnd(Math.min(width, 80))}
          </Text>
        ),
      )}
      {rows.length > maxLines && <Text color={theme.dim}>{`  … ${rows.length - maxLines} more lines`}</Text>}
    </Box>
  );
}
