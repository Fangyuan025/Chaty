import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus } from "../lib/focus";
import { imeEnter } from "../lib/ime";
import { createPortal } from "react-dom";
import { useI18n, type TKey } from "../lib/i18n";
import { Icon } from "./Icon";
import { useExitTransition } from "../lib/useExit";

/** Where a command is listed: things to do, models to load, conversations
 *  (or studio sessions) to open, settings to go to. */
export type CmdGroup = "action" | "model" | "chat" | "setting";

export interface Command {
  id: string;
  label: string;
  /** Right-aligned hint (shortcut or category). */
  hint?: string;
  /** Extra text matched by the filter (not shown). */
  keywords?: string;
  /** An Icon name. */
  icon?: string;
  group?: CmdGroup;
  run: () => void;
}

const GROUPS: CmdGroup[] = ["action", "model", "chat", "setting"];
const GROUP_LABEL: Record<CmdGroup, TKey> = {
  action: "cmdkGroupActions",
  model: "cmdkGroupModels",
  chat: "cmdkGroupChats",
  setting: "cmdkGroupSettings",
};
/** With nothing typed, the most recent conversations only. */
const IDLE_CHATS = 6;

/** Best first: a label that starts with the query, one with a word that
 *  does, one that holds it, then one matched by its keywords. Every word of
 *  the query must be found somewhere. */
function score(c: Command, q: string, words: string[]): number | null {
  const label = c.label.toLowerCase();
  const hay = `${label} ${(c.keywords ?? "").toLowerCase()} ${(c.hint ?? "").toLowerCase()}`;
  if (!words.every((w) => hay.includes(w))) return null;
  if (label.startsWith(q)) return 0;
  if (label.split(/[\s·›/_-]+/).some((w) => w.startsWith(words[0]))) return 1;
  if (label.includes(q)) return 2;
  return 3;
}

/**
 * ⌘K / Ctrl+K command palette: one filtered list over app actions, models,
 * conversations and — once something is typed — every setting, in groups.
 * Fully keyboard-driven.
 */
export function CommandPalette({
  open,
  onClose,
  commands,
  searchSettings,
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  /** The settings matching a query, as commands that go to them. */
  searchSettings?: (query: string) => Command[];
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open]);

  // Stay mounted briefly after close so the exit animation can play.
  const { mounted, closing } = useExitTransition(open);
  // As the field is put in, not a frame after it was asked for: it was not
  // always there by then, and what was typed next went nowhere.
  useDialogFocus(inputRef, open && mounted);

  /** In display order, group by group. */
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    // Settings come already matched (in either language) and ranked.
    const found = q ? (searchSettings?.(query) ?? []) : [];
    const all = [...commands, ...found];
    const byGroup = new Map<CmdGroup, { c: Command; s: number; i: number }[]>();
    all.forEach((c, i) => {
      const s = !q || i >= commands.length ? 0 : score(c, q, words);
      if (s == null) return;
      const g = c.group ?? "action";
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g)!.push({ c, s, i });
    });
    const out: Command[] = [];
    for (const g of GROUPS) {
      const list = (byGroup.get(g) ?? []).sort((a, b) => a.s - b.s || a.i - b.i);
      const kept = !q && g === "chat" ? list.slice(0, IDLE_CHATS) : list;
      out.push(...kept.map((x) => ({ ...x.c, group: g })));
    }
    return out;
  }, [query, commands, searchSettings]);

  // Keep the selection in range as the list shrinks; a new query starts at
  // its best match.
  useEffect(() => {
    setActive(0);
  }, [query]);
  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!mounted) return null;

  const run = (c?: Command) => {
    if (!c) return;
    onClose();
    c.run();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && !imeEnter(e)) {
      e.preventDefault();
      run(filtered[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return createPortal(
    <div className={`cmdk-overlay ${closing ? "closing" : ""}`} onMouseDown={onClose}>
      <div className="cmdk" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmdk-search">
          <Icon name="search" size={15} strokeWidth={1.9} />
          <input
            ref={inputRef}
            className="cmdk-input"
            placeholder={t("cmdkPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
          />
        </div>
        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="cmdk-empty">{t("cmdkEmpty")}</div>
          ) : (
            filtered.map((c, i) => (
              <Fragment key={c.id}>
                {(i === 0 || filtered[i - 1].group !== c.group) && (
                  <div className="cmdk-group">{t(GROUP_LABEL[c.group ?? "action"])}</div>
                )}
                <button
                  ref={i === active ? activeRef : undefined}
                  className={`cmdk-item ${i === active ? "active" : ""}`}
                  onMouseMove={() => setActive(i)}
                  onClick={() => run(c)}
                >
                  <span className="cmdk-ico">{c.icon && <Icon name={c.icon} size={15} strokeWidth={1.7} />}</span>
                  <span className="cmdk-label">{c.label}</span>
                  {c.hint && <span className="cmdk-hint">{c.hint}</span>}
                </button>
              </Fragment>
            ))
          )}
        </div>
        <div className="cmdk-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd>{t("cmdkMove")}</span>
          <span><kbd>↵</kbd>{t("cmdkRun")}</span>
          <span><kbd>esc</kbd>{t("cmdkClose")}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
