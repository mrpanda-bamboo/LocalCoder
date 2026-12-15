import { expect, test } from "bun:test";
import { cleanScript, foreignWords, looksGerman, ScriptFilter } from "./script";

test("Cyrillic in prose becomes Latin", () => {
  expect(cleanScript("an eine Person, die dir локал Geld überweist")).toBe("an eine Person, die dir lokal Geld überweist");
  expect(cleanScript("Москва")).toBe("Moskva");
});

test("code is left alone, also across chunks", () => {
  const f = new ScriptFilter();
  const out = ["Text локал ", "``", "`py\nprint('привет')\n`", "``\nund `да` dann да"].map((c) => f.push(c)).join("");
  expect(out).toBe("Text lokal ```py\nprint('привет')\n```\nund `да` dann da");
});

test("other scripts are found outside code, Greek and code are not", () => {
  expect(foreignWords("Das ist 好的 so, π ist 3.14 und `日本` bleibt")).toEqual(["好的"]);
  expect(foreignWords("Nur Deutsch hier, Grüße!")).toEqual([]);
  expect(foreignWords("Wort mitten数据drin")).toEqual(["mitten数据drin"]);
});

test("language guess", () => {
  expect(looksGerman("Das ist die beste Lösung für dich und mich")).toBe(true);
  expect(looksGerman("This is the best solution for you and me")).toBe(false);
});
