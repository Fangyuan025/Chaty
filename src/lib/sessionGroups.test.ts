import { describe, expect, it } from "vitest";
import { dirAbove, groupSessionsByWorkspace, recentWorkspaces, workspaceName } from "./sessionGroups";

const s = (id: string, workspace: string | null, updatedAt: number) => ({
  id,
  title: id,
  workspace,
  updatedAt,
});

describe("the session rail grouped by workspace", () => {
  it("puts each workspace where its most recent session would be", () => {
    const groups = groupSessionsByWorkspace([
      s("a", "/Users/me/shop", 50),
      s("b", "/Users/me/blog", 40),
      s("c", "/Users/me/shop", 30),
      s("d", null, 20),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["shop", "blog", ""]);
    expect(groups[0].sessions.map((x) => x.id)).toEqual(["a", "c"]);
    expect(groups[2].path).toBeNull();
  });

  it("names a workspace by its folder, on either platform", () => {
    expect(workspaceName("/Users/me/shop/")).toBe("shop");
    expect(workspaceName("C:\\Users\\me\\shop")).toBe("shop");
  });
});

describe("the folders a session with none is offered", () => {
  it("are the latest worked in, each once, and no more than asked for", () => {
    const list = [s("a", "/w/old", 10), s("b", "/w/new", 90), s("c", null, 80), s("d", "/w/new", 70), s("e", "/w/mid", 50)];
    expect(recentWorkspaces(list, 5)).toEqual(["/w/new", "/w/mid", "/w/old"]);
    expect(recentWorkspaces(list, 2)).toEqual(["/w/new", "/w/mid"]);
  });

  it("say where they are, from the home folder", () => {
    expect(dirAbove("/Users/me/code/shop")).toBe("~/code");
    expect(dirAbove("/Users/me/shop/")).toBe("~");
    expect(dirAbove("/home/me/a/b")).toBe("~/a");
    expect(dirAbove("C:\\Users\\me\\code\\shop")).toBe("~\\code");
    expect(dirAbove("/srv/app")).toBe("/srv");
    expect(dirAbove("/app")).toBe("/");
  });
});
