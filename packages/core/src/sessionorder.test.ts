import { expect, test } from "bun:test";
import { sortSessions } from "./sessionmeta";

test("chats keep their place: new ones on top by start time, then the user's arrangement", () => {
  const s = [
    { id: "a", created: 1 },
    { id: "b", created: 2 },
    { id: "c", created: 3 },
    { id: "new", created: 9 },
  ];
  expect(sortSessions(s).map((x) => x.id)).toEqual(["new", "c", "b", "a"]);
  expect(sortSessions(s, ["a", "c", "b"]).map((x) => x.id)).toEqual(["new", "a", "c", "b"]);
});
