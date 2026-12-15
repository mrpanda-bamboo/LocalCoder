import { createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { LC_HOME, readJson, writeJson, type McpServerConfig } from "./config";
import type { Tool, ToolResult } from "./tools/tool";
import type { ContentPart } from "./types";

const CALLBACK_PORT = 33418;
const REDIRECT = `http://localhost:${CALLBACK_PORT}/callback`;

/** Stores OAuth client registration and tokens per server in ~/.localcoder/mcp-auth. */
class FileOAuthProvider implements OAuthClientProvider {
  private file: string;
  constructor(
    private server: string,
    private openUrl: (url: string) => void,
  ) {
    this.file = join(LC_HOME, "mcp-auth", `${server.replace(/[^\w.-]/g, "_")}.json`);
  }
  private data(): any {
    return readJson<any>(this.file) ?? {};
  }
  private save(patch: any) {
    writeJson(this.file, { ...this.data(), ...patch });
  }
  get redirectUrl() {
    return REDIRECT;
  }
  get clientMetadata() {
    return { client_name: "LocalCoder", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  clientInformation() {
    return this.data().client;
  }
  saveClientInformation(info: any) {
    this.save({ client: info });
  }
  tokens() {
    return this.data().tokens;
  }
  saveTokens(tokens: any) {
    this.save({ tokens });
  }
  redirectToAuthorization(url: URL) {
    this.openUrl(url.toString());
  }
  saveCodeVerifier(v: string) {
    this.save({ verifier: v });
  }
  codeVerifier() {
    return this.data().verifier;
  }
  clear() {
    writeJson(this.file, {});
  }
}

function waitForOAuthCode(timeoutMs = 300_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? "/", REDIRECT);
      const code = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<html><body style="font-family:sans-serif;padding:40px"><h2>${code ? "LocalCoder is connected." : "Authorization failed."}</h2><p>You can close this tab.</p></body></html>`);
      srv.close();
      clearTimeout(t);
      code ? resolve(code) : reject(new Error(err ?? "No code"));
    });
    const t = setTimeout(() => {
      srv.close();
      reject(new Error("OAuth timed out"));
    }, timeoutMs);
    srv.listen(CALLBACK_PORT, "127.0.0.1");
  });
}

export function openInBrowser(url: string) {
  if (process.platform === "win32") Bun.spawn(["rundll32", "url.dll,FileProtocolHandler", url]);
  else Bun.spawn([process.platform === "darwin" ? "open" : "xdg-open", url]);
}

export interface McpServerState {
  name: string;
  status: "connecting" | "connected" | "failed" | "needs-auth" | "disabled";
  error?: string;
  tools: Tool[];
  client?: Client;
  config: McpServerConfig;
  instructions?: string;
}

export class McpManager {
  servers = new Map<string, McpServerState>();
  onChange?: () => void;

  constructor(private openUrl: (url: string) => void = openInBrowser) {}

  async connectAll(configs: Record<string, McpServerConfig>) {
    await Promise.all(Object.entries(configs).map(([name, cfg]) => this.connect(name, cfg)));
  }

  private makeTransport(name: string, cfg: McpServerConfig, auth?: FileOAuthProvider) {
    const type = cfg.type ?? (cfg.url ? "http" : "stdio");
    if (type === "stdio") {
      if (!cfg.command) throw new Error("stdio server without command");
      return new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        env: { ...(process.env as Record<string, string>), ...(cfg.env ?? {}) },
        stderr: "ignore",
      });
    }
    const url = new URL(cfg.url!);
    const opts: any = { requestInit: { headers: cfg.headers ?? {} }, authProvider: auth };
    return type === "sse" ? new SSEClientTransport(url, opts) : new StreamableHTTPClientTransport(url, opts);
  }

  async connect(name: string, cfg: McpServerConfig, interactiveAuth = false): Promise<McpServerState> {
    const state: McpServerState = { name, status: cfg.disabled ? "disabled" : "connecting", tools: [], config: cfg };
    this.servers.set(name, state);
    this.onChange?.();
    if (cfg.disabled) return state;
    if (!cfg.url && !cfg.command) {
      // plugins ship placeholders like { "type": "http", "url": "" } for connectors the user has not set up
      state.status = "disabled";
      state.error = "Not configured (no URL or command).";
      this.onChange?.();
      return state;
    }
    const remote = !!cfg.url;
    const auth = remote ? new FileOAuthProvider(name, interactiveAuth ? this.openUrl : () => {}) : undefined;
    try {
      let client = new Client({ name: "localcoder", version: "0.4.0" }, { capabilities: {} });
      let transport: any = this.makeTransport(name, cfg, auth);
      try {
        await withTimeout(client.connect(transport), 30_000, `${name}: connect timed out`);
      } catch (e) {
        if (!(e instanceof UnauthorizedError) || !remote) throw e;
        if (!interactiveAuth) {
          state.status = "needs-auth";
          state.error = "Authentication required. Use /mcp to log in.";
          this.onChange?.();
          return state;
        }
        const code = await waitForOAuthCode();
        await transport.finishAuth(code);
        client = new Client({ name: "localcoder", version: "0.4.0" }, { capabilities: {} });
        transport = this.makeTransport(name, cfg, auth);
        await withTimeout(client.connect(transport), 30_000, `${name}: connect timed out`);
      }
      state.client = client;
      state.instructions = client.getInstructions?.();
      const list = await client.listTools();
      state.tools = list.tools.map((t) => wrapMcpTool(name, client, t));
      state.status = "connected";
    } catch (e: any) {
      state.status = "failed";
      state.error = e?.message ?? String(e);
      if (/dynamic client registration/i.test(state.error!)) state.error = "This server needs a pre-registered OAuth app (no dynamic client registration); it cannot log in from a local client yet.";
    }
    this.onChange?.();
    return state;
  }

  async login(name: string) {
    const st = this.servers.get(name);
    if (!st) throw new Error(`Unknown MCP server ${name}`);
    return this.connect(name, st.config, true);
  }

  logout(name: string) {
    new FileOAuthProvider(name, () => {}).clear();
  }

  /** Switch a server on or off at runtime (the choice is saved by the caller). */
  async setEnabled(name: string, enabled: boolean) {
    const st = this.servers.get(name);
    if (!st) throw new Error(`Unknown MCP server ${name}`);
    await st.client?.close().catch(() => {});
    st.client = undefined;
    const cfg = { ...st.config, disabled: !enabled };
    if (!enabled) {
      this.servers.set(name, { name, status: "disabled", tools: [], config: cfg, error: "Turned off" });
      this.onChange?.();
      return this.servers.get(name)!;
    }
    return this.connect(name, cfg);
  }

  tools(): Tool[] {
    return [...this.servers.values()].flatMap((s) => (s.status === "connected" ? s.tools : []));
  }

  async closeAll() {
    await Promise.all([...this.servers.values()].map((s) => s.client?.close().catch(() => {})));
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}

function sanitize(s: string) {
  return s.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function wrapMcpTool(server: string, client: Client, t: any): Tool {
  const name = `mcp__${sanitize(server)}__${sanitize(t.name)}`.slice(0, 64);
  return {
    name,
    kind: "network",
    readOnly: t.annotations?.readOnlyHint === true,
    description: (t.description ?? "").slice(0, 2000) || `MCP tool ${t.name} from ${server}`,
    parameters: t.inputSchema ?? { type: "object", properties: {} },
    label: (i: any) => {
      const s = JSON.stringify(i);
      return s.length > 80 ? s.slice(0, 80) + "…" : s;
    },
    async run(input, ctx): Promise<ToolResult> {
      try {
        const r: any = await client.callTool({ name: t.name, arguments: input ?? {} }, undefined, { signal: ctx.signal, timeout: 600_000 });
        const parts: ContentPart[] = [];
        for (const c of r.content ?? []) {
          if (c.type === "text") parts.push({ type: "text", text: c.text });
          else if (c.type === "image") parts.push({ type: "image_url", image_url: { url: `data:${c.mimeType};base64,${c.data}` } });
          else if (c.type === "resource") parts.push({ type: "text", text: c.resource?.text ?? JSON.stringify(c.resource) });
          else parts.push({ type: "text", text: JSON.stringify(c) });
        }
        if (r.structuredContent && !parts.length) parts.push({ type: "text", text: JSON.stringify(r.structuredContent) });
        const onlyText = parts.every((p) => p.type === "text");
        return {
          content: onlyText ? parts.map((p) => (p as any).text).join("\n") || "(empty result)" : parts,
          isError: !!r.isError,
        };
      } catch (e: any) {
        return { content: `MCP error: ${e.message}`, isError: true };
      }
    },
  };
}
