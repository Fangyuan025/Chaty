import { memo, useRef, type MouseEvent, type MutableRefObject } from "react";
import { useI18n, type TKey } from "../lib/i18n";
import { offerItems } from "../lib/contextItems";
import { namesOver } from "../lib/focus";
import { imeEnter } from "../lib/ime";
import { Icon } from "./Icon";
import { IconEdit, IconPin, IconPinFilled } from "./icons";
import { SelectCheck } from "./MultiSelect";
import { SwapText } from "./SwapText";

/** What a row can ask for. Read through a ref at the click, so a row not
 *  drawn again since still calls the latest of each. */
export interface RowActions<T> {
  click: (row: T, e: MouseEvent) => void;
  /** Start typing over the title. */
  rename: (row: T) => void;
  setDraft: (row: T, draft: string) => void;
  commitRename: () => void;
  cancelRename: () => void;
  remove: (row: T) => void;
  togglePin?: (row: T) => void;
}

/** A ref that holds this render's value. */
export function useLive<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

interface Row {
  id: string;
  title: string;
  pinned?: boolean;
}

export interface SideRowProps<T extends Row> {
  row: T;
  active: boolean;
  selecting: boolean;
  picked: boolean;
  /** At work, waiting on the user, or finished while they were away. */
  state: "busy" | "pending" | "done" | null;
  /** The title being typed over it, or null. */
  draft: string | null;
  actions: MutableRefObject<RowActions<T>>;
}

function RenameInput<T extends Row>({ row, draft, actions }: Pick<SideRowProps<T>, "row" | "actions"> & { draft: string }) {
  return (
    <input
      ref={namesOver}
      className="conv-rename"
      autoFocus
      value={draft}
      onChange={(e) => actions.current.setDraft(row, e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !imeEnter(e)) {
          e.preventDefault();
          actions.current.commitRename();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          actions.current.cancelRename();
        }
      }}
      onBlur={() => actions.current.commitRename()}
    />
  );
}

/** A right click on a row offers what its own buttons do: they show only
 *  under the pointer, and the menu had nothing but a greyed-out Copy. */
function offerRow<T extends Row>(e: MouseEvent, { row, selecting, draft, actions }: SideRowProps<T>, t: (k: TKey) => string) {
  if (selecting || draft !== null) return;
  const a = actions.current;
  offerItems(e, [
    ...(a.togglePin ? [{ label: t(row.pinned ? "unpinConv" : "pinConv"), action: () => actions.current.togglePin?.(row) }] : []),
    { label: t("renameConv"), action: () => actions.current.rename(row) },
    { label: t("deleteConv"), danger: true, action: () => actions.current.remove(row) },
  ]);
}

/** A conversation in the chat sidebar. Drawn again only when something about
 *  it changes: a long history is thousands of these beside a reply that
 *  renders on every frame. */
function ConvRowInner<T extends Row>(props: SideRowProps<T>) {
  const { row, active, selecting, picked, state, draft, actions } = props;
  const { t } = useI18n();
  return (
    <div
      className={`conv-item ${active ? "active" : ""} ${row.pinned ? "pinned" : ""} ${selecting ? "selecting" : ""} ${
        picked ? "picked" : ""
      }${state ? ` is-${state}` : ""}`}
      onClick={(e) => {
        if (draft === null) actions.current.click(row, e);
      }}
      onContextMenu={(e) => offerRow(e, props, t)}
    >
      {selecting && <SelectCheck on={picked} />}
      {draft !== null ? (
        <RenameInput row={row} draft={draft} actions={actions} />
      ) : (
        <>
          <SwapText
            className="conv-title"
            text={row.title}
            title={`${row.title}\n${t("renameHint")}`}
            onDoubleClick={(e) => {
              if (selecting) return;
              e.stopPropagation();
              actions.current.rename(row);
            }}
          />
          {state && <span className="sr-only">{t(state === "busy" ? "stBusy" : state === "pending" ? "stPending" : "stDone")}</span>}
          {!selecting && (
            <div className="conv-actions">
              <button
                className={`conv-act ${row.pinned ? "on" : ""}`}
                title={row.pinned ? t("unpinConv") : t("pinConv")}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.current.togglePin?.(row);
                }}
              >
                {row.pinned ? <IconPinFilled size={13} /> : <IconPin size={13} />}
              </button>
              <button
                className="conv-act"
                title={t("renameConv")}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.current.rename(row);
                }}
              >
                <IconEdit size={13} />
              </button>
              <button
                className="conv-del"
                title={t("deleteConv")}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.current.remove(row);
                }}
              >
                <Icon name="x" size={11} strokeWidth={2.2} />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
export const ConvRow = memo(ConvRowInner) as typeof ConvRowInner;

/** A session in Code's rail, drawn again as rarely. */
function SessionRowInner<T extends Row>(props: SideRowProps<T>) {
  const { row, active, selecting, picked, state, draft, actions } = props;
  const { t } = useI18n();
  return (
    <div
      className={`cm-session ${active ? "active" : ""} ${selecting ? "selecting" : ""} ${picked ? "picked" : ""} ${
        state ? `is-${state}` : ""
      }`}
      onClick={(e) => actions.current.click(row, e)}
      onContextMenu={(e) => offerRow(e, props, t)}
    >
      {selecting && <SelectCheck on={picked} />}
      {draft !== null ? (
        <RenameInput row={row} draft={draft} actions={actions} />
      ) : (
        <SwapText
          className="cm-session-title"
          text={row.title}
          title={`${row.title}\n${t("renameHint")}`}
          onDoubleClick={(e) => {
            if (selecting) return;
            e.stopPropagation();
            actions.current.rename(row);
          }}
        />
      )}
      {state && <span className="sr-only">{t(state === "busy" ? "stBusy" : state === "pending" ? "stPending" : "stDone")}</span>}
      {!selecting && draft === null && (
        <button
          className="cm-session-del"
          title={t("deleteConv")}
          onClick={(e) => {
            e.stopPropagation();
            actions.current.remove(row);
          }}
        >
          <Icon name="x" size={11} strokeWidth={2.4} />
        </button>
      )}
    </div>
  );
}
export const SessionRow = memo(SessionRowInner) as typeof SessionRowInner;
