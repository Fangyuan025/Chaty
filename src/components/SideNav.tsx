import { useI18n } from "../lib/i18n";
import { Icon } from "./Icon";

/** The way between chat and Deep Research, under "new" in the sidebar of
 *  each: where it leads, and how it stands there. */
export function SideNav({ icon, label, state, onClick }: { icon: string; label: string; state: "busy" | "done" | null; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className={`side-nav${state ? ` is-${state}` : ""}`} onClick={onClick}>
      <Icon name={icon} size={14} strokeWidth={1.7} />
      <span className="side-nav-name">{label}</span>
      {state && <span className="sr-only">{t(state === "busy" ? "stBusy" : "stDone")}</span>}
    </button>
  );
}
