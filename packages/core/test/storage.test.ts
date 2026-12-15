import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./setup";
import { LC_HOME, readJson, tryReadJson, updateSettingsFile, writeJson } from "../src/config";
import { loadProjects, removeProject, touchProject } from "../src/sessionmeta";

test("another process never sees a half-written JSON file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lc-atomic-"));
  const file = join(dir, "list.json");
  writeJson(file, { n: -1 });
  const writer = Bun.spawn(["bun", join(import.meta.dir, "fixtures", "json-writer.ts"), file, "2500"], { stdout: "ignore", stderr: "inherit" });
  let reads = 0, bad = 0;
  const end = Date.now() + 2000;
  await Bun.sleep(200);
  while (Date.now() < end) {
    // one plain read, no retries: the file must always be whole
    try {
      JSON.parse(readFileSync(file, "utf8"));
    } catch {
      bad++;
    }
    reads++;
  }
  await writer.exited;
  expect(reads).toBeGreaterThan(100);
  expect(bad).toBe(0);
  expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

test("an unreadable settings file is left alone instead of being replaced", () => {
  const file = join(mkdtempSync(join(tmpdir(), "lc-bad-")), "settings.json");
  writeFileSync(file, '{"remoteDefault": true, "permis');
  expect(tryReadJson(file)).toBeNull();
  expect(() => updateSettingsFile(file, (s) => (s.x = 1))).toThrow();
  expect(readFileSync(file, "utf8")).toBe('{"remoteDefault": true, "permis');
  expect(readJson(file)).toBeUndefined();
});

test("projects whose folder is missing right now stay remembered", () => {
  const here = mkdtempSync(join(tmpdir(), "lc-proj-"));
  const gone = join(here, "unplugged-drive");
  mkdirSync(gone);
  touchProject(here);
  touchProject(gone);
  // the drive goes away, another project is used meanwhile
  Bun.spawnSync(["cmd", "/c", "rmdir", gone]);
  touchProject(here);
  expect(loadProjects().some((p) => p.path === gone)).toBe(false);
  const file = JSON.parse(readFileSync(join(LC_HOME, "projects.json"), "utf8"));
  expect(file.some((p: any) => p.path === gone)).toBe(true);
  // back again: shown again
  mkdirSync(gone);
  expect(loadProjects().some((p) => p.path === gone)).toBe(true);
  // removing it really removes it, also while missing
  Bun.spawnSync(["cmd", "/c", "rmdir", gone]);
  removeProject(gone);
  expect(JSON.parse(readFileSync(join(LC_HOME, "projects.json"), "utf8")).some((p: any) => p.path === gone)).toBe(false);
});

test("in the home folder, ~/.localcoder/settings.json is not read as project settings of another profile", () => {
  const { HOME, loadSettings } = require("../src/config");
  const empty = mkdtempSync(join(tmpdir(), "lc-empty-"));
  // LC_HOME points to a test profile, so whatever ~/.localcoder holds must not leak in
  // (permissions, hooks and MCP servers may come from ~/.claude on purpose)
  const own = (s: any) => JSON.stringify({ ...s, permissions: undefined, hooks: undefined, mcpServers: undefined });
  expect(own(loadSettings(HOME))).toBe(own(loadSettings(empty)));
});
