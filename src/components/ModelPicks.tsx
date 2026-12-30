import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";

type Pick = { path: string; name: string; sizeMb?: number | null };

/** On an empty page with no model up, in chat and in Code: the ones on this
 *  computer, a press each, those used last before the others; with none, the
 *  way to the first one. */
export function ModelPicks({
  recent,
  others,
  disabled,
  sizeOf,
  onPick,
  onAll,
  onSetup,
}: {
  recent: Pick[];
  others: Pick[];
  disabled: boolean;
  sizeOf: (mb: number) => string;
  onPick: (path: string) => void;
  /** Where the rest are, when there are more than these. */
  onAll?: () => void;
  onSetup: () => void;
}) {
  const { t } = useI18n();
  if (recent.length + others.length === 0)
    return (
      <button className="setup-cta" onClick={onSetup}>
        <Icon name="sparkle" size={15} />
        {t("setupBtn")}
      </button>
    );
  const groups = [
    { head: t("pickRecent"), list: recent },
    { head: t(recent.length ? "pickOthers" : "emptyPickModel"), list: others },
  ].filter((g) => g.list.length > 0);
  return (
    <div className="pick-list">
      {groups.map(({ head, list }, i) => (
        <div key={head} className="pick-group" role="group" aria-label={head}>
          <div className="pick-head">
            <span>{head}</span>
            {i === 0 && onAll && (
              <button className="pick-all" onClick={onAll}>
                {t("pickAll")}
              </button>
            )}
          </div>
          {list.map((m) => (
            <button key={m.path} className="pick-row" title={m.path} disabled={disabled} onClick={() => onPick(m.path)}>
              <Icon name="cube" size={14} />
              <span className="pick-name">{m.name.replace(/\.gguf$/i, "")}</span>
              <span className="pick-side">{m.sizeMb ? sizeOf(m.sizeMb) : ""}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
