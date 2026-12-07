/**
 * Read the settings a person can search for out of SettingsPanel's source:
 * each category's rows, by the i18n keys of their labels (and hints).
 *
 * Run by `node scripts/settings-index.mts`, which writes settingsIndex.gen.ts,
 * and by settingsIndex.test.ts, which fails when that file has fallen behind
 * the panel. Plain TypeScript, so Node can run it as it is.
 */

export interface SettingEntry {
  /** The category it is under. */
  cat: string;
  /** i18n key of its label — or, for a label that is not translated (Top-P),
   *  the label itself in `text`. */
  label?: string;
  text?: string;
  /** i18n key of its hint or tooltip, when it has one. */
  hint?: string;
}

/** A tag's attributes, up to the `>` that closes it outside any `{…}`. */
function tagAttrs(src: string, at: number): string {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return src.slice(at, i);
  }
  return src.slice(at);
}

/** The first i18n key inside `name={…}`, or a plain `name="…"`. */
function attr(attrs: string, name: string): { key?: string; text?: string } {
  const at = attrs.search(new RegExp(`\\b${name}=`));
  if (at < 0) return {};
  const rest = attrs.slice(at + name.length + 1);
  if (rest.startsWith('"')) return { text: rest.slice(1, rest.indexOf('"', 1)) };
  let depth = 0;
  let end = rest.length;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "{") depth++;
    else if (rest[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const k = /t\("([A-Za-z0-9_]+)"\)/.exec(rest.slice(0, end))?.[1];
  return k ? { key: k } : {};
}

export function extractSettings(src: string): SettingEntry[] {
  const starts = [...src.matchAll(/\{cat === "([a-zA-Z]+)" && /g)];
  const out: SettingEntry[] = [];
  const seen = new Set<string>();
  const add = (cat: string, label: { key?: string; text?: string }, hint?: string) => {
    const id = label.key ?? label.text;
    if (!id || seen.has(`${cat}:${id}`)) return;
    seen.add(`${cat}:${id}`);
    const e: SettingEntry = { cat };
    if (label.key) e.label = label.key;
    else e.text = label.text;
    if (hint) e.hint = hint;
    out.push(e);
  };
  starts.forEach((m, i) => {
    const cat = m[1];
    const from = m.index!;
    const body = src.slice(from, i + 1 < starts.length ? starts[i + 1].index! : src.length);
    // Every row and field, in the order the panel draws them.
    for (const r of body.matchAll(/<SetRow\b|<LimitField\b|<(?:label|div) className="field">\s*<span>|<div className="settings-section">\{t\("([A-Za-z0-9_]+)"\)\}/g)) {
      if (r[1]) {
        add(cat, { key: r[1] });
        continue;
      }
      if (r[0] !== "<SetRow" && r[0] !== "<LimitField") {
        const span = body.slice(r.index! + r[0].length, body.indexOf("</span>", r.index!));
        const tipped = /data-tip=\{t\("([A-Za-z0-9_]+)"\)\}>\s*(?:\{t\("([A-Za-z0-9_]+)"\)\}|([^<{]+))<\/em>/.exec(span);
        if (tipped) add(cat, tipped[2] ? { key: tipped[2] } : { text: tipped[3].trim() }, tipped[1]);
        else {
          const k = /t\("([A-Za-z0-9_]+)"\)/.exec(span)?.[1];
          if (k) add(cat, { key: k });
        }
        continue;
      }
      const attrs = tagAttrs(body, r.index!);
      const label = attr(attrs, "label");
      const hint = attr(attrs, r[0] === "<SetRow" ? "hint" : "tip").key;
      add(cat, label, hint);
    }
  });
  return out;
}
