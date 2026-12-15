import { expect, test } from "bun:test";
const { parseLatestYml, compareVersions, checkUpdateUrl, fileUrl } = require("./updater.cjs");

test("parses electron-builder latest.yml", () => {
  const y = "version: 0.2.0\nfiles:\n  - url: LocalCoder-Setup-0.2.0.exe\n    sha512: abc==\npath: LocalCoder-Setup-0.2.0.exe\nsha512: abc==\nsize: 42\nreleaseDate: '2026-12-12T00:00:00.000Z'\n";
  expect(parseLatestYml(y)).toEqual({ version: "0.2.0", path: "LocalCoder-Setup-0.2.0.exe", sha512: "abc==", size: 42 });
  expect(() => parseLatestYml("version: 1.0.0\npath: ../evil.exe\nsha512: x\n")).toThrow();
  expect(() => parseLatestYml("nothing here")).toThrow();
});

test("compares versions", () => {
  expect(compareVersions("0.2.0", "0.1.0")).toBe(1);
  expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
  expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(-1);
  expect(compareVersions("v1.2", "1.2.0")).toBe(0);
});

test("update address must be https or on the home network", () => {
  expect(checkUpdateUrl("https://github.com/me/lc/releases/latest/download").host).toBe("github.com");
  expect(checkUpdateUrl("http://192.168.1.20/lc/").host).toBe("192.168.1.20");
  expect(() => checkUpdateUrl("http://example.com/lc")).toThrow();
  expect(() => checkUpdateUrl("file:///C:/x")).toThrow();
  expect(() => checkUpdateUrl("nonsense")).toThrow();
});

test("builds file URLs inside the update folder", () => {
  expect(fileUrl(new URL("https://h/a/b"), "latest.yml")).toBe("https://h/a/b/latest.yml");
  expect(fileUrl(new URL("https://h/a/b/"), "LocalCoder Setup.exe")).toBe("https://h/a/b/LocalCoder%20Setup.exe");
});
