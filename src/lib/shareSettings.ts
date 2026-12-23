/** What a Code session goes by, handed to the sessions an editor runs
 *  (src/acp): they are processes of their own and cannot read this window's
 *  storage. The process keeps only these names (acp/settings.rs). */

import { invoke } from "@tauri-apps/api/core";
import { onLocalSave } from "./localSave";

const NAMES = ["chaty.settings", "chaty.lang", "chaty.lastModel", "chaty.effortPick", "chaty.skillsDisabled", "chaty.code.think", "chaty.code.effort"];

/** Hand them over now and after each change. */
export function followSharedSettings(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const share = () => {
    const values: Record<string, string> = {};
    for (const name of NAMES) {
      const v = localStorage.getItem(name);
      if (v !== null) values[name] = v;
    }
    invoke("acp_share_settings", { values }).catch((e) => console.error("settings for editors", e));
  };
  const soon = () => {
    clearTimeout(timer);
    // A slider being dragged saves many times a second.
    timer = setTimeout(share, 800);
  };
  soon();
  onLocalSave((key) => {
    if (NAMES.includes(key)) soon();
  });
  return () => {
    clearTimeout(timer);
    onLocalSave(null);
  };
}
