import { type ReactNode, useEffect, useState } from "react";
import { imeEnter } from "../lib/ime";

import { useI18n } from "../lib/i18n";
import { offerItems } from "../lib/contextItems";
import { namesOver } from "../lib/focus";
import { RECENCY_LABEL, recencyGroups, type RecencyKey } from "../lib/recency";
import { Icon } from "./Icon";
import { IconEdit, IconPin, IconPinFilled } from "./icons";
import { SwapText } from "./SwapText";
import { useConfirm } from "./ConfirmModal";
import { SelectBar, SelectCheck, SelectToggle, selectClick, useMultiSelect } from "./MultiSelect";

/** A studio session, as the sidebar lists it. */
export interface StudioSessionItem {
  id: string;
  title: string;
  pinned: boolean;
  updatedAt?: number;
}

/** What a studio gives its sidebar: its sessions and what can be done with
 *  them. The image and music studios share it. */
export interface StudioSessions<S extends StudioSessionItem> {
  sessions: S[];
  sessionId: string | null;
  startNew: () => void;
  openSession: (id: string) => Promise<void> | void;
  deleteSession: (id: string) => Promise<void>;
  togglePin: (s: S) => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
}

/** The sidebar in a studio: its sessions, the way the chat lists its
 *  conversations — pinned first, then most recent, searchable, renameable. */
export function StudioSidebar<S extends StudioSessionItem>({
  studio,
  busy,
  notify,
  search,
  labels,
  nav,
  stateOf,
  grouped,
}: {
  studio: StudioSessions<S>;
  busy: boolean;
  notify: (kind: "warn" | "error", text: string) => void;
  /** Sessions whose contents match (titles are matched here). */
  search: (query: string) => Promise<string[]>;
  labels: {
    newSession: string;
    search: string;
    empty: string;
    deleteTitle: string;
    deleteConfirm: string;
    /** For several sessions at once; `{n}` is how many. */
    deleteManyConfirm: (n: number) => string;
  };
  /** What stands between "new" and the list. */
  nav?: ReactNode;
  /** One at work, or finished while it was not looked at. */
  stateOf?: (id: string) => "busy" | "done" | null;
  /** Under headings of how long ago, as the chat's are. */
  grouped?: boolean;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [query, setQuery] = useState("");
  const [contentMatches, setContentMatches] = useState<Set<string>>(new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** Selecting several sessions to delete them together. */
  const sel = useMultiSelect();

  // Titles match here at once; what the sessions hold is searched in the
  // database, debounced — the chat sidebar's search, for a studio.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setContentMatches(new Set());
      return;
    }
    let cancelled = false;
    const id = window.setTimeout(() => {
      search(q)
        .then((ids) => {
          if (!cancelled) setContentMatches(new Set(ids));
        })
        .catch(() => {});
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [query, search]);

  const q = query.trim().toLowerCase();
  const visible = q
    ? studio.sessions.filter((s) => s.title.toLowerCase().includes(q) || contentMatches.has(s.id))
    : studio.sessions;
  const groups: { key: RecencyKey | ""; items: S[] }[] =
    grouped && !q ? recencyGroups(visible.map((s) => ({ ...s, updatedAt: s.updatedAt ?? 0 }))) : [{ key: "", items: visible }];
  sel.order(groups.flatMap((g) => g.items.map((s) => s.id)));

  const del = async (s: S) => {
    const ok = await confirm({
      title: labels.deleteTitle,
      message: labels.deleteConfirm,
      confirmLabel: t("confirmDelete"),
      danger: true,
    });
    if (ok) await studio.deleteSession(s.id).catch((e) => notify("error", String(e)));
  };

  /** Delete the ticked sessions after one confirmation. */
  const delSelected = async () => {
    const ids = sel.picked();
    if (ids.length === 0) return;
    const ok = await confirm({
      title: labels.deleteTitle,
      message: labels.deleteManyConfirm(ids.length),
      confirmLabel: t("confirmDelete"),
      danger: true,
    });
    if (!ok) return;
    for (const id of ids) await studio.deleteSession(id).catch((e) => notify("error", String(e)));
    sel.exit();
  };

  const commitRename = async () => {
    const id = renamingId;
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!id || !title) return;
    await studio.rename(id, title).catch(console.error);
  };

  const row = (s: S) => {
    const at = stateOf?.(s.id) ?? null;
    return (
      <div
        key={s.id}
        className={`conv-item ${s.id === studio.sessionId && !sel.selecting ? "active" : ""} ${
          s.pinned ? "pinned" : ""
        } ${sel.selecting ? "selecting" : ""} ${sel.selected.has(s.id) ? "picked" : ""}${at ? ` is-${at}` : ""}`}
        onClick={(e) => {
          if (renamingId === s.id) return;
          if (selectClick(sel, s.id, e)) return;
          if (!busy) void studio.openSession(s.id);
        }}
        onContextMenu={(e) => {
          if (sel.selecting || renamingId === s.id) return;
          offerItems(e, [
            { label: t(s.pinned ? "unpinConv" : "pinConv"), action: () => void studio.togglePin(s).catch(console.error) },
            {
              label: t("renameConv"),
              action: () => {
                setRenamingId(s.id);
                setRenameDraft(s.title);
              },
            },
            { label: labels.deleteTitle, danger: true, action: () => void del(s) },
          ]);
        }}
      >
        {sel.selecting && <SelectCheck on={sel.selected.has(s.id)} />}
        {renamingId === s.id ? (
          <input
            ref={namesOver}
            className="conv-rename"
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !imeEnter(e)) {
                e.preventDefault();
                void commitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setRenamingId(null);
              }
            }}
            onBlur={() => void commitRename()}
          />
        ) : (
          <>
            <SwapText
              className="conv-title"
              text={s.title}
              title={`${s.title}\n${t("renameHint")}`}
              onDoubleClick={(e) => {
                if (sel.selecting) return;
                e.stopPropagation();
                setRenamingId(s.id);
                setRenameDraft(s.title);
              }}
            />
            {at && <span className="sr-only">{t(at === "busy" ? "stBusy" : "stDone")}</span>}
            {!sel.selecting && <div className="conv-actions">
              <button
                className={`conv-act ${s.pinned ? "on" : ""}`}
                title={s.pinned ? t("unpinConv") : t("pinConv")}
                onClick={(e) => {
                  e.stopPropagation();
                  void studio.togglePin(s).catch(console.error);
                }}
              >
                {s.pinned ? <IconPinFilled size={13} /> : <IconPin size={13} />}
              </button>
              <button
                className="conv-act"
                title={t("renameConv")}
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(s.id);
                  setRenameDraft(s.title);
                }}
              >
                <IconEdit size={13} />
              </button>
              <button
                className="conv-del"
                title={labels.deleteTitle}
                onClick={(e) => {
                  e.stopPropagation();
                  void del(s);
                }}
              >
                <Icon name="x" size={11} strokeWidth={2.2} />
              </button>
            </div>}
          </>
        )}
      </div>
    );
  };

  return (
    <>
      <button className="new-chat" onClick={studio.startNew} disabled={busy}>
        <Icon name="plus" size={13} strokeWidth={2} /> {labels.newSession}
      </button>
      {nav}
      {studio.sessions.length > 0 && (
        <div className="conv-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.3-4.3" strokeLinecap="round" />
          </svg>
          <input type="text" placeholder={labels.search} value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button className="conv-search-clear" onClick={() => setQuery("")} title={t("cancel")}>
              <Icon name="x" size={11} strokeWidth={2.2} />
            </button>
          )}
          <SelectToggle ms={sel} />
        </div>
      )}
      <div className="conv-list">
        {visible.length === 0 ? (
          <div className="conv-empty">{studio.sessions.length === 0 ? labels.empty : t("noMatches")}</div>
        ) : (
          groups.map((g) => (
            <div key={g.key} className="conv-group">
              {g.key && <div className="conv-group-label">{t(RECENCY_LABEL[g.key])}</div>}
              {g.items.map(row)}
            </div>
          ))
        )}
      </div>
      <SelectBar ms={sel} onDelete={() => void delSelected()} busy={busy} />
    </>
  );
}
