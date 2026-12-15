// Self-contained updater: reads latest.yml (written by `bun run dist`) from the update address in
// ~/.localcoder/settings.json, downloads a newer installer in the background, checks its SHA-512 and
// runs it on request. No electron-updater: it would have to be packed with its dependency tree.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** The top-level fields of an electron-builder latest.yml. */
function parseLatestYml(text) {
  const field = (name) => {
    const m = String(text).match(new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, "m"));
    return m ? m[1] : undefined;
  };
  const version = field("version");
  const file = field("path");
  const sha512 = field("sha512");
  if (!version || !file || !sha512) throw new Error("latest.yml has no version, path or sha512");
  if (file.includes("/") || file.includes("\\") || file.includes("..")) throw new Error("latest.yml names a file outside its folder");
  return { version, path: file, sha512, size: Number(field("size")) || undefined };
}

/** -1, 0 or 1 like a comparator; pre-release tags (1.2.0-beta) sort before the release. */
function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre] = String(v).replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => Number(n) || 0), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** https anywhere; plain http only on this PC or the home network (a NAS, another PC). */
function checkUpdateUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error("The update address is not a valid URL");
  }
  if (u.protocol === "https:") return u;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const local = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host === "localhost" || host === "::1" || host.endsWith(".local");
  if (u.protocol === "http:" && local) return u;
  throw new Error("The update address must use https (plain http only on your own network)");
}

const fileUrl = (base, name) => new URL(encodeURIComponent(name), base.href.endsWith("/") ? base.href : `${base.href}/`).href;

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha512");
    fs.createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("base64")));
  });
}

class Updater {
  /** @param {{ currentVersion: string, settingsFile: string, onStatus: (s: any) => void }} opts */
  constructor(opts) {
    this.opts = opts;
    this.status = { state: "idle", current: opts.currentVersion };
    this.busy = false;
  }

  url() {
    try {
      return JSON.parse(fs.readFileSync(this.opts.settingsFile, "utf8")).updateUrl || "";
    } catch {
      return "";
    }
  }

  set(s) {
    this.status = { current: this.opts.currentVersion, ...s };
    this.opts.onStatus(this.status);
  }

  /** Look for a newer version and download it. quiet: no "up to date" / error noise for automatic checks. */
  async check(quiet = false) {
    if (this.busy || this.status.state === "ready") return this.status;
    const raw = this.url();
    if (!raw) {
      if (!quiet) this.set({ state: "off" });
      return this.status;
    }
    this.busy = true;
    try {
      const base = checkUpdateUrl(raw);
      if (!quiet) this.set({ state: "checking" });
      const r = await fetch(fileUrl(base, "latest.yml"), { signal: AbortSignal.timeout(20000), redirect: "follow" });
      if (!r.ok) throw new Error(`latest.yml: HTTP ${r.status}`);
      const latest = parseLatestYml(await r.text());
      if (compareVersions(latest.version, this.opts.currentVersion) <= 0) {
        if (!quiet || this.status.state !== "idle") this.set({ state: "current", latest: latest.version });
        return this.status;
      }
      this.set({ state: "downloading", latest: latest.version, progress: 0 });
      const dir = path.join(os.tmpdir(), "localcoder-update");
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, latest.path);
      if (!(fs.existsSync(target) && (await sha512File(target)) === latest.sha512)) {
        const res = await fetch(fileUrl(base, latest.path), { signal: AbortSignal.timeout(30 * 60 * 1000), redirect: "follow" });
        if (!res.ok || !res.body) throw new Error(`${latest.path}: HTTP ${res.status}`);
        const total = Number(res.headers.get("content-length")) || latest.size || 0;
        const part = `${target}.part`;
        const out = fs.createWriteStream(part);
        let got = 0;
        let shown = 0;
        for await (const chunk of res.body) {
          got += chunk.length;
          if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
          if (total && got - shown > total / 50) {
            shown = got;
            this.set({ state: "downloading", latest: latest.version, progress: got / total });
          }
        }
        await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));
        if ((await sha512File(part)) !== latest.sha512) {
          fs.rmSync(part, { force: true });
          throw new Error("The downloaded installer does not match latest.yml (SHA-512): not installed");
        }
        fs.renameSync(part, target);
      }
      this.installer = target;
      this.set({ state: "ready", latest: latest.version });
    } catch (e) {
      if (!quiet) this.set({ state: "error", error: String(e?.message ?? e) });
      else this.status = { current: this.opts.currentVersion, state: "idle" };
    } finally {
      this.busy = false;
    }
    return this.status;
  }
}

module.exports = { Updater, parseLatestYml, compareVersions, checkUpdateUrl, fileUrl };
