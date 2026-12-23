import { expect, test } from "vitest";
import { keepRows } from "./keepRows";

const row = (id: string, title: string, updatedAt = 1, pinned?: boolean) => ({ id, title, updatedAt, ...(pinned === undefined ? {} : { pinned }) });

test("the rows that did not change are the same objects, in the new order", () => {
  const a = row("a", "one");
  const b = row("b", "two");
  const next = keepRows([a, b], [row("b", "two", 2), row("a", "one"), row("c", "three")]);
  expect(next.map((r) => r.id)).toEqual(["b", "a", "c"]);
  expect(next[1]).toBe(a);
  expect(next[0]).not.toBe(b);
  expect(next[0].updatedAt).toBe(2);
});

test("nothing changed: the same list", () => {
  const prev = [row("a", "one"), row("b", "two")];
  expect(keepRows(prev, [row("a", "one"), row("b", "two")])).toBe(prev);
});

test("a row gone, reordered or with one field more is a change", () => {
  const prev = [row("a", "one"), row("b", "two")];
  expect(keepRows(prev, [row("a", "one")])).toHaveLength(1);
  expect(keepRows(prev, [row("b", "two"), row("a", "one")])[0]).toBe(prev[1]);
  expect(keepRows(prev, [row("a", "one", 1, true), row("b", "two")])[0].pinned).toBe(true);
});
