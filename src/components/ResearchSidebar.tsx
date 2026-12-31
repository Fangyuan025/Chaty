import { useMemo } from "react";
import { useI18n } from "../lib/i18n";
import { researchSessionSearch, type ResearchSession } from "../lib/ipc";
import { deleteResearch, openResearch, pinResearch, renameResearch, useResearch } from "../lib/researchStore";
import { SideNav } from "./SideNav";
import { StudioSidebar, type StudioSessions } from "./StudioSidebar";

/** The sidebar on Deep Research's page: its own sessions, in place of the
 *  conversations, and the way back to those. */
export function ResearchSidebar({ chat, onChat, notify }: {
  /** How the conversations stand meanwhile. */
  chat: "busy" | "done" | null;
  onChat: () => void;
  notify: (kind: "warn" | "error", text: string) => void;
}) {
  const { t } = useI18n();
  const sessions = useResearch((s) => s.sessions);
  const sessionId = useResearch((s) => s.sessionId);
  const at = useResearch((s) => s.live?.sessionId ?? null);
  const news = useResearch((s) => s.news);
  const studio = useMemo<StudioSessions<ResearchSession>>(
    () => ({
      sessions,
      sessionId,
      startNew: () => void openResearch(null),
      openSession: openResearch,
      deleteSession: deleteResearch,
      togglePin: pinResearch,
      rename: renameResearch,
    }),
    [sessions, sessionId],
  );
  return (
    <StudioSidebar
      studio={studio}
      busy={false}
      notify={notify}
      search={researchSessionSearch}
      grouped
      nav={<SideNav icon="chat" label={t("modeChat")} state={chat} onClick={onChat} />}
      stateOf={(id) => (id === at ? "busy" : news.includes(id) ? "done" : null)}
      labels={{
        newSession: t("drNew"),
        search: t("drSearch"),
        empty: t("drNoHistory"),
        deleteTitle: t("drDeleteSession"),
        deleteConfirm: t("drDeleteSessionConfirm"),
        deleteManyConfirm: (n) => t("drDeleteSessionsConfirm", { n }),
      }}
    />
  );
}
