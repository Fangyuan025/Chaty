import { platform } from "@tauri-apps/plugin-os";

/** Running on macOS — where the shortcut key is ⌘ and MLX runs. */
export const IS_MAC = (() => {
  try {
    return platform() === "macos";
  } catch {
    return /mac/i.test(navigator.userAgent);
  }
})();

/** How the shortcut modifier is written: "⌘" on macOS, "Ctrl+" elsewhere —
 *  "⌘/Ctrl+Enter" made everyone read past the key that was not theirs. */
export const MOD = IS_MAC ? "⌘" : "Ctrl+";
