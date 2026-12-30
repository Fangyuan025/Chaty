import { effortLabel, thinkChoices, thinkTabActive } from "../lib/effort";
import { useI18n } from "../lib/i18n";
import type { ModelInfo } from "../lib/ipc";
import { BarPicker, type BarOption } from "./BarPicker";

/** How the next message is thought about, in chat and in Code: what there is
 *  to pick is the model's (`thinkChoices`), and there is no picker for one
 *  that cannot think. */
export function ThinkPicker({ chat, model, thinkMode, rung, disabled, mac, onPick }: {
  chat?: boolean;
  model: ModelInfo | null | undefined;
  thinkMode: string;
  rung: string;
  disabled: boolean;
  mac: boolean;
  onPick: (tab: string) => void;
}) {
  const { t } = useI18n();
  const choices = thinkChoices(model, !!chat);
  if (!choices.length) return null;
  const nativeEffort = !!model?.effortLevels?.length;
  const onOff = !!chat && !nativeEffort;
  const own: Record<string, BarOption<string>> = {
    on: { key: "on", label: t("flagThink"), desc: t("thinkOnDesc") },
    normal: { key: "normal", label: t("cmThinkNormal"), desc: t("cmThinkNormalDesc") },
    deep: { key: "deep", label: t("cmThinkDeep"), desc: t("cmThinkDeepDesc") },
  };
  const options = choices.map((key): BarOption<string> => {
    if (key !== "off") return nativeEffort ? { key, label: effortLabel(key, t) } : own[key];
    const label = t("cmThinkOff");
    if (model?.thinkOnly) return { key, label, fixed: true, desc: t("thinkAlways") };
    return { key, label, desc: nativeEffort ? undefined : t(chat ? "thinkOffDesc" : "cmThinkOffDesc") };
  });
  const k = mac ? "⌘⇧E" : "Ctrl+Shift+E";
  return (
    <BarPicker
      title={t(onOff ? "toolThink" : "cmThinkTitle")}
      hint={t(onOff ? "thinkModeHint" : "cmThinkHint", { k })}
      icon={
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.5 18h5M10.5 21h3" />
          <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8v.3h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z" />
        </svg>
      }
      options={options}
      value={choices.find((key) => thinkTabActive(key, { nativeEffort, thinkMode, rung })) ?? "off"}
      onPick={onPick}
      disabled={disabled}
      openKey={(e) => (mac ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e"}
    />
  );
}
