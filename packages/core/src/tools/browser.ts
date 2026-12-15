// Browser automation through the Chrome DevTools Protocol, no extra dependencies.
// In the desktop app it drives the Browser panel (the user watches it happen); otherwise, or with
// external: true, a separate Chrome window with LocalCoder's own profile.
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { ensureDir, LC_HOME } from "../config";
import { fail, ok, truncate, type Tool } from "./tool";

const BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as any).port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

class CdpPage {
  private ws!: WebSocket;
  private id = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, ((p: any) => void)[]>();

  static async connect(wsUrl: string) {
    const p = new CdpPage();
    p.ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      p.ws.onopen = () => resolve();
      p.ws.onerror = () => reject(new Error("Could not connect to the browser"));
    });
    p.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id && p.pending.has(m.id)) {
        const h = p.pending.get(m.id)!;
        p.pending.delete(m.id);
        m.error ? h.reject(new Error(m.error.message)) : h.resolve(m.result);
      } else if (m.method) for (const l of p.listeners.get(m.method) ?? []) l(m.params);
    };
    await p.send("Page.enable");
    await p.send("Runtime.enable");
    return p;
  }

  get open() {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(method: string, params: any = {}, timeoutMs = 30_000): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} timed out`));
      }, timeoutMs);
    });
  }

  once(event: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, timeoutMs);
      const list = this.listeners.get(event) ?? [];
      function done() {
        clearTimeout(t);
        resolve();
      }
      list.push(done);
      this.listeners.set(event, list);
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  }
}

let page: CdpPage | null = null;
let pageKind: "panel" | "window" | null = null;
let browserProc: ReturnType<typeof Bun.spawn> | null = null;

/** The desktop app's DevTools port, when LocalCoder runs inside the app. */
const appCdp = () => Number(process.env.LOCALCODER_APP_CDP) || 0;

/** The Browser panel's page in the desktop app; the UI opens the panel when a Browser call starts. */
async function panelPage(): Promise<CdpPage | null> {
  const port = appCdp();
  if (!port) return null;
  for (let i = 0; i < 40; i++) {
    try {
      const targets: any[] = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) })).json();
      const t = targets.find((x) => x.type === "webview" && x.webSocketDebuggerUrl);
      if (t) return await CdpPage.connect(t.webSocketDebuggerUrl);
    } catch {}
    await Bun.sleep(250);
  }
  return null;
}

async function getPage(headless: boolean, external: boolean): Promise<CdpPage> {
  const want = external || !appCdp() ? "window" : "panel";
  if (page?.open && pageKind === want) return page;
  if (want === "panel") {
    const p = await panelPage();
    if (p) {
      page = p;
      pageKind = "panel";
      return p;
    }
    // no panel came up (another chat is on screen): fall back to a Chrome window
  }
  pageKind = "window";
  if (browserProc && page?.open) return page;
  const exe = BROWSERS.find((b) => existsSync(b));
  if (!exe) throw new Error("No Edge or Chrome installation found.");
  const port = await freePort();
  const profile = join(LC_HOME, "browser-profile");
  ensureDir(profile);
  browserProc = Bun.spawn(
    [exe, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", ...(headless ? ["--headless=new"] : []), "about:blank"],
    { stdout: "ignore", stderr: "ignore" },
  );
  let targets: any[] = [];
  for (let i = 0; i < 60; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      if (targets.some((t) => t.type === "page")) break;
    } catch {}
    await Bun.sleep(250);
  }
  const t = targets.find((x) => x.type === "page");
  if (!t) throw new Error("The browser did not start.");
  page = await CdpPage.connect(t.webSocketDebuggerUrl);
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  return page;
}

async function waitForLoad(p: CdpPage, ms = 15_000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const state = await p.eval<string>("document.readyState").catch(() => "loading");
    if (state === "complete") return;
    await Bun.sleep(200);
  }
}

/** Numbers the visible interactive elements so the model can click them by index. */
const ELEMENTS_JS = String.raw`(() => {
  const sel = 'a[href], button, input, textarea, select, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [contenteditable=true], [onclick]';
  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    if (r.bottom < 0 || r.top > innerHeight * 3) continue;
    el.setAttribute('data-lc-idx', String(i));
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.alt || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const type = el.tagName.toLowerCase() + (el.type ? '[' + el.type + ']' : '');
    out.push('[' + i + '] ' + type + ' ' + JSON.stringify(label) + (el.href ? ' -> ' + el.href.slice(0, 100) : ''));
    i++;
    if (i >= 150) break;
  }
  return out.join('\n');
})()`;

async function clickAt(p: CdpPage, x: number, y: number, count = 1) {
  await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let c = 1; c <= count; c++) {
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: c });
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: c });
  }
}

async function elementCenter(p: CdpPage, target: { index?: number; selector?: string }): Promise<{ x: number; y: number }> {
  const query = target.index !== undefined ? `[data-lc-idx="${target.index}"]` : target.selector!;
  const r = await p.eval<any>(`(() => { const el = document.querySelector(${JSON.stringify(query)}); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!r) throw new Error(target.index !== undefined ? `No element [${target.index}]; call action "elements" again.` : `No element matches ${target.selector}`);
  return r;
}

const KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
};

type BrowserInput = {
  action: "navigate" | "elements" | "click" | "double_click" | "hover" | "type" | "select" | "key" | "scroll" | "find" | "wait" | "text" | "screenshot" | "evaluate" | "back" | "forward" | "reload" | "close";
  url?: string;
  index?: number;
  selector?: string;
  coordinate?: [number, number];
  text?: string;
  submit?: boolean;
  amount?: number;
  script?: string;
  external?: boolean;
};

const ACTIONS = ["navigate", "elements", "click", "double_click", "hover", "type", "select", "key", "scroll", "find", "wait", "text", "screenshot", "evaluate", "back", "forward", "reload", "close"];

async function where(p: CdpPage) {
  return p.eval<{ title: string; url: string }>("({ title: document.title, url: location.href })");
}

/** After a click: wait for a navigation it may start (URL change), then for the page to load. */
async function settle(p: CdpPage, before: string) {
  for (let i = 0; i < 10; i++) {
    await Bun.sleep(150);
    const now = await p.eval<string>("location.href").catch(() => "");
    if (now && now !== before) break;
  }
  await waitForLoad(p, 8000);
}

async function press(p: CdpPage, name: string) {
  const k = KEYS[name.toLowerCase()];
  if (!k) throw new Error(`Unknown key. Use one of: ${Object.keys(KEYS).join(", ")}`);
  await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, text: k.text });
  await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode });
  return k.key;
}

/** Elements whose text contains the query, numbered like "elements" so they can be clicked. */
const FIND_JS = (q: string) => String.raw`(() => {
  const q = ${JSON.stringify(q.toLowerCase())};
  const out = [];
  let i = 1000;
  const all = document.querySelectorAll('a, button, [role=button], [role=link], h1, h2, h3, h4, li, td, label, span, p, div');
  for (const el of all) {
    const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 300 || !t.toLowerCase().includes(q)) continue;
    // the smallest element with the text, not every wrapper around it
    if ([...el.children].some((c) => (c.innerText || '').toLowerCase().includes(q))) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    el.setAttribute('data-lc-idx', String(i));
    out.push('[' + i + '] ' + el.tagName.toLowerCase() + ' ' + JSON.stringify(t.slice(0, 160)) + (r.top > innerHeight || r.bottom < 0 ? ' (off screen)' : ''));
    i++;
    if (out.length >= 40) break;
  }
  return out.join('\n');
})()`;

export const BrowserTool: Tool<BrowserInput> = {
  name: "Browser",
  kind: "network",
  readOnly: false,
  deferred: true,
  description:
    "Control a real web browser like a person: open pages, click, type, scroll, hover, pick options, read and take screenshots. " +
    "In the desktop app this is the Browser panel next to the chat, so the user watches it; use external: true only when that cannot work (a site that refuses it, or the user wants their own window), which opens a separate Chrome window. " +
    "Use it for sites that block WebFetch (403), need JavaScript, a search box, filters, logins the user already did, or clicking through. " +
    "Actions: navigate (url), elements (visible clickable elements with [index]), find (text: elements containing it, with [index]), click / double_click / hover (index, selector or coordinate), " +
    "type (text into index/selector or the focused element; submit=true presses Enter), select (option text or value into a <select> given by index/selector), key (enter, tab, escape, arrowdown, pagedown…), " +
    "scroll (amount in pixels, positive = down; at coordinate to scroll an inner list), wait (amount in ms, for content that loads late), text (readable page text), screenshot, evaluate (script: JavaScript expression), back, forward, reload, close. " +
    "Typical loop: navigate → screenshot or elements → click/type/scroll → text or screenshot to check. Coordinates are in screenshot pixels.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ACTIONS },
      url: { type: "string" },
      index: { type: "number", description: "Element index from the last elements or find action" },
      selector: { type: "string", description: "CSS selector" },
      coordinate: { type: "array", items: { type: "number" }, description: "[x, y] in screenshot pixels" },
      text: { type: "string", description: "Text to type, text to find, option to select, or the key for action key" },
      submit: { type: "boolean" },
      amount: { type: "number", description: "Pixels for scroll, milliseconds for wait" },
      script: { type: "string" },
      external: { type: "boolean", description: "Use a separate Chrome window instead of the Browser panel" },
    },
    required: ["action"],
  },
  label: (i) => [i.action, i.url ?? (i.index !== undefined ? `[${i.index}]` : i.selector) ?? "", i.text ? JSON.stringify(i.text.slice(0, 40)) : ""].filter(Boolean).join(" "),
  ruleContent: (i) => (i.url ? `${i.action}:${i.url}` : i.action),
  async run(input, ctx) {
    try {
      if (input.action === "close") {
        const wasPanel = pageKind === "panel";
        if (pageKind === "window") browserProc?.kill(), (browserProc = null);
        page = null;
        pageKind = null;
        return ok(wasPanel ? "Disconnected from the Browser panel (it stays open for the user)." : "Browser closed.");
      }
      const p = await getPage(!!(ctx.settings as any).browserHeadless, !!input.external);
      switch (input.action) {
        case "navigate": {
          if (!input.url) return fail("navigate needs url.");
          const url = /^[a-z]+:/i.test(input.url) ? input.url : `https://${input.url}`;
          const r = await p.send("Page.navigate", { url });
          if (r.errorText) return fail(`Navigation failed: ${r.errorText}`);
          await waitForLoad(p);
          const info = await where(p);
          return ok(`Loaded ${info.url}\nTitle: ${info.title}\n(${pageKind === "panel" ? "in the Browser panel" : "in a Chrome window"})\nNext: "screenshot" to see it, "elements" or "find" to get things to click, "text" to read it.`, { summary: info.title });
        }
        case "elements": {
          const list = await p.eval<string>(ELEMENTS_JS);
          return ok(list || "No interactive elements found.", { summary: `${list ? list.split("\n").length : 0} elements` });
        }
        case "find": {
          if (!input.text) return fail("find needs text.");
          const list = await p.eval<string>(FIND_JS(input.text));
          return ok(list || `Nothing on the page contains "${input.text}".`, { summary: `${list ? list.split("\n").length : 0} matches` });
        }
        case "click":
        case "double_click": {
          const pt = input.coordinate ? { x: input.coordinate[0], y: input.coordinate[1] } : await elementCenter(p, input);
          const before = await p.eval<string>("location.href");
          await clickAt(p, pt.x, pt.y, input.action === "double_click" ? 2 : 1);
          await settle(p, before);
          const info = await where(p);
          return ok(`Clicked. Now at ${info.url} (${info.title}).`);
        }
        case "hover": {
          const pt = input.coordinate ? { x: input.coordinate[0], y: input.coordinate[1] } : await elementCenter(p, input);
          await p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
          await Bun.sleep(400);
          return ok("Hovering. Take a screenshot to see a menu or tooltip that opened.");
        }
        case "type": {
          if (input.text === undefined) return fail("type needs text.");
          if (input.index !== undefined || input.selector || input.coordinate) {
            const pt = input.coordinate ? { x: input.coordinate[0], y: input.coordinate[1] } : await elementCenter(p, input);
            await clickAt(p, pt.x, pt.y);
            // replace what the field held
            await p.eval("(() => { const e = document.activeElement; if (e && 'select' in e) e.select(); })()");
          }
          await p.send("Input.insertText", { text: input.text });
          if (input.submit) {
            const before = await p.eval<string>("location.href");
            await press(p, "enter");
            await settle(p, before);
          }
          return ok(`Typed ${input.text.length} characters${input.submit ? " and pressed Enter" : ""}.`);
        }
        case "select": {
          if (input.text === undefined || (input.index === undefined && !input.selector)) return fail("select needs index or selector, and text (the option).");
          const query = input.index !== undefined ? `[data-lc-idx="${input.index}"]` : input.selector!;
          const r = await p.eval<string>(`(() => {
            const el = document.querySelector(${JSON.stringify(query)});
            if (!el || el.tagName !== 'SELECT') return 'not a <select>';
            const want = ${JSON.stringify(input.text.toLowerCase())};
            const o = [...el.options].find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want) || [...el.options].find((o) => o.text.toLowerCase().includes(want));
            if (!o) return 'no option like that; options: ' + [...el.options].map((o) => o.text.trim()).join(' | ');
            el.value = o.value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return 'selected ' + o.text.trim();
          })()`);
          await waitForLoad(p, 5000);
          return r.startsWith("selected") ? ok(r) : fail(r);
        }
        case "key": {
          const k = await press(p, input.text ?? "");
          return ok(`Pressed ${k}.`);
        }
        case "scroll": {
          // a real mouse wheel, so pages that scroll an inner container scroll too
          const amount = Number(input.amount ?? 600);
          const pt = input.coordinate ? { x: input.coordinate[0], y: input.coordinate[1] } : await p.eval<any>("({ x: innerWidth / 2, y: innerHeight / 2 })");
          await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: 0, deltaY: amount });
          await Bun.sleep(350);
          const pos = await p.eval<any>("({ y: Math.round(scrollY), h: document.documentElement.scrollHeight, vh: innerHeight })");
          return ok(`Scrolled ${amount > 0 ? "down" : "up"}. Page position ${pos.y} of ${Math.max(0, pos.h - pos.vh)}.`);
        }
        case "wait":
          await Bun.sleep(Math.min(Math.max(Number(input.amount ?? 1000), 100), 15_000));
          await waitForLoad(p, 5000);
          return ok("Waited.");
        case "text": {
          const t = await p.eval<string>("document.title + '\\n' + location.href + '\\n\\n' + (document.body ? document.body.innerText : '')");
          return ok(truncate(t, 20_000), { summary: `${Math.round(t.length / 1000)}K chars` });
        }
        case "screenshot": {
          // in CSS pixels, so the coordinates in the image are the ones click expects
          const vp = await p.eval<any>("({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })");
          const r = await p.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 0, y: 0, width: vp.w, height: vp.h, scale: 1 / (vp.dpr || 1) }, captureBeyondViewport: false });
          return {
            content: [
              { type: "text", text: `Screenshot of the page (${vp.w}x${vp.h}). Coordinates for click, hover and scroll refer to this image.` },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${r.data}` } },
            ],
            display: { summary: "screenshot" },
          };
        }
        case "evaluate": {
          if (!input.script) return fail("evaluate needs script.");
          const v = await p.eval(input.script);
          return ok(truncate(typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "undefined", 20_000));
        }
        case "back":
        case "forward":
        case "reload": {
          await p.eval(input.action === "reload" ? "location.reload()" : `history.${input.action}()`);
          await Bun.sleep(500);
          await waitForLoad(p);
          return ok(`${input.action === "reload" ? "Reloaded" : input.action === "back" ? "Back" : "Forward"}: ${(await where(p)).url}.`);
        }
      }
      return fail(`Unknown action ${(input as any).action}`);
    } catch (e: any) {
      if (/closed|not open|WebSocket/i.test(e.message)) page = null;
      return fail(`Browser ${input.action} failed: ${e.message}`);
    }
  },
};
