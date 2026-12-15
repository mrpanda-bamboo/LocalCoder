import { expect, test } from "bun:test";
import { foreignRequest, insideFolder } from "./security";

const req = (headers: Record<string, string>) => new Request("http://127.0.0.1:7421/ws", { headers });

test("own app and non-browser clients pass", () => {
  expect(foreignRequest(req({ host: "127.0.0.1:7421", origin: "http://127.0.0.1:7421", "sec-fetch-site": "same-origin" }), true)).toBeNull();
  expect(foreignRequest(req({ host: "127.0.0.1:7421" }), true)).toBeNull(); // CLI, curl, Electron main
  expect(foreignRequest(req({ host: "localhost:7421", "sec-fetch-site": "none" }), true)).toBeNull(); // typed address
});

test("pages from other sites are refused", () => {
  expect(foreignRequest(req({ host: "127.0.0.1:7421", origin: "https://evil.example", "sec-fetch-site": "cross-site" }), true)).not.toBeNull();
  expect(foreignRequest(req({ host: "127.0.0.1:7421", origin: "https://evil.example" }), true)).not.toBeNull(); // no fetch metadata
  expect(foreignRequest(req({ host: "localhost:7421", origin: "http://localhost:3000", "sec-fetch-site": "same-site" }), true)).not.toBeNull(); // other port
  expect(foreignRequest(req({ host: "127.0.0.1:7421", origin: "null" }), true)).not.toBeNull(); // sandboxed iframe, file://
});

test("DNS rebinding names are refused for local clients", () => {
  expect(foreignRequest(req({ host: "evil.example:7421" }), true)).not.toBeNull();
});

test("phone on the LAN: same host passes, other origins fail", () => {
  expect(foreignRequest(req({ host: "192.168.1.5:7422", origin: "http://192.168.1.5:7422", "sec-fetch-site": "same-origin" }), false)).toBeNull();
  expect(foreignRequest(req({ host: "192.168.1.5:7422", origin: "http://192.168.1.9:8080", "sec-fetch-site": "cross-site" }), false)).not.toBeNull();
});

test("insideFolder rejects siblings and parents", () => {
  expect(insideFolder("C:\\proj\\src\\a.ts", "C:\\proj")).toBe(true);
  expect(insideFolder("C:\\proj", "C:\\proj")).toBe(true);
  expect(insideFolder("C:\\proj2\\secret.txt", "C:\\proj")).toBe(false);
  expect(insideFolder("C:\\proj\\..\\other\\x", "C:\\proj")).toBe(false);
  expect(insideFolder("C:\\proj\\a", "")).toBe(false);
});

test("the CSP in index.html allows exactly its inline theme script", async () => {
  const html = await Bun.file(`${import.meta.dir}/web/index.html`).text();
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? "";
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  expect(scripts.length).toBe(1);
  const hash = new Bun.CryptoHasher("sha256").update(scripts[0]).digest("base64");
  expect(csp).toContain(`'sha256-${hash}'`);
  expect(csp).not.toContain("'unsafe-inline' 'sha256"); // script-src stays strict
  expect(csp).toMatch(/img-src 'self' data: blob:;/); // no remote images: model output can't leak data through image URLs
});
