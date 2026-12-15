// WebSocket + HTTP client for the LocalCoder server.

const params = new URLSearchParams(location.search);
const urlToken = params.get("token");
if (urlToken) {
  localStorage.setItem("lc_token", urlToken);
  document.cookie = `lc_token=${urlToken}; path=/; max-age=31536000; SameSite=Strict`;
  // drop only the secret from the address bar; ?session= (the chat from the QR code) stays for the app
  params.delete("token");
  const rest = params.toString();
  history.replaceState(null, "", location.pathname + (rest ? `?${rest}` : ""));
}
export const token = localStorage.getItem("lc_token") ?? "";

export function apiUrl(path: string, q: Record<string, string> = {}) {
  const u = new URL(path, location.origin);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (token) u.searchParams.set("token", token);
  return u.toString();
}

export async function getJson<T = any>(path: string, q: Record<string, string> = {}): Promise<T> {
  const r = await fetch(apiUrl(path, q));
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

type Listener = (m: any) => void;

export class Socket {
  ws!: WebSocket;
  private listeners = new Set<Listener>();
  private pending = new Map<string, (m: any) => void>();
  private seq = 0;
  private queue: string[] = [];
  connected = false;

  constructor() {
    this.connect();
  }

  private connect() {
    const u = new URL(apiUrl("/ws"));
    u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.ws = new WebSocket(u);
    this.ws.onopen = () => {
      this.connected = true;
      for (const q of this.queue.splice(0)) this.ws.send(q);
      this.emit({ t: "connected" });
    };
    this.ws.onclose = () => {
      this.connected = false;
      this.emit({ t: "disconnected" });
      setTimeout(() => this.connect(), 1000);
    };
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.rid && this.pending.has(m.rid)) {
        this.pending.get(m.rid)!(m);
        this.pending.delete(m.rid);
      }
      this.emit(m);
    };
  }

  private emit(m: any) {
    for (const l of this.listeners) l(m);
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  send(m: any) {
    const s = JSON.stringify(m);
    if (this.connected) this.ws.send(s);
    else this.queue.push(s);
  }

  request<T = any>(m: any): Promise<T> {
    // crypto.randomUUID only exists in secure contexts; phones open the app over plain http on the LAN
    const rid = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.pending.set(rid, (r) => (r.t === "error" ? reject(new Error(r.error)) : resolve(r)));
      this.send({ ...m, rid });
    });
  }
}

export const socket = new Socket();

/** Electron preload bridge (absent in a plain browser / phone). */
export const native: any = (window as any).localcoder;
