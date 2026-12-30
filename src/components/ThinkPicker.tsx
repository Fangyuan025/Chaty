import { effortLabel, thinkTabActive } from "../lib/effort";
import { useI18n } from "../lib/i18n";
import { BarPicker, type BarOption } from "./BarPicker";

/** How deep the next message thinks: Chaty's own three levels, or, for a model
 *  with a ladder, not thinking and the ladder's rungs, whatever its length. */
export function ThinkPicker({ levels, thinkMode, rung, thinkOnly, disabled, mac, onPick }: {
  levels: string[];
  thinkMode: string;
  rung: string;
  thinkOnly: boolean;
  disabled: boolean;
  mac: boolean;
  onPick: (tab: string) => void;
}) {
  const { t } = useI18n();
  const nativeEffort = levels.length > 0;
  const off: BarOption<string> = { key: "off", label: t("cmThinkOff"), fixed: thinkOnly, desc: thinkOnly ? t("thinkAlways") : nativeEffort ? undefined : t("cmThinkOffDesc") };
  const options: BarOption<string>[] = nativeEffort
    ? [off, ...levels.map((l) => ({ key: l, label: effortLabel(l, t) }))]
    : [off, { key: "normal", label: t("cmThinkNormal"), desc: t("cmThinkNormalDesc") }, { key: "deep", label: t("cmThinkDeep"), desc: t("cmThinkDeepDesc") }];
  return (
    <BarPicker
      title={t("cmThinkTitle")}
      hint={t("cmThinkHint", { k: mac ? "⌘⇧E" : "Ctrl+Shift+E" })}
      icon={
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 18h5M10.5 21h3" />
          <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8v.3h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z" />
        </svg>
      }
      options={options}
      value={options.find((o) => thinkTabActive(o.key, { nativeEffort, thinkMode, rung }))?.key ?? "off"}
      onPick={onPick}
      disabled={disabled}
      openKey={(e) => (mac ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e"}
    />
  );
}
