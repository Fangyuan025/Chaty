import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";

/**
 * ‹ 2 / 3 › under a reply or a question that has more than one version: the
 * ones a regenerate or an edit set aside. Turning is held while anything is
 * being written.
 */
export default function VersionNav({
  at,
  n,
  disabled,
  onTurn,
}: {
  at: number;
  n: number;
  disabled?: boolean;
  onTurn: (k: number) => void;
}) {
  const { t } = useI18n();
  return (
    <span className="version-nav" role="group" aria-label={t("versionsLabel")}>
      <button
        type="button"
        className="version-step"
        title={t("versionPrev")}
        aria-label={t("versionPrev")}
        disabled={disabled || at === 0}
        onClick={() => onTurn(at - 1)}
      >
        <Icon name="chevron-left" size={12} strokeWidth={2} />
      </button>
      <span className="version-count">
        {at + 1} / {n}
      </span>
      <button
        type="button"
        className="version-step"
        title={t("versionNext")}
        aria-label={t("versionNext")}
        disabled={disabled || at === n - 1}
        onClick={() => onTurn(at + 1)}
      >
        <Icon name="chevron-right" size={12} strokeWidth={2} />
      </button>
    </span>
  );
}
