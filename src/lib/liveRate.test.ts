/** The live rate counts the time spent making tokens, not the wait for the
 *  prompt before them, whatever the first event carried. */
import { describe, expect, it } from "vitest";
import { liveRate } from "./liveRate";

/** Feed events at the given times; the last rate given. */
function run(times: number[]): number | null {
  const rate = liveRate();
  let last: number | null = null;
  for (const t of times) last = rate(t);
  return last;
}

const steady = (from: number, n: number, every: number) => Array.from({ length: n }, (_, i) => from + i * every);

describe("liveRate", () => {
  it("leaves out the prompt's wait before a thought the template opened", () => {
    // The opening sent at once, two seconds of prompt, then 50 tokens a second.
    expect(run([0, ...steady(2000, 60, 20)])).toBeCloseTo(50, 0);
  });

  it("leaves it out when the first event is the first token", () => {
    expect(run(steady(2000, 60, 20))).toBeCloseTo(50, 0);
  });

  it("is not thrown by tokens that come two at a time", () => {
    const pairs = steady(500, 40, 40).flatMap((t) => [t, t + 1]);
    expect(run(pairs)).toBeCloseTo(50, -1);
  });

  it("says nothing until there is time in it", () => {
    expect(run([0, 10, 20])).toBeNull();
    expect(run(steady(2000, 10, 20))).toBeNull();
  });
});
