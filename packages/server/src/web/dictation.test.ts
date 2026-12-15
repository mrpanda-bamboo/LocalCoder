import { expect, test } from "bun:test";
import { type DictState, dictate, diff, newDict, pieces, userEdit } from "./dictation";

const grey = (v: string, d: DictState) => pieces(v, d).filter((p) => p.grey).map((p) => p.text);
const run = (s: { v: string; d: DictState }, id: number, text: string, final = false) => {
  const r = dictate(s.v, s.d, id, text, final);
  s.v = r.value;
  s.d = r.dict;
};
const edit = (s: { v: string; d: DictState }, next: string) => {
  s.d = userEdit(s.d, s.v, next);
  s.v = next;
};

test("drafts are replaced, finished phrases stay", () => {
  const s = { v: "Hallo", d: newDict("Hallo") };
  run(s, 1, "bitte");
  expect(s.v).toBe("Hallo bitte");
  run(s, 1, "bitte erstelle");
  expect(s.v).toBe("Hallo bitte erstelle");
  run(s, 1, "Bitte erstelle eine Datei.", true);
  expect(s.v).toBe("Hallo Bitte erstelle eine Datei.");
  run(s, 2, "Danke");
  expect(s.v).toBe("Hallo Bitte erstelle eine Datei. Danke");
  expect(grey(s.v, s.d)).toEqual([" Bitte erstelle eine Datei.", " Danke"]);
});

test("the careful pass of phrase 1 arrives while phrase 2 is spoken", () => {
  const s = { v: "", d: newDict("") };
  run(s, 1, "ich gehe heute");
  run(s, 2, "und morgen");
  run(s, 1, "Ich gehe heute.", true);
  expect(s.v).toBe("Ich gehe heute. und morgen");
  run(s, 2, "Und morgen auch.", true);
  expect(s.v).toBe("Ich gehe heute. Und morgen auch.");
});

test("a word deleted in a finished phrase stays deleted", () => {
  const s = { v: "", d: newDict("") };
  run(s, 1, "eins zwei drei", true);
  edit(s, "eins drei");
  run(s, 2, "vier");
  run(s, 2, "vier fünf", true);
  expect(s.v).toBe("eins drei vier fünf");
});

test("editing the phrase being spoken freezes it; only new words follow", () => {
  const s = { v: "", d: newDict("") };
  run(s, 1, "das ist ein Tst");
  edit(s, "das ist ein Test");
  run(s, 1, "das ist ein Test mit mehr");
  expect(s.v).toBe("das ist ein Test mit mehr");
  run(s, 1, "Das ist ein Test mit mehr Wörtern.", true);
  expect(s.v).toBe("das ist ein Test mit mehr Wörtern.");
});

test("typing before the dictated text moves it along", () => {
  const s = { v: "A", d: newDict("A") };
  run(s, 1, "gesprochen");
  edit(s, "XA gesprochen");
  run(s, 1, "gesprochen weiter", true);
  expect(s.v).toBe("XA gesprochen weiter");
  expect(grey(s.v, s.d)).toEqual([" gesprochen weiter"]);
});

test("diff finds the changed region", () => {
  expect(diff("abcdef", "abXef")).toEqual({ at: 2, removed: 2, inserted: 1 });
  expect(diff("abc", "abc")).toEqual({ at: 3, removed: 0, inserted: 0 });
});
