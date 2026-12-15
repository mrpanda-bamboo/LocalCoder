// Publish the built installer as a GitHub release of github.com/mrpanda-bamboo/LocalCoder (the update feed).
// Run after `bun run dist` in packages/app:  bun scripts/release.ts ["release notes"]   (--check: only verify)
// Uploads the installer, its blockmap and latest.yml. The packed app is scanned for
// personal data first and the upload stops if anything turns up.
import { existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

const REPO = "mrpanda-bamboo/LocalCoder";
const root = join(import.meta.dir, "..");
const version = JSON.parse(readFileSync(join(root, "packages/app/package.json"), "utf8")).version as string;
const dir = join(root, "dist/installer");
const exe = `LocalCoder-Setup-${version}.exe`;
const files = [exe, `${exe}.blockmap`, "latest.yml"].map((f) => join(dir, f));
for (const f of files) if (!existsSync(f)) throw new Error(`${f} is missing: run "bun run dist" in packages/app first`);
if (!readFileSync(join(dir, "latest.yml"), "utf8").includes(`version: ${version}`)) throw new Error("latest.yml is for another version");

// nothing from this PC's user may be inside: user name, home folder, git e-mail
const git = Bun.spawnSync(["git", "config", "--global", "user.email"]).stdout.toString().trim();
const needles = [userInfo().username, homedir(), homedir().replace(/\\/g, "/"), ...(git && !git.endsWith("noreply.github.com") ? [git] : [])].filter((s) => s.length > 3);
const packed = ["resources/app.asar", "resources/bin/lc.exe", "resources/bin/localcoder-server.exe"].map((f) => join(dir, "win-unpacked", f));
for (const f of packed) {
  // the public GitHub account name (in the update address) is allowed, even where it starts like the user name
  const text = readFileSync(f).toString("latin1").toLowerCase().replaceAll(REPO.split("/")[0].toLowerCase(), "");
  const hit = needles.find((n) => text.includes(n.toLowerCase()));
  if (hit) throw new Error(`${f} contains personal data ("${hit.slice(0, 3)}…"): not published`);
}

if (process.argv.includes("--check")) {
  console.log(`${version}: files present, no personal data found (${needles.length} checks in ${packed.length} files). Nothing published.`);
  process.exit(0);
}

const tag = `v${version}`;
if (Bun.spawnSync(["gh", "release", "view", tag, "-R", REPO]).exitCode === 0) throw new Error(`${tag} is already published`);
const notes = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? `LocalCoder ${version}`;
const r = Bun.spawnSync(["gh", "release", "create", tag, "-R", REPO, "--target", "main", "--title", `LocalCoder ${version}`, "--notes", notes, ...files], { stdout: "inherit", stderr: "inherit" });
if (r.exitCode !== 0) process.exit(r.exitCode ?? 1);
console.log(`Published ${tag}. Installed apps pick it up within 6 hours (or right away: Settings > Updates > Check now).`);
