import { Text, useInput } from "ink";
import chalk from "chalk";
import { useState } from "react";

export interface TextInputProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  placeholder?: string;
  active?: boolean;
  /** Return true when the key was handled outside (history, menus). */
  onSpecialKey?: (key: string) => boolean;
  /** Pasted text (more than one character at once); return true when it was used otherwise (an image path). */
  onPasteText?: (text: string) => boolean;
}

/** A small multi-line line editor: Enter submits, "\" + Enter or Ctrl+J inserts a newline. */
export function TextInput({ value, onChange, onSubmit, placeholder, active = true, onSpecialKey, onPasteText }: TextInputProps) {
  const [cursor, setCursor] = useState(value.length);
  const cur = Math.min(cursor, value.length);

  useInput(
    (input, key) => {
      if (key.upArrow && onSpecialKey?.("up")) return;
      if (key.downArrow && onSpecialKey?.("down")) return;
      if (key.tab && !key.shift && onSpecialKey?.("tab")) return;
      if (key.escape || (key.tab && key.shift) || (key.ctrl && input === "c")) return;
      if (key.return) {
        if (value[cur - 1] === "\\") {
          const v = value.slice(0, cur - 1) + "\n" + value.slice(cur);
          onChange(v);
          setCursor(cur);
          return;
        }
        if (onSpecialKey?.("enter")) return;
        onSubmit(value);
        setCursor(0);
        return;
      }
      if (key.ctrl && input === "j") {
        onChange(value.slice(0, cur) + "\n" + value.slice(cur));
        setCursor(cur + 1);
        return;
      }
      if (key.leftArrow) return setCursor(Math.max(0, cur - 1));
      if (key.rightArrow) return setCursor(Math.min(value.length, cur + 1));
      if (key.upArrow || key.downArrow) {
        // move between lines in multi-line input
        const lines = value.slice(0, cur).split("\n");
        const col = lines[lines.length - 1].length;
        if (key.upArrow && lines.length > 1) {
          const prevStart = value.lastIndexOf("\n", cur - col - 2) + 1;
          const prevLen = cur - col - 1 - prevStart;
          setCursor(prevStart + Math.min(col, prevLen));
        } else if (key.downArrow) {
          const nextNl = value.indexOf("\n", cur);
          if (nextNl >= 0) {
            const nextEnd = value.indexOf("\n", nextNl + 1);
            setCursor(Math.min(nextNl + 1 + col, nextEnd < 0 ? value.length : nextEnd));
          }
        }
        return;
      }
      if (key.ctrl && input === "a") return setCursor(value.lastIndexOf("\n", cur - 1) + 1);
      if (key.ctrl && input === "e") {
        const e = value.indexOf("\n", cur);
        return setCursor(e < 0 ? value.length : e);
      }
      if (key.ctrl && input === "u") {
        const s = value.lastIndexOf("\n", cur - 1) + 1;
        onChange(value.slice(0, s) + value.slice(cur));
        return setCursor(s);
      }
      if (key.ctrl && input === "k") {
        const e = value.indexOf("\n", cur);
        onChange(value.slice(0, cur) + (e < 0 ? "" : value.slice(e)));
        return;
      }
      if (key.ctrl && input === "w") {
        const before = value.slice(0, cur).replace(/\S+\s*$/, "");
        onChange(before + value.slice(cur));
        return setCursor(before.length);
      }
      if (key.backspace || key.delete) {
        // Windows terminals report Backspace as "delete"
        if (cur === 0) return;
        onChange(value.slice(0, cur - 1) + value.slice(cur));
        return setCursor(cur - 1);
      }
      if (key.ctrl || key.meta) return;
      if (input) {
        if (input.length > 1 && onPasteText?.(input)) return;
        const clean = input.replace(/\r\n?/g, "\n");
        onChange(value.slice(0, cur) + clean + value.slice(cur));
        setCursor(cur + clean.length);
      }
    },
    { isActive: active },
  );

  if (!value && placeholder) {
    return (
      <Text>
        {chalk.inverse(placeholder[0])}
        {chalk.dim(placeholder.slice(1))}
      </Text>
    );
  }
  const before = value.slice(0, cur);
  const at = value[cur] ?? " ";
  const after = value.slice(cur + 1);
  return (
    <Text>
      {before}
      {at === "\n" ? chalk.inverse(" ") + "\n" : chalk.inverse(at)}
      {after}
    </Text>
  );
}
