// Computer use on Windows: screenshots, mouse and keyboard through a small C# helper loaded into PowerShell.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDir, LC_HOME } from "../config";
import { fail, ok, type Tool } from "./tool";

const HELPER_SRC = String.raw`
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class LcInput {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public KEYBDINPUT ki; public long pad; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }

  public static void Init() { SetProcessDPIAware(); }

  public static string Screenshot(string path, int maxWidth) {
    Rectangle b = Screen.PrimaryScreen.Bounds;
    using (Bitmap full = new Bitmap(b.Width, b.Height)) {
      using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(b.X, b.Y, 0, 0, b.Size);
      double scale = Math.Min(1.0, (double)maxWidth / b.Width);
      int w = (int)(b.Width * scale), h = (int)(b.Height * scale);
      using (Bitmap small = new Bitmap(full, new Size(w, h))) small.Save(path, ImageFormat.Jpeg);
      return "{\"width\":" + w + ",\"height\":" + h + ",\"screenWidth\":" + b.Width + ",\"screenHeight\":" + b.Height + "}";
    }
  }

  public static void Move(int x, int y) { SetCursorPos(x, y); }

  public static void Click(int x, int y, string button, int count) {
    SetCursorPos(x, y);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    if (button == "middle") { down = 0x0020; up = 0x0040; }
    for (int i = 0; i < count; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(60);
    }
  }

  public static void Scroll(int x, int y, int clicks) {
    SetCursorPos(x, y);
    mouse_event(0x0800, 0, 0, -clicks * 120, UIntPtr.Zero);
  }

  public static void Drag(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    for (int i = 1; i <= 20; i++) { SetCursorPos(x1 + (x2 - x1) * i / 20, y1 + (y2 - y1) * i / 20); System.Threading.Thread.Sleep(10); }
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }

  public static void TypeText(string text) {
    foreach (char c in text) {
      INPUT[] inp = new INPUT[2];
      inp[0].type = 1; inp[0].ki.wScan = c; inp[0].ki.dwFlags = 0x0004;
      inp[1].type = 1; inp[1].ki.wScan = c; inp[1].ki.dwFlags = 0x0004 | 0x0002;
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(5);
    }
  }

  public static void Keys(byte[] vks) {
    foreach (byte vk in vks) keybd_event(vk, 0, 0, UIntPtr.Zero);
    for (int i = vks.Length - 1; i >= 0; i--) keybd_event(vks[i], 0, 0x0002, UIntPtr.Zero);
  }
}
`;

const VK: Record<string, number> = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, cmd: 0x5b, meta: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e,
  insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  capslock: 0x14, printscreen: 0x2c,
};
for (let i = 1; i <= 12; i++) VK[`f${i}`] = 0x6f + i;

function vkCodes(combo: string): number[] {
  return combo
    .toLowerCase()
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => {
      if (VK[k] !== undefined) return VK[k];
      if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
      throw new Error(`Unknown key "${k}"`);
    });
}

const HELPER_DLL = join(LC_HOME, "bin", "LcInput-v2.dll");

/** Run a PowerShell snippet with the helper assembly loaded (compiled once and cached). */
async function ps(body: string, signal?: AbortSignal): Promise<string> {
  ensureDir(join(LC_HOME, "bin"));
  const load = existsSync(HELPER_DLL)
    ? `Add-Type -Path '${HELPER_DLL}'`
    : `Add-Type -TypeDefinition @'\n${HELPER_SRC}\n'@ -ReferencedAssemblies System.Drawing,System.Windows.Forms -OutputAssembly '${HELPER_DLL}' -OutputType Library; Add-Type -Path '${HELPER_DLL}'`;
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing,System.Windows.Forms; ${load}; [LcInput]::Init(); ${body}`;
  const p = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { stdout: "pipe", stderr: "pipe", signal });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(err.trim().split("\n").slice(0, 4).join(" ") || `PowerShell exited ${code}`);
  return out.trim();
}

const psStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Scale between the screenshot the model saw and real screen pixels. */
let lastShot = { width: 0, height: 0, screenWidth: 0, screenHeight: 0 };
const MAX_WIDTH = 1366;

async function screenshot(signal?: AbortSignal) {
  const file = join(tmpdir(), `lc-shot-${Date.now()}.jpg`);
  lastShot = JSON.parse(await ps(`[LcInput]::Screenshot(${psStr(file)}, ${MAX_WIDTH})`, signal));
  const data = readFileSync(file).toString("base64");
  rmSync(file, { force: true });
  return data;
}

function toScreen(x: number, y: number): [number, number] {
  if (!lastShot.width) return [Math.round(x), Math.round(y)];
  return [Math.round((x * lastShot.screenWidth) / lastShot.width), Math.round((y * lastShot.screenHeight) / lastShot.height)];
}

type ComputerInput = {
  action: "screenshot" | "click" | "double_click" | "right_click" | "middle_click" | "move" | "drag" | "type" | "key" | "scroll" | "wait";
  coordinate?: [number, number];
  to_coordinate?: [number, number];
  text?: string;
  scroll_amount?: number;
  duration?: number;
  screenshot_after?: boolean;
};

export const ComputerTool: Tool<ComputerInput> = {
  name: "Computer",
  kind: "exec",
  readOnly: false,
  deferred: true,
  description:
    "Control the user's Windows desktop: take screenshots and use the mouse and keyboard. Start with action \"screenshot\"; coordinates are pixels in the most recent screenshot. " +
    "Actions: screenshot, click, double_click, right_click, middle_click, move, drag (coordinate → to_coordinate), type (text), key (e.g. \"enter\", \"ctrl+s\", \"alt+tab\"), " +
    "scroll (coordinate, scroll_amount: positive = down), wait (duration seconds). Set screenshot_after to see the result of an action. " +
    "Prefer dedicated tools (files, shell, Browser) over clicking whenever they can do the job.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["screenshot", "click", "double_click", "right_click", "middle_click", "move", "drag", "type", "key", "scroll", "wait"] },
      coordinate: { type: "array", items: { type: "number" }, description: "[x, y] in screenshot pixels" },
      to_coordinate: { type: "array", items: { type: "number" }, description: "[x, y] drag end point" },
      text: { type: "string", description: "Text to type, or the key combination for action key" },
      scroll_amount: { type: "number", description: "Wheel clicks; positive scrolls down" },
      duration: { type: "number", description: "Seconds to wait (max 30)" },
      screenshot_after: { type: "boolean", description: "Return a screenshot after the action" },
    },
    required: ["action"],
  },
  label: (i) => [i.action, i.coordinate ? `(${i.coordinate.join(", ")})` : "", i.text ? JSON.stringify(i.text.slice(0, 40)) : ""].filter(Boolean).join(" "),
  ruleContent: (i) => i.action,
  async run(input, ctx) {
    if (process.platform !== "win32") return fail("Computer use is only implemented for Windows.");
    const needXY = ["click", "double_click", "right_click", "middle_click", "move", "drag", "scroll"].includes(input.action);
    if (needXY && !input.coordinate) return fail(`Action ${input.action} needs coordinate [x, y].`);
    try {
      const [x, y] = input.coordinate ? toScreen(input.coordinate[0], input.coordinate[1]) : [0, 0];
      switch (input.action) {
        case "screenshot":
          break;
        case "click":
        case "double_click":
        case "right_click":
        case "middle_click": {
          const button = input.action === "right_click" ? "right" : input.action === "middle_click" ? "middle" : "left";
          await ps(`[LcInput]::Click(${x}, ${y}, '${button}', ${input.action === "double_click" ? 2 : 1})`, ctx.signal);
          break;
        }
        case "move":
          await ps(`[LcInput]::Move(${x}, ${y})`, ctx.signal);
          break;
        case "drag": {
          if (!input.to_coordinate) return fail("drag needs to_coordinate.");
          const [x2, y2] = toScreen(input.to_coordinate[0], input.to_coordinate[1]);
          await ps(`[LcInput]::Drag(${x}, ${y}, ${x2}, ${y2})`, ctx.signal);
          break;
        }
        case "type":
          if (!input.text) return fail("type needs text.");
          await ps(`[LcInput]::TypeText(${psStr(input.text)})`, ctx.signal);
          break;
        case "key": {
          if (!input.text) return fail('key needs text, e.g. "enter" or "ctrl+s".');
          await ps(`[LcInput]::Keys([byte[]](${vkCodes(input.text).join(",")}))`, ctx.signal);
          break;
        }
        case "scroll":
          await ps(`[LcInput]::Scroll(${x}, ${y}, ${Math.round(input.scroll_amount ?? 3)})`, ctx.signal);
          break;
        case "wait":
          await Bun.sleep(Math.min(30, Math.max(0, input.duration ?? 1)) * 1000);
          break;
        default:
          return fail(`Unknown action ${(input as any).action}`);
      }
      if (input.action === "screenshot" || input.screenshot_after) {
        if (input.action !== "screenshot") await Bun.sleep(400);
        const data = await screenshot(ctx.signal);
        return {
          content: [
            { type: "text", text: `Screenshot ${lastShot.width}x${lastShot.height} (screen ${lastShot.screenWidth}x${lastShot.screenHeight}). Coordinates refer to this image.` },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } },
          ],
          display: { summary: `${input.action} · screenshot` },
        };
      }
      return ok(`Done: ${input.action}.`, { summary: input.action });
    } catch (e: any) {
      return fail(`Computer ${input.action} failed: ${e.message}`);
    }
  },
};
