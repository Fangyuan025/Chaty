import { describe, expect, it } from "vitest";
import { itemsOffered, offerItems } from "./contextItems";

describe("a row's own right-click menu", () => {
  it("goes with the click it was offered for, and no other", () => {
    const click = new Event("contextmenu");
    const items = [{ label: "Rename", action: () => {} }];
    offerItems({ nativeEvent: click }, items);
    expect(itemsOffered(click)).toBe(items);
    expect(itemsOffered(new Event("contextmenu"))).toBeUndefined();
  });
});
