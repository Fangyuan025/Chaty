import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";

/** On an empty page with no model up, in chat and in Code: the ones on this
 *  computer, a press each; with none, the way to the first one. */
export function ModelPicks({
  models,
  disabled,
  sizeOf,
  onPick,
  onSetup,
}: {
  models: { path: string; name: string; sizeMb?: number | null }[];
  disabled: boolean;
  sizeOf: (mb: number) => string;
  onPick: (path: string) => void;
  onSetup: () => void;
}) {
  const { t } = useI18n();
  if (models.length === 0)
    return (
      <button className="setup-cta" onClick={onSetup}>
        <Icon name="sparkle" size={15} />
        {t("setupBtn")}
      </button>
    );
  return (
    <div className="pick-list">
      <div className="pick-head">{t("emptyPickModel")}</div>
      {models.map((m) => (
        <button key={m.path} className="pick-row" title={m.path} disabled={disabled} onClick={() => onPick(m.path)}>
          <Icon name="cube" size={14} />
          <span className="pick-name">{m.name.replace(/\.gguf$/i, "")}</span>
          <span className="pick-side">{m.sizeMb ? sizeOf(m.sizeMb) : ""}</span>
        </button>
      ))}
    </div>
  );
}
