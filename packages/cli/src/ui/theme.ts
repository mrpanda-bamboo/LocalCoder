import chalk from "chalk";

export const theme = {
  accent: "#D4785A",
  accentDim: "#B5654B",
  text: "#E8E4DC",
  dim: "#8A847A",
  success: "#6FB37A",
  error: "#E06C6C",
  warning: "#E0B060",
  info: "#7FA7D9",
  plan: "#5FA9A0",
  diffAdd: "#1F3D2A",
  diffDel: "#4A2424",
  diffAddText: "#9BDCA8",
  diffDelText: "#F2A8A8",
};

export const c = {
  accent: chalk.hex(theme.accent),
  dim: chalk.hex(theme.dim),
  ok: chalk.hex(theme.success),
  err: chalk.hex(theme.error),
  warn: chalk.hex(theme.warning),
  info: chalk.hex(theme.info),
  bold: chalk.bold,
  code: chalk.hex("#E5A07B"),
};

export const SPINNER_WORDS = [
  "Thinking",
  "Pondering",
  "Tinkering",
  "Brewing",
  "Crunching",
  "Weaving",
  "Puzzling",
  "Conjuring",
  "Untangling",
  "Assembling",
  "Mulling",
  "Forging",
];

export const MODE_LABEL: Record<string, { text: string; color: string } | undefined> = {
  default: undefined,
  acceptEdits: { text: "⏵⏵ accept edits on", color: "#B98AE0" },
  plan: { text: "⏸ plan mode on", color: theme.plan },
  bypassPermissions: { text: "⏵⏵ bypass permissions on", color: theme.error },
};
