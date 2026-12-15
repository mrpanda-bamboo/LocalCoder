import { relative, resolve, isAbsolute } from "node:path";
// Guards for the local HTTP/WebSocket server.

/**
 * Requests a web page made from another site (or a DNS-rebinding name) are refused. Browsers send
 * Sec-Fetch-Site and Origin on fetches and WebSocket handshakes, and WebSockets are not covered by the
 * same-origin policy, so without this any page in the user's browser could open /pty or /ws.
 * Tools without these headers (the CLI, curl, Electron's main process) are unaffected.
 */
export function foreignRequest(req: Request, local: boolean): string | null {
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (local) {
    const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    if (!["127.0.0.1", "localhost", "::1"].includes(name)) return "unexpected host name";
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return `request from another site (${site})`;
  const origin = req.headers.get("origin");
  if (origin !== null) {
    try {
      if (origin === "null" || new URL(origin).host.toLowerCase() !== host) return "request from another origin";
    } catch {
      return "request from another origin";
    }
  }
  return null;
}

/** True when path p lies in folder root (not just a sibling with the same name prefix). Case-insensitive on Windows. */
export function insideFolder(p: string, root: string): boolean {
  if (!root) return false;
  const norm = (x: string) => (process.platform === "win32" ? resolve(x).toLowerCase() : resolve(x));
  const rel = relative(norm(root), norm(p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
