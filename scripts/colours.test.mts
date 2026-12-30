import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// The app's own code colours, and its links, are read on grounds App.css
// says: each must be told from every one of them at 4.5 : 1, the least at
// which text this size is easily read.
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const app = read("App.css");
const codeDark = read("styles/code-chaty-dark.css");
const codeLight = read("styles/code-chaty-light.css");

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const light = (c: number[]) =>
  c.map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((n, x, i) => n + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Every palette's page and recessed ground, dark ones and light ones. */
const grounds = [...app.matchAll(/--bg: (#[0-9a-f]{6});[^\n]*\n\s*--bg-elev: (#[0-9a-f]{6});/g)].map((m) => ({ bg: rgb(m[1]), elev: rgb(m[2]) }));
const isLight = (g: { bg: number[] }) => light(g.bg) > 0.4;
/** Where code stands: --code-well, as App.css mixes it. */
const share = Number(/--code-well: color-mix\(in srgb, var\(--bg-elev\) (\d+)%/.exec(app)?.[1]) / 100;
const well = (g: { bg: number[]; elev: number[] }) => g.bg.map((c, i) => g.elev[i] * share + c * (1 - share));

describe("colours on the app's own grounds", () => {
  it("finds the palettes: two dark, two light", () => {
    const seen = new Set(grounds.map((g) => g.bg.join()));
    expect(seen.size).toBe(4);
    expect(share).toBeGreaterThan(0);
  });

  for (const [kind, want, code] of [["dark", false, codeDark], ["light", true, codeLight]] as const) {
    it(`${kind}: every colour of the code theme can be read`, () => {
      const colours = [...new Set([...code.matchAll(/color: (#[0-9a-f]{6})/g)].map((m) => m[1]))];
      expect(colours.length).toBeGreaterThan(4);
      for (const g of grounds.filter((x) => isLight(x) === want))
        for (const c of colours) expect(contrast(rgb(c), well(g)), `${c} on ${g.bg}`).toBeGreaterThanOrEqual(4.5);
    });
    it(`${kind}: a link can be read`, () => {
      const links = [...new Set([...app.matchAll(/--link: (#[0-9a-f]{6})/g)].map((m) => m[1]))].filter((c) => light(rgb(c)) > 0.3 !== want);
      expect(links.length).toBeGreaterThan(0);
      for (const g of grounds.filter((x) => isLight(x) === want))
        for (const c of links) expect(contrast(rgb(c), g.bg), `${c} on ${g.bg}`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
