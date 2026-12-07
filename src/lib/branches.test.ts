import { describe, expect, it } from "vitest";
import { parseBranches, serializeBranches, setAside, switchVersion, versionAt, type Branches, type TailMsg } from "./branches";

const u = (id: string, content = id): TailMsg => ({ id, role: "user", content });
const a = (id: string, content = id): TailMsg => ({ id, role: "assistant", content });

describe("answer versions", () => {
  it("keeps the reply a regenerate replaces, and turns back to it", () => {
    let msgs = [u("q1"), a("r1"), u("q2"), a("r2")];
    let b: Branches = {};
    // Regenerate r2: it is set aside, the new reply written in its place.
    b = setAside(b, msgs, 3);
    msgs = [...msgs.slice(0, 3), a("r2b")];
    expect(versionAt(b, msgs, 3)).toEqual({ at: 1, n: 2 });
    expect(versionAt(b, msgs, 1)).toBeNull();

    const back = switchVersion(b, msgs, 3, 0)!;
    expect(back.msgs.map((m) => m.id)).toEqual(["q1", "r1", "q2", "r2"]);
    expect(versionAt(back.branches, back.msgs, 3)).toEqual({ at: 0, n: 2 });
    const fwd = switchVersion(back.branches, back.msgs, 3, 1)!;
    expect(fwd.msgs.map((m) => m.id)).toEqual(["q1", "r1", "q2", "r2b"]);
  });

  it("brings back what was said after an edited question with it", () => {
    let msgs = [u("q1"), a("r1"), u("q2"), a("r2"), u("q3"), a("r3")];
    let b = setAside({}, msgs, 2);
    msgs = [...msgs.slice(0, 2), u("q2x"), a("r2x")];
    expect(versionAt(b, msgs, 2)).toEqual({ at: 1, n: 2 });
    const back = switchVersion(b, msgs, 2, 0)!;
    expect(back.msgs.map((m) => m.id)).toEqual(["q1", "r1", "q2", "r2", "q3", "r3"]);
    // The edited one is kept as it stood when it was left.
    b = back.branches;
    expect(b[""]).toBeUndefined();
    expect(b["r1"].tails[1].map((m) => m.id)).toEqual(["q2x", "r2x"]);
  });

  it("edits the first question under the conversation's start", () => {
    const msgs = [u("q1"), a("r1")];
    const b = setAside({}, msgs, 0);
    expect(Object.keys(b)).toEqual([""]);
    expect(versionAt(b, [u("q1b"), a("r1b")], 0)).toEqual({ at: 1, n: 2 });
  });

  it("keeps versions further down with the version they are in", () => {
    let msgs = [u("q1"), a("r1"), u("q2"), a("r2")];
    // Two versions of r1, then two of r2 under the second.
    let b = setAside({}, msgs, 1);
    msgs = [u("q1"), a("r1b"), u("q2b"), a("r2b")];
    b = setAside(b, msgs, 3);
    msgs = [u("q1"), a("r1b"), u("q2b"), a("r2c")];
    expect(versionAt(b, msgs, 3)).toEqual({ at: 1, n: 2 });
    // To the first r1 and back: the second r2 is the one shown again.
    const back = switchVersion(b, msgs, 1, 0)!;
    expect(back.msgs.map((m) => m.id)).toEqual(["q1", "r1", "q2", "r2"]);
    expect(versionAt(back.branches, back.msgs, 3)).toBeNull();
    const fwd = switchVersion(back.branches, back.msgs, 1, 1)!;
    expect(fwd.msgs.map((m) => m.id)).toEqual(["q1", "r1b", "q2b", "r2c"]);
    expect(versionAt(fwd.branches, fwd.msgs, 3)).toEqual({ at: 1, n: 2 });
  });

  it("does not keep a reply stopped before it said anything", () => {
    let msgs = [u("q1"), a("r1")];
    let b = setAside({}, msgs, 1);
    msgs = [u("q1"), a("r1b", "")];
    // Regenerated again: the empty one goes, the first stays.
    b = setAside(b, msgs, 1);
    msgs = [u("q1"), a("r1c")];
    expect(versionAt(b, msgs, 1)).toEqual({ at: 1, n: 2 });
    expect(b["q1"].tails[0][0].id).toBe("r1");
    // Turned away from while empty, it goes too, and the count with it.
    const b2 = setAside(b, msgs, 1);
    const empty = [u("q1"), a("r1d", "")];
    const back = switchVersion(b2, empty, 1, 0)!;
    expect(back.msgs.map((m) => m.id)).toEqual(["q1", "r1"]);
    expect(versionAt(back.branches, back.msgs, 1)).toEqual({ at: 0, n: 2 });
  });

  it("round-trips through what is kept on disk, without what lives in memory", () => {
    const msgs = [{ ...u("q1"), modelContent: "dated q1" }, a("r1")];
    const b = setAside({}, msgs, 0);
    const s = serializeBranches(b);
    expect(s).not.toContain("dated");
    expect(b[""].tails[0][0].modelContent).toBe("dated q1");
    expect(parseBranches(s)).toEqual({ "": { tails: [[u("q1"), a("r1")], []], active: 1 } });
    expect(parseBranches("")).toEqual({});
    expect(parseBranches("nonsense")).toEqual({});
    expect(parseBranches('{"x":{"tails":[[]],"active":4}}')).toEqual({});
    expect(serializeBranches({})).toBe("");
  });
});
