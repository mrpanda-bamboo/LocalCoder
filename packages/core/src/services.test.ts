import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINE_OVERRIDES, tuneEngines } from "./services";

const file = (text: string) => {
  const p = join(mkdtempSync(join(tmpdir(), "lc-sx-")), "settings.yml");
  writeFileSync(p, text);
  return p;
};

test("appends the engine block once", () => {
  const p = file("use_default_settings: true\nvalkey:\n  url: false\n");
  tuneEngines(p);
  tuneEngines(p);
  const t = readFileSync(p, "utf8");
  expect(t.split("engines:").length).toBe(2);
  expect(t.endsWith(ENGINE_OVERRIDES)).toBe(true);
  expect(t).toContain("  - name: duckduckgo\n    disabled: true");
});

test("replaces an older LocalCoder block", () => {
  const p = file("valkey:\n  url: false\n# LocalCoder engine choices\nengines:\n  - name: mojeek\n    disabled: false\n");
  tuneEngines(p);
  const t = readFileSync(p, "utf8");
  expect(t).not.toContain("mojeek");
  expect(t.split("engines:").length).toBe(2);
});

test("leaves a user's own engine list alone", () => {
  const own = "engines:\n  - name: wikipedia\n    disabled: true\n";
  const p = file(own);
  tuneEngines(p);
  expect(readFileSync(p, "utf8")).toBe(own);
});
