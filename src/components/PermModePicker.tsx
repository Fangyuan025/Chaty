import { useI18n, type TKey } from "../lib/i18n";
import { PERM_MODES, type PermMode } from "../lib/permMode";
import { BarPicker } from "./BarPicker";
import { Icon } from "./Icon";

const ICON: Record<PermMode, string> = {
  auto: "shield",
  manual: "lock",
  acceptEdits: "pencil",
  plan: "map",
  bypass: "bolt",
};

export const PERM_LABEL: Record<PermMode, TKey> = {
  auto: "permAuto",
  manual: "permManual",
  acceptEdits: "permAcceptEdits",
  plan: "permPlan",
  bypass: "permBypass",
};

const PERM_DESC: Record<PermMode, TKey> = {
  auto: "permAutoDesc",
  manual: "permManualDesc",
  acceptEdits: "permAcceptEditsDesc",
  plan: "permPlanDesc",
  bypass: "permBypassDesc",
};

/** The permission mode in Code's bar: the mode in force, and a menu of all
 *  five — named, described, numbered as their keys pick them. */
export function PermModePicker({ mode, onPick }: { mode: PermMode; onPick: (m: PermMode) => void }) {
  const { t } = useI18n();
  return (
    <BarPicker
      title={t("permTitle")}
      hint={t("permHint")}
      icon={<Icon name={ICON[mode]} size={12} strokeWidth={1.9} />}
      options={PERM_MODES.map((m) => ({ key: m, label: t(PERM_LABEL[m]), desc: t(PERM_DESC[m]), badge: m === "auto" ? t("permRecommended") : undefined }))}
      value={mode}
      onPick={onPick}
      warn={mode === "bypass"}
      wide
    />
  );
}
